from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import datetime, timezone
import hashlib
import logging
from pathlib import Path
import shutil
import time
import uuid

from app.config import SettingsStore
from app.models.settings import AppSettings
from app.prep.diagram_grounder import ground_diagrams, inject_diagram_descriptions
from app.prep.exam_align_jobs import (
    align_for_upload,
    build_objective_summaries,
    finalize_upload_alignment,
    run_lecture_exam_align_job,
)
from app.prep.models import (
    ExamAlignMode,
    ExamModeChoice,
    ExtractionResult,
    OcrModeChoice,
    PrepJobStatus,
    VisionModeChoice,
)
from app.prep.objective_builder import build_objectives
from app.prep.quality import check_figure_grounding, check_objective_quality
from app.prep.runner import extract_document
from app.providers.base import VisionProvider
from app.providers.errors import VisionUnavailableError
from app.providers.registry import ProviderRegistry
from app.providers.vision import (
    GeminiFreeVisionProvider,
    LocalLlamaVisionProvider,
    OpenAICompatibleVisionProvider,
)
from app.session.telemetry import StageTimer, log_prep_timings
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultManager
from app.vault.models import (
    DiagramDescription,
    LectureIndex,
)

logger = logging.getLogger(__name__)

ExtractorFn = Callable[..., Awaitable[ExtractionResult]]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _hash_file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for block in iter(lambda: fh.read(65536), b""):
            digest.update(block)
    return digest.hexdigest()


def _sanitize_error(exc: Exception, settings: AppSettings) -> str:
    msg = str(exc) or exc.__class__.__name__
    for secret in (
        settings.providers.llm_api_key,
        settings.providers.vision_api_key,
        settings.providers.stt_api_key,
    ):
        if secret:
            msg = msg.replace(secret, "***")
    return msg


