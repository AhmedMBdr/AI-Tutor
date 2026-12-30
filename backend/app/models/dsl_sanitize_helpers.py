from __future__ import annotations

import re
from typing import Any

from pydantic import BaseModel, ValidationError

from app.models.dsl import (
    AddNodeAction, AddTableAction, AnnotateAction, Beat,
    ConnectAction, HighlightAction, LeafAction,
    RenderMermaidAction, ShowFigureAction,
)
from app.models.dsl_validation import (
    _FENCE_RE, _STRAY_THINK_TAG_RE, _THINK_BLOCK_RE, _parse_json_resilient,
    _strip_trailing_commas, extract_json_object, repair_json_text, strip_think_tags,
)

MAX_BEATS_PER_TURN = 6
_COORD_KEYS = ("x", "y", "width", "height")
_MERMAID_FENCE_RE = re.compile(r"^\s*```(?:mermaid)?\s*(.*?)\s*```\s*$", re.DOTALL | re.IGNORECASE)

_LEAF_MODEL_MAP: dict[str, type[BaseModel]] = {
    "add_node": AddNodeAction,
    "connect": ConnectAction,
    "add_table": AddTableAction,
    "highlight": HighlightAction,
    "annotate": AnnotateAction,
    "render_mermaid": RenderMermaidAction,
    "show_figure": ShowFigureAction,
}


def _strip_mermaid_fences(raw_code: str) -> str:
    match = _MERMAID_FENCE_RE.match(raw_code)
    return (match.group(1) if match else raw_code).strip()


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
            warnings.append(f"beat {beat_id}: table {table_id!r} row {r_idx} is not a list; replaced with empty row")
            fixed_rows.append([""] * n_cols)
            continue
        str_row = [str(cell) for cell in row]
        if len(str_row) < n_cols:
            warnings.append(f"beat {beat_id}: table {table_id!r} row {r_idx} padded from {len(str_row)} to {n_cols} cols")
            str_row = str_row + [""] * (n_cols - len(str_row))
        elif len(str_row) > n_cols:
            warnings.append(f"beat {beat_id}: table {table_id!r} row {r_idx} truncated from {len(str_row)} to {n_cols} cols")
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
                warnings.append(f"beat {beat_id}: table {table_id!r} dropped out-of-bounds highlight_cell {pair!r}")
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
    elif action_type == "render_mermaid":
        if isinstance(action_dict.get("id"), str):
            action_dict["id"] = action_dict["id"].strip()
        if isinstance(action_dict.get("code"), str):
            action_dict["code"] = _strip_mermaid_fences(action_dict["code"])
    elif action_type == "show_figure":
        if isinstance(action_dict.get("id"), str):
            action_dict["id"] = action_dict["id"].strip()
        if isinstance(action_dict.get("figure_id"), str):
            action_dict["figure_id"] = action_dict["figure_id"].strip()

    model_cls = _LEAF_MODEL_MAP.get(str(action_type))
    if model_cls is None:
        warnings.append(f"beat {beat_id}: dropped unknown leaf action type {action_type!r}")
        return None, 1

    try:
        action = model_cls.model_validate(action_dict)
    except ValidationError as exc:
        warnings.append(f"beat {beat_id}: dropped invalid {action_type!r} action: {exc.errors()[0]['msg']}")
        return None, 1

    if isinstance(action, (AddNodeAction, AddTableAction, RenderMermaidAction, ShowFigureAction)):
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
            warnings.append(f"beat {beat_id}: dropped annotate referencing unknown target_id {action.target_id!r}")
            return None, 1
        return action, 0

    return None, 1


def cap_turn_beats(
    beats: list[Beat],
    warnings: list[str],
    max_beats: int = MAX_BEATS_PER_TURN,
) -> list[Beat]:
    if len(beats) <= max_beats:
        return beats
    warnings.append(f"Applied beat cap: kept first {max_beats} of {len(beats)} beats")
    return beats[:max_beats]


__all__ = [
    "MAX_BEATS_PER_TURN", "_COORD_KEYS", "_FENCE_RE", "_LEAF_MODEL_MAP",
    "_STRAY_THINK_TAG_RE", "_THINK_BLOCK_RE", "_is_int", "_normalize_table_dict",
    "_parse_json_resilient", "_sanitize_leaf_action", "_strip_coord_keys",
    "_strip_trailing_commas", "cap_turn_beats", "extract_json_object",
    "repair_json_text", "strip_think_tags",
]
