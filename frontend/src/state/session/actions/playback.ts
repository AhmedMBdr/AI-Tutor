import type { PlaybackSpeed } from "../../../types/session";
import type { StoreCtx } from "../runtime";
import type { WsClient } from "../wsClient";

export type PlaybackActionDeps = Pick<WsClient, "sendWs">;

export function createPlaybackActions(
  ctx: Pick<StoreCtx, "set" | "get" | "rt" | "audioPlayer">,
  deps: PlaybackActionDeps,
) {
  const { set, get, rt, audioPlayer } = ctx;
  const { sendWs } = deps;

  return {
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

    setPlaybackSpeed: (speed: PlaybackSpeed) => {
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
          state.quiz === null &&
          state.snapshot?.mode !== "quiz" &&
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
  };
}
