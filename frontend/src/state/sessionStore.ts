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
import type { QuizUiState } from "../types/quiz";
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
import type { BoardAdapter } from "../whiteboard/boardAdapter";
import { WhiteboardLayoutEngine } from "../whiteboard/layoutEngine";
import type { PointedElement } from "../whiteboard/pointerTracker";
import { createLessonActions } from "./session/actions/lesson";
import {
  createLifecycleActions,
  type EndedSessionInfo,
} from "./session/actions/lifecycle";

export type { EndedSessionInfo };
import { createPlaybackActions } from "./session/actions/playback";
import { createQuizActions } from "./session/actions/quiz";
import {
  createVoiceActions,
  readPersistedMicMode,
  writePersistedMicMode,
} from "./session/actions/voice";
import { createBeatQueue } from "./session/beatQueue";
import {
  createBoardSync,
  createLectureFigureLoader,
} from "./session/boardSync";
import { createSessionRuntime, type StoreCtx } from "./session/runtime";
import { createServerMessageHandler } from "./session/serverMessages";
import { createTrackItems } from "./session/trackItems";
import { createWsClient } from "./session/wsClient";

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
  quiz: QuizUiState | null;
  engine: WhiteboardLayoutEngine;
  board: BoardAdapter | null;

  attachBoard: (board: BoardAdapter | null) => void;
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
  endSession: () => Promise<EndedSessionInfo | null>;
  leaveSession: () => void;
  saveCurrentBoard: (filename: string) => Promise<void>;
  startQuiz: (formatOverride?: "whiteboard_draw") => void;
  setQuizSelectedOption: (option: string) => void;
  setQuizTextAnswer: (text: string) => void;
  submitQuizAnswer: (input?: {
    selectedOption?: string;
    textAnswer?: string;
  }) => void;
  submitQuizDrawing: () => Promise<void>;
  submitVerbalWalkthrough: (walkthroughText: string) => void;
  retryQuizItem: () => void;
  nextQuizItem: () => void;
  exitQuiz: () => void;
}

export function createSessionStore(deps: SessionStoreDeps = {}) {
  let getStateRef: (() => SessionStoreState) | null = null;
  const engine =
    deps.engine ??
    new WhiteboardLayoutEngine({
      loadFigureImage: createLectureFigureLoader(
        () => getStateRef?.().snapshot?.lecture_figures ?? [],
      ),
    });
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
    getStateRef = get;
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
    const wsClient = createWsClient(ctx);
    const board = createBoardSync(ctx, track);
    const beatQueue = createBeatQueue(ctx, { ...track, ...wsClient, ...board });
    const quizSlice = createQuizActions(ctx, {
      ...beatQueue,
      ...wsClient,
      ...board,
    });
    const { handleServerMessage } = createServerMessageHandler(ctx, {
      ...track,
      ...beatQueue,
      writePersistedMicMode,
      quizHandlers: quizSlice.handlers,
    });
    const connectSocket = (sessionId: string) =>
      wsClient.connectSocket(sessionId, handleServerMessage);

    const voiceActions = createVoiceActions(ctx, { ...beatQueue, ...wsClient });
    const lifecycleActions = createLifecycleActions(ctx, {
      ...beatQueue,
      ...wsClient,
      ...board,
      connectSocket,
    });
    const lessonActions = createLessonActions(ctx, {
      ...track,
      ...wsClient,
      ...beatQueue,
      ...board,
    });
    const playbackActions = createPlaybackActions(ctx, wsClient);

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
      quiz: null,
      engine,
      board: null,

      attachBoard: board.attachBoard,
      setPointedElement: board.setPointedElement,
      setEquationMode: board.setEquationMode,
      ...voiceActions,
      ...lifecycleActions,
      ...lessonActions,
      ...playbackActions,
      ...quizSlice.actions,
    };
  });
}

export const useSessionStore = createSessionStore();
