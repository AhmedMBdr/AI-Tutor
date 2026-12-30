import type { WhiteboardAction } from "./dsl";
import type { AlignmentMode, ExamOption, QuizFormat, QuizItemSource } from "./exam";
import type { StudentBoardElement } from "../whiteboard/boardAdapter";

export type QuizGradedVia = "answer_key" | "text_rubric" | "vision" | "verbal_fallback";

export interface ClientQuizItem {
  item_id: string;
  format: QuizFormat;
  source: QuizItemSource;
  exam_question_id: string | null;
  source_exam_slug?: string | null;
  prompt: string;
  options: ExamOption[];
  rubric: string[];
  explanation_hint: string;
  starter_actions: WhiteboardAction[];
  figure_urls?: string[];
  figure_captions?: string[];
}

export interface QuizGradeResultPayload {
  item_id: string;
  passed: boolean;
  feedback: string;
  correct_answer?: string | null;
  mistake_notes: string[];
  board_actions: WhiteboardAction[];
  graded_via: QuizGradedVia;
  answering_style_notes?: string;
  hints_used: number;
  attempt_number: number;
  can_retry: boolean;
  has_next_item: boolean;
  next_index: number | null;
}

export interface QuizVerbalFallbackState {
  itemId: string;
  reason: string;
  prompt: string;
}

export interface QuizUiState {
  objectiveNumber: number;
  items: ClientQuizItem[];
  currentIndex: number;
  activeItem: ClientQuizItem | null;
  visionAvailable: boolean;
  examAlignmentMode: AlignmentMode;
  examTitle: string;
  lessonBoardFilename: string | null;
  selectedOption: string;
  textAnswer: string;
  submitting: boolean;
  lastResult: QuizGradeResultPayload | null;
  verbalFallback: QuizVerbalFallbackState | null;
  passedItemIds: string[];
}

export type QuizClientWsMessage =
  | {
      type: "START_QUIZ";
      board_scene?: Record<string, unknown> | null;
      format_override?: "whiteboard_draw" | null;
    }
  | {
      type: "SUBMIT_QUIZ";
      item_id: string;
      selected_option?: string | null;
      text_answer?: string | null;
      canvas_png_b64?: string | null;
      student_elements?: StudentBoardElement[] | null;
      verbal_walkthrough?: string | null;
    }
  | { type: "RETRY_QUIZ_ITEM" }
  | { type: "NEXT_QUIZ_ITEM" }
  | { type: "EXIT_QUIZ" };

export type QuizServerWsMessage =
  | {
      type: "QUIZ_STARTED";
      objective_number: number;
      quiz_prompt: string;
      items: ClientQuizItem[];
      current_index: number;
      vision_available: boolean;
      exam_alignment_mode: AlignmentMode;
      exam_title: string;
      lesson_board_filename: string | null;
    }
  | {
      type: "QUIZ_ITEM_READY";
      objective_number: number;
      item: ClientQuizItem;
      current_index: number;
      total_items: number;
      is_retry: boolean;
    }
  | { type: "QUIZ_FINISH_REQUESTED"; item_id: string; transcript: string; source: "voice" | "text" }
  | { type: "QUIZ_NEEDS_VERBAL_WALKTHROUGH"; item_id: string; reason: string; prompt: string }
  | ({ type: "QUIZ_RESULT" } & QuizGradeResultPayload)
  | { type: "QUIZ_FEEDBACK_AUDIO"; item_id: string; media_type: string; voice?: string; audio_b64: string }
  | {
      type: "QUIZ_CLOSED";
      objective_number: number;
      passed_count: number;
      total_count: number;
      restore_board_filename: string | null;
    };
