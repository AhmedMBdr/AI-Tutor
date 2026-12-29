import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

vi.mock("@excalidraw/excalidraw", () => ({
  convertToExcalidrawElements: vi.fn(
    (skeletons: Array<Record<string, unknown>> | null) =>
      (skeletons ?? []).map((el, idx) => ({
        ...el,
        id: typeof el.id === "string" ? el.id : `el_${idx}`,
        x: typeof el.x === "number" ? el.x : 0,
        y: typeof el.y === "number" ? el.y : 0,
        width: typeof el.width === "number" ? el.width : 120,
        height: typeof el.height === "number" ? el.height : 60,
        isDeleted: false,
      })) as unknown as OrderedExcalidrawElement[],
  ),
}));

import type {
  VadControllerCallbacks,
  VadControllerLike,
} from "../audio/vadController";
import { createSessionStore, type WebSocketLike } from "../state/sessionStore";
import type {
  ClientWsMessage,
  ServerWsMessage,
  SessionStateSnapshot,
} from "../types/session";
import { createExcalidrawAdapter } from "../whiteboard/excalidraw/excalidrawAdapter";
import { isEditableKeyboardTarget, useVoiceTutor } from "./useVoiceTutor";

class MockWebSocket implements WebSocketLike {
  readyState = 1;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  readonly sent: ClientWsMessage[] = [];

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ClientWsMessage);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({});
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(msg: ServerWsMessage): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

function makeSnapshot(
  overrides: Partial<SessionStateSnapshot> = {},
): SessionStateSnapshot {
  return {
    session_id: "sess-voice-1",
    lecture_slug: "os-paging",
    lecture_title: "Operating Systems: Paging",
    language: "en",
    mode: "main",
    current_objective_index: 0,
    current_objective_number: 1,
    current_objective_title: "Virtual Address Translation",
    total_objectives: 2,
    completed_objective_numbers: [],
    visual_step_index: 0,
    total_visual_steps: 3,
    active_branch: null,
    branch_depth: 0,
    active_canvas_ids: [],
    board_summary: "",
    compressed_summary: "",
    rolling_turn_count: 0,
    last_prompt_tokens: 1100,
    last_handoff_filename: null,
    last_board_filename: null,
    restored_board_scene: null,
    objectives: [],
    ...overrides,
  };
}

function createFakeVadController(
  onStopEmitWav?: { audioB64: string; durationMs: number },
) {
  let callbacks: VadControllerCallbacks | null = null;
  let autoVadActive = false;
  let pttActive = false;

  const controller: VadControllerLike = {
    startAutoVad: vi.fn(async () => {
      autoVadActive = true;
      return true;
    }),
    stopAutoVad: vi.fn(async () => {
      autoVadActive = false;
    }),
    startPushToTalk: vi.fn(async () => {
      pttActive = true;
      callbacks?.onBargeInStart("ptt");
      return true;
    }),
    stopPushToTalk: vi.fn(async () => {
      pttActive = false;
      if (onStopEmitWav) {
        callbacks?.onSpeechSegment({
          audioB64: onStopEmitWav.audioB64,
          durationMs: onStopEmitWav.durationMs,
          source: "ptt",
        });
      }
    }),
    abortPushToTalk: vi.fn(async () => {
      pttActive = false;
      callbacks?.onCaptureCancelled?.("aborted");
    }),
    isAutoVadActive: vi.fn(() => autoVadActive),
    isPttActive: vi.fn(() => pttActive),
    destroy: vi.fn(async () => {
      autoVadActive = false;
      pttActive = false;
    }),
  };

  const createController = vi.fn((cb: VadControllerCallbacks) => {
    callbacks = cb;
    return controller;
  });

  return {
    controller,
    createController,
    getCallbacks: () => callbacks,
  };
}

