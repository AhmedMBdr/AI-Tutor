import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { create } from "zustand";
import { saveBoard } from "../api/boards";
import {
  buildSessionWsUrl,
  createSession,
  fetchSession,
  listSessionHandoffs,
  resumeSession,
} from "../api/session";
import { TutorAudioPlayer } from "../audio/audioPlayer";
import type {
  LessonTrackItem,
  MicMode,
  PlaybackSpeed,
  SessionHandoffMeta,
  SessionLanguage,
  SessionStateSnapshot,
  TutorPlaybackStatus,
  VoiceCaptureSource,
} from "../types/session";
import type { EquationRenderMode } from "../types/system";
import { WhiteboardLayoutEngine } from "../whiteboard/layoutEngine";
import {
  getVisibleBoardSummary,
  type PointedElement,
} from "../whiteboard/pointerTracker";
import { createBeatQueue } from "./session/beatQueue";
import { createBoardSync } from "./session/boardSync";
import {
  WS_OPEN,
  createSessionRuntime,
  type StoreCtx,
} from "./session/runtime";
import { createServerMessageHandler } from "./session/serverMessages";
import { createTrackItems } from "./session/trackItems";
import { createWsClient } from "./session/wsClient";

const MIC_MODE_STORAGE_KEY = "tutor.micMode";

function readPersistedMicMode(): MicMode {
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

function writePersistedMicMode(mode: MicMode): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(MIC_MODE_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage access errors.
  }
}

