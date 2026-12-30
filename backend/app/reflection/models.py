from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class BranchSummaryItem(BaseModel):
    title: str
    duration_s: float = 0.0


class QuizTelemetryBreakdown(BaseModel):
    total_attempts: int = 0
    passed_count: int = 0
    failed_count: int = 0
    teaching_style_failures: int = 0
    total_hints: int = 0
    by_source: dict[str, dict[str, int]] = Field(default_factory=dict)
    exam_slugs: list[str] = Field(default_factory=list)
    answering_style_notes: list[str] = Field(default_factory=list)


class SessionTelemetrySummary(BaseModel):
    session_id: str
    session_chain_ids: list[str] = Field(default_factory=list)
    lecture_slug: str
    lecture_title: str = ""
    language: Literal["en", "ar-EG"] = "en"
    duration_s: float = 0.0
    total_interruptions: int = 0
    triggers: dict[str, int] = Field(default_factory=dict)
    branches: list[BranchSummaryItem] = Field(default_factory=list)
    completed_objectives: list[int] = Field(default_factory=list)
    total_objectives: int = 0
    quiz: QuizTelemetryBreakdown = Field(default_factory=QuizTelemetryBreakdown)
    ambiguity_signals: list[str] = Field(default_factory=list)
    is_empty_session: bool = False


class ReflectionFeedbackQuestion(BaseModel):
    question_id: str
    prompt: str
    choices: list[str] = Field(default_factory=list)
    reason: str = ""


class ReflectSessionRequest(BaseModel):
    lecture_slug: str = Field(min_length=1)
    handoff_filename: str | None = None
    language: Literal["en", "ar-EG"] = "en"
    prior_session_ids: list[str] = Field(default_factory=list)


class ReflectSessionResponse(BaseModel):
    session_id: str
    skipped_llm: bool = False
    degraded: bool = False
    warning: str | None = None
    summary: SessionTelemetrySummary
    handoff_filename: str | None = None
    study_summary_md: str = ""
    profile_updated: bool = False
    profile_token_count: int = 0
    profile_changes: list[str] = Field(default_factory=list)
    feedback_questions: list[ReflectionFeedbackQuestion] = Field(default_factory=list)


class ReflectionFeedbackAnswer(BaseModel):
    question_id: str = Field(min_length=1)
    prompt: str = ""
    selected_choice: str = ""
    free_text: str = ""


class SubmitReflectionFeedbackRequest(BaseModel):
    answers: list[ReflectionFeedbackAnswer] = Field(default_factory=list)


class SubmitReflectionFeedbackResponse(BaseModel):
    profile_updated: bool
    profile_token_count: int
    profile_changes: list[str] = Field(default_factory=list)
