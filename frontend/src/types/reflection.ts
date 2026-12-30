import type { SessionLanguage } from "./session";

export interface BranchSummaryItem {
  title: string;
  duration_s: number;
}

export interface QuizTelemetryBreakdown {
  total_attempts: number;
  passed_count: number;
  failed_count: number;
  teaching_style_failures: number;
  total_hints: number;
  by_source: Record<string, Record<string, number>>;
  exam_slugs: string[];
  answering_style_notes: string[];
}

export interface SessionTelemetrySummary {
  session_id: string;
  session_chain_ids: string[];
  lecture_slug: string;
  lecture_title: string;
  language: SessionLanguage;
  duration_s: number;
  total_interruptions: number;
  triggers: Record<string, number>;
  branches: BranchSummaryItem[];
  completed_objectives: number[];
  total_objectives: number;
  quiz: QuizTelemetryBreakdown;
  ambiguity_signals: string[];
  is_empty_session: boolean;
}

export interface ReflectionFeedbackQuestion {
  question_id: string;
  prompt: string;
  choices: string[];
  reason: string;
}

export interface ReflectSessionRequest {
  lecture_slug: string;
  handoff_filename: string | null;
  language: SessionLanguage;
  prior_session_ids: string[];
}

export interface ReflectSessionResponse {
  session_id: string;
  skipped_llm: boolean;
  degraded: boolean;
  warning: string | null;
  summary: SessionTelemetrySummary;
  handoff_filename: string | null;
  study_summary_md: string;
  profile_updated: boolean;
  profile_token_count: number;
  profile_changes: string[];
  feedback_questions: ReflectionFeedbackQuestion[];
}

export interface ReflectionFeedbackAnswer {
  question_id: string;
  prompt: string;
  selected_choice: string;
  free_text: string;
}

export interface SubmitReflectionFeedbackRequest {
  answers: ReflectionFeedbackAnswer[];
}

export interface SubmitReflectionFeedbackResponse {
  profile_updated: boolean;
  profile_token_count: number;
  profile_changes: string[];
}