class PrepJobManager:
    def __init__(
        self,
        settings_store: SettingsStore,
        provider_registry: ProviderRegistry,
        *,
        extractor: ExtractorFn = extract_document,
        max_jobs: int = 100,
    ) -> None:
        self._settings_store = settings_store
        self._registry = provider_registry
        self._extractor = extractor
        self._max_jobs = max_jobs
        self._jobs: dict[str, PrepJobStatus] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}

    def _evict_if_needed(self) -> None:
        while len(self._jobs) >= self._max_jobs:
            completed = [
                jid for jid, st in self._jobs.items() if st.stage in ("ready", "failed")
            ]
            victim = completed[0] if completed else next(iter(self._jobs))
            self._jobs.pop(victim, None)
            self._tasks.pop(victim, None)

    def _resolve_vision_provider(
        self, settings: AppSettings, vision_mode: VisionModeChoice
    ) -> tuple[VisionProvider | None, bool, str | None]:
        if vision_mode == "skip":
            return None, False, None
        active = self._registry.get_vision()
        if vision_mode == "auto" or active.provider_id == vision_mode:
            return active, False, None
        p = settings.providers
        if vision_mode == "local_llama_vision":
            return (
                LocalLlamaVisionProvider(
                    base_url=settings.llama_server_url,
                    default_model=p.vision_model or "local",
                    mmproj_enabled=settings.enable_local_vision,
                ),
                True,
                None,
            )
        if vision_mode == "openai_compatible_vision":
            try:
                return (
                    OpenAICompatibleVisionProvider(
                        base_url=p.vision_base_url,
                        model=p.vision_model,
                        api_key=p.vision_api_key,
                        default_reasoning_mode="off",
                    ),
                    True,
                    None,
                )
            except VisionUnavailableError as exc:
                return None, False, str(exc)
        return (
            GeminiFreeVisionProvider(
                api_key=p.vision_api_key, model=p.vision_model or "gemini-2.5-flash"
            ),
            True,
            None,
        )

    def _update_job(self, job_id: str, **updates: object) -> None:
        if job_id in self._jobs:
            self._jobs[job_id] = self._jobs[job_id].model_copy(update=updates)

    def start_job(
        self,
        temp_file: Path,
        source_filename: str,
        *,
        ocr_mode: OcrModeChoice = "standard",
        vision_mode: VisionModeChoice = "auto",
        exam_slug: str | None = None,
        exam_mode: ExamModeChoice = "auto",
    ) -> PrepJobStatus:
        self._evict_if_needed()
        job_id = uuid.uuid4().hex[:12]
        status = PrepJobStatus(
            job_id=job_id, stage="extracting", progress=0.15, source_filename=source_filename
        )
        self._jobs[job_id] = status
        self._tasks[job_id] = asyncio.create_task(
            self._run_job(job_id, temp_file, source_filename, ocr_mode, vision_mode, exam_slug, exam_mode)
        )
        return status.model_copy()

    def start_align_job(
        self,
        lecture_slug: str,
        *,
        exam_slug: str | None = None,
        mode: ExamAlignMode = "auto",
        source_filename: str | None = None,
    ) -> PrepJobStatus:
        self._evict_if_needed()
        job_id = uuid.uuid4().hex[:12]
        status = PrepJobStatus(
            job_id=job_id,
            stage="aligning_exam",
            progress=0.2,
            source_filename=source_filename or lecture_slug,
            lecture_slug=lecture_slug,
        )
        self._jobs[job_id] = status
        self._tasks[job_id] = asyncio.create_task(
            self._run_align_job(job_id, lecture_slug, exam_slug, mode)
        )
        return status.model_copy()

    async def _run_align_job(
        self, job_id: str, lecture_slug: str, exam_slug: str | None, mode: ExamAlignMode
    ) -> None:
        settings = self._settings_store.current
        try:
            _, warnings = await run_lecture_exam_align_job(
                settings=settings,
                llm_provider=self._registry.get_llm(),
                lecture_slug=lecture_slug,
                exam_slug=exam_slug,
                mode=mode,
            )
            self._update_job(job_id, stage="ready", progress=1.0, lecture_slug=lecture_slug, warnings=warnings)
        except asyncio.CancelledError:
            self._update_job(job_id, stage="failed", error="Exam alignment job cancelled.")
            raise
        except Exception as exc:
            self._update_job(job_id, stage="failed", error=_sanitize_error(exc, settings))

    def get_job(self, job_id: str) -> PrepJobStatus | None:
        status = self._jobs.get(job_id)
        return status.model_copy() if status is not None else None

    async def wait_for_job(self, job_id: str) -> PrepJobStatus:
        if job_id not in self._jobs:
            raise KeyError(f"Unknown prep job: {job_id}")
        task = self._tasks.get(job_id)
        if task is not None:
            await task
        return self._jobs[job_id].model_copy()

    async def aclose(self) -> None:
        active = [task for task in self._tasks.values() if not task.done()]
        for task in active:
            task.cancel()
        if active:
            await asyncio.gather(*active, return_exceptions=True)
        self._tasks.clear()

    async def _run_job(
        self,
        job_id: str,
        temp_file: Path,
        source_filename: str,
        ocr_mode: OcrModeChoice,
        vision_mode: VisionModeChoice,
        exam_slug: str | None = None,
        exam_mode: ExamModeChoice = "auto",
    ) -> None:
        settings = self._settings_store.current
        temp_vision: VisionProvider | None = None
        owns_vision = False
        created_lecture_dir: Path | None = None
        lecture_persisted = False
        timer = StageTimer()

        try:
            source_hash = await asyncio.to_thread(_hash_file_sha256, temp_file)
            vm = VaultManager(settings.obsidian_vault_path)
            vm.ensure_structure()

            lecture_title = Path(source_filename).stem.strip() or "Untitled Lecture"
            slug = vm.allocate_lecture_slug(lecture_title)
            created_lecture_dir = vm.lecture_dir(slug)
            assets_dir = vm.lecture_assets_dir(slug)

            timer.start("extract_ms")
            extraction = await self._extractor(
                temp_file,
                assets_dir,
                ocr_mode=ocr_mode,
                cache_dir=Path(settings.docling_cache_dir),
            )
            timer.stop("extract_ms")

            self._update_job(
                job_id,
                stage="describing_diagrams",
                progress=0.45,
                ocr_engine_used=extraction.ocr_engine_used,
                peak_rss_mb=extraction.peak_rss_mb,
            )

            timer.start("figure_filter_ms")
            vision_provider, owns_vision, unavailable_reason = self._resolve_vision_provider(
                settings, vision_mode
            )
            if owns_vision:
                temp_vision = vision_provider
            timer.stop("figure_filter_ms")

            timer.start("vision_ground_ms")
            try:
                if unavailable_reason is not None and extraction.diagrams:
                    diagrams = [
                        DiagramDescription(
                            diagram_id=d.diagram_id, filename=d.filename, page_number=d.page_number,
                            caption=d.caption, status="vision_skipped", skip_reason=unavailable_reason,
                        )
                        for d in extraction.diagrams
                    ]
                    warnings = [f"Diagram vision skipped: {unavailable_reason}"]
                else:
                    diagrams, warnings = await ground_diagrams(
                        extraction.diagrams, assets_dir, vision_provider, skip_vision=(vision_mode == "skip")
                    )
            finally:
                timer.stop("vision_ground_ms")
                if owns_vision and temp_vision is not None:
                    await temp_vision.aclose()
                    temp_vision = None

            grounded_md = inject_diagram_descriptions(extraction.markdown, diagrams)
            exam_store = ExamVaultStore(vm)
            llm = self._registry.get_llm()
            prep_reasoning = "off" if llm.provider_id == "local_llama" else settings.providers.prep_reasoning_mode
            ctx_size = settings.llama_ctx_size if llm.provider_id == "local_llama" else settings.providers.llm_ctx_size
            exam_doc = exam_plan = None
            if exam_slug:
                self._update_job(job_id, stage="aligning_exam", progress=0.6, warnings=warnings)
                t_align = time.perf_counter()
                exam_doc, exam_plan = await align_for_upload(
                    exam_store=exam_store, exam_slug=exam_slug, exam_mode=exam_mode,
                    lecture_title=lecture_title, grounded_md=grounded_md, llm_provider=llm,
                    ctx_size=ctx_size, reasoning_mode=prep_reasoning,
                )
                timer.add("exam_align_ms", (time.perf_counter() - t_align) * 1000.0)
            else:
                timer.add("exam_align_ms", 0.0)

            self._update_job(job_id, stage="building_objectives", progress=0.75, warnings=warnings)
            timer.start("objective_build_ms")
            objectives = await build_objectives(
                grounded_md, lecture_title=lecture_title, llm_provider=llm,
                exam_plan=exam_plan, reasoning_mode=prep_reasoning,
            )
            timer.stop("objective_build_ms")

            warnings = list(warnings)
            alignment = None
            if exam_doc is not None and exam_plan is not None:
                t_align2 = time.perf_counter()
                alignment, objectives, align_warnings = await finalize_upload_alignment(
                    exam=exam_doc, plan=exam_plan, objectives=objectives,
                    llm_provider=llm, reasoning_mode=prep_reasoning,
                )
                timer.add("exam_align_ms", (time.perf_counter() - t_align2) * 1000.0)
                warnings.extend(align_warnings)

            timer.start("style_quiz_ms")
            timer.stop("style_quiz_ms")

            warnings.extend(check_figure_grounding(extraction.markdown, len(diagrams)))
            for obj in objectives:
                warnings.extend(check_objective_quality(obj))

            now = _utc_now_iso()
            index = LectureIndex(
                slug=slug, title=lecture_title, source_filename=source_filename, source_hash=source_hash,
                created_at=now, updated_at=now, ocr_mode=ocr_mode,
                ocr_engine_used=extraction.ocr_engine_used, diagram_count=len(diagrams),
                warnings=warnings, objectives=build_objective_summaries(objectives),
                exam_slug=alignment.exam_slug if alignment else None,
                exam_title=alignment.exam_title if alignment else "",
                exam_alignment_mode=alignment.alignment_mode if alignment else "none",
                matched_exam_question_count=len(alignment.matched_question_ids) if alignment else 0,
            )
            vm.write_lecture(index, objectives, diagrams)
            exam_store.write_grounded_markdown(slug, grounded_md)
            if alignment is not None:
                exam_store.write_lecture_exam_alignment(slug, alignment)
            lecture_persisted = True

            timings = timer.as_dict()
            log_prep_timings(logger, f"prep:{slug}", timings)
            self._update_job(job_id, stage="ready", progress=1.0, lecture_slug=slug, warnings=warnings, stage_timings_ms=timings)
        except asyncio.CancelledError:
            self._update_job(job_id, stage="failed", error="Prep job cancelled.")
            raise
        except Exception as exc:
            self._update_job(job_id, stage="failed", error=_sanitize_error(exc, settings))
        finally:
            temp_file.unlink(missing_ok=True)
            if owns_vision and temp_vision is not None:
                await temp_vision.aclose()
            if not lecture_persisted and created_lecture_dir is not None and created_lecture_dir.is_dir():
                if not (created_lecture_dir / "index.md").is_file():
                    shutil.rmtree(created_lecture_dir, ignore_errors=True)
