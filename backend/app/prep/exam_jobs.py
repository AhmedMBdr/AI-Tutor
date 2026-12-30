from __future__ import annotations

import asyncio
import logging
from pathlib import Path
import shutil
from typing import Literal
import uuid

from pydantic import BaseModel, Field

from app.config import SettingsStore
from app.prep.exam_parser import parse_exam_questions, profile_exam_style
from app.prep.exam_scope import attach_exam_figures, extract_exam_scope_metadata
from app.prep.jobs import (
    ExtractorFn,
    _hash_file_sha256,
    _sanitize_error,
    _utc_now_iso,
)
from app.prep.models import OcrModeChoice
from app.prep.runner import extract_document
from app.providers.registry import ProviderRegistry
from app.session.telemetry import StageTimer, log_prep_timings
from app.vault.exam_models import ExamDocument, ExamIndex
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultManager

logger = logging.getLogger(__name__)

ExamJobStage = Literal[
    "extracting",
    "parsing_questions",
    "profiling_style",
    "ready",
    "failed",
]


class ExamJobStatus(BaseModel):
    job_id: str
    stage: ExamJobStage
    progress: float
    source_filename: str
    exam_slug: str | None = None
    question_count: int = 0
    warnings: list[str] = Field(default_factory=list)
    error: str | None = None


class ExamJobManager:
    """Runs asynchronous exam extraction, parsing, style profiling, and vault persistence."""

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
        self._jobs: dict[str, ExamJobStatus] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}

    def _update_job(self, job_id: str, **updates: object) -> None:
        if job_id in self._jobs:
            self._jobs[job_id] = self._jobs[job_id].model_copy(update=updates)

    def _evict_if_needed(self) -> None:
        while len(self._jobs) >= self._max_jobs:
            completed = [
                jid for jid, st in self._jobs.items() if st.stage in ("ready", "failed")
            ]
            victim = completed[0] if completed else next(iter(self._jobs))
            self._jobs.pop(victim, None)
            self._tasks.pop(victim, None)

    def start_job(
        self,
        temp_file: Path,
        source_filename: str,
        *,
        ocr_mode: OcrModeChoice = "standard",
    ) -> ExamJobStatus:
        self._evict_if_needed()
        job_id = uuid.uuid4().hex[:12]
        status = ExamJobStatus(
            job_id=job_id,
            stage="extracting",
            progress=0.15,
            source_filename=source_filename,
        )
        self._jobs[job_id] = status
        task = asyncio.create_task(
            self._run_job(job_id, temp_file, source_filename, ocr_mode)
        )
        self._tasks[job_id] = task
        return status.model_copy()

    def get_job(self, job_id: str) -> ExamJobStatus | None:
        status = self._jobs.get(job_id)
        return status.model_copy() if status is not None else None

    async def wait_for_job(self, job_id: str) -> ExamJobStatus:
        if job_id not in self._jobs:
            raise KeyError(f"Unknown exam job: {job_id}")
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
    ) -> None:
        settings = self._settings_store.current
        created_exam_dir: Path | None = None
        exam_persisted = False
        timer = StageTimer()

        try:
            source_hash = await asyncio.to_thread(_hash_file_sha256, temp_file)
            vm = VaultManager(settings.obsidian_vault_path)
            vm.ensure_structure()
            exam_store = ExamVaultStore(vm)

            exam_title = Path(source_filename).stem.strip() or "Untitled Exam"
            slug = exam_store.allocate_exam_slug(exam_title)
            created_exam_dir = exam_store.exam_dir(slug)
            assets_dir = exam_store.exam_assets_dir(slug)

            timer.start("extract_ms")
            extraction = await self._extractor(
                temp_file,
                assets_dir,
                ocr_mode=ocr_mode,
                cache_dir=Path(settings.docling_cache_dir),
            )
            timer.stop("extract_ms")

            llm = self._registry.get_llm()
            prep_reasoning = (
                "off"
                if llm.provider_id == "local_llama"
                else settings.providers.prep_reasoning_mode
            )
            self._update_job(job_id, stage="parsing_questions", progress=0.5)
            timer.start("parse_profile_ms")
            questions, warnings = await parse_exam_questions(
                extraction.markdown,
                exam_title=exam_title,
                llm_provider=llm,
                reasoning_mode=prep_reasoning,
            )
            questions, diagrams = attach_exam_figures(
                extraction.markdown, questions, extraction.diagrams
            )
            self._update_job(
                job_id,
                stage="profiling_style",
                progress=0.75,
                question_count=len(questions),
                warnings=list(warnings),
            )
            style_profile = await profile_exam_style(
                questions,
                exam_title=exam_title,
                llm_provider=llm,
                reasoning_mode=prep_reasoning,
                warnings_out=warnings,
            )
            covered_chapters, excluded_chapters = extract_exam_scope_metadata(
                extraction.markdown, questions
            )
            style_profile = style_profile.model_copy(
                update={
                    "covered_chapters": covered_chapters,
                    "excluded_chapters": excluded_chapters,
                }
            )
            timer.stop("parse_profile_ms")
            log_prep_timings(logger, f"exam:{slug}", timer.as_dict())

            now = _utc_now_iso()
            index = ExamIndex(
                slug=slug,
                title=exam_title,
                source_filename=source_filename,
                source_hash=source_hash,
                question_count=len(questions),
                diagram_count=len(diagrams),
                has_answer_key=style_profile.has_answer_key,
                dominant_format=style_profile.dominant_format,
                created_at=now,
                updated_at=now,
                warnings=warnings,
            )
            doc = ExamDocument(
                index=index,
                style_profile=style_profile,
                questions=questions,
                diagrams=diagrams,
            )
            exam_store.write_exam(doc)
            exam_persisted = True

            self._jobs[job_id] = self._jobs[job_id].model_copy(
                update={
                    "stage": "ready",
                    "progress": 1.0,
                    "exam_slug": slug,
                    "question_count": len(questions),
                    "warnings": warnings,
                }
            )
        except asyncio.CancelledError:
            if job_id in self._jobs:
                self._jobs[job_id] = self._jobs[job_id].model_copy(
                    update={"stage": "failed", "error": "Exam job cancelled."}
                )
            raise
        except Exception as exc:
            if job_id in self._jobs:
                self._jobs[job_id] = self._jobs[job_id].model_copy(
                    update={
                        "stage": "failed",
                        "error": _sanitize_error(exc, settings),
                    }
                )
        finally:
            temp_file.unlink(missing_ok=True)
            if (
                not exam_persisted
                and created_exam_dir is not None
                and created_exam_dir.is_dir()
                and not (created_exam_dir / "exam.json").is_file()
            ):
                shutil.rmtree(created_exam_dir, ignore_errors=True)
