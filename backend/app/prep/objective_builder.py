from __future__ import annotations

import asyncio
import re
from typing import TYPE_CHECKING

from pydantic import BaseModel, ConfigDict, Field

from app.prep.structured_llm import complete_structured
from app.prep.text_utils import _chunk_markdown, strip_think_blocks  # noqa: F401
from app.prep.token_budget import (
    MAX_OBJECTIVE_TOKENS,
    enforce_objective_token_cap,
    trim_to_tokens,
)
from app.prompts import render_prompt
from app.providers.base import ChatMessage, LLMProvider, ReasoningMode
from app.vault.manager import slugify
from app.vault.models import ObjectiveChunk, TeachingStep, sync_visual_sequence

if TYPE_CHECKING:
    from app.prep.exam_aligner import ExamAlignmentPlan

PREP_ENABLE_THINKING: bool = False
MAX_EXPAND_MATERIAL_TOKENS: int = 2600
OUTLINE_MAX_TOKENS: int = 800
OBJECTIVE_MAX_TOKENS: int = 1600
REMOTE_OBJECTIVE_CONCURRENCY: int = 3
LOCAL_OBJECTIVE_CONCURRENCY: int = 1

_HEADING_LINE_RE = re.compile(r"^#{1,6}\s+")
_BOLD_TERM_RE = re.compile(r"\*\*[^*]+\*\*")
_FIGURE_LINE_RE = re.compile(r"(?i)^\**fig(ure)?")
_FIRST_SENTENCE_RE = re.compile(r"^(.+?[.!?])(?:\s|$)")


class _StrictPrepModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RawTeachingStep(_StrictPrepModel):
    goal: str
    draw: str
    say: str


class OutlineItem(_StrictPrepModel):
    title: str = Field(min_length=1)
    goal: str = Field(min_length=1)
    parts: list[int]
    prerequisites: list[str] = Field(default_factory=list)


class LessonOutline(_StrictPrepModel):
    objectives: list[OutlineItem] = Field(min_length=1, max_length=8)


class RawObjective(_StrictPrepModel):
    title: str
    why_it_matters: str
    intuition: str
    prerequisites: list[str] = Field(default_factory=list)
    concepts_md: str
    worked_example: str
    code_and_equations: list[str] = Field(default_factory=list)
    teaching_steps: list[RawTeachingStep]
    misconceptions: list[str] = Field(default_factory=list)
    quiz_prompt: str
    quiz_rubric: list[str] = Field(default_factory=list)
    source_pages: list[int] = Field(default_factory=list)
    diagram_refs: list[str] = Field(default_factory=list)


def _strip_list(items: list[str]) -> list[str]:
    return [item.strip() for item in items if item.strip()]


def _is_salient_line(line: str) -> bool:
    return bool(_BOLD_TERM_RE.search(line) or _FIGURE_LINE_RE.match(line))


def chunk_digest(chunk: str, max_tokens: int = 250) -> str:
    kept: list[str] = []
    para_lines: list[str] = []

    def _append_dedup(line: str) -> None:
        if line and (not kept or kept[-1] != line):
            kept.append(line)

    def _flush_para() -> None:
        if not para_lines:
            return
        if _is_salient_line(para_lines[0]):
            _append_dedup(para_lines[0])
        else:
            joined = " ".join(para_lines)
            match = _FIRST_SENTENCE_RE.match(joined)
            _append_dedup(match.group(1).strip() if match else para_lines[0])
        for line in para_lines[1:]:
            if _is_salient_line(line):
                _append_dedup(line)
        para_lines.clear()

    for raw_line in chunk.splitlines():
        stripped = raw_line.strip()
        if not stripped:
            _flush_para()
        elif _HEADING_LINE_RE.match(stripped):
            _flush_para()
            _append_dedup(stripped)
        else:
            para_lines.append(stripped)
    _flush_para()
    return trim_to_tokens("\n".join(kept), max_tokens)


