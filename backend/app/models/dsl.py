from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
import json
import re
from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

NodeKind = Literal["box", "ellipse", "diamond", "code", "equation", "note"]
ZoneName = Literal["header", "left", "center", "right", "bottom"]
HighlightStyle = Literal["focus", "warn", "success"]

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

_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_STRAY_THINK_TAG_RE = re.compile(r"</?think>", re.IGNORECASE)
_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL | re.IGNORECASE)
_COORD_KEYS = ("x", "y", "width", "height")


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AddNodeAction(_StrictModel):
    type: Literal["add_node"]
    id: str = Field(min_length=1)
    kind: NodeKind
    label: str = Field(min_length=1)
    content: str | None = None
    zone: ZoneName | None = None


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
    style: HighlightStyle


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
class StrictValidationResult:
    turn: TutorTurn | None
    errors: list[str]
    had_think_leak: bool
    used_repair: bool


@dataclass(frozen=True)
class SanitizedTurnResult:
    turn: TutorTurn | None
    warnings: list[str]
    dropped_actions: int
    had_think_leak: bool
    used_repair: bool
    final_canvas_ids: list[str]
    final_branch_depth: int


def get_tutor_turn_json_schema() -> dict[str, Any]:
    return TutorTurn.model_json_schema()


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
        raw_headers = action_dict.get("headers")
        raw_rows = action_dict.get("rows")
        if isinstance(raw_headers, list) and raw_headers and isinstance(raw_rows, list):
            n_cols = len(raw_headers)
            fixed_rows: list[list[str]] = []
            for r_idx, row in enumerate(raw_rows):
                if not isinstance(row, list):
                    warnings.append(
                        f"beat {beat_id}: table {action_dict.get('id')!r} row {r_idx} is not a list; replaced with empty row"
                    )
                    fixed_rows.append([""] * n_cols)
                    continue
                str_row = [str(cell) for cell in row]
                if len(str_row) < n_cols:
                    warnings.append(
                        f"beat {beat_id}: table {action_dict.get('id')!r} row {r_idx} padded from {len(str_row)} to {n_cols} cols"
                    )
                    str_row = str_row + [""] * (n_cols - len(str_row))
                elif len(str_row) > n_cols:
                    warnings.append(
                        f"beat {beat_id}: table {action_dict.get('id')!r} row {r_idx} truncated from {len(str_row)} to {n_cols} cols"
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
                        and isinstance(pair[0], int)
                        and not isinstance(pair[0], bool)
                        and isinstance(pair[1], int)
                        and not isinstance(pair[1], bool)
                        and 0 <= pair[0] < n_rows
                        and 0 <= pair[1] < n_cols
                    ):
                        valid_hl.append([pair[0], pair[1]])
                    else:
                        warnings.append(
                            f"beat {beat_id}: table {action_dict.get('id')!r} dropped out-of-bounds highlight_cell {pair!r}"
                        )
                action_dict["highlight_cells"] = valid_hl or None

    model_map: dict[str, type[BaseModel]] = {
        "add_node": AddNodeAction,
        "connect": ConnectAction,
        "add_table": AddTableAction,
        "highlight": HighlightAction,
        "annotate": AnnotateAction,
    }
    model_cls = model_map.get(str(action_type))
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
            warnings.append(
                f"beat {beat_id}: dropped connect referencing unknown id(s) {missing}"
            )
            return None, 1
        return action, 0

    if isinstance(action, HighlightAction):
        valid_ids = [target for target in action.ids if target in current_ids]
        dropped_ids = [target for target in action.ids if target not in current_ids]
        if dropped_ids:
            warnings.append(
                f"beat {beat_id}: highlight dropped unknown id(s) {dropped_ids}"
            )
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
    if isinstance(raw_pause, int) and not isinstance(raw_pause, bool):
        pause_ms = max(0, min(5000, raw_pause))
    else:
        pause_ms = 600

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
            cleaned_action = _strip_coord_keys(raw_action, beat_id, warnings)
            try:
                branch_action = OpenBranchAction.model_validate(cleaned_action)
            except ValidationError as exc:
                warnings.append(
                    f"beat {beat_id}: dropped invalid open_branch: {exc.errors()[0]['msg']}"
                )
                dropped_actions += 1
                continue
            canvas_stack.append(set())
            clean_actions.append(branch_action)
        elif action_type == "close_branch":
            cleaned_action = _strip_coord_keys(raw_action, beat_id, warnings)
            try:
                close_action = CloseBranchAction.model_validate(cleaned_action)
            except ValidationError as exc:
                warnings.append(
                    f"beat {beat_id}: dropped invalid close_branch: {exc.errors()[0]['msg']}"
                )
                dropped_actions += 1
                continue
            if len(canvas_stack) <= 1:
                warnings.append(
                    f"beat {beat_id}: dropped close_branch at branch_depth=0"
                )
                dropped_actions += 1
                continue
            canvas_stack.pop()
            clean_actions.append(close_action)
        elif action_type == "replace_simplified":
            cleaned_action = _strip_coord_keys(raw_action, beat_id, warnings)
            inner_raw = cleaned_action.get("actions")
            if not isinstance(inner_raw, list) or not inner_raw:
                warnings.append(
                    f"beat {beat_id}: dropped replace_simplified with empty actions"
                )
                dropped_actions += 1
                continue
            new_ids: set[str] = set()
            valid_leaves: list[LeafAction] = []
            for inner_item in inner_raw:
                leaf, dropped = _sanitize_leaf_action(
                    inner_item, new_ids, beat_id, warnings
                )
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
            leaf, dropped = _sanitize_leaf_action(
                raw_action, canvas_stack[-1], beat_id, warnings
            )
            dropped_actions += dropped
            if leaf is not None:
                clean_actions.append(leaf)

    return (
        Beat(
            beat_id=beat_id,
            speech_text=speech_text,
            pause_ms=pause_ms,
            actions=clean_actions,
        ),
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

    if parse_error is not None or not isinstance(parsed, dict):
        warnings.append(f"Failed to parse TutorTurn JSON: {parse_error or 'root must be a JSON object'}")
        return SanitizedTurnResult(
            turn=None,
            warnings=warnings,
            dropped_actions=0,
            had_think_leak=had_think_leak,
            used_repair=used_repair,
            final_canvas_ids=sorted(canvas_stack[-1]),
            final_branch_depth=len(canvas_stack) - 1,
        )

    raw_topic = parsed.get("topic")
    if isinstance(raw_topic, str) and raw_topic.strip():
        topic = raw_topic.strip()
    else:
        topic = "Whiteboard Lesson"
        warnings.append("Missing or invalid topic; defaulted to 'Whiteboard Lesson'")

    raw_beats = parsed.get("beats")
    if not isinstance(raw_beats, list) or not raw_beats:
        warnings.append("Missing or empty beats list in TutorTurn")
        return SanitizedTurnResult(
            turn=None,
            warnings=warnings,
            dropped_actions=0,
            had_think_leak=had_think_leak,
            used_repair=used_repair,
            final_canvas_ids=sorted(canvas_stack[-1]),
            final_branch_depth=len(canvas_stack) - 1,
        )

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
        return SanitizedTurnResult(
            turn=None,
            warnings=warnings,
            dropped_actions=dropped_actions,
            had_think_leak=had_think_leak,
            used_repair=used_repair,
            final_canvas_ids=sorted(canvas_stack[-1]),
            final_branch_depth=len(canvas_stack) - 1,
        )

    return SanitizedTurnResult(
        turn=TutorTurn(topic=topic, beats=clean_beats),
        warnings=warnings,
        dropped_actions=dropped_actions,
        had_think_leak=had_think_leak,
        used_repair=used_repair,
        final_canvas_ids=sorted(canvas_stack[-1]),
        final_branch_depth=len(canvas_stack) - 1,
    )
