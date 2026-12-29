from __future__ import annotations

import json
import re
from typing import Any, TypeVar

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.prep.token_budget import (
    MAX_OBJECTIVE_TOKENS,
    enforce_objective_token_cap,
    estimate_tokens,
    trim_to_tokens,
)
from app.prompts import render_prompt
from app.providers.base import ChatMessage, LLMProvider, LLMRequest, json_schema_format
from app.providers.errors import ProviderUnavailableError
from app.vault.manager import slugify
from app.vault.models import ObjectiveChunk, TeachingStep, sync_visual_sequence

PREP_ENABLE_THINKING: bool = False
MAX_EXPAND_MATERIAL_TOKENS: int = 2600
OUTLINE_MAX_TOKENS: int = 800
OBJECTIVE_MAX_TOKENS: int = 1600

_THINK_RE = re.compile(r"<think>.*?</think>", re.IGNORECASE | re.DOTALL)
_CODE_FENCE_RE = re.compile(r"\A```(?:json)?\s*\n?(.*?)\n?```\Z", re.IGNORECASE | re.DOTALL)
_HEADING_SPLIT_RE = re.compile(r"(?m)(?=^#{1,6}\s+)")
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
    prerequisites: list[str]


class LessonOutline(_StrictPrepModel):
    objectives: list[OutlineItem] = Field(min_length=1, max_length=8)


class RawObjective(_StrictPrepModel):
    title: str
    why_it_matters: str
    intuition: str
    prerequisites: list[str]
    concepts_md: str
    worked_example: str
    code_and_equations: list[str]
    teaching_steps: list[RawTeachingStep]
    misconceptions: list[str]
    quiz_prompt: str
    quiz_rubric: list[str]
    source_pages: list[int]
    diagram_refs: list[str]


_T = TypeVar("_T", bound=_StrictPrepModel)


def strip_think_blocks(text: str) -> str:
    cleaned = _THINK_RE.sub("", text).strip()
    fence = _CODE_FENCE_RE.match(cleaned)
    if fence:
        cleaned = fence.group(1).strip()
    return cleaned


def _strip_list(items: list[str]) -> list[str]:
    return [item.strip() for item in items if item.strip()]


def _extract_json_object(text: str) -> dict[str, Any]:
    cleaned = strip_think_blocks(text)
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except ValueError:
        pass
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start != -1 and end > start:
        parsed = json.loads(cleaned[start : end + 1])
        if isinstance(parsed, dict):
            return parsed
    raise ValueError("Response did not contain a valid JSON object")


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


async def _complete_structured(
    llm_provider: LLMProvider,
    messages: list[ChatMessage],
    *,
    max_tokens: int,
    schema_name: str,
    model_cls: type[_T],
    lecture_title: str,
    pass_name: str,
) -> _T:
    schema_fmt = json_schema_format(schema_name, model_cls.model_json_schema())
    formats: list[dict[str, Any] | None] = [schema_fmt]
    if llm_provider.provider_id != "local_llama":
        formats.extend([{"type": "json_object"}, None])

    fmt_index = 0
    last_err: Exception | None = None
    for attempt in range(2):
        attempt_messages = list(messages)
        if attempt == 1:
            attempt_messages.append(
                ChatMessage(
                    role="user",
                    content=(
                        "Your previous reply was not valid JSON matching the required schema. "
                        "Return ONLY a single valid JSON object matching every required field."
                    ),
                )
            )

        while True:
            req = LLMRequest(
                messages=attempt_messages,
                max_tokens=max_tokens,
                temperature=0.2,
                enable_thinking=PREP_ENABLE_THINKING,
                response_format=formats[fmt_index],
            )
            try:
                resp = await llm_provider.complete(req)
                break
            except ProviderUnavailableError as exc:
                can_fallback = (
                    llm_provider.provider_id != "local_llama"
                    and "400" in str(exc)
                    and fmt_index + 1 < len(formats)
                )
                if can_fallback:
                    fmt_index += 1
                    continue
                raise

        try:
            data = _extract_json_object(strip_think_blocks(resp.text))
            return model_cls.model_validate(data)
        except (ValueError, ValidationError) as exc:
            last_err = exc

    raise ProviderUnavailableError(
        f"LLM failed to produce valid {pass_name} JSON for '{lecture_title}': {last_err}"
    )


async def build_outline(
    chunks: list[str],
    *,
    lecture_title: str,
    llm_provider: LLMProvider,
) -> LessonOutline:
    system_prompt = render_prompt(
        "prep_outline", min_objectives=3 if len(chunks) == 1 else 1, max_objectives=8
    )
    digests = "\n\n".join(f"[Part {i}]\n{chunk_digest(c)}" for i, c in enumerate(chunks, 1))
    messages = [
        ChatMessage(role="system", content=system_prompt),
        ChatMessage(role="user", content=f"LECTURE: {lecture_title}\n\nPART DIGESTS:\n{digests}"),
    ]
    return await _complete_structured(
        llm_provider,
        messages,
        max_tokens=OUTLINE_MAX_TOKENS,
        schema_name="lesson_outline",
        model_cls=LessonOutline,
        lecture_title=lecture_title,
        pass_name="outline",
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
    raw = await _complete_structured(
        llm_provider,
        [ChatMessage(role="system", content=system_prompt), ChatMessage(role="user", content=user_prompt)],
        max_tokens=OBJECTIVE_MAX_TOKENS,
        schema_name="lesson_objective",
        model_cls=RawObjective,
        lecture_title=lecture_title,
        pass_name=f"objective {number}",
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
) -> list[ObjectiveChunk]:
    chunks = _chunk_markdown(grounded_markdown, max_chunk_tokens)
    outline = await build_outline(chunks, lecture_title=lecture_title, llm_provider=llm_provider)
    total = len(outline.objectives)
    already_taught: list[str] = []
    used_slugs: set[str] = set()
    objectives: list[ObjectiveChunk] = []

    for number, item in enumerate(outline.objectives, start=1):
        obj = await expand_objective(
            item,
            number=number,
            total=total,
            chunks=chunks,
            already_taught=already_taught,
            lecture_title=lecture_title,
            llm_provider=llm_provider,
            max_objective_tokens=max_objective_tokens,
        )
        base_slug = obj.slug or slugify(obj.title)
        unique_slug, suffix = base_slug, 2
        while unique_slug in used_slugs:
            unique_slug = f"{base_slug}-{suffix}"
            suffix += 1
        used_slugs.add(unique_slug)
        if unique_slug != obj.slug:
            obj = obj.model_copy(update={"slug": unique_slug})
        already_taught.append(obj.title)
        objectives.append(obj)

    return objectives
