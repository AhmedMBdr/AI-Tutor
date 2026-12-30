import { getVisibleBoardSummary } from "../../../whiteboard/pointerTracker";
import { appendQuizStudentSummary } from "./voice";
import type { BeatQueue } from "../beatQueue";
import type { BoardSync } from "../boardSync";
import type { StoreCtx } from "../runtime";
import type { TrackItems } from "../trackItems";
import type { WsClient } from "../wsClient";

export type LessonActionDeps = Pick<TrackItems, "pushTrackItem"> &
  Pick<WsClient, "sendWs"> &
  Pick<BeatQueue, "cancelLocalTurn"> &
  Pick<
    BoardSync,
    | "clearPendingRestore"
    | "restoreSavedBoard"
    | "syncEngineToBoard"
    | "serializeCurrentBoard"
    | "syncBranchState"
    | "applyBranchCloseIdempotent"
  >;

export function createLessonActions(
  ctx: Pick<StoreCtx, "set" | "get" | "rt" | "engine" | "audioPlayer">,
  deps: LessonActionDeps,
) {
  const { set, get, rt, engine, audioPlayer } = ctx;
  const {
    pushTrackItem,
    sendWs,
    cancelLocalTurn,
    clearPendingRestore,
    restoreSavedBoard,
    syncEngineToBoard,
    serializeCurrentBoard,
    syncBranchState,
    applyBranchCloseIdempotent,
  } = deps;

  return {
    startObjective: (objectiveIndex?: number) => {
      const snapshot = get().snapshot;
      const switchingObjective =
        typeof objectiveIndex === "number" &&
        snapshot !== null &&
        objectiveIndex !== snapshot.current_objective_index;

      cancelLocalTurn(true);
      audioPlayer.resume();
      const savedLessonBoard = rt.savedLessonBoardBeforeQuiz;
      if (get().quiz !== null || savedLessonBoard !== null) {
        rt.savedLessonBoardBeforeQuiz = null;
        rt.board?.setDrawingMode(false);
        if (!switchingObjective && savedLessonBoard !== null) {
          restoreSavedBoard(savedLessonBoard);
        }
      }
      const boardScene = switchingObjective
        ? (savedLessonBoard ?? serializeCurrentBoard())
        : undefined;
      if (switchingObjective) {
        clearPendingRestore();
        engine.reset();
        syncEngineToBoard();
        syncBranchState();
      }
      set({
        activeVoiceCapture: null,
        latchedPointedElement: null,
        status: "thinking",
        isPaused: false,
        lastError: null,
        quiz: null,
      });
      sendWs({
        type: "START_OBJECTIVE",
        objective_index: objectiveIndex,
        board_scene: boardScene,
      });
    },

    advanceToNextObjective: () => {
      const snapshot = get().snapshot;
      if (!snapshot) {
        return;
      }
      const nextIndex = snapshot.current_objective_index + 1;
      if (nextIndex >= snapshot.total_objectives) {
        void get().endSession();
        return;
      }
      get().startObjective(nextIndex);
    },

    interruptAndSendText: (rawText: string) => {
      if (get().quiz?.submitting) {
        return;
      }
      const text = rawText.trim();
      if (!text) {
        return;
      }
      const pointed = get().pointedElement;

      // Immediately silence active audio and discard all unplayed queued beats.
      cancelLocalTurn(true);
      sendWs({ type: "CANCEL_TURN" });

      // Sync ONLY committed beats currently rendered on the whiteboard.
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

      pushTrackItem({
        kind: "user",
        text,
        inBranch: engine.getBranchTitles().length > 0,
      });

      set({
        activeVoiceCapture: null,
        latchedPointedElement: null,
        status: "thinking",
        isPaused: false,
        lastError: null,
      });
      audioPlayer.resume();

      sendWs({
        type: "USER_TEXT",
        text,
        pointed_element: pointed
          ? {
              semantic_id: pointed.semanticId,
              label: pointed.label,
              kind: pointed.kind,
            }
          : null,
      });
    },

    requestRedrawSimpler: () => {
      get().interruptAndSendText("Please redraw this simpler.");
    },

    returnFromBranch: () => {
      cancelLocalTurn(true);
      if (engine.getBranchTitles().length > 0) {
        void applyBranchCloseIdempotent();
      }
      set({
        activeVoiceCapture: null,
        latchedPointedElement: null,
        status: "idle",
      });
      sendWs({ type: "RETURN_FROM_BRANCH" });
    },
  };
}
