from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator

if TYPE_CHECKING:
    from app.models.dsl_sanitizer import (
        SanitizedTurnResult,
        StrictValidationResult,
        extract_json_object,
        repair_json_text,
        sanitize_single_beat,
        sanitize_tutor_turn,
        strip_think_tags,
        validate_scene_references,
        validate_tutor_turn_strict,
    )

NodeKind = Literal["box", "ellipse", "diamond", "code", "equation", "note"]
ZoneName = Literal["header", "left", "center", "right", "bottom"]
HighlightStyle = Literal["focus", "warn", "success"]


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


class RenderMermaidAction(_StrictModel):
    type: Literal["render_mermaid"]
    id: str = Field(min_length=1)
    code: str = Field(min_length=1)
    label: str | None = None
    zone: ZoneName | None = None


class ShowFigureAction(_StrictModel):
    type: Literal["show_figure"]
    id: str = Field(min_length=1)
    figure_id: str = Field(min_length=1)
    label: str | None = None
    zone: ZoneName | None = None


LeafAction = Annotated[
    Union[
        AddNodeAction,
        ConnectAction,
        AddTableAction,
        HighlightAction,
        AnnotateAction,
        RenderMermaidAction,
        ShowFigureAction,
    ],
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
        RenderMermaidAction,
        ShowFigureAction,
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


def get_tutor_turn_json_schema() -> dict[str, Any]:
    return TutorTurn.model_json_schema()


_SANITIZER_EXPORTS = frozenset(
    {
        "SanitizedTurnResult",
        "StrictValidationResult",
        "_parse_json_resilient",
        "_sanitize_leaf_action",
        "_strip_coord_keys",
        "_strip_trailing_commas",
        "_validate_leaf_action",
        "extract_json_object",
        "repair_json_text",
        "sanitize_single_beat",
        "sanitize_tutor_turn",
        "strip_think_tags",
        "validate_scene_references",
        "validate_tutor_turn_strict",
    }
)


def __getattr__(name: str) -> Any:
    if name in _SANITIZER_EXPORTS:
        from app.models import dsl_sanitizer

        value = getattr(dsl_sanitizer, name)
        globals()[name] = value
        return value
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


__all__ = [
    "AddNodeAction",
    "AddTableAction",
    "AnnotateAction",
    "Beat",
    "CloseBranchAction",
    "ConnectAction",
    "HighlightAction",
    "HighlightStyle",
    "LeafAction",
    "NodeKind",
    "OpenBranchAction",
    "RenderMermaidAction",
    "ReplaceSimplifiedAction",
    "SanitizedTurnResult",
    "ShowFigureAction",
    "StrictValidationResult",
    "TutorTurn",
    "WhiteboardAction",
    "ZoneName",
    "extract_json_object",
    "get_tutor_turn_json_schema",
    "repair_json_text",
    "sanitize_single_beat",
    "sanitize_tutor_turn",
    "strip_think_tags",
    "validate_scene_references",
    "validate_tutor_turn_strict",
]
