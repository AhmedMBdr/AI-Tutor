import type { QuizUiState } from "../../../types/quiz";
import type { MicMode } from "../../../types/session";
import type { BoardAdapter } from "../../../whiteboard/boardAdapter";
import {
  getVisibleBoardSummary,
  type PointedElement,
} from "../../../whiteboard/pointerTracker";
import type { BeatQueue } from "../beatQueue";
import type { StoreCtx } from "../runtime";
import type { WsClient } from "../wsClient";

export const MIC_MODE_STORAGE_KEY = "tutor.micMode";

export function readPersistedMicMode(): MicMode {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(MIC_MODE_STORAGE_KEY) === "auto-vad"
        ? "auto-vad"
        : "off";
    }
  } catch {
    // Ignore storage access errors.
  }
  return "off";
}

export function writePersistedMicMode(mode: MicMode): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(MIC_MODE_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage access errors.
  }
}

export function isSamePointedElement(
  a: PointedElement | null,
  b: PointedElement | null,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    a.semanticId === b.semanticId &&
    a.label === b.label &&
    a.kind === b.kind
  );
}

export function appendQuizStudentSummary(
  baseSummary: string,
  quiz: QuizUiState | null,
  board: BoardAdapter | null,
): string {
  if (quiz?.activeItem?.format !== "whiteboard_draw" || !board) {
    return baseSummary;
  }
  const studentEls = board.getStudentElements();
  if (studentEls.length === 0) {
    return baseSummary;
  }
  const items = studentEls
    .slice(0, 12)
    .map((el) => {
      const label = el.text.trim();
      return label ? `${el.type}("${label}")` : el.type;
    })
    .join(", ");
  const extra = `Student drawing (${studentEls.length} elements): ${items}`;
  return baseSummary ? `${baseSummary}\n${extra}` : extra;
}

export type VoiceActionDeps = Pick<BeatQueue, "cancelLocalTurn"> &
  Pick<WsClient, "sendWs">;

export function createVoiceActions(
  ctx: Pick<StoreCtx, "set" | "get" | "rt" | "engine" | "audioPlayer">,
  deps: VoiceActionDeps,
) {
  const { set, get, rt, engine, audioPlayer } = ctx;
  const { cancelLocalTurn, sendWs } = deps;

  return {
    setMicMode: (mode: MicMode) => {
      writePersistedMicMode(mode);
      set((state) => {
        if (mode === "off" && state.activeVoiceCapture === "vad") {
          return {
            micMode: mode,
            activeVoiceCapture: null,
            latchedPointedElement: null,
            status: state.status === "listening" ? "idle" : state.status,
          };
        }
        return { micMode: mode };
      });
    },

    beginVoiceBargeIn: (source: "vad" | "ptt") => {
      if (get().quiz?.submitting) {
        return;
      }
      if (get().activeVoiceCapture === source && get().status === "listening") {
        return;
      }
      const latchedPointedElement =
        get().pointedElement ?? get().latchedPointedElement;

      cancelLocalTurn(true);
      set({
        activeVoiceCapture: source,
        latchedPointedElement,
        status: "listening",
        isPaused: false,
        lastError: null,
      });

      sendWs({ type: "CANCEL_TURN" });
      const activeCanvasIds = engine.getNodes().map((n) => n.semanticId);
      const boardSummary = appendQuizStudentSummary(
        getVisibleBoardSummary(engine.getElements(), {
          pointed: latchedPointedElement,
        }),
        get().quiz,
        rt.board,
      );
      sendWs({
        type: "COMMITTED_BOARD_SYNC",
        active_canvas_ids: activeCanvasIds,
        board_summary: boardSummary,
      });
    },

    completeVoiceBargeIn: (audioB64: string, filename = "speech.wav") => {
      const trimmedAudio = audioB64.trim();
      if (!trimmedAudio) {
        get().cancelVoiceCapture(null);
        return;
      }
      const speechStartPointed = get().latchedPointedElement;
      const pointed = get().pointedElement ?? speechStartPointed;

      if (get().activeTurnId !== null || rt.draining || rt.workQueue.length > 0) {
        cancelLocalTurn(true);
        sendWs({ type: "CANCEL_TURN" });
      }

      if (!isSamePointedElement(pointed, speechStartPointed)) {
        const activeCanvasIds = engine.getNodes().map((n) => n.semanticId);
        const boardSummary = appendQuizStudentSummary(
          getVisibleBoardSummary(engine.getElements(), {
            pointed,
          }),
          get().quiz,
          rt.board,
        );
        sendWs({
          type: "COMMITTED_BOARD_SYNC",
          active_canvas_ids: activeCanvasIds,
          board_summary: boardSummary,
        });
      }

      set({
        activeVoiceCapture: null,
        latchedPointedElement: null,
        status: "thinking",
        isPaused: false,
        lastError: null,
      });
      audioPlayer.resume();

      sendWs({
        type: "USER_VOICE_AUDIO",
        audio_b64: trimmedAudio,
        filename,
        pointed_element: pointed
          ? {
              semantic_id: pointed.semanticId,
              label: pointed.label,
              kind: pointed.kind,
            }
          : null,
      });
    },

    cancelVoiceCapture: (errorMessage?: string | null) => {
      set((state) => ({
        activeVoiceCapture: null,
        latchedPointedElement: null,
        status:
          state.status === "error"
            ? "error"
            : state.isPaused
              ? "paused"
              : state.activeBeatId
                ? "speaking"
                : state.activeTurnId
                  ? "thinking"
                  : "idle",
        lastError:
          typeof errorMessage === "string" && errorMessage.length > 0
            ? errorMessage
            : state.lastError,
      }));
    },
  };
}
