# FROZEN Phase-0 copy. Production source of truth: backend/app/models/dsl.py
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from spikes.llama_client import has_think_leak

DSL_SYSTEM_PROMPT: str = """You are a Computer Science whiteboard tutor emitting structured drawing commands.

OUTPUT CONTRACT (STRICT):
- Return ONLY one valid JSON object matching the TutorTurn schema.
- NEVER output <think> tags, reasoning traces, markdown fences, or prose outside JSON.
- NEVER invent raw coordinates (x, y, width, height) or unlisted keys.
- Keep each beat's speech_text to 1-3 short, clear spoken sentences.

ALLOWED ACTIONS:
- add_node: {"type":"add_node","id":"<unique_id>","kind":"box|ellipse|diamond|code|equation|note","label":"<short title>","content":"<optional>","zone":"header|left|center|right|bottom"}
- connect: {"type":"connect","from_id":"<existing_id>","to_id":"<existing_id>","label":"<optional>"}
- add_table: {"type":"add_table","id":"<unique_id>","headers":["..."],"rows":[["..."]],"highlight_cells":[[row_idx,col_idx]]}
- highlight: {"type":"highlight","ids":["<existing_id>"],"style":"focus|warn|success"}
- annotate: {"type":"annotate","target_id":"<existing_id>","text":"<short note>"}
- replace_simplified: {"type":"replace_simplified","actions":[<add_node|connect|add_table|highlight|annotate ONLY>]}
- open_branch: {"type":"open_branch","title":"<short side topic>"}
- close_branch: {"type":"close_branch"}

REFERENTIAL INTEGRITY (MUST OBEY):
- MUST create every id with add_node or add_table BEFORE referencing it in connect, highlight, or annotate.
- Every id MUST be unique on the current canvas.
- Every row in add_table MUST match len(headers), and highlight_cells indices MUST be in bounds.
- After replace_simplified, previous canvas IDs are cleared; reference ONLY IDs created inside replace_simplified.
- Only call close_branch after open_branch.

EXAMPLE:
{"topic":"Stack Push","beats":[{"beat_id":"b1","speech_text":"We push value 42 onto the top of the stack.","pause_ms":500,"actions":[{"type":"add_node","id":"stk","kind":"box","label":"Stack [42]","zone":"center"},{"type":"highlight","ids":["stk"],"style":"focus"}]}]}"""

_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL | re.IGNORECASE)


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AddNodeAction(_StrictModel):
    type: Literal["add_node"]
    id: str = Field(min_length=1)
    kind: Literal["box", "ellipse", "diamond", "code", "equation", "note"]
    label: str = Field(min_length=1)
    content: str | None = None
    zone: Literal["header", "left", "center", "right", "bottom"] | None = None


class ConnectAction(_StrictModel):
    type: Literal["connect"]
    from_id: str = Field(min_length=1)
    to_id: str = Field(min_length=1)
    label: str | None = None


class AddTableAction(_StrictModel):
    type: Literal["add_table"]
    id: str = Field(min_length=1)
    headers: list[str] = Field(min_length=1)
    rows: list[list[str]]
    highlight_cells: list[list[int]] | None = None

    @field_validator("highlight_cells")
    @classmethod
    def _validate_highlight_cells(cls, value: list[list[int]] | None) -> list[list[int]] | None:
        if value is None:
            return None
        for idx, pair in enumerate(value):
            if len(pair) != 2 or pair[0] < 0 or pair[1] < 0:
                raise ValueError(
                    f"highlight_cells[{idx}] must be [row_idx, col_idx] with non-negative ints, got {pair!r}"
                )
        return value


class HighlightAction(_StrictModel):
    type: Literal["highlight"]
    ids: list[str] = Field(min_length=1)
    style: Literal["focus", "warn", "success"]


class AnnotateAction(_StrictModel):
    type: Literal["annotate"]
    target_id: str = Field(min_length=1)
    text: str = Field(min_length=1)


LeafAction = Annotated[
    Union[AddNodeAction, ConnectAction, AddTableAction, HighlightAction, AnnotateAction],
    Field(discriminator="type"),
]


class ReplaceSimplifiedAction(_StrictModel):
    type: Literal["replace_simplified"]
    actions: list[LeafAction] = Field(min_length=1)


class OpenBranchAction(_StrictModel):
    type: Literal["open_branch"]
    title: str = Field(min_length=1)


class CloseBranchAction(_StrictModel):
    type: Literal["close_branch"]


WhiteboardAction = Annotated[
    Union[
        AddNodeAction,
        ConnectAction,
        AddTableAction,
        HighlightAction,
        AnnotateAction,
        ReplaceSimplifiedAction,
        OpenBranchAction,
        CloseBranchAction,
    ],
    Field(discriminator="type"),
]


class Beat(_StrictModel):
    beat_id: str = Field(min_length=1)
    speech_text: str = Field(min_length=1)
    pause_ms: int = Field(default=600, ge=0, le=5000)
    actions: list[WhiteboardAction]


class TutorTurn(_StrictModel):
    topic: str = Field(min_length=1)
    beats: list[Beat] = Field(min_length=1)


@dataclass(frozen=True)
class ValidationResult:
    turn: TutorTurn | None
    errors: list[str]
    had_think_leak: bool
    used_repair: bool


def get_tutor_turn_json_schema() -> dict[str, Any]:
    return TutorTurn.model_json_schema()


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


def validate_scene_references(turn: TutorTurn) -> list[str]:
    errors: list[str] = []
    canvas_stack: list[set[str]] = [set()]

    for beat in turn.beats:
        for action in beat.actions:
            if isinstance(action, OpenBranchAction):
                canvas_stack.append(set())
            elif isinstance(action, CloseBranchAction):
                if len(canvas_stack) <= 1:
                    errors.append(f"beat {beat.beat_id}: close_branch called without matching open_branch")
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


def parse_and_validate_turn(raw_text: str, reasoning_content: str = "") -> ValidationResult:
    errors: list[str] = []
    had_leak = has_think_leak(raw_text, reasoning_content)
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
            return ValidationResult(
                turn=None,
                errors=errors,
                had_think_leak=had_leak,
                used_repair=used_repair,
            )

    ref_errors = validate_scene_references(turn)
    errors.extend(ref_errors)

    for beat in turn.beats:
        if has_think_leak(beat.speech_text):
            had_leak = True
            errors.append(f"beat {beat.beat_id}: thinking leak detected inside speech_text")

    return ValidationResult(
        turn=turn if not errors else None,
        errors=errors,
        had_think_leak=had_leak,
        used_repair=used_repair,
    )
