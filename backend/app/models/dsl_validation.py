from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
import json
import re
from typing import Any

from pydantic import ValidationError

from app.models.dsl import (
    AddNodeAction,
    AddTableAction,
    AnnotateAction,
    CloseBranchAction,
    ConnectAction,
    HighlightAction,
    LeafAction,
    OpenBranchAction,
    RenderMermaidAction,
    ReplaceSimplifiedAction,
    ShowFigureAction,
    TutorTurn,
)

_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_STRAY_THINK_TAG_RE = re.compile(r"</?think>", re.IGNORECASE)
_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL | re.IGNORECASE)


@dataclass(frozen=True)
class StrictValidationResult:
    turn: TutorTurn | None
    errors: list[str]
    had_think_leak: bool
    used_repair: bool


def strip_think_tags(raw: str) -> tuple[str, bool]:
    had_leak = bool(_THINK_BLOCK_RE.search(raw) or _STRAY_THINK_TAG_RE.search(raw))
    if not had_leak:
        return raw, False
    cleaned = _THINK_BLOCK_RE.sub("", raw)
    cleaned = _STRAY_THINK_TAG_RE.sub("", cleaned)
    return cleaned.strip(), True


def extract_json_object(raw: str) -> str:
    candidate = raw.strip()
    fence_match = _FENCE_RE.search(candidate)
    if fence_match:
        candidate = fence_match.group(1).strip()

    start = candidate.find("{")
    if start == -1:
        raise ValueError("No JSON object opening '{' found in output")

    depth = 0
    in_string = False
    escaped = False
    for idx in range(start, len(candidate)):
        ch = candidate[idx]
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            continue
        if ch == '"':
            in_string = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return candidate[start : idx + 1]

    raise ValueError("Unbalanced JSON object braces in output")


def _strip_trailing_commas(text: str) -> str:
    out: list[str] = []
    in_string = False
    escaped = False
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if in_string:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            i += 1
            continue
        if ch == '"':
            in_string = True
            out.append(ch)
            i += 1
            continue
        if ch == ",":
            j = i + 1
            while j < n and text[j] in " \t\r\n":
                j += 1
            if j < n and text[j] in "}]":
                i += 1
                continue
        out.append(ch)
        i += 1
    return "".join(out)


def repair_json_text(raw: str) -> str:
    candidate = raw.lstrip("\ufeff").strip()
    fence_match = _FENCE_RE.search(candidate)
    if fence_match:
        candidate = fence_match.group(1).strip()
    return _strip_trailing_commas(candidate)


def _parse_json_resilient(cleaned: str) -> tuple[Any | None, bool, str | None]:
    try:
        return json.loads(cleaned), False, None
    except json.JSONDecodeError:
        pass

    repaired = repair_json_text(cleaned)
    try:
        return json.loads(repaired), True, None
    except json.JSONDecodeError:
        pass

    try:
        extracted = extract_json_object(cleaned)
        return json.loads(repair_json_text(extracted)), True, None
    except (ValueError, json.JSONDecodeError) as exc:
        return None, True, str(exc)


