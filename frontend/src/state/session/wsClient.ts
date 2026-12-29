import type { ClientWsMessage, ServerWsMessage } from "../../types/session";
import { WS_OPEN, type StoreCtx } from "./runtime";

export type WsClient = ReturnType<typeof createWsClient>;

export function createWsClient(
  ctx: Pick<StoreCtx, "set" | "rt" | "api" | "createWebSocket">,
) {
  const { set, rt, api, createWebSocket } = ctx;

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
      set((state) => ({
        wsConnected: false,
        activeVoiceCapture: null,
        latchedPointedElement: null,
        status: state.activeVoiceCapture !== null ? "idle" : state.status,
      }));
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
