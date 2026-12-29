from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ValidationError

from app.models.dsl import (
    AddNodeAction,
    AddTableAction,
    AnnotateAction,
    Beat,
    CloseBranchAction,
    ConnectAction,
    HighlightAction,
    LeafAction,
    OpenBranchAction,
    ReplaceSimplifiedAction,
    TutorTurn,
    WhiteboardAction,
)
from app.models.dsl_validation import (
    _FENCE_RE,
    _STRAY_THINK_TAG_RE,
    _THINK_BLOCK_RE,
    StrictValidationResult,
    _parse_json_resilient,
    _strip_trailing_commas,
    _validate_leaf_action,
    extract_json_object,
    repair_json_text,
    strip_think_tags,
    validate_scene_references,
    validate_tutor_turn_strict,
)

_COORD_KEYS = ("x", "y", "width", "height")

_LEAF_MODEL_MAP: dict[str, type[BaseModel]] = {
    "add_node": AddNodeAction,
    "connect": ConnectAction,
    "add_table": AddTableAction,
    "highlight": HighlightAction,
    "annotate": AnnotateAction,
}


@dataclass(frozen=True)
class SanitizedTurnResult:
    turn: TutorTurn | None
    warnings: list[str]
    dropped_actions: int
    had_think_leak: bool
    used_repair: bool
    final_canvas_ids: list[str]
    final_branch_depth: int


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _strip_coord_keys(raw_action: dict[str, Any], beat_id: str, warnings: list[str]) -> dict[str, Any]:
    cleaned = dict(raw_action)
    stripped = [k for k in _COORD_KEYS if k in cleaned]
    if stripped:
        for k in stripped:
            cleaned.pop(k, None)
        warnings.append(
            f"beat {beat_id}: stripped forbidden coordinate keys {stripped} from action {cleaned.get('type')!r}"
        )
    return cleaned


def _normalize_table_dict(action_dict: dict[str, Any], beat_id: str, warnings: list[str]) -> None:
    raw_headers = action_dict.get("headers")
    raw_rows = action_dict.get("rows")
    if not (isinstance(raw_headers, list) and raw_headers and isinstance(raw_rows, list)):
        return

    n_cols = len(raw_headers)
    table_id = action_dict.get("id")
    fixed_rows: list[list[str]] = []
    for r_idx, row in enumerate(raw_rows):
        if not isinstance(row, list):
            warnings.append(
                f"beat {beat_id}: table {table_id!r} row {r_idx} is not a list; replaced with empty row"
            )
            fixed_rows.append([""] * n_cols)
            continue
        str_row = [str(cell) for cell in row]
        if len(str_row) < n_cols:
            warnings.append(
                f"beat {beat_id}: table {table_id!r} row {r_idx} padded from {len(str_row)} to {n_cols} cols"
            )
            str_row = str_row + [""] * (n_cols - len(str_row))
        elif len(str_row) > n_cols:
            warnings.append(
                f"beat {beat_id}: table {table_id!r} row {r_idx} truncated from {len(str_row)} to {n_cols} cols"
            )
            str_row = str_row[:n_cols]
        fixed_rows.append(str_row)
    action_dict["rows"] = fixed_rows

    raw_hl = action_dict.get("highlight_cells")
    if isinstance(raw_hl, list):
        n_rows = len(fixed_rows)
        valid_hl: list[list[int]] = []
        for pair in raw_hl:
            if (
                isinstance(pair, list)
                and len(pair) == 2
                and _is_int(pair[0])
                and _is_int(pair[1])
                and 0 <= pair[0] < n_rows
                and 0 <= pair[1] < n_cols
            ):
                valid_hl.append([pair[0], pair[1]])
            else:
                warnings.append(
                    f"beat {beat_id}: table {table_id!r} dropped out-of-bounds highlight_cell {pair!r}"
                )
        action_dict["highlight_cells"] = valid_hl or None


