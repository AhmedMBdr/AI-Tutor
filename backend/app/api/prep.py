from __future__ import annotations

from pathlib import Path
import tempfile
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse

from app.api.system import SettingsStoreDep
from app.config import SettingsStore
from app.prep.background_vision import get_lecture_lock
from app.prep.exam_scope import resolve_exam_slugs
from app.prep.lesson_builder import PrepJobManager
from app.prep.models import (
    AlignExamRequest,
    ExamModeChoice,
    ObjectiveUpdateRequest,
    OcrModeChoice,
    PrepJobStatus,
    VisionModeChoice,
)
from app.prep.runner import MAX_UPLOAD_BYTES, SUPPORTED_EXTENSIONS
from app.prep.token_budget import (
    MAX_OBJECTIVE_TOKENS,
    estimate_tokens,
    render_objective_text_for_budget,
)
from app.vault.exam_models import LectureExamAlignment
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import (
    VaultManager,
    VaultNotConfiguredError,
    VaultNotFoundError,
    VaultPathEscapeError,
)
from app.vault.models import (
    LectureDetail,
    LectureSummary,
    ObjectiveChunk,
    sync_visual_sequence,
)

router = APIRouter(prefix="/api", tags=["prep"])

_UPLOAD_CHUNK_BYTES = 64 * 1024


def get_prep_job_manager(request: Request) -> PrepJobManager:
    return request.app.state.prep_job_manager


PrepJobManagerDep = Annotated[PrepJobManager, Depends(get_prep_job_manager)]


def _get_vault_manager(store: SettingsStore) -> VaultManager:
    try:
        return VaultManager(store.current.obsidian_vault_path)
    except VaultNotConfiguredError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/prep/upload", status_code=202)
async def upload_lecture_for_prep(
    file: Annotated[UploadFile, File()],
    store: SettingsStoreDep,
    manager: PrepJobManagerDep,
    ocr_mode: Annotated[OcrModeChoice, Form()] = "standard",
    vision_mode: Annotated[VisionModeChoice, Form()] = "auto",
    exam_slug: Annotated[str | None, Form()] = None,
    exam_slugs: Annotated[str | None, Form()] = None,
    exam_mode: Annotated[ExamModeChoice, Form()] = "auto",
) -> PrepJobStatus:
    vm = _get_vault_manager(store)
    resolved_exam_slugs = resolve_exam_slugs(exam_slug, exam_slugs)
    if resolved_exam_slugs:
        exam_store = ExamVaultStore(vm)
        for slug_item in resolved_exam_slugs:
            try:
                exam_store.read_exam(slug_item)
            except VaultPathEscapeError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            except VaultNotFoundError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc

    source_filename = Path(file.filename or "").name
    ext = Path(source_filename).suffix.lower()
    if not source_filename or ext not in SUPPORTED_EXTENSIONS:
        supported = ", ".join(sorted(SUPPORTED_EXTENSIONS))
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{ext or 'none'}'. Supported: {supported}",
        )

    temp_path: Path | None = None
    handed_off = False
    try:
        with tempfile.NamedTemporaryFile(
            prefix="tutor-prep-",
            suffix=ext,
            delete=False,
        ) as spool:
            temp_path = Path(spool.name)
            total_bytes = 0
            while True:
                chunk = await file.read(_UPLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                total_bytes += len(chunk)
                if total_bytes > MAX_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File exceeds maximum allowed size ({MAX_UPLOAD_BYTES} bytes).",
                    )
                spool.write(chunk)

        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="Uploaded file is empty.")

        status = manager.start_job(
            temp_path,
            source_filename,
            ocr_mode=ocr_mode,
            vision_mode=vision_mode,
            exam_slug=resolved_exam_slugs[0] if resolved_exam_slugs else None,
            exam_slugs=resolved_exam_slugs,
            exam_mode=exam_mode,
        )
        handed_off = True
        return status
    finally:
        await file.close()
        if not handed_off and temp_path is not None:
            temp_path.unlink(missing_ok=True)


@router.get("/prep/jobs/{job_id}")
def get_prep_job_status(job_id: str, manager: PrepJobManagerDep) -> PrepJobStatus:
    status = manager.get_job(job_id)
    if status is None:
        raise HTTPException(status_code=404, detail=f"Prep job not found: {job_id}")
    return status


