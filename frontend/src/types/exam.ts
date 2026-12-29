export type QuizFormat = "mcq" | "short_answer" | "whiteboard_draw";

export type QuizItemSource =
  | "exam_matched"
  | "exam_style_generated"
  | "default_whiteboard";

export type AlignmentMode = "none" | "matched_questions" | "style_only";

export type ExamModeChoice = "auto" | "style_only";

export type ExamAlignMode = "auto" | "style_only" | "ignore";

export type ExamJobStage =
  | "extracting"
  | "parsing_questions"
  | "profiling_style"
  | "ready"
  | "failed";

export interface ExamOption {
  label: string;
  text: string;
}

export interface ExamQuestion {
  question_id: string;
  number: number;
  section_hint: string;
  question_type: QuizFormat;
  stem: string;
  options: ExamOption[];
  correct_answer: string;
  explanation_hint: string;
  topic_tags: string[];
}

export interface ExamStyleProfile {
  dominant_format: "mcq" | "short_answer" | "whiteboard_draw" | "mixed";
  option_count: number;
  difficulty: "recall" | "conceptual" | "applied" | "mixed";
  phrasing_style: string;
  distractor_style: string;
  has_answer_key: boolean;
  section_summary: string[];
  style_summary: string;
}

export interface ExamIndex {
  slug: string;
  title: string;
  source_filename: string;
  source_hash: string;
  question_count: number;
  has_answer_key: boolean;
  dominant_format: string;
  created_at: string;
  updated_at: string;
  warnings: string[];
}

export interface ExamDocument {
  index: ExamIndex;
  style_profile: ExamStyleProfile;
  questions: ExamQuestion[];
}

export interface ExamJobStatus {
  job_id: string;
  stage: ExamJobStage;
  progress: number;
  source_filename: string;
  exam_slug: string | null;
  question_count: number;
  warnings: string[];
  error: string | null;
}

export interface QuizItem {
  item_id: string;
  format: QuizFormat;
  source: QuizItemSource;
  exam_question_id: string | null;
  prompt: string;
  options: ExamOption[];
  correct_answer: string;
  rubric: string[];
  explanation_hint: string;
  starter_actions: Array<Record<string, unknown>>;
}

export interface LectureExamAlignment {
  exam_slug: string | null;
  exam_title: string;
  alignment_mode: AlignmentMode;
  style_summary: string;
  matched_question_ids: string[];
  objective_quizzes: Record<number, QuizItem[]>;
  updated_at: string;
}
