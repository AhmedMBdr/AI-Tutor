from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from app.vault.models import AlignmentMode, DiagramDescription

QuizFormat = Literal["mcq", "short_answer", "whiteboard_draw"]
QuizItemSource = Literal["exam_matched", "exam_style_generated", "default_whiteboard"]


class ExamOption(BaseModel):
    label: str
    text: str


class ExamQuestion(BaseModel):
    question_id: str
    number: int
    section_hint: str = ""
    question_type: QuizFormat = "mcq"
    stem: str
    options: list[ExamOption] = Field(default_factory=list)
    correct_answer: str = ""
    explanation_hint: str = ""
    topic_tags: list[str] = Field(default_factory=list)
    figure_refs: list[str] = Field(default_factory=list)
    source_exam_slug: str | None = None


class ExamStyleProfile(BaseModel):
    dominant_format: Literal["mcq", "short_answer", "whiteboard_draw", "mixed"] = "mcq"
    option_count: int = 4
    difficulty: Literal["recall", "conceptual", "applied", "mixed"] = "conceptual"
    phrasing_style: str = ""
    distractor_style: str = ""
    has_answer_key: bool = False
    section_summary: list[str] = Field(default_factory=list)
    style_summary: str = ""
    covered_chapters: list[int] = Field(default_factory=list)
    excluded_chapters: list[int] = Field(default_factory=list)


class ExamIndex(BaseModel):
    slug: str
    title: str
    source_filename: str
    source_hash: str
    question_count: int = 0
    diagram_count: int = 0
    has_answer_key: bool = False
    dominant_format: str = "mcq"
    created_at: str
    updated_at: str
    warnings: list[str] = Field(default_factory=list)


class ExamDocument(BaseModel):
    index: ExamIndex
    style_profile: ExamStyleProfile
    questions: list[ExamQuestion] = Field(default_factory=list)
    diagrams: list[DiagramDescription] = Field(default_factory=list)


class QuizItem(BaseModel):
    item_id: str
    format: QuizFormat
    source: QuizItemSource
    exam_question_id: str | None = None
    source_exam_slug: str | None = None
    prompt: str
    options: list[ExamOption] = Field(default_factory=list)
    correct_answer: str = ""
    rubric: list[str] = Field(default_factory=list)
    explanation_hint: str = ""
    starter_actions: list[dict[str, Any]] = Field(default_factory=list)
    figure_urls: list[str] = Field(default_factory=list)
    figure_captions: list[str] = Field(default_factory=list)


class LectureExamAlignment(BaseModel):
    exam_slug: str | None = None
    exam_title: str = ""
    exam_slugs: list[str] = Field(default_factory=list)
    exam_titles: list[str] = Field(default_factory=list)
    alignment_mode: AlignmentMode = "none"
    style_summary: str = ""
    matched_question_ids: list[str] = Field(default_factory=list)
    objective_quizzes: dict[int, list[QuizItem]] = Field(default_factory=dict)
    updated_at: str = ""
