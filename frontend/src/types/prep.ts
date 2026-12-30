import type { AlignmentMode } from "./exam";

export type OcrModeChoice = "standard" | "scanned_arabic" | "force_ocr";

export type VisionStatus = "pending" | "running" | "done" | "skipped" | "failed";

export type VisionModeChoice =
  | "auto"
  | "local_llama_vision"
  | "openai_compatible_vision"
  | "gemini_free_vision"
  | "skip";

export type PrepStage =
  | "extracting"
  | "describing_diagrams"
  | "aligning_exam"
  | "building_objectives"
  | "ready"
  | "failed";

export interface PrepJobStatus {
  job_id: string;
  stage: PrepStage;
  progress: number;
  source_filename: string;
  lecture_slug: string | null;
  warnings: string[];
  error: string | null;
  ocr_engine_used: string;
  peak_rss_mb: number | null;
  vision_status?: VisionStatus;
  stage_timings_ms?: Record<string, number>;
}

export interface DiagramDescription {
  diagram_id: string;
  filename: string;
  page_number: number | null;
  caption: string;
  status: "grounded" | "vision_skipped";
  summary: string;
  components: string[];
  relationships: string[];
  labels: string[];
  skip_reason: string;
}

export interface ObjectiveSummary {
  number: number;
  slug: string;
  filename: string;
  title: string;
  token_count: number;
  source_pages: number[];
}

export interface TeachingStep {
  goal: string;
  draw: string;
  say: string;
}

export interface ObjectiveChunk {
  number: number;
  slug: string;
  title: string;
  source_pages: number[];
  why_it_matters?: string;
  intuition?: string;
  prerequisites?: string[];
  concepts_md: string;
  worked_example?: string;
  code_and_equations: string[];
  diagram_refs: string[];
  visual_sequence: string[];
  teaching_steps?: TeachingStep[];
  misconceptions?: string[];
  exam_focus?: string[];
  quiz_prompt: string;
  quiz_rubric: string[];
  token_count: number;
}

export interface LectureIndex {
  slug: string;
  title: string;
  source_filename: string;
  source_hash: string;
  created_at: string;
  updated_at: string;
  ocr_mode: string;
  ocr_engine_used: string;
  diagram_count: number;
  vision_status?: VisionStatus;
  warnings: string[];
  objectives: ObjectiveSummary[];
  exam_slug?: string | null;
  exam_title?: string;
  exam_slugs?: string[];
  exam_titles?: string[];
  exam_alignment_mode?: AlignmentMode;
  matched_exam_question_count?: number;
}

export interface LectureSummary {
  slug: string;
  title: string;
  source_filename: string;
  objective_count: number;
  diagram_count: number;
  vision_status?: VisionStatus;
  updated_at: string;
  warnings: string[];
  exam_slug?: string | null;
  exam_title?: string;
  exam_slugs?: string[];
  exam_titles?: string[];
  exam_alignment_mode?: AlignmentMode;
  matched_exam_question_count?: number;
}

export interface LectureDetail {
  index: LectureIndex;
  objectives: ObjectiveChunk[];
  diagrams: DiagramDescription[];
}

export interface ObjectiveUpdateRequest {
  title: string;
  source_pages: number[];
  why_it_matters?: string;
  intuition?: string;
  prerequisites?: string[];
  concepts_md: string;
  worked_example?: string;
  code_and_equations: string[];
  diagram_refs: string[];
  visual_sequence: string[];
  misconceptions?: string[];
  quiz_prompt: string;
  quiz_rubric: string[];
}

export interface ActiveLesson {
  slug: string;
  title: string;
  language: "en" | "ar-EG";
}
