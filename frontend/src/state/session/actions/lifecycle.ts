import type { SessionLanguage } from "../../../types/session";
import type { BeatQueue } from "../beatQueue";
import type { BoardSync } from "../boardSync";
import { WS_OPEN, type StoreCtx } from "../runtime";
import type { WsClient } from "../wsClient";

export interface EndedSessionInfo {
  sessionId: string;
  lectureSlug: string;
  handoffFilename: string | null;
  language: SessionLanguage;
  priorSessionIds: string[];
}

export type LifecycleActionDeps = Pick<BeatQueue, "cancelLocalTurn"> &
  Pick<WsClient, "sendWs" | "closeActiveSocket"> &
  Pick<
    BoardSync,
    | "clearPendingRestore"
    | "syncEngineToBoard"
    | "serializeCurrentBoard"
    | "restoreSavedBoard"
    | "syncBranchState"
  > & {
    connectSocket: (sessionId: string) => void;
  };

export function createLifecycleActions(
  ctx: Pick<StoreCtx, "set" | "get" | "rt" | "engine" | "audioPlayer" | "api">,
  deps: LifecycleActionDeps,
) {
  const { set, get, rt, engine, audioPlayer, api } = ctx;
  const {
    cancelLocalTurn,
    sendWs,
    closeActiveSocket,
    connectSocket,
    clearPendingRestore,
    syncEngineToBoard,
    serializeCurrentBoard,
    restoreSavedBoard,
    syncBranchState,
  } = deps;

  return {
    clearLastError: () => set({ lastError: null }),

    startNewSession: async (
      slug: string,
      language?: SessionLanguage,
      objectiveIndex?: number,
    ) => {
      cancelLocalTurn(true);
      audioPlayer.resume();
      closeActiveSocket();
      rt.cancelledTurnIds.clear();
      rt.savedLessonBoardBeforeQuiz = null;
      rt.board?.setDrawingMode(false);
      clearPendingRestore();
      engine.reset();
      syncEngineToBoard();
      set({
        lastError: null,
        currentCaption: "",
        lessonTrack: [],
        branchStack: [],
        activeBranchTitle: null,
        quiz: null,
        status: "idle",
        isPaused: false,
        activeVoiceCapture: null,
        latchedPointedElement: null,
        wsConnected: false,
      });

      try {
        const snapshot = await api.createSession({
          lecture_slug: slug,
          language,
          objective_index: objectiveIndex,
        });
        set({ sessionId: snapshot.session_id, snapshot });
        connectSocket(snapshot.session_id);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to start session";
        set({ lastError: message, status: "error" });
        throw err;
      }
    },

    resumeFromHandoff: async (
      handoffFilename: string,
      overrideLanguage?: SessionLanguage,
    ) => {
      cancelLocalTurn(true);
      audioPlayer.resume();
      closeActiveSocket();
      rt.cancelledTurnIds.clear();
      rt.savedLessonBoardBeforeQuiz = null;
      rt.board?.setDrawingMode(false);
      clearPendingRestore();
      engine.reset();
      set({
        lastError: null,
        currentCaption: "",
        branchStack: [],
        activeBranchTitle: null,
        quiz: null,
        status: "idle",
        isPaused: false,
        activeVoiceCapture: null,
        latchedPointedElement: null,
        wsConnected: false,
      });

      try {
        const snapshot = await api.resumeSession({
          handoff_filename: handoffFilename,
          override_language: overrideLanguage,
        });
        set({ sessionId: snapshot.session_id, snapshot });
        restoreSavedBoard(snapshot.restored_board_scene);
        syncBranchState();
        connectSocket(snapshot.session_id);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to resume session";
        set({ lastError: message, status: "error" });
        throw err;
      }
    },

    switchLanguageAndResume: async (targetLang?: SessionLanguage) => {
      const currentLang = get().snapshot?.language ?? "en";
      const nextLang: SessionLanguage =
        targetLang ?? (currentLang === "ar-EG" ? "en" : "ar-EG");

      cancelLocalTurn(true);
      const boardScene =
        rt.savedLessonBoardBeforeQuiz ?? serializeCurrentBoard();
      rt.savedLessonBoardBeforeQuiz = null;
      rt.board?.setDrawingMode(false);
      if (get().quiz !== null) {
        set({ quiz: null });
      }

      if (!rt.ws || rt.ws.readyState !== WS_OPEN) {
        const handoffFilename =
          get().lastHandoff?.handoff_filename ??
          get().snapshot?.last_handoff_filename;
        if (handoffFilename) {
          await get().resumeFromHandoff(handoffFilename, nextLang);
          return;
        }
        throw new Error("Cannot switch language: no active session connection.");
      }

      await new Promise<void>((resolve, reject) => {
        rt.pendingLanguageSwitch = { targetLang: nextLang, resolve, reject };
        const sent = sendWs({
          type: "END_SESSION",
          switch_to_language: nextLang,
          board_scene: boardScene,
        });
        if (!sent) {
          rt.pendingLanguageSwitch = null;
          reject(new Error("Failed to send END_SESSION for language switch."));
        }
      });
    },

    endSession: async (): Promise<EndedSessionInfo | null> => {
      const before = get();
      const wsOpen = Boolean(rt.ws && rt.ws.readyState === WS_OPEN);
      if (
        rt.pendingEndSessionResolve !== null ||
        (!wsOpen && before.snapshot?.mode === "ended")
      ) {
        return null;
      }

      const sessionId = before.sessionId ?? before.snapshot?.session_id ?? null;
      const lectureSlug = before.snapshot?.lecture_slug ?? null;
      const language: SessionLanguage = before.snapshot?.language ?? "en";
      const snapshotPriorIds = [...(before.snapshot?.prior_session_ids ?? [])];

      cancelLocalTurn(true);
      const boardScene =
        rt.savedLessonBoardBeforeQuiz ?? serializeCurrentBoard();
      rt.savedLessonBoardBeforeQuiz = null;
      rt.board?.setDrawingMode(false);
      if (get().quiz !== null) {
        set({ quiz: null });
      }

      if (wsOpen) {
        await new Promise<void>((resolve) => {
          rt.pendingEndSessionResolve = resolve;
          sendWs({
            type: "END_SESSION",
            switch_to_language: null,
            board_scene: boardScene,
          });
        });
      }
      const lastHandoff = get().lastHandoff;
      const currentHandoff =
        sessionId && lastHandoff?.session_id === sessionId ? lastHandoff : null;
      const handoffFilename =
        currentHandoff?.handoff_filename ??
        get().snapshot?.last_handoff_filename ??
        null;
      const priorSessionIds =
        snapshotPriorIds.length > 0
          ? snapshotPriorIds
          : [...(currentHandoff?.prior_session_ids ?? [])];

      closeActiveSocket();
      set((state) => ({
        wsConnected: false,
        activeVoiceCapture: null,
        latchedPointedElement: null,
        quiz: null,
        status: "idle",
        snapshot: state.snapshot
          ? {
              ...state.snapshot,
              mode: "ended",
              last_handoff_filename:
                handoffFilename ?? state.snapshot.last_handoff_filename,
            }
          : null,
      }));

      if (!sessionId || !lectureSlug) {
        return null;
      }
      return {
        sessionId,
        lectureSlug,
        handoffFilename,
        language,
        priorSessionIds,
      };
    },

    leaveSession: () => {
      cancelLocalTurn(true);
      audioPlayer.resume();
      closeActiveSocket();
      rt.cancelledTurnIds.clear();
      rt.savedLessonBoardBeforeQuiz = null;
      rt.board?.setDrawingMode(false);
      clearPendingRestore();
      engine.reset();
      syncEngineToBoard();
      set({
        sessionId: null,
        snapshot: null,
        wsConnected: false,
        status: "idle",
        isPaused: false,
        activeVoiceCapture: null,
        latchedPointedElement: null,
        pointedElement: null,
        currentCaption: "",
        activeBeatId: null,
        activeTurnId: null,
        branchStack: [],
        activeBranchTitle: null,
        lessonTrack: [],
        lastHandoff: null,
        lastError: null,
        hasReplayableBeat: false,
        quiz: null,
      });
    },

    saveCurrentBoard: async (filename: string) => {
      const payload = serializeCurrentBoard();
      await api.saveBoard(
        filename,
        payload as unknown as Parameters<StoreCtx["api"]["saveBoard"]>[1],
      );
    },
  };
}
