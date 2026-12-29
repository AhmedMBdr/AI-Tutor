from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import datetime, timezone
import hashlib
import json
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
from app.prep.quality import check_figure_grounding, check_objective_quality
from app.prep.runner import extract_document
from app.prep.token_budget import (
    MAX_OBJECTIVE_TOKENS,
    enforce_objective_token_cap,
    estimate_tokens,
)
from app.providers.base import (
    ChatMessage,
    LLMProvider,
    LLMRequest,
    VisionProvider,
    VisionRequest,
)
from app.providers.errors import ProviderUnavailableError, VisionUnavailableError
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
    ObjectiveChunk,
    ObjectiveSummary,
)

_THINK_RE = re.compile(r"<think>.*?</think>", re.IGNORECASE | re.DOTALL)
_CODE_FENCE_RE = re.compile(r"\A```(?:json)?\s*\n?(.*?)\n?```\Z", re.IGNORECASE | re.DOTALL)
_DIAGRAM_MARKER_RE = re.compile(r"<!--\s*DIAGRAM:([^\s>]+)\s*-->")
_HEADING_SPLIT_RE = re.compile(r"(?m)(?=^#{1,6}\s+)")

ExtractorFn = Callable[..., Awaitable[ExtractionResult]]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def strip_think_blocks(text: str) -> str:
    cleaned = _THINK_RE.sub("", text).strip()
    fence = _CODE_FENCE_RE.match(cleaned)
    if fence:
        cleaned = fence.group(1).strip()
    return cleaned


def _extract_json_object(text: str) -> dict[str, Any]:
    cleaned = strip_think_blocks(text)
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except ValueError:
        pass

    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        parsed = json.loads(cleaned[start : end + 1])
        if isinstance(parsed, dict):
            return parsed
    raise ValueError("Response did not contain a valid JSON object")


def _as_str_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


def _as_int_list(value: Any) -> list[int]:
    if not isinstance(value, list):
        return []
    out: list[int] = []
    for item in value:
        try:
            num = int(item)
        except (TypeError, ValueError):
            continue
        if num not in out:
            out.append(num)
    return out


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


def _split_oversized_block(text: str, max_tokens: int) -> list[str]:
    if estimate_tokens(text) <= max_tokens:
        return [text]

    words = text.split()
    chunks: list[str] = []
    current: list[str] = []
    for word in words:
        trial = " ".join([*current, word])
        if current and estimate_tokens(trial) > max_tokens:
            chunks.append(" ".join(current))
            current = [word]
        else:
            current.append(word)
    if current:
        chunks.append(" ".join(current))
    return chunks


def _chunk_markdown(markdown: str, max_chunk_tokens: int) -> list[str]:
    stripped = markdown.strip()
    if not stripped:
        return [""]
    if estimate_tokens(stripped) <= max_chunk_tokens:
        return [stripped]

    # Split along headings first, then paragraph breaks, then words if needed.
    units: list[str] = []
    for section in _HEADING_SPLIT_RE.split(stripped):
        section = section.strip()
        if not section:
            continue
        if estimate_tokens(section) <= max_chunk_tokens:
            units.append(section)
            continue
        for para in re.split(r"\n{2,}", section):
            para = para.strip()
            if not para:
                continue
            units.extend(_split_oversized_block(para, max_chunk_tokens))

    chunks: list[str] = []
    current = ""
    for unit in units:
        if not current:
            current = unit
            continue
        candidate = f"{current}\n\n{unit}"
        if estimate_tokens(candidate) <= max_chunk_tokens:
            current = candidate
        else:
            chunks.append(current)
            current = unit
    if current:
        chunks.append(current)
    return chunks or [stripped]


def _parse_raw_objectives(text: str) -> list[dict[str, Any]]:
    data = _extract_json_object(text)
    raw_list = data.get("objectives")
    if not isinstance(raw_list, list) or not raw_list:
        raise ValueError("JSON must include a non-empty 'objectives' list")
    cleaned: list[dict[str, Any]] = []
    for item in raw_list:
        if isinstance(item, dict):
            cleaned.append(item)
    if not cleaned:
        raise ValueError("'objectives' list did not contain valid objects")
    return cleaned


def _merge_two_objectives(a: dict[str, Any], b: dict[str, Any]) -> dict[str, Any]:
    pages = sorted({*_as_int_list(a.get("source_pages")), *_as_int_list(b.get("source_pages"))})
    title_a = str(a.get("title") or "").strip()
    title_b = str(b.get("title") or "").strip()
    merged_title = title_a if not title_b or title_b in title_a else f"{title_a} & {title_b}"
    concepts_parts = [
        str(a.get("concepts_md") or "").strip(),
        str(b.get("concepts_md") or "").strip(),
    ]
    return {
        "title": merged_title[:120],
        "source_pages": pages,
        "concepts_md": "\n\n".join(p for p in concepts_parts if p),
        "code_and_equations": list(
            dict.fromkeys(
                _as_str_list(a.get("code_and_equations"))
                + _as_str_list(b.get("code_and_equations"))
            )
        ),
        "diagram_refs": list(
            dict.fromkeys(
                _as_str_list(a.get("diagram_refs")) + _as_str_list(b.get("diagram_refs"))
            )
        ),
        "visual_sequence": _as_str_list(a.get("visual_sequence"))
        + _as_str_list(b.get("visual_sequence")),
        "quiz_prompt": str(a.get("quiz_prompt") or b.get("quiz_prompt") or "").strip(),
        "quiz_rubric": list(
            dict.fromkeys(
                _as_str_list(a.get("quiz_rubric")) + _as_str_list(b.get("quiz_rubric"))
            )
        ),
    }