def expand_material(chunks: list[str], parts: list[int], position: int) -> str:
    if not chunks:
        return ""
    selected: list[int] = []
    for part in parts:
        if 1 <= part <= len(chunks) and part not in selected:
            selected.append(part)
    if not selected:
        selected = [min(max(position, 1), len(chunks))]
    joined = "\n\n".join(f"[Part {k}]\n{chunks[k - 1]}" for k in selected)
    return trim_to_tokens(joined, MAX_EXPAND_MATERIAL_TOKENS)


def _exam_focus_block(
    exam_plan: ExamAlignmentPlan | None,
    *,
    objective_number: int | None = None,
    objective_text: str = "",
    max_tokens: int = 200,
) -> str:
    if exam_plan is None or exam_plan.alignment_mode != "matched_questions":
        return ""
    from app.prep.exam_aligner import _format_cue_focus, _sanitize_focus_text, _tokenize

    lines: list[str] = []
    if objective_number is None:
        lines.extend(_sanitize_focus_text(n) for n in exam_plan.lecture_focus_notes)
        for cue in exam_plan.matched_cues:
            topic, focus = _sanitize_focus_text(cue.target_topic), _format_cue_focus(cue)
            lines.append(
                f"{topic}: {focus}" if (topic and focus and topic.lower() not in focus.lower()) else focus
            )
    else:
        matched = [c for c in exam_plan.matched_cues if c.target_objective_number == objective_number]
        if not matched and objective_text:
            obj_words = _tokenize(objective_text)
            matched = [
                c for c in exam_plan.matched_cues
                if obj_words & _tokenize(f"{c.target_topic} {c.teaching_emphasis} {c.distractor_trap}")
            ]
        lines.extend(_format_cue_focus(c) for c in matched)
        if not lines:
            lines.extend(_sanitize_focus_text(n) for n in exam_plan.lecture_focus_notes[:2])

    unique = list(dict.fromkeys(line for line in lines if line))
    body = trim_to_tokens("\n".join(f"- {line}" for line in unique), max_tokens) if unique else ""
    if not body:
        return ""
    return f"EXAM FOCUS (emphasize these tested concepts and traps; never mention exam answers):\n{body}"


async def build_outline(
    chunks: list[str],
    *,
    lecture_title: str,
    llm_provider: LLMProvider,
    exam_plan: ExamAlignmentPlan | None = None,
    reasoning_mode: ReasoningMode | None = None,
) -> LessonOutline:
    system_prompt = render_prompt(
        "prep_outline", min_objectives=3 if len(chunks) == 1 else 1, max_objectives=8
    )
    digests = "\n\n".join(f"[Part {i}]\n{chunk_digest(c)}" for i, c in enumerate(chunks, 1))
    user_content = f"LECTURE: {lecture_title}\n\nPART DIGESTS:\n{digests}"
    focus_block = _exam_focus_block(exam_plan)
    if focus_block:
        user_content = f"{user_content}\n\n{focus_block}"
    messages = [
        ChatMessage(role="system", content=system_prompt),
        ChatMessage(role="user", content=user_content),
    ]
    return await complete_structured(
        llm_provider,
        messages,
        max_tokens=OUTLINE_MAX_TOKENS,
        schema_name="lesson_outline",
        model_cls=LessonOutline,
        context_label=lecture_title,
        pass_name="outline",
        enable_thinking=PREP_ENABLE_THINKING,
        reasoning_mode=reasoning_mode,
    )


