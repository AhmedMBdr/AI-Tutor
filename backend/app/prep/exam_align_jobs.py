from __future__ import annotations

from datetime import datetime, timezone
import logging

from app.models.settings import AppSettings
from app.prep.background_vision import get_lecture_lock
from app.prep.exam_aligner import (
    ExamAlignmentPlan,
    align_exam_to_lecture,
    build_lecture_exam_alignment,
    patch_objectives_exam_focus,
)
from app.prep.exam_scope import (
    detect_lecture_chapter,
    merge_exams_for_alignment,
    resolve_exam_slugs,
)
from app.prep.models import ExamAlignMode, ExamModeChoice
from app.prep.text_utils import _chunk_markdown
from app.prep.token_budget import estimate_tokens, render_objective_text_for_budget
from app.providers.base import LLMProvider, ReasoningMode
from app.session.telemetry import StageTimer, log_prep_timings
from app.vault.exam_models import ExamDocument, LectureExamAlignment
from app.vault.exam_store import ExamVaultStore
from app.vault.manager import VaultManager, slugify
from app.vault.models import (
    LectureDetail,
    LectureIndex,
    ObjectiveChunk,
    ObjectiveSummary,
)

logger = logging.getLogger(__name__)
_CHUNK_TOKEN_LIMIT = 2600


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def synthesize_grounded_fallback(detail: LectureDetail) -> str:
    """Builds alignment text from existing objectives when grounded.md is absent."""
    parts: list[str] = [f"# {detail.index.title}"]
    for obj in detail.objectives:
        section = [f"## {obj.number}. {obj.title}"]
        if obj.concepts_md.strip():
            section.append(obj.concepts_md.strip())
        if obj.worked_example.strip():
            section.append(f"### Worked Example\n{obj.worked_example.strip()}")
        if obj.code_and_equations:
            section.append("\n\n".join(obj.code_and_equations))
        parts.append("\n\n".join(section))
    return "\n\n".join(parts)


def build_objective_summaries(
    objectives: list[ObjectiveChunk],
    existing_summaries: list[ObjectiveSummary] | None = None,
) -> list[ObjectiveSummary]:
    existing_by_num = {s.number: s for s in (existing_summaries or [])}
    return [
        ObjectiveSummary(
            number=obj.number,
            slug=obj.slug,
            filename=(
                existing_by_num[obj.number].filename
                if obj.number in existing_by_num
                else f"obj-{obj.number:02d}-{slugify(obj.slug)}.md"
            ),
            title=obj.title,
            token_count=obj.token_count,
            source_pages=obj.source_pages,
        )
        for obj in objectives
    ]


async def align_for_upload(
    *,
    exam_store: ExamVaultStore,
    exam_slug: str | None = None,
    exam_slugs: list[str] | None = None,
    exam_mode: ExamModeChoice,
    lecture_title: str,
    grounded_md: str,
    llm_provider: LLMProvider,
    ctx_size: int | None = None,
    reasoning_mode: ReasoningMode | None = None,
) -> tuple[ExamDocument, ExamAlignmentPlan]:
    slugs = resolve_exam_slugs(exam_slug, exam_slugs)
    exams = [exam_store.read_exam(s) for s in slugs]
    lecture_chapter = detect_lecture_chapter(lecture_title, grounded_md)
    exam, scope_warnings = merge_exams_for_alignment(exams, lecture_chapter=lecture_chapter)
    chunks = _chunk_markdown(grounded_md, _CHUNK_TOKEN_LIMIT)
    plan = await align_exam_to_lecture(
        exam,
        lecture_title=lecture_title,
        chunks=chunks,
        llm_provider=llm_provider,
        mode=exam_mode,
        ctx_size=ctx_size,
        reasoning_mode=reasoning_mode,
    )
    plan = plan.model_copy(
        update={
            "exam_slugs": [e.index.slug for e in exams],
            "exam_titles": [e.index.title for e in exams],
            "warnings": list(dict.fromkeys([*scope_warnings, *plan.warnings])),
        }
    )
    return exam, plan


async def finalize_upload_alignment(
    *,
    exam: ExamDocument,
    plan: ExamAlignmentPlan,
    objectives: list[ObjectiveChunk],
    llm_provider: LLMProvider,
    reasoning_mode: ReasoningMode | None = None,
) -> tuple[LectureExamAlignment, list[ObjectiveChunk], list[str]]:
    alignment = await build_lecture_exam_alignment(
        exam, plan, objectives, llm_provider=llm_provider, reasoning_mode=reasoning_mode
    )
    patched = patch_objectives_exam_focus(objectives, plan, alignment)
    return alignment, patched, list(plan.warnings)


