import type { Beat } from "./dsl";
import type { TurnTimings } from "../state/session/turnTelemetry";
import type { ObjectiveSummary } from "./prep";
import type { QuizClientWsMessage, QuizServerWsMessage } from "./quiz";

export type { TurnTimings } from "../state/session/turnTelemetry";
export type { QuizClientWsMessage, QuizServerWsMessage } from "./quiz";

export type SessionLanguage = "en" | "ar-EG";

export type SessionMode =
  | "idle"
  | "main"
  | "branch"
  | "quiz"
  | "objective_complete"
  | "ended";

export type MicMode = "off" | "auto-vad";

export type VoiceCaptureSource = "vad" | "ptt" | null;

export type TutorPlaybackStatus =
  | "idle"
  | "thinking"
  | "speaking"
  | "paused"
  | "listening"
  | "error";

export type PlaybackSpeed = 0.75 | 1 | 1.25 | 1.5 | 1.75;

export type InterruptionTrigger =
  | "return_from_branch"
  | "redraw_simpler"
  | "branch_request"
  | "confusion"
  | "general_question"
  | "quiz_hint"
  | "quiz_finish";

export type HandoffReason =
  | "context_budget_75pct"
  | "objective_transition"
  | "language_switch"
  | "session_end"
  | "manual";

export interface PointedContextPayload {
  semantic_id: string;
  label: string;
  kind: string;
}

export interface BranchRecord {
  branch_id: string;
  title: string;
  opened_at: string;
  saved_canvas_ids: string[];
  saved_board_summary: string;
  notes: string[];
}

export interface SessionHandoffMeta {
  session_id: string;
  lecture_slug: string;
  lecture_title: string;
  language: SessionLanguage;
  current_objective_index: number;
  current_objective_number: number;
  completed_objective_numbers: number[];
  visual_step_index: number;
  mode: SessionMode;
  reason: HandoffReason;
  handoff_filename: string;
  board_filename: string | null;
  active_canvas_ids: string[];
  board_summary: string;
  compressed_summary: string;
  token_count: number;
  created_at: string;
  prior_session_ids?: string[];
}

export interface FigureRef {
  diagram_id: string;
  filename: string;
  asset_url: string;
  caption: string;
  page_number: number | null;
}

export interface SessionStateSnapshot {
  session_id: string;
  lecture_slug: string;
  lecture_title: string;
  language: SessionLanguage;
  mode: SessionMode;
  current_objective_index: number;
  current_objective_number: number;
  current_objective_title: string;
  total_objectives: number;
  completed_objective_numbers: number[];
  visual_step_index: number;
  total_visual_steps: number;
  active_branch: BranchRecord | null;
  branch_depth: number;
  active_canvas_ids: string[];
  board_summary: string;
  compressed_summary: string;
  rolling_turn_count: number;
  last_prompt_tokens: number;
  last_handoff_filename: string | null;
  last_board_filename: string | null;
  restored_board_scene: Record<string, unknown> | null;
  objectives: ObjectiveSummary[];
  lecture_figures?: FigureRef[];
  prior_session_ids?: string[];
}

export type LessonTrackItemKind =
  | "objective"
  | "beat"
  | "user"
  | "branch_open"
  | "branch_close"
  | "handoff";

export interface LessonTrackItem {
  id: string;
  kind: LessonTrackItemKind;
  text: string;
  timestamp: string;
  beatId?: string;
  branchTitle?: string;
  objectiveNumber?: number;
  language?: SessionLanguage;
  inBranch?: boolean;
}

export type ClientWsMessage =
  | {
      type: "START_OBJECTIVE";
      objective_index?: number;
      board_scene?: Record<string, unknown> | null;
    }
  | { type: "NEXT_BEAT" }
  | {
      type: "USER_TEXT";
      text: string;
      pointed_element?: PointedContextPayload | null;
    }
  | {
      type: "USER_VOICE_AUDIO";
      audio_b64: string;
      filename?: string;
      pointed_element?: PointedContextPayload | null;
    }
  | { type: "CANCEL_TURN" }
  | {
      type: "COMMITTED_BOARD_SYNC";
      active_canvas_ids: string[];
      board_summary: string;
    }
  | { type: "RETURN_FROM_BRANCH" }
  | QuizClientWsMessage
  | {
      type: "END_SESSION";
      switch_to_language?: SessionLanguage | null;
      board_scene?: Record<string, unknown> | null;
    };

type WithOptionalTurnSeq<T> = T extends { type: string }
  ? T & { turn_seq?: number }
  : T;

export type ServerWsMessage = WithOptionalTurnSeq<
  | { type: "SESSION_STATE"; snapshot: SessionStateSnapshot }
  | {
      type: "VOICE_TRANSCRIPT";
      text: string;
      language: SessionLanguage;
      duration_s?: number | null;
    }
  | {
      type: "TURN_STARTED";
      turn_id: string;
      turn_kind?: string;
      trigger?: InterruptionTrigger | null;
      prompt_tokens?: number;
    }
  | {
      type: "BEAT_ACTIONS";
      turn_id: string;
      beat_id: string;
      beat_index?: number;
      beat: Beat;
    }
  | {
      type: "TTS_AUDIO_CHUNK";
      turn_id: string;
      beat_id: string;
      chunk_index?: number;
      media_type: string;
      voice?: string;
      audio_b64: string;
    }
  | {
      type: "BEAT_DONE";
      turn_id: string;
      beat_id: string;
      beat_index?: number;
    }
  | {
      type: "TURN_DONE";
      turn_id: string;
      committed_beat_count: number;
      objective_complete: boolean;
      had_think_leak?: boolean;
      timings?: TurnTimings;
    }
  | { type: "TURN_CANCELLED"; turn_id: string }
  | { type: "BRANCH_OPENED"; turn_id?: string; branch: BranchRecord }
  | {
      type: "BRANCH_CLOSED";
      turn_id?: string;
      branch: BranchRecord;
      duration_s?: number;
    }
  | {
      type: "HANDOFF_WRITTEN";
      handoff: SessionHandoffMeta;
      switch_to_language?: SessionLanguage | null;
    }
  | QuizServerWsMessage
  | {
      type: "ERROR";
      turn_id?: string;
      code: string;
      message: string;
      recoverable?: boolean;
    }
>;
