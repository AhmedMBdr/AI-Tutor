import type { MicMode, ServerWsMessage } from "../../types/session";
import type { QuizSlice } from "./actions/quiz";
import type { BeatQueue } from "./beatQueue";
import { recordCancelledTurnId, type StoreCtx } from "./runtime";
import type { TrackItems } from "./trackItems";
import { ClientTurnTelemetry } from "./turnTelemetry";

export type ServerMessageHandlerMap = {
  [K in ServerWsMessage["type"]]?: (
    msg: Extract<ServerWsMessage, { type: K }>,
  ) => void;
};

export type ServerMessageDeps = Pick<TrackItems, "pushTrackItem"> &
  Pick<BeatQueue, "cancelLocalTurn" | "maybeFinishTurn" | "drainWorkQueue"> & {
    writePersistedMicMode: (mode: MicMode) => void;
    quizHandlers: QuizSlice["handlers"];
  };

export function createServerMessageHandler(
  ctx: Pick<StoreCtx, "set" | "get" | "rt" | "engine" | "audioPlayer">,
  deps: ServerMessageDeps,
) {
  const { set, get, rt, engine, audioPlayer } = ctx;
  const {
    pushTrackItem,
    cancelLocalTurn,
    maybeFinishTurn,
    drainWorkQueue,
    writePersistedMicMode,
    quizHandlers,
  } = deps;
  const telemetry = new ClientTurnTelemetry();
  let lastBeatByTurn: { turnId: string; beatId: string } | null = null;

  const handlers: ServerMessageHandlerMap = {
    SESSION_STATE: (msg) => {
      const prevObj = get().snapshot?.current_objective_number;
      set({ snapshot: msg.snapshot });
      if (
        msg.snapshot.current_objective_number !== prevObj &&
        msg.snapshot.current_objective_title
      ) {
        pushTrackItem({
          kind: "objective",
          text: `${msg.snapshot.current_objective_number}. ${msg.snapshot.current_objective_title}`,
          objectiveNumber: msg.snapshot.current_objective_number,
        });
      }
      if (msg.snapshot.mode === "ended") {
        set({ status: "idle" });
      }
    },

    VOICE_TRANSCRIPT: (msg) => {
      const text = msg.text.trim();
      if (text) {
        pushTrackItem({
          kind: "user",
          text,
          language: msg.language,
          inBranch: engine.getBranchTitles().length > 0,
        });
      }
    },

    TURN_STARTED: (msg) => {
      if (rt.cancelledTurnIds.has(msg.turn_id)) {
        return;
      }
      if (get().activeVoiceCapture !== null) {
        recordCancelledTurnId(rt, msg.turn_id);
        return;
      }
      const prevTurnId = get().activeTurnId;
      if (prevTurnId !== null && prevTurnId !== msg.turn_id) {
        recordCancelledTurnId(rt, prevTurnId);
        cancelLocalTurn(false);
      }
      rt.turnDonePending = null;
      lastBeatByTurn = null;
      telemetry.markTurnStarted(msg.turn_id);
      set((state) => ({
        activeTurnId: msg.turn_id,
        status: state.isPaused ? "paused" : "thinking",
        snapshot:
          state.snapshot && typeof msg.prompt_tokens === "number"
            ? { ...state.snapshot, last_prompt_tokens: msg.prompt_tokens }
            : state.snapshot,
      }));
    },

    BEAT_ACTIONS: (msg) => {
      if (
        rt.cancelledTurnIds.has(msg.turn_id) ||
        get().activeTurnId !== msg.turn_id
      ) {
        return;
      }
      lastBeatByTurn = { turnId: msg.turn_id, beatId: msg.beat_id };
      rt.workQueue.push({
        kind: "beat",
        turnId: msg.turn_id,
        beat: msg.beat,
      });
      telemetry.markFirstBeat(msg.turn_id);
      void drainWorkQueue();
    },

    TTS_AUDIO_CHUNK: (msg) => {
      if (
        rt.cancelledTurnIds.has(msg.turn_id) ||
        get().activeTurnId !== msg.turn_id
      ) {
        return;
      }
      audioPlayer.enqueueChunk({
        turnId: msg.turn_id,
        beatId: msg.beat_id,
        audioB64: msg.audio_b64,
        mediaType: msg.media_type,
        chunkIndex: msg.chunk_index,
      });
      telemetry.markFirstAudio(msg.turn_id);
    },

    BEAT_DONE: (msg) => {
      if (
        rt.cancelledTurnIds.has(msg.turn_id) ||
        get().activeTurnId !== msg.turn_id
      ) {
        return;
      }
      audioPlayer.markBeatAudioComplete(msg.beat_id, msg.turn_id);
    },

    TURN_DONE: (msg) => {
      if (
        rt.cancelledTurnIds.has(msg.turn_id) ||
        get().activeTurnId !== msg.turn_id
      ) {
        return;
      }
      console.debug(telemetry.finishTurn(msg.turn_id, msg.timings));
      rt.turnDonePending = {
        turnId: msg.turn_id,
        objectiveComplete: msg.objective_complete,
      };
      maybeFinishTurn();
    },

    TURN_CANCELLED: (msg) => {
      recordCancelledTurnId(rt, msg.turn_id);
      if (get().activeTurnId === msg.turn_id) {
        cancelLocalTurn(false);
        set({ status: get().isPaused ? "paused" : "idle" });
      }
    },

    BRANCH_OPENED: (msg) => {
      if (msg.turn_id && rt.cancelledTurnIds.has(msg.turn_id)) {
        return;
      }
      if (msg.turn_id && get().activeTurnId !== msg.turn_id) {
        return;
      }
      rt.workQueue.push({
        kind: "branch_open",
        turnId: msg.turn_id ?? null,
        branch: msg.branch,
      });
      void drainWorkQueue();
    },

    BRANCH_CLOSED: (msg) => {
      if (msg.turn_id && rt.cancelledTurnIds.has(msg.turn_id)) {
        return;
      }
      if (msg.turn_id && get().activeTurnId !== msg.turn_id) {
        return;
      }
      rt.workQueue.push({
        kind: "branch_close",
        turnId: msg.turn_id ?? null,
        branch: msg.branch,
      });
      void drainWorkQueue();
    },

    HANDOFF_WRITTEN: (msg) => {
      set({ lastHandoff: msg.handoff });
      pushTrackItem({
        kind: "handoff",
        text: `Handoff saved: ${msg.handoff.handoff_filename}`,
      });

      if (rt.pendingLanguageSwitch) {
        const pending = rt.pendingLanguageSwitch;
        rt.pendingLanguageSwitch = null;
        const targetLang = msg.switch_to_language ?? pending.targetLang;
        void get()
          .resumeFromHandoff(msg.handoff.handoff_filename, targetLang)
          .then(pending.resolve, pending.reject);
        return;
      }

      if (rt.pendingEndSessionResolve) {
        const resolve = rt.pendingEndSessionResolve;
        rt.pendingEndSessionResolve = null;
        resolve();
      }
    },

    ERROR: (msg) => {
      rt.startingQuiz = false;
      if (msg.turn_id && rt.cancelledTurnIds.has(msg.turn_id)) {
        return;
      }
      if (msg.code === "tts_unavailable") {
        const activeTurnId = get().activeTurnId;
        const targetTurnId = msg.turn_id ?? activeTurnId ?? undefined;
        if (!msg.turn_id || msg.turn_id === activeTurnId) {
          const completed = new Set<string>();
          const activeBeatId = get().activeBeatId;
          if (activeBeatId) {
            completed.add(activeBeatId);
            audioPlayer.markBeatAudioComplete(activeBeatId, targetTurnId);
          }
          if (
            lastBeatByTurn &&
            (!targetTurnId || lastBeatByTurn.turnId === targetTurnId) &&
            !completed.has(lastBeatByTurn.beatId)
          ) {
            completed.add(lastBeatByTurn.beatId);
            audioPlayer.markBeatAudioComplete(lastBeatByTurn.beatId, targetTurnId);
          }
          for (const item of rt.workQueue) {
            if (
              item.kind === "beat" &&
              (!targetTurnId || item.turnId === targetTurnId) &&
              !completed.has(item.beat.beat_id)
            ) {
              completed.add(item.beat.beat_id);
              audioPlayer.markBeatAudioComplete(item.beat.beat_id, item.turnId);
            }
          }
        }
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
      set((state) => ({
        activeVoiceCapture: null,
        latchedPointedElement: null,
        lastError: msg.message,
        activeTurnId: null,
        quiz: state.quiz ? { ...state.quiz, submitting: false } : null,
        status: msg.recoverable === false || hadActiveTurn ? "error" : "idle",
      }));
    },

    QUIZ_STARTED: quizHandlers.onQuizStarted,
    QUIZ_ITEM_READY: quizHandlers.onQuizItemReady,
    QUIZ_FINISH_REQUESTED: quizHandlers.onQuizFinishRequested,
    QUIZ_NEEDS_VERBAL_WALKTHROUGH: quizHandlers.onQuizNeedsVerbalWalkthrough,
    QUIZ_RESULT: quizHandlers.onQuizResult,
    QUIZ_FEEDBACK_AUDIO: quizHandlers.onQuizFeedbackAudio,
    QUIZ_CLOSED: quizHandlers.onQuizClosed,
  };

  const handleServerMessage = (msg: ServerWsMessage) => {
    if (typeof msg.turn_seq === "number" && Number.isFinite(msg.turn_seq)) {
      if (msg.turn_seq < rt.minAcceptedTurnSeq) {
        return;
      }
      rt.lastSeenTurnSeq = Math.max(rt.lastSeenTurnSeq, msg.turn_seq);
    }
    if (!Object.prototype.hasOwnProperty.call(handlers, msg.type)) {
      return;
    }
    const handler = handlers[msg.type] as
      | ((message: ServerWsMessage) => void)
      | undefined;
    handler?.(msg);
  };

  return { handleServerMessage };
}
