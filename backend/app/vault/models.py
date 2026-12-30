from typing import Literal

from pydantic import BaseModel, Field

AlignmentMode = Literal["none", "matched_questions", "style_only"]
VisionStatus = Literal["pending", "running", "done", "skipped", "failed"]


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


class TeachingStep(BaseModel):
    goal: str = ""
    draw: str
    say: str = ""


class ObjectiveChunk(BaseModel):
    number: int
    slug: str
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
    teaching_steps: list[TeachingStep] = Field(default_factory=list)
    misconceptions: list[str] = Field(default_factory=list)
    exam_focus: list[str] = Field(default_factory=list)
    quiz_prompt: str
    quiz_rubric: list[str] = Field(default_factory=list)
    token_count: int = 0


def sync_visual_sequence(obj: ObjectiveChunk) -> ObjectiveChunk:
    if not obj.teaching_steps:
        return obj
    step_draws = [step.draw for step in obj.teaching_steps]
    if not obj.visual_sequence:
        return obj.model_copy(update={"visual_sequence": step_draws})
    if obj.visual_sequence == step_draws:
        return obj
    rebuilt: list[TeachingStep] = []
    for idx, new_draw in enumerate(obj.visual_sequence):
        if idx < len(obj.teaching_steps) and obj.teaching_steps[idx].draw == new_draw:
            old_step = obj.teaching_steps[idx]
            rebuilt.append(TeachingStep(goal=old_step.goal, draw=new_draw, say=old_step.say))
        else:
            rebuilt.append(TeachingStep(goal="", draw=new_draw, say=""))
    return obj.model_copy(update={"teaching_steps": rebuilt})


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
    vision_status: VisionStatus = "done"
    warnings: list[str] = Field(default_factory=list)
    objectives: list[ObjectiveSummary] = Field(default_factory=list)
    exam_slug: str | None = None
    exam_title: str = ""
    exam_slugs: list[str] = Field(default_factory=list)
    exam_titles: list[str] = Field(default_factory=list)
    exam_alignment_mode: AlignmentMode = "none"
    matched_exam_question_count: int = 0


class LectureSummary(BaseModel):
    slug: str
    title: str
    source_filename: str
    objective_count: int
    diagram_count: int
    vision_status: VisionStatus = "done"
    updated_at: str
    warnings: list[str] = Field(default_factory=list)
    exam_slug: str | None = None
    exam_title: str = ""
    exam_slugs: list[str] = Field(default_factory=list)
    exam_titles: list[str] = Field(default_factory=list)
    exam_alignment_mode: AlignmentMode = "none"
    matched_exam_question_count: int = 0


class LectureDetail(BaseModel):
    index: LectureIndex
    objectives: list[ObjectiveChunk]
    diagrams: list[DiagramDescription]