def _sanitize_leaf_action(
    raw_action: Any,
    current_ids: set[str],
    beat_id: str,
    warnings: list[str],
) -> tuple[LeafAction | None, int]:
    if not isinstance(raw_action, dict):
        warnings.append(f"beat {beat_id}: dropped non-object action {raw_action!r}")
        return None, 1

    action_dict = _strip_coord_keys(raw_action, beat_id, warnings)
    action_type = action_dict.get("type")

    if action_type == "add_table":
        _normalize_table_dict(action_dict, beat_id, warnings)

    model_cls = _LEAF_MODEL_MAP.get(str(action_type))
    if model_cls is None:
        warnings.append(f"beat {beat_id}: dropped unknown leaf action type {action_type!r}")
        return None, 1

    try:
        action = model_cls.model_validate(action_dict)
    except ValidationError as exc:
        warnings.append(f"beat {beat_id}: dropped invalid {action_type!r} action: {exc.errors()[0]['msg']}")
        return None, 1

    if isinstance(action, (AddNodeAction, AddTableAction)):
        if action.id in current_ids:
            warnings.append(f"beat {beat_id}: dropped duplicate id {action.id!r}")
            return None, 1
        current_ids.add(action.id)
        return action, 0

    if isinstance(action, ConnectAction):
        missing = [x for x in (action.from_id, action.to_id) if x not in current_ids]
        if missing:
            warnings.append(f"beat {beat_id}: dropped connect referencing unknown id(s) {missing}")
            return None, 1
        return action, 0

    if isinstance(action, HighlightAction):
        valid_ids = [target for target in action.ids if target in current_ids]
        dropped_ids = [target for target in action.ids if target not in current_ids]
        if dropped_ids:
            warnings.append(f"beat {beat_id}: highlight dropped unknown id(s) {dropped_ids}")
        if not valid_ids:
            warnings.append(f"beat {beat_id}: dropped highlight with no remaining valid ids")
            return None, 1
        return HighlightAction(type="highlight", ids=valid_ids, style=action.style), 0

    if isinstance(action, AnnotateAction):
        if action.target_id not in current_ids:
            warnings.append(
                f"beat {beat_id}: dropped annotate referencing unknown target_id {action.target_id!r}"
            )
            return None, 1
        return action, 0

    return None, 1


def sanitize_single_beat(
    raw_beat: Any,
    *,
    beat_index: int,
    canvas_stack: list[set[str]],
) -> tuple[Beat | None, list[str], int, bool]:
    warnings: list[str] = []
    dropped_actions = 0
    had_think_leak = False

    if not canvas_stack:
        canvas_stack.append(set())

    if not isinstance(raw_beat, dict):
        warnings.append(f"Skipped non-object beat at index {beat_index}")
        return None, warnings, dropped_actions, had_think_leak

    raw_speech = raw_beat.get("speech_text")
    if not isinstance(raw_speech, str):
        warnings.append(f"Skipped beat at index {beat_index}: missing speech_text")
        return None, warnings, dropped_actions, had_think_leak
    speech_text, speech_leak = strip_think_tags(raw_speech)
    if speech_leak:
        had_think_leak = True
        warnings.append(f"beat index {beat_index}: stripped <think> leak inside speech_text")
    speech_text = speech_text.strip()
    if not speech_text:
        warnings.append(f"Skipped beat at index {beat_index}: empty speech_text")
        return None, warnings, dropped_actions, had_think_leak

    raw_beat_id = raw_beat.get("beat_id")
    beat_id = (
        raw_beat_id.strip()
        if isinstance(raw_beat_id, str) and raw_beat_id.strip()
        else f"b{beat_index + 1}"
    )

    raw_pause = raw_beat.get("pause_ms", 600)
    pause_ms = max(0, min(5000, raw_pause)) if _is_int(raw_pause) else 600

    raw_actions = raw_beat.get("actions", [])
    if not isinstance(raw_actions, list):
        warnings.append(f"beat {beat_id}: non-list actions replaced with []")
        raw_actions = []

    clean_actions: list[WhiteboardAction] = []
    for raw_action in raw_actions:
        if not isinstance(raw_action, dict):
            warnings.append(f"beat {beat_id}: dropped non-object action {raw_action!r}")
            dropped_actions += 1
            continue

        action_type = raw_action.get("type")
        if action_type == "open_branch":
            try:
                branch_action = OpenBranchAction.model_validate(
                    _strip_coord_keys(raw_action, beat_id, warnings)
                )
            except ValidationError as exc:
                warnings.append(f"beat {beat_id}: dropped invalid open_branch: {exc.errors()[0]['msg']}")
                dropped_actions += 1
                continue
            canvas_stack.append(set())
            clean_actions.append(branch_action)
        elif action_type == "close_branch":
            try:
                close_action = CloseBranchAction.model_validate(
                    _strip_coord_keys(raw_action, beat_id, warnings)
                )
            except ValidationError as exc:
                warnings.append(f"beat {beat_id}: dropped invalid close_branch: {exc.errors()[0]['msg']}")
                dropped_actions += 1
                continue
            if len(canvas_stack) <= 1:
                warnings.append(f"beat {beat_id}: dropped close_branch at branch_depth=0")
                dropped_actions += 1
                continue
            canvas_stack.pop()
            clean_actions.append(close_action)
        elif action_type == "replace_simplified":
            cleaned_action = _strip_coord_keys(raw_action, beat_id, warnings)
            inner_raw = cleaned_action.get("actions")
            if not isinstance(inner_raw, list) or not inner_raw:
                warnings.append(f"beat {beat_id}: dropped replace_simplified with empty actions")
                dropped_actions += 1
                continue
            new_ids: set[str] = set()
            valid_leaves: list[LeafAction] = []
            for inner_item in inner_raw:
                leaf, dropped = _sanitize_leaf_action(inner_item, new_ids, beat_id, warnings)
                dropped_actions += dropped
                if leaf is not None:
                    valid_leaves.append(leaf)
            if not valid_leaves:
                warnings.append(
                    f"beat {beat_id}: dropped replace_simplified because no valid leaf actions survived"
                )
                dropped_actions += 1
                continue
            canvas_stack[-1] = new_ids
            clean_actions.append(
                ReplaceSimplifiedAction(type="replace_simplified", actions=valid_leaves)
            )
        else:
            leaf, dropped = _sanitize_leaf_action(raw_action, canvas_stack[-1], beat_id, warnings)
            dropped_actions += dropped
            if leaf is not None:
                clean_actions.append(leaf)

    return (
        Beat(beat_id=beat_id, speech_text=speech_text, pause_ms=pause_ms, actions=clean_actions),
        warnings,
        dropped_actions,
        had_think_leak,
    )