async def build_objectives(
    grounded_markdown: str,
    *,
    lecture_title: str,
    llm_provider: LLMProvider,
    max_chunk_tokens: int = 2600,
    max_objective_tokens: int = MAX_OBJECTIVE_TOKENS,
) -> list[ObjectiveChunk]:
    chunks = _chunk_markdown(grounded_markdown, max_chunk_tokens)
    total_chunks = len(chunks)
    system_prompt = (
        "You are an expert CS curriculum designer building concise whiteboard-first lesson objectives. "
        "Return strictly valid JSON with a top-level key 'objectives' containing a list of objects. "
        "Each objective must have keys: title (str), source_pages (list[int]), concepts_md (concise Markdown), "
        "code_and_equations (list[str]), diagram_refs (list[str] of fig-XXX IDs), "
        "visual_sequence (list[str] of whiteboard steps), quiz_prompt (str), quiz_rubric (list[str]). "
        f"Keep each objective concise so it stays well under {max_objective_tokens} tokens."
    )

    raw_objectives: list[dict[str, Any]] = []
    target_per_chunk = "3 to 6" if total_chunks == 1 else "1 to 3"

    for idx, chunk in enumerate(chunks, start=1):
        user_prompt = (
            f"Lecture: {lecture_title}\n"
            f"Part {idx} of {total_chunks}.\n"
            f"Extract {target_per_chunk} cohesive learning objectives from the material below.\n\n"
            f"{chunk}"
        )
        base_messages = [
            ChatMessage(role="system", content=system_prompt),
            ChatMessage(role="user", content=user_prompt),
        ]

        parsed: list[dict[str, Any]] | None = None
        last_err: Exception | None = None
        for attempt in range(2):
            messages = list(base_messages)
            if attempt == 1:
                messages.append(
                    ChatMessage(
                        role="user",
                        content=(
                            "Your previous reply was not valid JSON matching the schema. "
                            'Return ONLY a single valid JSON object: {"objectives": [...]}.'
                        ),
                    )
                )
            resp = await llm_provider.complete(
                LLMRequest(
                    messages=messages,
                    max_tokens=4096,
                    temperature=0.2,
                    enable_thinking=False,
                    response_format={"type": "json_object"},
                )
            )
            try:
                parsed = _parse_raw_objectives(resp.text)
                break
            except ValueError as exc:
                last_err = exc

        if parsed is None:
            raise ProviderUnavailableError(
                f"LLM failed to produce valid objectives JSON for '{lecture_title}': {last_err}"
            )
        raw_objectives.extend(parsed)

    # Cap at 8 objectives by merging the smallest adjacent pair while preserving lecture order.
    while len(raw_objectives) > 8:
        best_idx = min(
            range(len(raw_objectives) - 1),
            key=lambda i: len(str(raw_objectives[i].get("concepts_md") or ""))
            + len(str(raw_objectives[i + 1].get("concepts_md") or "")),
        )
        merged = _merge_two_objectives(raw_objectives[best_idx], raw_objectives[best_idx + 1])
        raw_objectives[best_idx : best_idx + 2] = [merged]

    used_slugs: set[str] = set()
    final_objectives: list[ObjectiveChunk] = []
    for number, raw in enumerate(raw_objectives, start=1):
        title = str(raw.get("title") or f"Objective {number}").strip()
        base_slug = slugify(title)
        unique_slug = base_slug
        suffix = 2
        while unique_slug in used_slugs:
            unique_slug = f"{base_slug}-{suffix}"
            suffix += 1
        used_slugs.add(unique_slug)

        obj = ObjectiveChunk(
            number=number,
            slug=unique_slug,
            title=title,
            source_pages=_as_int_list(raw.get("source_pages")),
            concepts_md=str(raw.get("concepts_md") or title).strip(),
            code_and_equations=_as_str_list(raw.get("code_and_equations")),
            diagram_refs=_as_str_list(raw.get("diagram_refs")),
            visual_sequence=_as_str_list(raw.get("visual_sequence")),
            quiz_prompt=str(raw.get("quiz_prompt") or f"Explain {title} on the whiteboard.").strip(),
            quiz_rubric=_as_str_list(raw.get("quiz_rubric")),
        )
        final_objectives.append(enforce_objective_token_cap(obj, max_objective_tokens))

    return final_objectives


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
