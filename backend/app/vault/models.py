from typing import Literal

from pydantic import BaseModel, Field


class DiagramDescription(BaseModel):
    diagram_id: str
    filename: str
    page_number: int | None = None
    caption: str = ""
    status: Literal["grounded", "vision_skipped"] = "grounded"
    summary: str = ""
    components: list[str] = Field(default_factory=list)
    relationships: list[str] = Field(default_factory=list)
    labels: list[str] = Field(default_factory=list)
    skip_reason: str = ""


class ObjectiveChunk(BaseModel):
    number: int
    slug: str
    title: str
    source_pages: list[int] = Field(default_factory=list)
    concepts_md: str
    code_and_equations: list[str] = Field(default_factory=list)
    diagram_refs: list[str] = Field(default_factory=list)
    visual_sequence: list[str] = Field(default_factory=list)
    quiz_prompt: str
    quiz_rubric: list[str] = Field(default_factory=list)
    token_count: int = 0


class ObjectiveSummary(BaseModel):
    number: int
    slug: str
    filename: str
    title: str
    token_count: int
    source_pages: list[int] = Field(default_factory=list)


class LectureIndex(BaseModel):
    slug: str
    title: str
    source_filename: str
    source_hash: str
    created_at: str
    updated_at: str
    ocr_mode: str = "standard"
    ocr_engine_used: str = ""
    diagram_count: int = 0
    warnings: list[str] = Field(default_factory=list)
    objectives: list[ObjectiveSummary] = Field(default_factory=list)


class LectureSummary(BaseModel):
    slug: str
    title: str
    source_filename: str
    objective_count: int
    diagram_count: int
    updated_at: str
    warnings: list[str] = Field(default_factory=list)


class LectureDetail(BaseModel):
    index: LectureIndex
    objectives: list[ObjectiveChunk]
    diagrams: list[DiagramDescription]
