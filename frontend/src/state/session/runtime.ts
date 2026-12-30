import type { TutorAudioPlayer } from "../../audio/audioPlayer";
import type { Beat } from "../../types/dsl";
import type { BranchRecord, SessionLanguage } from "../../types/session";
import type { BoardAdapter } from "../../whiteboard/boardAdapter";
import type { WhiteboardLayoutEngine } from "../../whiteboard/layoutEngine";
import type {
  SessionStoreApiDeps,
  SessionStoreState,
  WebSocketLike,
} from "../sessionStore";

export const WS_OPEN = 1;
export const MAX_CANCELLED_TURN_IDS = 200;

export type StoreSet = (
  partial:
    | Partial<SessionStoreState>
    | ((state: SessionStoreState) => Partial<SessionStoreState>),
) => void;

export type StoreGet = () => SessionStoreState;

export type WorkItem =
  | { kind: "beat"; turnId: string; beat: Beat }
  | { kind: "branch_open"; turnId: string | null; branch: BranchRecord }
  | { kind: "branch_close"; turnId: string | null; branch: BranchRecord };

export interface SessionRuntime {
  ws: WebSocketLike | null;
  board: BoardAdapter | null;
  pendingRestoreScene: Record<string, unknown> | null;
  savedLessonBoardBeforeQuiz: Record<string, unknown> | null;
  quizAudioSeq: number;
  startingQuiz: boolean;
  cancelFence: number;
  trackSeq: number;
  minAcceptedTurnSeq: number;
  lastSeenTurnSeq: number;
  activeDrainId: number;
  draining: boolean;
  workQueue: WorkItem[];
  cancelledTurnIds: Set<string>;
  wsClosedBranchCountByTurn: Map<string, number>;
  turnDonePending: { turnId: string; objectiveComplete: boolean } | null;
  pendingAutoNextBeat: boolean;
  pendingLanguageSwitch: {
    targetLang: SessionLanguage;
    resolve: () => void;
    reject: (err: Error) => void;
  } | null;
  pendingEndSessionResolve: (() => void) | null;
}

export interface StoreCtx {
  set: StoreSet;
  get: StoreGet;
  rt: SessionRuntime;
  engine: WhiteboardLayoutEngine;
  audioPlayer: TutorAudioPlayer;
  api: SessionStoreApiDeps;
  createWebSocket: (url: string) => WebSocketLike;
}

export function recordCancelledTurnId(
  rt: SessionRuntime,
  turnId: string,
): void {
  if (!turnId) return;
  if (rt.cancelledTurnIds.has(turnId)) return;
  if (rt.cancelledTurnIds.size >= MAX_CANCELLED_TURN_IDS) {
    const oldest = rt.cancelledTurnIds.values().next().value;
    if (oldest !== undefined) {
      rt.cancelledTurnIds.delete(oldest);
    }
  }
  rt.cancelledTurnIds.add(turnId);
}

export function createSessionRuntime(): SessionRuntime {
  return {
    ws: null,
    board: null,
    pendingRestoreScene: null,
    savedLessonBoardBeforeQuiz: null,
    quizAudioSeq: 0,
    startingQuiz: false,
    cancelFence: 0,
    trackSeq: 0,
    minAcceptedTurnSeq: 0,
    lastSeenTurnSeq: 0,
    activeDrainId: 0,
    draining: false,
    workQueue: [],
    cancelledTurnIds: new Set<string>(),
    wsClosedBranchCountByTurn: new Map<string, number>(),
    turnDonePending: null,
    pendingAutoNextBeat: false,
    pendingLanguageSwitch: null,
    pendingEndSessionResolve: null,
  };
}