function isSamePointedElement(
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

export interface WebSocketLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface SessionStoreApiDeps {
  createSession: typeof createSession;
  resumeSession: typeof resumeSession;
  listSessionHandoffs: typeof listSessionHandoffs;
  fetchSession: typeof fetchSession;
  buildSessionWsUrl: typeof buildSessionWsUrl;
  saveBoard: typeof saveBoard;
}

export interface SessionStoreDeps {
  createWebSocket?: (url: string) => WebSocketLike;
  audioPlayer?: TutorAudioPlayer;
  engine?: WhiteboardLayoutEngine;
  api?: Partial<SessionStoreApiDeps>;
}

export interface SessionStoreState {
  sessionId: string | null;
  snapshot: SessionStateSnapshot | null;
  wsConnected: boolean;
  status: TutorPlaybackStatus;
  isPaused: boolean;
  playbackSpeed: PlaybackSpeed;
  isMuted: boolean;
  micMode: MicMode;
  activeVoiceCapture: VoiceCaptureSource;
  latchedPointedElement: PointedElement | null;
  equationMode: EquationRenderMode;
  pointedElement: PointedElement | null;
  currentCaption: string;
  activeBeatId: string | null;
  activeTurnId: string | null;
  branchStack: string[];
  activeBranchTitle: string | null;
  lessonTrack: LessonTrackItem[];
  lastHandoff: SessionHandoffMeta | null;
  lastError: string | null;
  hasReplayableBeat: boolean;
  engine: WhiteboardLayoutEngine;

  attachBoardApi: (api: ExcalidrawImperativeAPI | null) => void;
  setPointedElement: (el: PointedElement | null) => void;
  setEquationMode: (mode: EquationRenderMode) => void;
  setMicMode: (mode: MicMode) => void;
  beginVoiceBargeIn: (source: "vad" | "ptt") => void;
  completeVoiceBargeIn: (audioB64: string, filename?: string) => void;
  cancelVoiceCapture: (errorMessage?: string | null) => void;
  clearLastError: () => void;

  startNewSession: (
    slug: string,
    language?: SessionLanguage,
    objectiveIndex?: number,
  ) => Promise<void>;
  resumeFromHandoff: (
    handoffFilename: string,
    overrideLanguage?: SessionLanguage,
  ) => Promise<void>;
  startObjective: (objectiveIndex?: number) => void;
  advanceToNextObjective: () => void;
  interruptAndSendText: (text: string) => void;
  requestRedrawSimpler: () => void;
  returnFromBranch: () => void;
  togglePause: () => void;
  setPlaybackSpeed: (speed: PlaybackSpeed) => void;
  toggleMute: () => void;
  replayLastBeat: () => Promise<void>;
  switchLanguageAndResume: (targetLang?: SessionLanguage) => Promise<void>;
  endSession: () => Promise<void>;
  leaveSession: () => void;
  saveCurrentBoard: (filename: string) => Promise<void>;
}

export function createSessionStore(deps: SessionStoreDeps = {}) {
  const engine = deps.engine ?? new WhiteboardLayoutEngine();
  const audioPlayer = deps.audioPlayer ?? new TutorAudioPlayer();
  const createWebSocket =
    deps.createWebSocket ??
    ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
  const api: SessionStoreApiDeps = {
    createSession,
    resumeSession,
    listSessionHandoffs,
    fetchSession,
    buildSessionWsUrl,
    saveBoard,
    ...deps.api,
  };

  const rt = createSessionRuntime();

  return create<SessionStoreState>((set, get) => {
    const ctx: StoreCtx = {
      set,
      get,
      rt,
      engine,
      audioPlayer,
      api,
      createWebSocket,
    };
    const track = createTrackItems(ctx);
    const { pushTrackItem } = track;
    const wsClient = createWsClient(ctx);
    const { sendWs, closeActiveSocket } = wsClient;
    const board = createBoardSync(ctx, track);
    const {
      syncEngineToBoard,
      serializeCurrentBoard,
      restoreSavedBoard,
      syncBranchState,
      applyBranchCloseIdempotent,
      attachBoardApi,
      setPointedElement,
      setEquationMode,
    } = board;
    const beatQueue = createBeatQueue(ctx, {
      ...track,
      ...wsClient,
      ...board,
    });
    const { cancelLocalTurn } = beatQueue;
    const { handleServerMessage } = createServerMessageHandler(ctx, {
      ...track,
      ...beatQueue,
      writePersistedMicMode,
    });

    const connectSocket = (sessionId: string) =>
      wsClient.connectSocket(sessionId, handleServerMessage);

    return {
      sessionId: null,
      snapshot: null,
      wsConnected: false,
      status: "idle",
      isPaused: false,
      playbackSpeed: audioPlayer.getPlaybackRate(),
      isMuted: audioPlayer.isMuted(),
      micMode: readPersistedMicMode(),
      activeVoiceCapture: null,
      latchedPointedElement: null,
      equationMode: engine.getEquationMode(),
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
      engine,

      attachBoardApi,
      setPointedElement,
      setEquationMode,

      setMicMode: (mode) => {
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

      beginVoiceBargeIn: (source) => {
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
        const boardSummary = getVisibleBoardSummary(engine.getElements(), {
          pointed: latchedPointedElement,
        });
        sendWs({
          type: "COMMITTED_BOARD_SYNC",
          active_canvas_ids: activeCanvasIds,
          board_summary: boardSummary,
        });
      },

      completeVoiceBargeIn: (audioB64, filename = "speech.wav") => {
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
          const boardSummary = getVisibleBoardSummary(engine.getElements(), {
            pointed,
          });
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

      cancelVoiceCapture: (errorMessage) => {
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

      clearLastError: () => set({ lastError: null }),

      startNewSession: async (slug, language, objectiveIndex) => {
        cancelLocalTurn(true);
        audioPlayer.resume();
        closeActiveSocket();
        rt.cancelledTurnIds.clear();
        engine.reset();
        syncEngineToBoard();
        set({
          lastError: null,
          currentCaption: "",
          lessonTrack: [],
          branchStack: [],
          activeBranchTitle: null,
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

      resumeFromHandoff: async (handoffFilename, overrideLanguage) => {
        cancelLocalTurn(true);
        audioPlayer.resume();
        closeActiveSocket();
        rt.cancelledTurnIds.clear();
        engine.reset();
        set({
          lastError: null,
          currentCaption: "",
          branchStack: [],
          activeBranchTitle: null,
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

      startObjective: (objectiveIndex) => {
        const snapshot = get().snapshot;
        const switchingObjective =
          typeof objectiveIndex === "number" &&
          snapshot !== null &&
          objectiveIndex !== snapshot.current_objective_index;

        cancelLocalTurn(true);
        audioPlayer.resume();
        const boardScene = switchingObjective ? serializeCurrentBoard() : undefined;
        if (switchingObjective) {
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

      interruptAndSendText: (rawText) => {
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
        const boardSummary = getVisibleBoardSummary(engine.getElements(), {
          pointed,
        });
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

      togglePause: () => {
        const nextPaused = !get().isPaused;
        if (nextPaused) {
          audioPlayer.pause();
          set({ isPaused: true, status: "paused" });
          return;
        }

        audioPlayer.resume();
        set({
          isPaused: false,
          status: get().activeBeatId
            ? "speaking"
            : get().activeTurnId
              ? "thinking"
              : "idle",
        });

        if (rt.pendingAutoNextBeat && !get().activeTurnId && get().wsConnected) {
          rt.pendingAutoNextBeat = false;
          set({ status: "thinking" });
          sendWs({ type: "NEXT_BEAT" });
        }
      },

      setPlaybackSpeed: (speed) => {
        audioPlayer.setPlaybackRate(speed);
        set({ playbackSpeed: speed });
      },

      toggleMute: () => {
        const nextMuted = !get().isMuted;
        audioPlayer.setMuted(nextMuted);
        set({ isMuted: nextMuted });
      },

      replayLastBeat: async () => {
        if (
          !audioPlayer.hasReplayableBeat() ||
          get().activeTurnId !== null ||
          rt.draining
        ) {
          return;
        }
        if (get().isPaused) {
          audioPlayer.resume();
          set({ isPaused: false });
        }
        set({ status: "speaking" });
        const result = await audioPlayer.replayLastBeat();
        if (!result.aborted && !get().activeTurnId) {
          const state = get();
          if (
            !state.isPaused &&
            rt.pendingAutoNextBeat &&
            state.wsConnected &&
            state.snapshot?.mode !== "ended" &&
            state.snapshot?.mode !== "objective_complete"
          ) {
            rt.pendingAutoNextBeat = false;
            set({ status: "thinking" });
            sendWs({ type: "NEXT_BEAT" });
            return;
          }
          set({ status: state.isPaused ? "paused" : "idle" });
        }
      },

      switchLanguageAndResume: async (targetLang) => {
        const currentLang = get().snapshot?.language ?? "en";
        const nextLang: SessionLanguage =
          targetLang ?? (currentLang === "ar-EG" ? "en" : "ar-EG");

        cancelLocalTurn(true);
        const boardScene = serializeCurrentBoard();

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

      endSession: async () => {
        cancelLocalTurn(true);
        const boardScene = serializeCurrentBoard();

        if (rt.ws && rt.ws.readyState === WS_OPEN) {
          await new Promise<void>((resolve) => {
            rt.pendingEndSessionResolve = resolve;
            sendWs({
              type: "END_SESSION",
              switch_to_language: null,
              board_scene: boardScene,
            });
          });
        }
        closeActiveSocket();
        set({
          wsConnected: false,
          activeVoiceCapture: null,
          latchedPointedElement: null,
          status: "idle",
        });
      },

      leaveSession: () => {
        cancelLocalTurn(true);
        audioPlayer.resume();
        closeActiveSocket();
        rt.cancelledTurnIds.clear();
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
        });
      },

      saveCurrentBoard: async (filename) => {
        const payload = serializeCurrentBoard();
        await api.saveBoard(
          filename,
          payload as unknown as Parameters<typeof saveBoard>[1],
        );
      },
    };
  });
}

export const useSessionStore = createSessionStore();
