from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field

from app.vault.models import ObjectiveSummary

SessionLanguage = Literal["en", "ar-EG"]
SessionMode = Literal["idle", "main", "branch", "quiz", "objective_complete", "ended"]
InterruptionTrigger = Literal[
    "return_from_branch",
    "redraw_simpler",
    "branch_request",
    "confusion",
    "general_question",
    "quiz_hint",
    "quiz_finish",
]
HandoffReason = Literal[
    "context_budget_75pct",
    "objective_transition",
    "language_switch",
    "session_end",
    "manual",
]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class PointedContext(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    semantic_id: str = Field(
        min_length=1,
        validation_alias=AliasChoices("semantic_id", "semanticId"),
    )
    label: str = ""
    kind: str = ""


class DialogueTurn(BaseModel):
    role: Literal["user", "assistant"]
    text: str
    trigger: InterruptionTrigger | None = None
    pointed_element: PointedContext | None = None
    timestamp: str = Field(default_factory=_utc_now_iso)


class BranchRecord(BaseModel):
    branch_id: str
    title: str
    opened_at: str = Field(default_factory=_utc_now_iso)
    opened_monotonic: float = Field(default=0.0, exclude=True)
    saved_canvas_ids: list[str] = Field(default_factory=list)
    saved_board_summary: str = ""
    notes: list[str] = Field(default_factory=list)


class SessionHandoffMeta(BaseModel):
    session_id: str
    lecture_slug: str
    lecture_title: str = ""
    language: SessionLanguage = "en"
    current_objective_index: int = 0
    current_objective_number: int = 1
    completed_objective_numbers: list[int] = Field(default_factory=list)
    visual_step_index: int = 0
    mode: SessionMode = "main"
    reason: HandoffReason = "context_budget_75pct"
    handoff_filename: str = ""
    board_filename: str | None = None
    active_canvas_ids: list[str] = Field(default_factory=list)
    board_summary: str = ""
    compressed_summary: str = ""
    token_count: int = 0
    prior_session_ids: list[str] = Field(default_factory=list)
    created_at: str = Field(default_factory=_utc_now_iso)


class FigureRef(BaseModel):
    diagram_id: str
    filename: str
    asset_url: str
    caption: str = ""
    page_number: int | None = None


class SessionStateSnapshot(BaseModel):
    session_id: str
    lecture_slug: str
    lecture_title: str
    language: SessionLanguage
    mode: SessionMode
    current_objective_index: int
    current_objective_number: int
    current_objective_title: str
    total_objectives: int
    completed_objective_numbers: list[int] = Field(default_factory=list)
    visual_step_index: int = 0
    total_visual_steps: int = 0
    active_branch: BranchRecord | None = None
    branch_depth: int = 0
    active_canvas_ids: list[str] = Field(default_factory=list)
    board_summary: str = ""
    compressed_summary: str = ""
    rolling_turn_count: int = 0
    last_prompt_tokens: int = 0
    last_handoff_filename: str | None = None
    last_board_filename: str | None = None
    prior_session_ids: list[str] = Field(default_factory=list)
    active_quiz_item_id: str | None = None
    restored_board_scene: dict[str, Any] | None = None
    objectives: list[ObjectiveSummary] = Field(default_factory=list)
    lecture_figures: list[FigureRef] = Field(default_factory=list)


class CreateSessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lecture_slug: str = Field(min_length=1)
    language: SessionLanguage | None = None
    objective_index: int = Field(default=0, ge=0)


class ResumeSessionRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    handoff_filename: str = Field(min_length=1)
    override_language: SessionLanguage | None = Field(
        default=None,
        validation_alias=AliasChoices("override_language", "language"),
    )