@router.get("/lectures")
def list_lectures(store: SettingsStoreDep) -> list[LectureSummary]:
    vm = _get_vault_manager(store)
    return vm.list_lectures()


@router.get("/lectures/{slug}")
def get_lecture_detail(slug: str, store: SettingsStoreDep) -> LectureDetail:
    vm = _get_vault_manager(store)
    try:
        return vm.read_lecture_detail(slug)
    except VaultPathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except VaultNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/lectures/{slug}/assets/{filename}")
def get_lecture_asset(slug: str, filename: str, store: SettingsStoreDep) -> FileResponse:
    vm = _get_vault_manager(store)
    try:
        asset_path = vm.resolve_lecture_asset(slug, filename)
    except VaultPathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not asset_path.is_file():
        raise HTTPException(status_code=404, detail=f"Asset not found: {filename}")
    return FileResponse(asset_path)


@router.get("/lectures/{slug}/objectives/{objective_number}")
def get_lecture_objective(
    slug: str,
    objective_number: int,
    store: SettingsStoreDep,
) -> ObjectiveChunk:
    vm = _get_vault_manager(store)
    try:
        return vm.read_objective(slug, objective_number)
    except VaultPathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except VaultNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put("/lectures/{slug}/objectives/{objective_number}")
async def update_lecture_objective(
    slug: str,
    objective_number: int,
    payload: ObjectiveUpdateRequest,
    store: SettingsStoreDep,
) -> ObjectiveChunk:
    vm = _get_vault_manager(store)
    cleaned_title = payload.title.strip()
    if not cleaned_title:
        raise HTTPException(status_code=422, detail="Objective title cannot be empty.")

    async with get_lecture_lock(slug):
        try:
            existing = vm.read_objective(slug, objective_number)
        except VaultPathEscapeError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except VaultNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

        updated = sync_visual_sequence(
            ObjectiveChunk(
                number=existing.number,
                slug=existing.slug,
                title=cleaned_title,
                source_pages=payload.source_pages,
                why_it_matters=payload.why_it_matters,
                intuition=payload.intuition,
                prerequisites=payload.prerequisites,
                concepts_md=payload.concepts_md,
                worked_example=payload.worked_example,
                code_and_equations=payload.code_and_equations,
                diagram_refs=payload.diagram_refs,
                visual_sequence=payload.visual_sequence,
                teaching_steps=existing.teaching_steps,
                misconceptions=payload.misconceptions,
                exam_focus=existing.exam_focus,
                quiz_prompt=payload.quiz_prompt,
                quiz_rubric=payload.quiz_rubric,
            )
        )
        token_count = estimate_tokens(render_objective_text_for_budget(updated))
        if token_count > MAX_OBJECTIVE_TOKENS:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"Edited objective exceeds maximum token cap "
                    f"({token_count} > {MAX_OBJECTIVE_TOKENS})."
                ),
            )

        final_obj = updated.model_copy(update={"token_count": token_count})
        vm.write_objective(slug, final_obj)
    return final_obj


@router.post("/lectures/{slug}/align-exam", status_code=202)
async def align_lecture_with_exam(
    slug: str,
    payload: AlignExamRequest,
    store: SettingsStoreDep,
    manager: PrepJobManagerDep,
) -> PrepJobStatus:
    vm = _get_vault_manager(store)
    try:
        lecture_index = vm.read_lecture_index(slug)
    except VaultPathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except VaultNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    resolved_exam_slugs = resolve_exam_slugs(payload.exam_slug, payload.exam_slugs)
    if resolved_exam_slugs and payload.mode != "ignore":
        exam_store = ExamVaultStore(vm)
        for slug_item in resolved_exam_slugs:
            try:
                exam_store.read_exam(slug_item)
            except VaultPathEscapeError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            except VaultNotFoundError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc

    return manager.start_align_job(
        slug,
        exam_slug=resolved_exam_slugs[0] if resolved_exam_slugs else None,
        exam_slugs=resolved_exam_slugs,
        mode=payload.mode,
        source_filename=lecture_index.source_filename,
    )


@router.get("/lectures/{slug}/exam-alignment")
def get_lecture_exam_alignment(slug: str, store: SettingsStoreDep) -> LectureExamAlignment:
    vm = _get_vault_manager(store)
    try:
        vm.read_lecture_index(slug)
    except VaultPathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except VaultNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return ExamVaultStore(vm).read_lecture_exam_alignment(slug) or LectureExamAlignment()