describe("useVoiceTutor", () => {
  beforeEach(() => {
    localStorage.removeItem("tutor.micMode");
  });

  afterEach(() => {
    localStorage.removeItem("tutor.micMode");
    vi.restoreAllMocks();
  });

  it("space_keydown_triggers_synchronous_barge_in_ignores_key_repeat_and_sends_wav_on_keyup", async () => {
    const sockets: MockWebSocket[] = [];
    const store = createSessionStore({
      createWebSocket: () => {
        const ws = new MockWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot()),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot()),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    await store.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    const beginSpy = vi.spyOn(store.getState(), "beginVoiceBargeIn");
    const fake = createFakeVadController({
      audioB64: "UklGRg==",
      durationMs: 620,
    });

    function Harness() {
      const voice = useVoiceTutor({
        store,
        createController: fake.createController,
      });
      return <div data-testid="capture">{voice.activeVoiceCapture ?? "none"}</div>;
    }

    render(<Harness />);

    const initialDown = new KeyboardEvent("keydown", {
      code: "Space",
      key: " ",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });

    act(() => {
      window.dispatchEvent(initialDown);
      // Synchronous assertions BEFORE any microtask resolves (<20ms barge-in).
      expect(initialDown.defaultPrevented).toBe(true);
      expect(beginSpy).toHaveBeenCalledTimes(1);
      expect(beginSpy).toHaveBeenCalledWith("ptt");
      expect(fake.controller.startPushToTalk).toHaveBeenCalledTimes(1);
      expect(store.getState().status).toBe("listening");
    });

    // Repeated keydown events while holding Space must be ignored.
    const repeatDown = new KeyboardEvent("keydown", {
      code: "Space",
      key: " ",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(repeatDown);
    });

    expect(beginSpy).toHaveBeenCalledTimes(1);
    expect(fake.controller.startPushToTalk).toHaveBeenCalledTimes(1);

    // Release Space -> stopPushToTalk emits speech segment -> USER_VOICE_AUDIO sent over WS.
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keyup", {
          code: "Space",
          key: " ",
          bubbles: true,
          cancelable: true,
        }),
      );
      await Promise.resolve();
    });

    expect(fake.controller.stopPushToTalk).toHaveBeenCalledTimes(1);
    const voiceMsg = ws.sent.find((m) => m.type === "USER_VOICE_AUDIO");
    expect(voiceMsg).toEqual({
      type: "USER_VOICE_AUDIO",
      audio_b64: "UklGRg==",
      filename: "speech.wav",
      pointed_element: null,
    });
  });

  it("space_inside_text_input_textarea_or_excalidraw_text_editor_never_triggers_ptt", async () => {
    const sockets: MockWebSocket[] = [];
    const store = createSessionStore({
      createWebSocket: () => {
        const ws = new MockWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot()),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot()),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    await store.getState().startNewSession("os-paging", "en");
    sockets[0]!.triggerOpen();

    const fakeBoardApi = {
      addFiles: vi.fn(),
      updateScene: vi.fn(),
      getSceneElements: vi.fn(() => []),
      getAppState: vi.fn(() => ({})),
      getFiles: vi.fn(() => ({})),
    } as unknown as ExcalidrawImperativeAPI;
    const adapter = createExcalidrawAdapter(fakeBoardApi);
    store.getState().attachBoard(adapter);

    const fake = createFakeVadController();

    function Harness() {
      useVoiceTutor({ store, createController: fake.createController });
      return (
        <div data-testid="plain-div">
          <input aria-label="Ask the tutor" />
          <textarea aria-label="Scratchpad" />
          <div className="excalidraw-textEditorContainer">
            <span data-testid="excalidraw-editor-child" tabIndex={0} />
            <textarea aria-label="Excalidraw editor" />
          </div>
          <div contentEditable="true" data-testid="contenteditable-node" />
        </div>
      );
    }

    render(<Harness />);

    const editableTargets = [
      screen.getByLabelText("Ask the tutor"),
      screen.getByLabelText("Scratchpad"),
      screen.getByLabelText("Excalidraw editor"),
      screen.getByTestId("contenteditable-node"),
    ];
    const excalidrawEditorChild = screen.getByTestId("excalidraw-editor-child");
    const plainDiv = screen.getByTestId("plain-div");

    expect(isEditableKeyboardTarget(excalidrawEditorChild)).toBe(false);
    expect(adapter.isEditingText(excalidrawEditorChild)).toBe(true);
    expect(adapter.isEditingText(plainDiv)).toBe(false);

    for (const target of editableTargets) {
      expect(isEditableKeyboardTarget(target)).toBe(true);
    }

    for (const target of [...editableTargets, excalidrawEditorChild]) {
      target.focus();
      const ev = new KeyboardEvent("keydown", {
        code: "Space",
        key: " ",
        repeat: false,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        target.dispatchEvent(ev);
      });
      expect(ev.defaultPrevented).toBe(false);
    }

    expect(fake.controller.startPushToTalk).toHaveBeenCalledTimes(0);
    expect(store.getState().status).toBe("idle");
  });

  it("window_blur_during_space_hold_aborts_or_stops_ptt_and_unmount_destroys_controller", async () => {
    const sockets: MockWebSocket[] = [];
    const store = createSessionStore({
      createWebSocket: () => {
        const ws = new MockWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot()),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot()),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    await store.getState().startNewSession("os-paging", "en");
    sockets[0]!.triggerOpen();

    const fake = createFakeVadController();

    function Harness() {
      useVoiceTutor({ store, createController: fake.createController });
      return <div />;
    }

    const { unmount } = render(<Harness />);

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Space",
          key: " ",
          repeat: false,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(fake.controller.startPushToTalk).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.blur(window);
      await Promise.resolve();
    });
    expect(fake.controller.stopPushToTalk).toHaveBeenCalledTimes(1);

    unmount();
    expect(fake.controller.destroy).toHaveBeenCalledTimes(1);
  });

  it("toggling_auto_vad_starts_and_stops_controller_and_mic_error_reverts_to_off", async () => {
    const sockets: MockWebSocket[] = [];
    const store = createSessionStore({
      createWebSocket: () => {
        const ws = new MockWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot()),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot()),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    await store.getState().startNewSession("os-paging", "en");
    sockets[0]!.triggerOpen();

    const fake = createFakeVadController();

    function Harness() {
      const voice = useVoiceTutor({
        store,
        createController: fake.createController,
      });
      return (
        <button type="button" onClick={voice.toggleAutoVad}>
          {voice.micMode}
        </button>
      );
    }

    render(<Harness />);
    expect(fake.controller.startAutoVad).toHaveBeenCalledTimes(0);

    await act(async () => {
      fireEvent.click(screen.getByRole("button"));
      await Promise.resolve();
    });
    expect(store.getState().micMode).toBe("auto-vad");
    expect(fake.controller.startAutoVad).toHaveBeenCalledTimes(1);

    // Mid-utterance VAD barge-in followed by toggling Auto-VAD off resets listening state cleanly.
    act(() => {
      fake.getCallbacks()?.onBargeInStart("vad");
    });
    expect(store.getState().status).toBe("listening");
    expect(store.getState().activeVoiceCapture).toBe("vad");

    await act(async () => {
      fireEvent.click(screen.getByRole("button"));
      await Promise.resolve();
    });
    expect(store.getState().micMode).toBe("off");
    expect(store.getState().activeVoiceCapture).toBeNull();
    expect(store.getState().status).toBe("idle");
    expect(fake.controller.stopAutoVad).toHaveBeenCalledTimes(1);

    // Re-arm Auto-VAD and verify mic error reverts micMode to off and surfaces non-blocking error.
    await act(async () => {
      fireEvent.click(screen.getByRole("button"));
      await Promise.resolve();
    });
    expect(store.getState().micMode).toBe("auto-vad");

    act(() => {
      fake.getCallbacks()?.onError?.({
        code: "mic_permission_denied",
        message: "Microphone permission denied.",
      });
    });
    expect(store.getState().micMode).toBe("off");
    expect(store.getState().lastError).toBe("Microphone permission denied.");
  });
});
