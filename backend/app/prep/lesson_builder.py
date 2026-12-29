from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import datetime, timezone
import hashlib
from pathlib import Path
import re
import shutil
from typing import Any
import uuid

from app.config import SettingsStore
from app.models.settings import AppSettings
from app.prep.models import (
    ExtractedDiagram,
    ExtractionResult,
    OcrModeChoice,
    PrepJobStatus,
    VisionModeChoice,
)
from app.prep.objective_builder import build_objectives
from app.prep.quality import check_figure_grounding, check_objective_quality
from app.prep.runner import extract_document
from app.prep.text_utils import (
    _chunk_markdown,
    _extract_json_object,
    strip_think_blocks,
)
from app.providers.base import VisionProvider, VisionRequest
from app.providers.errors import VisionUnavailableError
from app.providers.registry import ProviderRegistry
from app.providers.vision import (
    GeminiFreeVisionProvider,
    LocalLlamaVisionProvider,
    OpenAICompatibleVisionProvider,
)
from app.vault.manager import VaultManager, slugify
from app.vault.models import (
    DiagramDescription,
    LectureIndex,
    ObjectiveSummary,
)

_DIAGRAM_MARKER_RE = re.compile(r"<!--\s*DIAGRAM:([^\s>]+)\s*-->")

ExtractorFn = Callable[..., Awaitable[ExtractionResult]]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _as_str_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


async def ground_diagrams(
    diagrams: list[ExtractedDiagram],
    assets_dir: Path,
    vision_provider: VisionProvider | None,
    *,
    skip_vision: bool = False,
) -> tuple[list[DiagramDescription], list[str]]:
    if not diagrams:
        return [], []

    if skip_vision or vision_provider is None:
        reason = (
            "Vision skipped by request."
            if skip_vision
            else "No vision provider available."
        )
        warnings = [] if skip_vision else [f"Diagram vision skipped: {reason}"]
        return (
            [
                DiagramDescription(
                    diagram_id=diag.diagram_id,
                    filename=diag.filename,
                    page_number=diag.page_number,
                    caption=diag.caption,
                    status="vision_skipped",
                    skip_reason=reason,
                )
                for diag in diagrams
            ],
            warnings,
        )

    results: list[DiagramDescription] = []
    warnings: list[str] = []
    unavailable_reason: str | None = None

    for diag in diagrams:
        if unavailable_reason is not None:
            results.append(
                DiagramDescription(
                    diagram_id=diag.diagram_id,
                    filename=diag.filename,
                    page_number=diag.page_number,
                    caption=diag.caption,
                    status="vision_skipped",
                    skip_reason=unavailable_reason,
                )
            )
            continue

        img_path = assets_dir / diag.filename
        if not img_path.is_file():
            reason = f"Diagram image missing: {diag.filename}"
            warnings.append(reason)
            results.append(
                DiagramDescription(
                    diagram_id=diag.diagram_id,
                    filename=diag.filename,
                    page_number=diag.page_number,
                    caption=diag.caption,
                    status="vision_skipped",
                    skip_reason=reason,
                )
            )
            continue

        caption_hint = f" Caption: {diag.caption}." if diag.caption else ""
        page_hint = f" Page: {diag.page_number}." if diag.page_number is not None else ""
        prompt = (
            "Describe this CS lecture diagram accurately for a blind-to-images tutor."
            f"{page_hint}{caption_hint} "
            'Return JSON with keys: "summary" (1-2 concise sentences), '
            '"components" (list of key nodes/blocks), '
            '"relationships" (list of arrows/dataflow like "A -> B"), '
            'and "labels" (important text/math labels).'
        )

        try:
            resp = await vision_provider.describe_image(
                VisionRequest(
                    image_png=img_path.read_bytes(),
                    prompt=prompt,
                    max_tokens=350,
                    temperature=0.1,
                )
            )
        except VisionUnavailableError as exc:
            unavailable_reason = str(exc).strip() or "Vision provider unavailable"
            warnings.append(f"Diagram vision skipped: {unavailable_reason}")
            results.append(
                DiagramDescription(
                    diagram_id=diag.diagram_id,
                    filename=diag.filename,
                    page_number=diag.page_number,
                    caption=diag.caption,
                    status="vision_skipped",
                    skip_reason=unavailable_reason,
                )
            )
            continue

        cleaned = strip_think_blocks(resp.text)
        summary = ""
        components: list[str] = []
        relationships: list[str] = []
        labels: list[str] = []
        try:
            data = _extract_json_object(cleaned)
            summary = str(data.get("summary") or "").strip()
            components = _as_str_list(data.get("components"))
            relationships = _as_str_list(data.get("relationships"))
            labels = _as_str_list(data.get("labels"))
            if not summary and not (components or relationships or labels):
                summary = cleaned
        except ValueError:
            summary = cleaned

        results.append(
            DiagramDescription(
                diagram_id=diag.diagram_id,
                filename=diag.filename,
                page_number=diag.page_number,
                caption=diag.caption,
                status="grounded",
                summary=summary,
                components=components,
                relationships=relationships,
                labels=labels,
            )
        )

    return results, warnings


