import type { ClientWsMessage, ServerWsMessage } from "../../types/session";
import { WS_OPEN, type StoreCtx } from "./runtime";

export type WsClient = ReturnType<typeof createWsClient>;

export function createWsClient(
  ctx: Pick<StoreCtx, "set" | "rt" | "api" | "createWebSocket" | "audioPlayer">,
) {
  const { set, rt, api, createWebSocket, audioPlayer } = ctx;

  const sendWs = (msg: ClientWsMessage): boolean => {
    if (!rt.ws || rt.ws.readyState !== WS_OPEN) {
      return false;
    }
    rt.ws.send(JSON.stringify(msg));
    return true;
  };

  const closeActiveSocket = () => {
    if (rt.ws) {
      const current = rt.ws;
      rt.ws = null;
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
    rt.startingQuiz = false;
    if (rt.pendingLanguageSwitch) {
      const pending = rt.pendingLanguageSwitch;
      rt.pendingLanguageSwitch = null;
      pending.reject(new Error("Session closed"));
    }
    if (rt.pendingEndSessionResolve) {
      const resolve = rt.pendingEndSessionResolve;
      rt.pendingEndSessionResolve = null;
      resolve();
    }
  };

  const connectSocket = (
    sessionId: string,
    onMessage: (msg: ServerWsMessage) => void,
  ) => {
    closeActiveSocket();
    rt.minAcceptedTurnSeq = 0;
    rt.lastSeenTurnSeq = 0;
    rt.startingQuiz = false;
    const url = api.buildSessionWsUrl(sessionId);
    const socket = createWebSocket(url);
    rt.ws = socket;

    socket.onopen = () => {
      if (rt.ws !== socket) {
        return;
      }
      set({ wsConnected: true });
    };

    socket.onmessage = (event) => {
      if (rt.ws !== socket) {
        return;
      }
      try {
        const parsed = JSON.parse(event.data) as ServerWsMessage;
        onMessage(parsed);
      } catch {
        set({ lastError: "Malformed WebSocket message received from tutor." });
      }
    };

    socket.onerror = () => {
      if (rt.ws !== socket) {
        return;
      }
      set({ lastError: "WebSocket connection error." });
    };

    socket.onclose = () => {
      if (rt.ws !== socket) {
        return;
      }
      rt.ws = null;
      rt.cancelFence += 1;
      rt.activeDrainId += 1;
      rt.workQueue = [];
      rt.turnDonePending = null;
      rt.pendingAutoNextBeat = false;
      rt.draining = false;
      rt.startingQuiz = false;
      audioPlayer.stopAll();
      set((state) => ({
        wsConnected: false,
        activeTurnId: null,
        activeBeatId: null,
        activeVoiceCapture: null,
        latchedPointedElement: null,
        quiz: state.quiz ? { ...state.quiz, submitting: false } : null,
        status: "idle",
      }));
      rt.startingQuiz = false;
    if (rt.pendingLanguageSwitch) {
        const pending = rt.pendingLanguageSwitch;
        rt.pendingLanguageSwitch = null;
        pending.reject(
          new Error("WebSocket closed before language switch handoff completed."),
        );
      }
      if (rt.pendingEndSessionResolve) {
        const resolve = rt.pendingEndSessionResolve;
        rt.pendingEndSessionResolve = null;
        resolve();
      }
    };
  };

  return { sendWs, closeActiveSocket, connectSocket };
}
