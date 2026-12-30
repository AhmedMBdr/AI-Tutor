from typing import Literal

from pydantic import BaseModel, Field

from app.vault.models import VisionStatus

OcrModeChoice = Literal["standard", "scanned_arabic", "force_ocr"]
ExamModeChoice = Literal["auto", "style_only"]
ExamAlignMode = Literal["auto", "style_only", "ignore"]
VisionModeChoice = Literal[
    "auto",
    "local_llama_vision",
    "openai_compatible_vision",
    "gemini_free_vision",
    "skip",
]
PrepStage = Literal[
    "extracting",
    "describing_diagrams",
    "aligning_exam",
    "building_objectives",
    "ready",
    "failed",
]


class ExtractedDiagram(BaseModel):
    diagram_id: str
    filename: str
    page_number: int | None = None
    caption: str = ""


class ExtractionResult(BaseModel):
    markdown: str
    diagrams: list[ExtractedDiagram] = Field(default_factory=list)
    page_count: int = 0
    ocr_engine_used: str = ""
    worker_pid: int | None = None
    peak_rss_mb: float | None = None
    dropped_diagram_count: int = 0
    extract_ms: float | None = None
    figure_filter_ms: float | None = None


class PrepJobStatus(BaseModel):
    job_id: str
    stage: PrepStage
    progress: float
    source_filename: str
    lecture_slug: str | None = None
    warnings: list[str] = Field(default_factory=list)
    error: str | None = None
    ocr_engine_used: str = ""
    peak_rss_mb: float | None = None
    vision_status: VisionStatus = "pending"
    stage_timings_ms: dict[str, float] = Field(default_factory=dict)


class ObjectiveUpdateRequest(BaseModel):
    title: str
    source_pages: list[int] = Field(default_factory=list)
    why_it_matters: str = ""
    intuition: str = ""
    prerequisites: list[str] = Field(default_factory=list)
    concepts_md: str
    worked_example: str = ""
    code_and_equations: list[str] = Field(default_factory=list)
    diagram_refs: list[str] = Field(default_factory=list)
    visual_sequence: list[str] = Field(default_factory=list)
    misconceptions: list[str] = Field(default_factory=list)
    quiz_prompt: str
    quiz_rubric: list[str] = Field(default_factory=list)


class AlignExamRequest(BaseModel):
    exam_slug: str | None = None
    exam_slugs: list[str] = Field(default_factory=list)
    mode: ExamAlignMode = "auto"