def inject_diagram_descriptions(
    markdown: str,
    diagrams: list[DiagramDescription],
) -> str:
    by_id = {diag.diagram_id: diag for diag in diagrams}

    def _replace(match: re.Match[str]) -> str:
        diag_id = match.group(1)
        diag = by_id.get(diag_id)
        if diag is None:
            return match.group(0)
        page_part = f" (p. {diag.page_number})" if diag.page_number is not None else ""
        if diag.status == "grounded":
            summary = diag.summary or diag.caption or "Diagram"
            parts = [f"> [Diagram {diag.diagram_id}{page_part}]: {summary}"]
            if diag.components:
                parts.append(f"Components: {', '.join(diag.components)}")
            if diag.relationships:
                parts.append(f"Relations: {', '.join(diag.relationships)}")
            return " | ".join(parts)

        caption_part = f" {diag.caption}" if diag.caption else ""
        reason_part = f" ({diag.skip_reason})" if diag.skip_reason else ""
        return f"> [Diagram {diag.diagram_id}{page_part}]:{caption_part} [vision skipped{reason_part}]"

    return _DIAGRAM_MARKER_RE.sub(_replace, markdown)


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
        self,
        settings: AppSettings,
        vision_mode: VisionModeChoice,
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
                    ),
                    True,
                    None,
                )
            except VisionUnavailableError as exc:
                return None, False, str(exc)

        return (
            GeminiFreeVisionProvider(
                api_key=p.vision_api_key,
                model=p.vision_model or "gemini-2.5-flash",
            ),
            True,
            None,
        )

    def start_job(
        self,
        temp_file: Path,
        source_filename: str,
        *,
        ocr_mode: OcrModeChoice = "standard",
        vision_mode: VisionModeChoice = "auto",
    ) -> PrepJobStatus:
        self._evict_if_needed()
        job_id = uuid.uuid4().hex[:12]
        status = PrepJobStatus(
            job_id=job_id,
            stage="extracting",
            progress=0.15,
            source_filename=source_filename,
        )
        self._jobs[job_id] = status
        task = asyncio.create_task(
            self._run_job(job_id, temp_file, source_filename, ocr_mode, vision_mode)
        )
        self._tasks[job_id] = task
        return status.model_copy()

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
    ) -> None:
        settings = self._settings_store.current
        temp_vision: VisionProvider | None = None
        owns_vision = False
        created_lecture_dir: Path | None = None
        lecture_persisted = False

        try:
            source_hash = await asyncio.to_thread(_hash_file_sha256, temp_file)
            vm = VaultManager(settings.obsidian_vault_path)
            vm.ensure_structure()

            lecture_title = Path(source_filename).stem.strip() or "Untitled Lecture"
            slug = vm.allocate_lecture_slug(lecture_title)
            created_lecture_dir = vm.lecture_dir(slug)
            assets_dir = vm.lecture_assets_dir(slug)

            extraction = await self._extractor(
                temp_file,
                assets_dir,
                ocr_mode=ocr_mode,
                cache_dir=Path(settings.docling_cache_dir),
            )

            self._jobs[job_id] = self._jobs[job_id].model_copy(
                update={
                    "stage": "describing_diagrams",
                    "progress": 0.45,
                    "ocr_engine_used": extraction.ocr_engine_used,
                    "peak_rss_mb": extraction.peak_rss_mb,
                }
            )

            vision_provider, owns_vision, unavailable_reason = self._resolve_vision_provider(
                settings, vision_mode
            )
            if owns_vision:
                temp_vision = vision_provider

            try:
                if unavailable_reason is not None and extraction.diagrams:
                    diagrams = [
                        DiagramDescription(
                            diagram_id=d.diagram_id,
                            filename=d.filename,
                            page_number=d.page_number,
                            caption=d.caption,
                            status="vision_skipped",
                            skip_reason=unavailable_reason,
                        )
                        for d in extraction.diagrams
                    ]
                    warnings = [f"Diagram vision skipped: {unavailable_reason}"]
                else:
                    diagrams, warnings = await ground_diagrams(
                        extraction.diagrams,
                        assets_dir,
                        vision_provider,
                        skip_vision=(vision_mode == "skip"),
                    )
            finally:
                if owns_vision and temp_vision is not None:
                    await temp_vision.aclose()
                    temp_vision = None

            grounded_md = inject_diagram_descriptions(extraction.markdown, diagrams)

            self._jobs[job_id] = self._jobs[job_id].model_copy(
                update={
                    "stage": "building_objectives",
                    "progress": 0.75,
                    "warnings": warnings,
                }
            )

            objectives = await build_objectives(
                grounded_md,
                lecture_title=lecture_title,
                llm_provider=self._registry.get_llm(),
            )

            warnings = list(warnings)
            warnings.extend(check_figure_grounding(extraction.markdown, len(diagrams)))
            for obj in objectives:
                warnings.extend(check_objective_quality(obj))

            now = _utc_now_iso()
            summaries = [
                ObjectiveSummary(
                    number=obj.number,
                    slug=obj.slug,
                    filename=f"obj-{obj.number:02d}-{slugify(obj.slug)}.md",
                    title=obj.title,
                    token_count=obj.token_count,
                    source_pages=obj.source_pages,
                )
                for obj in objectives
            ]
            index = LectureIndex(
                slug=slug,
                title=lecture_title,
                source_filename=source_filename,
                source_hash=source_hash,
                created_at=now,
                updated_at=now,
                ocr_mode=ocr_mode,
                ocr_engine_used=extraction.ocr_engine_used,
                diagram_count=len(diagrams),
                warnings=warnings,
                objectives=summaries,
            )
            vm.write_lecture(index, objectives, diagrams)
            lecture_persisted = True

            self._jobs[job_id] = self._jobs[job_id].model_copy(
                update={
                    "stage": "ready",
                    "progress": 1.0,
                    "lecture_slug": slug,
                    "warnings": warnings,
                }
            )
        except asyncio.CancelledError:
            if job_id in self._jobs:
                self._jobs[job_id] = self._jobs[job_id].model_copy(
                    update={"stage": "failed", "error": "Prep job cancelled."}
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
            if owns_vision and temp_vision is not None:
                await temp_vision.aclose()
            if not lecture_persisted and created_lecture_dir is not None and created_lecture_dir.is_dir():
                if not (created_lecture_dir / "index.md").is_file():
                    shutil.rmtree(created_lecture_dir, ignore_errors=True)
