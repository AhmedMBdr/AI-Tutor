from __future__ import annotations

from pathlib import Path
import tempfile
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse

from app.api.system import SettingsStoreDep
from app.config import SettingsStore
from app.prep.exam_jobs import ExamJobManager, ExamJobStatus
from app.prep.models import OcrModeChoice
from app.prep.runner import MAX_UPLOAD_BYTES, SUPPORTED_EXTENSIONS
from app.vault.exam_models import ExamDocument, ExamIndex
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import (
    VaultManager,
    VaultNotConfiguredError,
    VaultNotFoundError,
    VaultPathEscapeError,
)

router = APIRouter(prefix="/api", tags=["exams"])

_UPLOAD_CHUNK_BYTES = 64 * 1024


def get_exam_job_manager(request: Request) -> ExamJobManager:
    return request.app.state.exam_job_manager


ExamJobManagerDep = Annotated[ExamJobManager, Depends(get_exam_job_manager)]


def _get_exam_store(store: SettingsStore) -> ExamVaultStore:
    try:
        return ExamVaultStore(VaultManager(store.current.obsidian_vault_path))
    except VaultNotConfiguredError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/exams/upload", status_code=202)
async def upload_exam(
    file: Annotated[UploadFile, File()],
    store: SettingsStoreDep,
    manager: ExamJobManagerDep,
    ocr_mode: Annotated[OcrModeChoice, Form()] = "standard",
) -> ExamJobStatus:
    _get_exam_store(store)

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
            prefix="tutor-exam-",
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

        status = manager.start_job(temp_path, source_filename, ocr_mode=ocr_mode)
        handed_off = True
        return status
    finally:
        await file.close()
        if not handed_off and temp_path is not None:
            temp_path.unlink(missing_ok=True)


@router.get("/exams/jobs/{job_id}")
def get_exam_job_status(job_id: str, manager: ExamJobManagerDep) -> ExamJobStatus:
    status = manager.get_job(job_id)
    if status is None:
        raise HTTPException(status_code=404, detail=f"Exam job not found: {job_id}")
    return status


@router.get("/exams")
def list_exams(store: SettingsStoreDep) -> list[ExamIndex]:
    return _get_exam_store(store).list_exams()


@router.get("/exams/{slug}/assets/{filename:path}")
def get_exam_asset(slug: str, filename: str, store: SettingsStoreDep) -> FileResponse:
    exam_store = _get_exam_store(store)
    try:
        asset_path = exam_store.resolve_exam_asset(slug, filename)
    except VaultPathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not asset_path.is_file():
        raise HTTPException(status_code=404, detail=f"Exam asset not found: {filename}")
    return FileResponse(asset_path)


@router.get("/exams/{slug}")
def get_exam_detail(slug: str, store: SettingsStoreDep) -> ExamDocument:
    exam_store = _get_exam_store(store)
    try:
        return exam_store.read_exam(slug)
    except VaultPathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except VaultNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/exams/{slug}")
def delete_exam(slug: str, store: SettingsStoreDep) -> dict[str, str]:
    exam_store = _get_exam_store(store)
    try:
        exam_store.delete_exam(slug)
    except VaultPathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except VaultNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"deleted": slug}
