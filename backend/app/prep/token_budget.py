from __future__ import annotations

from collections.abc import Callable
import math
import re

from app.vault.models import ObjectiveChunk

MAX_OBJECTIVE_TOKENS: int = 1200

_TOKEN_RE = re.compile(r"\w+|[^\w\s]")


def estimate_tokens(text: str) -> int:
    if not text or not text.strip():
        return 0
    return max(len(_TOKEN_RE.findall(text)), math.ceil(len(text) / 3.5))


def render_objective_text_for_budget(obj: ObjectiveChunk) -> str:
    parts = [
        obj.title.strip(),
        obj.concepts_md.strip(),
        "\n".join(item.strip() for item in obj.code_and_equations if item.strip()),
        "\n".join(item.strip() for item in obj.visual_sequence if item.strip()),
        obj.quiz_prompt.strip(),
        "\n".join(item.strip() for item in obj.quiz_rubric if item.strip()),
    ]
    return "\n\n".join(part for part in parts if part)


def _trim_text_to_fit(
    text: str,
    fits: Callable[[str], bool],
) -> str:
    cleaned = text.strip()
    if not cleaned or fits(cleaned):
        return cleaned
    if not fits(""):
        return ""

    lo, hi = 0, len(cleaned)
    best = ""
    while lo <= hi:
        mid = (lo + hi) // 2
        candidate = cleaned[:mid].rstrip()
        if mid < len(cleaned):
            # Snap back to whitespace boundary when possible to avoid mid-word cuts.
            last_space = candidate.rfind(" ")
            if last_space > mid // 2:
                candidate = candidate[:last_space].rstrip()
            candidate = f"{candidate}..." if candidate else ""
        if fits(candidate):
            best = candidate
            lo = mid + 1
        else:
            hi = mid - 1
    return best


def _trim_list_field(
    candidate: ObjectiveChunk,
    field_name: str,
    max_tokens: int,
) -> tuple[ObjectiveChunk, int]:
    items = list(getattr(candidate, field_name))
    tokens = estimate_tokens(render_objective_text_for_budget(candidate))
    while items and tokens > max_tokens:
        last = items.pop()
        probe = candidate.model_copy(update={field_name: items})
        if estimate_tokens(render_objective_text_for_budget(probe)) <= max_tokens:
            def _item_fits(snippet: str) -> bool:
                trial = items + ([snippet] if snippet else [])
                p = candidate.model_copy(update={field_name: trial})
                return estimate_tokens(render_objective_text_for_budget(p)) <= max_tokens

            fitted = _trim_text_to_fit(last, _item_fits)
            if fitted:
                items.append(fitted)
            candidate = candidate.model_copy(update={field_name: items})
            tokens = estimate_tokens(render_objective_text_for_budget(candidate))
            break
        candidate = probe
        tokens = estimate_tokens(render_objective_text_for_budget(candidate))
    return candidate, tokens


def _trim_str_field(
    candidate: ObjectiveChunk,
    field_name: str,
    max_tokens: int,
) -> tuple[ObjectiveChunk, int]:
    def _field_fits(text: str) -> bool:
        probe = candidate.model_copy(update={field_name: text})
        return estimate_tokens(render_objective_text_for_budget(probe)) <= max_tokens

    trimmed = _trim_text_to_fit(getattr(candidate, field_name), _field_fits)
    candidate = candidate.model_copy(update={field_name: trimmed})
    return candidate, estimate_tokens(render_objective_text_for_budget(candidate))


def enforce_objective_token_cap(
    obj: ObjectiveChunk,
    max_tokens: int = MAX_OBJECTIVE_TOKENS,
) -> ObjectiveChunk:
    tokens = estimate_tokens(render_objective_text_for_budget(obj))
    if tokens <= max_tokens:
        return obj.model_copy(update={"token_count": tokens})

    candidate = obj.model_copy()

    # If non-concept fields alone exceed max_tokens, trim code/visual_sequence first so concepts_md survives.
    without_concepts = candidate.model_copy(update={"concepts_md": ""})
    if estimate_tokens(render_objective_text_for_budget(without_concepts)) > max_tokens:
        for field_name in ("code_and_equations", "visual_sequence"):
            candidate, tokens = _trim_list_field(candidate, field_name, max_tokens)
            if tokens <= max_tokens:
                return candidate.model_copy(update={"token_count": tokens})

    # Trim concepts_md to fit within the remaining budget while preserving title, quiz, and rubric.
    candidate, tokens = _trim_str_field(candidate, "concepts_md", max_tokens)
    if tokens <= max_tokens:
        return candidate.model_copy(update={"token_count": tokens})

    # Fallback: trim quiz_rubric, quiz_prompt, then title so token_count is always <= max_tokens.
    candidate, tokens = _trim_list_field(candidate, "quiz_rubric", max_tokens)
    if tokens > max_tokens:
        candidate, tokens = _trim_str_field(candidate, "quiz_prompt", max_tokens)
    if tokens > max_tokens:
        candidate, tokens = _trim_str_field(candidate, "title", max_tokens)
    return candidate.model_copy(update={"token_count": tokens})