def _validate_leaf_action(
    action: LeafAction,
    current_ids: set[str],
    beat_id: str,
    errors: list[str],
) -> None:
    if isinstance(action, AddNodeAction):
        if action.id in current_ids:
            errors.append(f"beat {beat_id}: duplicate node id {action.id!r}")
        else:
            current_ids.add(action.id)
    elif isinstance(action, AddTableAction):
        if action.id in current_ids:
            errors.append(f"beat {beat_id}: duplicate table id {action.id!r}")
        else:
            current_ids.add(action.id)
        n_cols = len(action.headers)
        for r_idx, row in enumerate(action.rows):
            if len(row) != n_cols:
                errors.append(
                    f"beat {beat_id}: table {action.id!r} row {r_idx} has {len(row)} cols, expected {n_cols}"
                )
        if action.highlight_cells:
            n_rows = len(action.rows)
            for pair in action.highlight_cells:
                r, c = pair[0], pair[1]
                if not (0 <= r < n_rows and 0 <= c < n_cols):
                    errors.append(
                        f"beat {beat_id}: table {action.id!r} highlight_cells [{r}, {c}] out of bounds ({n_rows}x{n_cols})"
                    )
    elif isinstance(action, ConnectAction):
        if action.from_id not in current_ids:
            errors.append(f"beat {beat_id}: connect references unknown from_id {action.from_id!r}")
        if action.to_id not in current_ids:
            errors.append(f"beat {beat_id}: connect references unknown to_id {action.to_id!r}")
    elif isinstance(action, HighlightAction):
        for target in action.ids:
            if target not in current_ids:
                errors.append(f"beat {beat_id}: highlight references unknown id {target!r}")
    elif isinstance(action, AnnotateAction):
        if action.target_id not in current_ids:
            errors.append(f"beat {beat_id}: annotate references unknown target_id {action.target_id!r}")
    elif isinstance(action, RenderMermaidAction):
        if action.id in current_ids:
            errors.append(f"beat {beat_id}: duplicate mermaid id {action.id!r}")
        else:
            current_ids.add(action.id)
        if not action.code.strip():
            errors.append(f"beat {beat_id}: render_mermaid {action.id!r} has empty code")
    elif isinstance(action, ShowFigureAction):
        if action.id in current_ids:
            errors.append(f"beat {beat_id}: duplicate figure id {action.id!r}")
        else:
            current_ids.add(action.id)
        if not action.figure_id.strip():
            errors.append(f"beat {beat_id}: show_figure {action.id!r} has empty figure_id")


def validate_scene_references(
    turn: TutorTurn,
    *,
    existing_ids: Iterable[str] | None = None,
    branch_depth: int = 0,
) -> list[str]:
    errors: list[str] = []
    canvas_stack: list[set[str]] = [set() for _ in range(max(0, branch_depth))] + [
        set(existing_ids or ())
    ]

    for beat in turn.beats:
        for action in beat.actions:
            if isinstance(action, OpenBranchAction):
                canvas_stack.append(set())
            elif isinstance(action, CloseBranchAction):
                if len(canvas_stack) <= 1:
                    errors.append(
                        f"beat {beat.beat_id}: close_branch called without matching open_branch"
                    )
                else:
                    canvas_stack.pop()
            elif isinstance(action, ReplaceSimplifiedAction):
                new_ids: set[str] = set()
                for leaf in action.actions:
                    _validate_leaf_action(leaf, new_ids, beat.beat_id, errors)
                canvas_stack[-1] = new_ids
            else:
                _validate_leaf_action(action, canvas_stack[-1], beat.beat_id, errors)

    return errors


def validate_tutor_turn_strict(
    raw_text: str,
    *,
    reasoning_content: str = "",
    existing_ids: Iterable[str] | None = None,
    branch_depth: int = 0,
) -> StrictValidationResult:
    errors: list[str] = []
    _, text_leak = strip_think_tags(raw_text)
    had_leak = text_leak or bool(reasoning_content.strip())
    if had_leak:
        errors.append("Thinking leak detected (<think> tag or non-empty reasoning_content)")

    used_repair = False
    turn: TutorTurn | None = None
    try:
        turn = TutorTurn.model_validate_json(raw_text)
    except ValidationError as direct_exc:
        try:
            extracted = extract_json_object(raw_text)
            turn = TutorTurn.model_validate_json(extracted)
            used_repair = True
        except (ValueError, ValidationError) as repair_exc:
            errors.append(f"JSON/schema validation failed: {repair_exc or direct_exc}")
            return StrictValidationResult(
                turn=None,
                errors=errors,
                had_think_leak=had_leak,
                used_repair=used_repair,
            )

    errors.extend(
        validate_scene_references(
            turn, existing_ids=existing_ids, branch_depth=branch_depth
        )
    )

    for beat in turn.beats:
        _, speech_leak = strip_think_tags(beat.speech_text)
        if speech_leak:
            had_leak = True
            errors.append(f"beat {beat.beat_id}: thinking leak detected inside speech_text")

    return StrictValidationResult(
        turn=turn if not errors else None,
        errors=errors,
        had_think_leak=had_leak,
        used_repair=used_repair,
    )