def sanitize_tutor_turn(
    raw_text: str,
    *,
    reasoning_content: str = "",
    existing_ids: Iterable[str] | None = None,
    branch_depth: int = 0,
) -> SanitizedTurnResult:
    warnings: list[str] = []
    dropped_actions = 0
    canvas_stack: list[set[str]] = [set() for _ in range(max(0, branch_depth))] + [
        set(existing_ids or ())
    ]

    cleaned, text_leak = strip_think_tags(raw_text)
    had_think_leak = text_leak or bool(reasoning_content.strip())
    if had_think_leak:
        warnings.append("Stripped thinking leak from model output")

    parsed, used_repair, parse_error = _parse_json_resilient(cleaned)
    if text_leak:
        used_repair = True

    def _empty_result() -> SanitizedTurnResult:
        return SanitizedTurnResult(
            turn=None,
            warnings=warnings,
            dropped_actions=dropped_actions,
            had_think_leak=had_think_leak,
            used_repair=used_repair,
            final_canvas_ids=sorted(canvas_stack[-1]),
            final_branch_depth=len(canvas_stack) - 1,
        )

    if parse_error is not None or not isinstance(parsed, dict):
        warnings.append(
            f"Failed to parse TutorTurn JSON: {parse_error or 'root must be a JSON object'}"
        )
        return _empty_result()

    raw_topic = parsed.get("topic")
    if isinstance(raw_topic, str) and raw_topic.strip():
        topic = raw_topic.strip()
    else:
        topic = "Whiteboard Lesson"
        warnings.append("Missing or invalid topic; defaulted to 'Whiteboard Lesson'")

    raw_beats = parsed.get("beats")
    if not isinstance(raw_beats, list) or not raw_beats:
        warnings.append("Missing or empty beats list in TutorTurn")
        return _empty_result()

    clean_beats: list[Beat] = []
    for idx, raw_beat in enumerate(raw_beats):
        beat, beat_warnings, beat_dropped, beat_leak = sanitize_single_beat(
            raw_beat,
            beat_index=idx,
            canvas_stack=canvas_stack,
        )
        warnings.extend(beat_warnings)
        dropped_actions += beat_dropped
        had_think_leak = had_think_leak or beat_leak
        if beat is not None:
            clean_beats.append(beat)

    if not clean_beats:
        warnings.append("No valid beats survived sanitization")
        return _empty_result()

    return SanitizedTurnResult(
        turn=TutorTurn(topic=topic, beats=clean_beats),
        warnings=warnings,
        dropped_actions=dropped_actions,
        had_think_leak=had_think_leak,
        used_repair=used_repair,
        final_canvas_ids=sorted(canvas_stack[-1]),
        final_branch_depth=len(canvas_stack) - 1,
    )


__all__ = [
    "_COORD_KEYS", "_FENCE_RE", "_STRAY_THINK_TAG_RE", "_THINK_BLOCK_RE",
    "SanitizedTurnResult", "StrictValidationResult",
    "_parse_json_resilient", "_sanitize_leaf_action", "_strip_coord_keys",
    "_strip_trailing_commas", "_validate_leaf_action",
    "extract_json_object", "repair_json_text", "sanitize_single_beat",
    "sanitize_tutor_turn", "strip_think_tags",
    "validate_scene_references", "validate_tutor_turn_strict",
]
