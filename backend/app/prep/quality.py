from __future__ import annotations

import re

from app.vault.models import ObjectiveChunk

_RUBRIC_FAILURE_RE = re.compile(
    r"\b(confus\w*|fail\w*|incorrect\w*|wrong\w*|forg[eo]t\w*|misses|mistak\w*)\b",
    re.IGNORECASE,
)
_SPLIT_CODE_RE = re.compile(
    r"^\s*(if|else|elif|while|for|return|end)\b|:\s*$",
    re.IGNORECASE,
)
_CONCRETE_DRAW_RE = re.compile(r"\d|['\"]")
_FIGURE_MENTION_RE = re.compile(
    r"\bfig(?:ure)?\.?\s*(\d+(?:\.\d+)?)",
    re.IGNORECASE,
)


def check_objective_quality(obj: ObjectiveChunk) -> list[str]:
    """Return non-blocking quality warnings for a generated objective."""
    warnings: list[str] = []
    prefix = f"obj-{obj.number:02d}"

    if any(_RUBRIC_FAILURE_RE.search(item) for item in obj.quiz_rubric):
        warnings.append(f"{prefix}: rubric lists mistakes instead of success criteria")

    code = obj.code_and_equations
    if (
        len(code) >= 4
        and all("\n" not in item for item in code)
        and sum(1 for item in code if _SPLIT_CODE_RE.search(item)) * 2 >= len(code)
    ):
        warnings.append(f"{prefix}: code looks split into single lines")

    draws = [s.draw for s in obj.teaching_steps] if obj.teaching_steps else list(obj.visual_sequence)
    if draws and sum(1 for d in draws if _CONCRETE_DRAW_RE.search(d)) * 2 < len(draws):
        warnings.append(f"{prefix}: teaching steps lack concrete values")

    if obj.worked_example.strip() == "":
        warnings.append(f"{prefix}: missing worked example")

    return warnings


def check_figure_grounding(markdown: str, diagram_count: int) -> list[str]:
    """Warn when lecture markdown cites figures but zero diagram images were extracted."""
    if diagram_count != 0:
        return []
    unique_figures = {m.group(1).lower() for m in _FIGURE_MENTION_RE.finditer(markdown)}
    if not unique_figures:
        return []
    k = len(unique_figures)
    return [
        f"Lecture mentions {k} figure(s) but no images were extracted; upload the PDF to ground diagrams."
    ]
