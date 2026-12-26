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
import type { Beat, WhiteboardAction } from "../types/dsl";
import type {
  BranchRecord,
  ClientWsMessage,
  LessonTrackItem,
  MicMode,
  PlaybackSpeed,
  ServerWsMessage,
  SessionHandoffMeta,
  SessionLanguage,
  SessionStateSnapshot,
  TutorPlaybackStatus,
  VoiceCaptureSource,
} from "../types/session";
import type { EquationRenderMode } from "../types/system";
import {
  WhiteboardLayoutEngine,
  scrollIfOutsideViewport,
} from "../whiteboard/layoutEngine";
import {
  getVisibleBoardSummary,
  type PointedElement,
} from "../whiteboard/pointerTracker";
import {
  restoreBoardFromExcalidraw,
  serializeBoardToExcalidraw,
} from "../whiteboard/sceneSerializer";

const MAX_TRACK_ITEMS = 80;
const WS_OPEN = 1;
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

type WorkItem =
  | { kind: "beat"; turnId: string; beat: Beat }
  | { kind: "branch_open"; turnId: string | null; branch: BranchRecord }
  | { kind: "branch_close"; turnId: string | null; branch: BranchRecord };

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

function nowIso(): string {
  return new Date().toISOString();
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

  let ws: WebSocketLike | null = null;
  let boardApi: ExcalidrawImperativeAPI | null = null;
  let cancelFence = 0;
  let trackSeq = 0;
  let draining = false;
  let workQueue: WorkItem[] = [];
  let cancelledTurnIds = new Set<string>();
  const wsClosedBranchCountByTurn = new Map<string, number>();
  let turnDonePending: { turnId: string; objectiveComplete: boolean } | null = null;
  let pendingAutoNextBeat = false;
  let pendingLanguageSwitch: {
    targetLang: SessionLanguage;
    resolve: () => void;
    reject: (err: Error) => void;
  } | null = null;
  let pendingEndSessionResolve: (() => void) | null = null;

  const pushTrackItem = (
    set: (
      fn: (state: SessionStoreState) => Partial<SessionStoreState>,
    ) => void,
    item: Omit<LessonTrackItem, "id" | "timestamp">,
  ) => {
    trackSeq += 1;
    const entry: LessonTrackItem = {
      ...item,
      id: `trk-${trackSeq}`,
      timestamp: nowIso(),
    };
    set((state) => {
      const next = [...state.lessonTrack, entry];
      return {
        lessonTrack:
          next.length > MAX_TRACK_ITEMS
            ? next.slice(next.length - MAX_TRACK_ITEMS)
            : next,
      };
    });
  };

  const sendWs = (msg: ClientWsMessage): boolean => {
    if (!ws || ws.readyState !== WS_OPEN) {
      return false;
    }
    ws.send(JSON.stringify(msg));
    return true;
  };

  const syncEngineToBoard = (
    filesToAdd: ReturnType<WhiteboardLayoutEngine["getFiles"]>[string][] = [],
    newElements: ReturnType<WhiteboardLayoutEngine["getElements"]> = [],
  ) => {
    if (!boardApi) {
      return;
    }
    if (filesToAdd.length > 0 && typeof boardApi.addFiles === "function") {
      boardApi.addFiles(filesToAdd);
    }
    boardApi.updateScene({ elements: engine.getElements() });
    if (
      newElements.length > 0 &&
      typeof boardApi.getAppState === "function" &&
      typeof boardApi.scrollToContent === "function"
    ) {
      scrollIfOutsideViewport(boardApi, newElements);
    }
  };

  const serializeCurrentBoard = (): Record<string, unknown> => {
    const elements = boardApi?.getSceneElements?.() ?? engine.getElements();
    const appState = boardApi?.getAppState?.() ?? {};
    const files = boardApi?.getFiles?.() ?? engine.getFiles();
    return serializeBoardToExcalidraw(elements, appState, files, {
      excludeDeleted: true,
    }) as unknown as Record<string, unknown>;
  };

  const restoreSavedBoard = (rawScene: Record<string, unknown> | null) => {
    if (!rawScene) {
      return;
    }
    const restored = restoreBoardFromExcalidraw(rawScene);
    engine.loadSnapshot({
      elements: restored.elements,
      files: restored.files,
    });
    syncEngineToBoard(Object.values(restored.files));
  };

  const closeActiveSocket = () => {
    if (ws) {
      const current = ws;
      ws = null;
      current.onopen = null;
      current.onmessage = null;
      current.onerror = null;
      current.onclose = null;
      try {
        current.close();
      } catch {
        // Ignore already-closed sockets.
      }
    }
    if (pendingLanguageSwitch) {
      const pending = pendingLanguageSwitch;
      pendingLanguageSwitch = null;
      pending.reject(new Error("Session closed"));
    }
    if (pendingEndSessionResolve) {
      const resolve = pendingEndSessionResolve;
      pendingEndSessionResolve = null;
      resolve();
    }
  };

  return create<SessionStoreState>((set, get) => {
    const syncBranchState = () => {
      const titles = engine.getBranchTitles();
      set({
        branchStack: titles,
        activeBranchTitle: titles.length > 0 ? titles[titles.length - 1]! : null,
      });
    };

    const cancelLocalTurn = (recordTurnId = true) => {
      const currentTurnId = get().activeTurnId;
      if (recordTurnId && currentTurnId) {
        cancelledTurnIds.add(currentTurnId);
      }
      cancelFence += 1;
      workQueue = [];
      wsClosedBranchCountByTurn.clear();
      turnDonePending = null;
      pendingAutoNextBeat = false;
      audioPlayer.stopAll();
      set({ activeTurnId: null, activeBeatId: null });
    };

    const applyBranchOpenIdempotent = async (title: string) => {
      const titles = engine.getBranchTitles();
      if (titles.length > 0 && titles[titles.length - 1] === title) {
        return;
      }
      const res = await engine.applyActions([{ type: "open_branch", title }]);
      syncEngineToBoard(res.filesToAdd, res.newElements);
      syncBranchState();
      pushTrackItem(set, {
        kind: "branch_open",
        text: `Branch: ${title}`,
        branchTitle: title,
        inBranch: true,
      });
    };

    const applyBranchCloseIdempotent = async (title?: string): Promise<boolean> => {
      const titles = engine.getBranchTitles();
      if (titles.length === 0) {
        return false;
      }
      if (title && titles[titles.length - 1] !== title) {
        return false;
      }
      const closingTitle = title ?? titles[titles.length - 1]!;
      const res = await engine.applyActions([{ type: "close_branch" }]);
      syncEngineToBoard(res.filesToAdd, res.newElements);
      syncBranchState();
      pushTrackItem(set, {
        kind: "branch_close",
        text: `Returned from ${closingTitle}`,
        branchTitle: closingTitle,
        inBranch: false,
      });
      return true;
    };

    const maybeFinishTurn = () => {
      const pending = turnDonePending;
      if (!pending || draining || workQueue.length > 0) {
        return;
      }
      if (pending.turnId !== get().activeTurnId) {
        return;
      }
      turnDonePending = null;
      set({ activeTurnId: null, activeBeatId: null });

      if (pending.objectiveComplete) {
        set({ status: "idle" });
        return;
      }

      const state = get();
      if (state.snapshot?.mode === "ended" || state.snapshot?.mode === "objective_complete") {
        set({ status: "idle" });
        return;
      }

      if (state.isPaused) {
        pendingAutoNextBeat = true;
        set({ status: "paused" });
        return;
      }

      if (state.wsConnected) {
        set({ status: "thinking" });
        sendWs({ type: "NEXT_BEAT" });
      } else {
        set({ status: "idle" });
      }
    };

    const drainWorkQueue = async () => {
      if (draining) {
        return;
      }
      draining = true;
      const myFence = cancelFence;

      try {
        while (workQueue.length > 0 && myFence === cancelFence) {
          const item = workQueue.shift()!;
          if (item.turnId && cancelledTurnIds.has(item.turnId)) {
            continue;
          }

          if (item.kind === "branch_open") {
            await applyBranchOpenIdempotent(item.branch.title);
            continue;
          }

          if (item.kind === "branch_close") {
            const closed = await applyBranchCloseIdempotent(item.branch.title);
            if (closed && item.turnId) {
              wsClosedBranchCountByTurn.set(
                item.turnId,
                (wsClosedBranchCountByTurn.get(item.turnId) ?? 0) + 1,
              );
            }
            continue;
          }

          // Beat execution: filter redundant open_branch/close_branch actions
          // so WS branch events and DSL actions never double-push/pop.
          const { beat, turnId } = item;
          if (turnId !== get().activeTurnId || myFence !== cancelFence) {
            break;
          }

          const filteredActions: WhiteboardAction[] = [];
          const simulatedStack = [...engine.getBranchTitles()];
          let wsCloseCredits = wsClosedBranchCountByTurn.get(turnId) ?? 0;
          let openedBranchTitle: string | null = null;
          let closedBranchTitle: string | null = null;

          for (const action of beat.actions) {
            if (action.type === "open_branch") {
              if (
                simulatedStack.length > 0 &&
                simulatedStack[simulatedStack.length - 1] === action.title
              ) {
                continue;
              }
              simulatedStack.push(action.title);
              openedBranchTitle = action.title;
            } else if (action.type === "close_branch") {
              if (wsCloseCredits > 0) {
                wsCloseCredits -= 1;
                continue;
              }
              if (simulatedStack.length === 0) {
                continue;
              }
              closedBranchTitle = simulatedStack.pop() ?? null;
            }
            filteredActions.push(action);
          }
          wsClosedBranchCountByTurn.delete(turnId);

          const layoutResult = await engine.applyActions(filteredActions);
          if (myFence !== cancelFence || turnId !== get().activeTurnId) {
            break;
          }

          syncEngineToBoard(layoutResult.filesToAdd, layoutResult.newElements);
          syncBranchState();

          if (openedBranchTitle) {
            pushTrackItem(set, {
              kind: "branch_open",
              text: `Branch: ${openedBranchTitle}`,
              branchTitle: openedBranchTitle,
              inBranch: true,
            });
          }
          if (closedBranchTitle) {
            pushTrackItem(set, {
              kind: "branch_close",
              text: `Returned from ${closedBranchTitle}`,
              branchTitle: closedBranchTitle,
              inBranch: false,
            });
          }

          const inBranch = engine.getBranchTitles().length > 0;
          set({
            activeBeatId: beat.beat_id,
            currentCaption: beat.speech_text,
            status: get().isPaused ? "paused" : "speaking",
          });
          pushTrackItem(set, {
            kind: "beat",
            text: beat.speech_text,
            beatId: beat.beat_id,
            language: get().snapshot?.language,
            inBranch,
          });

          const playResult = await audioPlayer.playBeatSpeech(
            beat.beat_id,
            beat.speech_text,
            beat.pause_ms ?? 0,
          );
          if (myFence !== cancelFence || playResult.aborted) {
            break;
          }
          set({ hasReplayableBeat: audioPlayer.hasReplayableBeat() });
        }
      } finally {
        draining = false;
      }

      if (myFence === cancelFence) {
        maybeFinishTurn();
      }
    };

    const handleServerMessage = (msg: ServerWsMessage) => {
      switch (msg.type) {
        case "SESSION_STATE": {
          const prevObj = get().snapshot?.current_objective_number;
          set({ snapshot: msg.snapshot });
          if (
            msg.snapshot.current_objective_number !== prevObj &&
            msg.snapshot.current_objective_title
          ) {
            pushTrackItem(set, {
              kind: "objective",
              text: `${msg.snapshot.current_objective_number}. ${msg.snapshot.current_objective_title}`,
              objectiveNumber: msg.snapshot.current_objective_number,
            });
          }
          if (msg.snapshot.mode === "ended") {
            set({ status: "idle" });
          }
          return;
        }

        case "VOICE_TRANSCRIPT": {
          const text = msg.text.trim();
          if (text) {
            pushTrackItem(set, {
              kind: "user",
              text,
              language: msg.language,
              inBranch: engine.getBranchTitles().length > 0,
            });
          }
          return;
        }

        case "TURN_STARTED": {
          if (cancelledTurnIds.has(msg.turn_id)) {
            return;
          }
          if (get().activeVoiceCapture !== null) {
            cancelledTurnIds.add(msg.turn_id);
            return;
          }
          turnDonePending = null;
          set((state) => ({
            activeTurnId: msg.turn_id,
            status: state.isPaused ? "paused" : "thinking",
            snapshot:
              state.snapshot && typeof msg.prompt_tokens === "number"
                ? { ...state.snapshot, last_prompt_tokens: msg.prompt_tokens }
                : state.snapshot,
          }));
          return;
        }

        case "BEAT_ACTIONS": {
          if (
            cancelledTurnIds.has(msg.turn_id) ||
            get().activeTurnId !== msg.turn_id
          ) {
            return;
          }
          workQueue.push({
            kind: "beat",
            turnId: msg.turn_id,
            beat: msg.beat,
          });
          void drainWorkQueue();
          return;
        }

        case "TTS_AUDIO_CHUNK": {
          if (
            cancelledTurnIds.has(msg.turn_id) ||
            get().activeTurnId !== msg.turn_id
          ) {
            return;
          }
          audioPlayer.enqueueChunk({
            beatId: msg.beat_id,
            audioB64: msg.audio_b64,
            mediaType: msg.media_type,
            chunkIndex: msg.chunk_index,
          });
          return;
        }

        case "BEAT_DONE": {
          if (
            cancelledTurnIds.has(msg.turn_id) ||
            get().activeTurnId !== msg.turn_id
          ) {
            return;
          }
          audioPlayer.markBeatAudioComplete(msg.beat_id);
          return;
        }

        case "TURN_DONE": {
          if (
            cancelledTurnIds.has(msg.turn_id) ||
            get().activeTurnId !== msg.turn_id
          ) {
            return;
          }
          turnDonePending = {
            turnId: msg.turn_id,
            objectiveComplete: msg.objective_complete,
          };
          maybeFinishTurn();
          return;
        }

        case "TURN_CANCELLED": {
          cancelledTurnIds.add(msg.turn_id);
          if (get().activeTurnId === msg.turn_id) {
            cancelLocalTurn(false);
            set({ status: get().isPaused ? "paused" : "idle" });
          }
          return;
        }

        case "BRANCH_OPENED": {
          if (msg.turn_id && cancelledTurnIds.has(msg.turn_id)) {
            return;
          }
          if (
            msg.turn_id &&
            get().activeTurnId !== null &&
            get().activeTurnId !== msg.turn_id
          ) {
            return;
          }
          workQueue.push({
            kind: "branch_open",
            turnId: msg.turn_id ?? null,
            branch: msg.branch,
          });
          void drainWorkQueue();
          return;
        }

        case "BRANCH_CLOSED": {
          if (msg.turn_id && cancelledTurnIds.has(msg.turn_id)) {
            return;
          }
          if (
            msg.turn_id &&
            get().activeTurnId !== null &&
            get().activeTurnId !== msg.turn_id
          ) {
            return;
          }
          workQueue.push({
            kind: "branch_close",
            turnId: msg.turn_id ?? null,
            branch: msg.branch,
          });
          void drainWorkQueue();
          return;
        }

        case "HANDOFF_WRITTEN": {
          set({ lastHandoff: msg.handoff });
          pushTrackItem(set, {
            kind: "handoff",
            text: `Handoff saved: ${msg.handoff.handoff_filename}`,
          });

          if (pendingLanguageSwitch) {
            const pending = pendingLanguageSwitch;
            pendingLanguageSwitch = null;
            const targetLang = msg.switch_to_language ?? pending.targetLang;
            void get()
              .resumeFromHandoff(msg.handoff.handoff_filename, targetLang)
              .then(pending.resolve, pending.reject);
            return;
          }

          if (pendingEndSessionResolve) {
            const resolve = pendingEndSessionResolve;
            pendingEndSessionResolve = null;
            resolve();
          }
          return;
        }

        case "ERROR": {
          if (msg.turn_id && cancelledTurnIds.has(msg.turn_id)) {
            return;
          }
          if (msg.code === "tts_unavailable") {
            set({
              lastError: msg.message,
              status: msg.recoverable === false ? "error" : get().status,
            });
            return;
          }
          if (msg.code === "stt_not_installed") {
            if (get().activeTurnId !== null) {
              cancelLocalTurn(true);
            }
            writePersistedMicMode("off");
            const hintMessage = /install|download/i.test(msg.message)
              ? msg.message
              : `${msg.message} (Install the local faster-whisper model or use text input.)`;
            set({
              micMode: "off",
              activeVoiceCapture: null,
              latchedPointedElement: null,
              activeTurnId: null,
              lastError: hintMessage,
              status:
                msg.recoverable === false
                  ? "error"
                  : get().isPaused
                    ? "paused"
                    : "idle",
            });
            return;
          }
          if (
            msg.code === "empty_transcript" ||
            msg.code === "invalid_audio" ||
            msg.code === "stt_unavailable"
          ) {
            if (get().activeTurnId !== null) {
              cancelLocalTurn(true);
            }
            set({
              activeVoiceCapture: null,
              latchedPointedElement: null,
              activeTurnId: null,
              lastError: msg.message,
              status:
                msg.recoverable === false
                  ? "error"
                  : get().isPaused
                    ? "paused"
                    : "idle",
            });
            return;
          }
          const hadActiveTurn = get().activeTurnId !== null;
          if (hadActiveTurn) {
            cancelLocalTurn(true);
          }
          set({
            activeVoiceCapture: null,
            latchedPointedElement: null,
            lastError: msg.message,
            activeTurnId: null,
            status: msg.recoverable === false || hadActiveTurn ? "error" : "idle",
          });
          return;
        }

        case "QUIZ_STARTED":
        case "QUIZ_RESULT":
          return;
      }
    };

    const connectSocket = (sessionId: string) => {
      closeActiveSocket();
      const url = api.buildSessionWsUrl(sessionId);
      const socket = createWebSocket(url);
      ws = socket;

      socket.onopen = () => {
        if (ws !== socket) {
          return;
        }
        set({ wsConnected: true });
      };

      socket.onmessage = (event) => {
        if (ws !== socket) {
          return;
        }
        try {
          const parsed = JSON.parse(event.data) as ServerWsMessage;
          handleServerMessage(parsed);
        } catch {
          set({ lastError: "Malformed WebSocket message received from tutor." });
        }
      };

      socket.onerror = () => {
        if (ws !== socket) {
          return;
        }
        set({ lastError: "WebSocket connection error." });
      };

      socket.onclose = () => {
        if (ws !== socket) {
          return;
        }
        ws = null;
        set((state) => ({
          wsConnected: false,
          activeVoiceCapture: null,
          latchedPointedElement: null,
          status: state.activeVoiceCapture !== null ? "idle" : state.status,
        }));
        if (pendingLanguageSwitch) {
          const pending = pendingLanguageSwitch;
          pendingLanguageSwitch = null;
          pending.reject(
            new Error("WebSocket closed before language switch handoff completed."),
          );
        }
        if (pendingEndSessionResolve) {
          const resolve = pendingEndSessionResolve;
          pendingEndSessionResolve = null;
          resolve();
        }
      };
    };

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

      attachBoardApi: (apiRef) => {
        boardApi = apiRef;
        if (boardApi && engine.getElements().length > 0) {
          syncEngineToBoard(Object.values(engine.getFiles()));
        }
      },

      setPointedElement: (el) => set({ pointedElement: el }),

      setEquationMode: (mode) => {
        engine.setEquationMode(mode);
        set({ equationMode: mode });
      },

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

        if (get().activeTurnId !== null || draining || workQueue.length > 0) {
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
        cancelledTurnIds.clear();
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
        cancelledTurnIds.clear();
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

        pushTrackItem(set, {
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

        if (pendingAutoNextBeat && !get().activeTurnId && get().wsConnected) {
          pendingAutoNextBeat = false;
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
          draining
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
            pendingAutoNextBeat &&
            state.wsConnected &&
            state.snapshot?.mode !== "ended" &&
            state.snapshot?.mode !== "objective_complete"
          ) {
            pendingAutoNextBeat = false;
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

        if (!ws || ws.readyState !== WS_OPEN) {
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
          pendingLanguageSwitch = { targetLang: nextLang, resolve, reject };
          const sent = sendWs({
            type: "END_SESSION",
            switch_to_language: nextLang,
            board_scene: boardScene,
          });
          if (!sent) {
            pendingLanguageSwitch = null;
            reject(new Error("Failed to send END_SESSION for language switch."));
          }
        });
      },

      endSession: async () => {
        cancelLocalTurn(true);
        const boardScene = serializeCurrentBoard();

        if (ws && ws.readyState === WS_OPEN) {
          await new Promise<void>((resolve) => {
            pendingEndSessionResolve = resolve;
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
        cancelledTurnIds.clear();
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