async def expand_objective(
    item: OutlineItem,
    *,
    number: int,
    total: int,
    chunks: list[str],
    already_taught: list[str],
    lecture_title: str,
    llm_provider: LLMProvider,
    max_objective_tokens: int,
    exam_plan: ExamAlignmentPlan | None = None,
    reasoning_mode: ReasoningMode | None = None,
) -> ObjectiveChunk:
    system_prompt = render_prompt("prep_objective", max_tokens=max_objective_tokens)
    material = expand_material(chunks, item.parts, number)
    user_prompt = (
        f"LECTURE: {lecture_title}\n"
        f"OBJECTIVE {number} OF {total}: {item.title}\n"
        f"GOAL: {item.goal}\n"
        f"ALREADY TAUGHT: {', '.join(already_taught) or 'nothing yet'}\n"
        f"PREREQUISITES FROM OUTLINE: {', '.join(item.prerequisites) or 'none'}\n\n"
        f"MATERIAL:\n{material}"
    )
    focus_block = _exam_focus_block(
        exam_plan,
        objective_number=number,
        objective_text=f"{item.title} {item.goal}",
    )
    if focus_block:
        user_prompt = f"{user_prompt}\n\n{focus_block}"
    raw = await complete_structured(
        llm_provider,
        [ChatMessage(role="system", content=system_prompt), ChatMessage(role="user", content=user_prompt)],
        max_tokens=OBJECTIVE_MAX_TOKENS,
        schema_name="lesson_objective",
        model_cls=RawObjective,
        context_label=lecture_title,
        pass_name=f"objective {number}",
        enable_thinking=PREP_ENABLE_THINKING,
        reasoning_mode=reasoning_mode,
    )
    title = raw.title.strip() or item.title.strip() or f"Objective {number}"
    steps = [
        TeachingStep(goal=s.goal.strip(), draw=s.draw.strip(), say=s.say.strip())
        for s in raw.teaching_steps
        if s.draw.strip()
    ]
    obj = ObjectiveChunk(
        number=number,
        slug=slugify(title),
        title=title,
        source_pages=list(dict.fromkeys(raw.source_pages)),
        why_it_matters=raw.why_it_matters.strip(),
        intuition=raw.intuition.strip(),
        prerequisites=_strip_list(raw.prerequisites),
        concepts_md=raw.concepts_md.strip() or title,
        worked_example=raw.worked_example.strip(),
        code_and_equations=_strip_list(raw.code_and_equations),
        diagram_refs=_strip_list(raw.diagram_refs),
        visual_sequence=[],
        teaching_steps=steps,
        misconceptions=_strip_list(raw.misconceptions),
        quiz_prompt=raw.quiz_prompt.strip() or f"Explain {title} on the whiteboard.",
        quiz_rubric=_strip_list(raw.quiz_rubric),
    )
    return enforce_objective_token_cap(sync_visual_sequence(obj), max_objective_tokens)


async def build_objectives(
    grounded_markdown: str,
    *,
    lecture_title: str,
    llm_provider: LLMProvider,
    max_chunk_tokens: int = 2600,
    max_objective_tokens: int = MAX_OBJECTIVE_TOKENS,
    exam_plan: ExamAlignmentPlan | None = None,
    reasoning_mode: ReasoningMode | None = None,
    max_concurrency: int | None = None,
) -> list[ObjectiveChunk]:
    chunks = _chunk_markdown(grounded_markdown, max_chunk_tokens)
    outline = await build_outline(
        chunks,
        lecture_title=lecture_title,
        llm_provider=llm_provider,
        exam_plan=exam_plan,
        reasoning_mode=reasoning_mode,
    )
    total = len(outline.objectives)
    concurrency = (
        max(1, max_concurrency)
        if max_concurrency is not None
        else (
            LOCAL_OBJECTIVE_CONCURRENCY
            if llm_provider.provider_id == "local_llama"
            else REMOTE_OBJECTIVE_CONCURRENCY
        )
    )
    sem = asyncio.Semaphore(concurrency)

    async def _expand_one(idx: int, item: OutlineItem) -> ObjectiveChunk:
        async with sem:
            return await expand_objective(
                item,
                number=idx + 1,
                total=total,
                chunks=chunks,
                already_taught=[o.title for o in outline.objectives[:idx]],
                lecture_title=lecture_title,
                llm_provider=llm_provider,
                max_objective_tokens=max_objective_tokens,
                exam_plan=exam_plan,
                reasoning_mode=reasoning_mode,
            )

    expanded = await asyncio.gather(
        *(_expand_one(idx, item) for idx, item in enumerate(outline.objectives))
    )
    used_slugs: set[str] = set()
    objectives: list[ObjectiveChunk] = []
    for obj in expanded:
        base_slug = obj.slug or slugify(obj.title)
        unique_slug, suffix = base_slug, 2
        while unique_slug in used_slugs:
            unique_slug = f"{base_slug}-{suffix}"
            suffix += 1
        used_slugs.add(unique_slug)
        if unique_slug != obj.slug:
            obj = obj.model_copy(update={"slug": unique_slug})
        objectives.append(obj)

    return objectives