async def run_lecture_exam_align_job(
    *,
    settings: AppSettings,
    llm_provider: LLMProvider,
    lecture_slug: str,
    exam_slug: str | None = None,
    exam_slugs: list[str] | None = None,
    mode: ExamAlignMode,
) -> tuple[LectureIndex, list[str]]:
    vm = VaultManager(settings.obsidian_vault_path)
    exam_store = ExamVaultStore(vm)
    detail = vm.read_lecture_detail(lecture_slug)
    slugs = resolve_exam_slugs(exam_slug, exam_slugs)

    if not slugs or mode == "ignore":
        async with get_lecture_lock(lecture_slug):
            latest = vm.read_lecture_detail(lecture_slug)
            exam_store.delete_lecture_exam_alignment(lecture_slug)
            cleared: list[ObjectiveChunk] = []
            for obj in latest.objectives:
                if obj.exam_focus:
                    stripped = obj.model_copy(update={"exam_focus": []})
                    tokens = estimate_tokens(render_objective_text_for_budget(stripped))
                    cleared.append(stripped.model_copy(update={"token_count": tokens}))
                else:
                    cleared.append(obj.model_copy())
            updated_index = latest.index.model_copy(
                update={
                    "exam_slug": None,
                    "exam_title": "",
                    "exam_slugs": [],
                    "exam_titles": [],
                    "exam_alignment_mode": "none",
                    "matched_exam_question_count": 0,
                    "updated_at": _utc_now_iso(),
                    "objectives": build_objective_summaries(cleared, latest.index.objectives),
                }
            )
            vm.write_lecture(updated_index, cleared, diagrams=None)
        return updated_index, []

    exams = [exam_store.read_exam(s) for s in slugs]
    grounded_md = exam_store.read_grounded_markdown(lecture_slug)
    if not grounded_md or not grounded_md.strip():
        grounded_md = synthesize_grounded_fallback(detail)

    timer = StageTimer()
    timer.start("align_ms")
    lecture_chapter = detect_lecture_chapter(detail.index.title, grounded_md)
    exam, scope_warnings = merge_exams_for_alignment(exams, lecture_chapter=lecture_chapter)
    chunks = _chunk_markdown(grounded_md, _CHUNK_TOKEN_LIMIT)
    is_local = llm_provider.provider_id == "local_llama"
    ctx_size = settings.llama_ctx_size if is_local else settings.providers.llm_ctx_size
    prep_reasoning: ReasoningMode = "off" if is_local else settings.providers.prep_reasoning_mode
    plan = await align_exam_to_lecture(
        exam,
        lecture_title=detail.index.title,
        chunks=chunks,
        llm_provider=llm_provider,
        mode=mode,
        existing_objectives=detail.objectives,
        ctx_size=ctx_size,
        reasoning_mode=prep_reasoning,
    )
    plan = plan.model_copy(
        update={
            "exam_slugs": [e.index.slug for e in exams],
            "exam_titles": [e.index.title for e in exams],
            "warnings": list(dict.fromkeys([*scope_warnings, *plan.warnings])),
        }
    )
    alignment = await build_lecture_exam_alignment(
        exam, plan, detail.objectives, llm_provider=llm_provider, reasoning_mode=prep_reasoning
    )
    timer.stop("align_ms")
    log_prep_timings(logger, f"exam-align:{lecture_slug}", timer.as_dict())

    async with get_lecture_lock(lecture_slug):
        latest = vm.read_lecture_detail(lecture_slug)
        patched = patch_objectives_exam_focus(latest.objectives, plan, alignment)
        updated_index = latest.index.model_copy(
            update={
                "exam_slug": alignment.exam_slug,
                "exam_title": alignment.exam_title,
                "exam_slugs": alignment.exam_slugs,
                "exam_titles": alignment.exam_titles,
                "exam_alignment_mode": alignment.alignment_mode,
                "matched_exam_question_count": len(alignment.matched_question_ids),
                "updated_at": _utc_now_iso(),
                "objectives": build_objective_summaries(patched, latest.index.objectives),
            }
        )
        exam_store.write_lecture_exam_alignment(lecture_slug, alignment)
        vm.write_lecture(updated_index, patched, diagrams=None)
    return updated_index, list(plan.warnings)
