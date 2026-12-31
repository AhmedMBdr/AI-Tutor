import { useEffect } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";
import type {
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { HealthResponse } from "../types/system";
import type { LectureSummary } from "../types/prep";
import type {
  ClientWsMessage,
  ServerWsMessage,
  SessionHandoffMeta,
  SessionStateSnapshot,
} from "../types/session";

const {
  mockGetSceneElements,
  mockUpdateScene,
  mockAddFiles,
  mockScrollToContent,
  mockConvertToExcalidrawElements,
  pointerHandlers,
  sceneState,
} = vi.hoisted(() => {
  const state = {
    elements: [] as ExcalidrawElement[],
    files: {} as BinaryFiles,
  };
  const handlers: {
    onPointerUpdate: ((payload: { pointer: { x: number; y: number } }) => void) | null;
  } = { onPointerUpdate: null };

  const getSceneElements = vi.fn(() => state.elements);
  const updateScene = vi.fn((scene: { elements?: readonly ExcalidrawElement[] }) => {
    if (scene.elements) {
      state.elements = Array.from(scene.elements);
    }
  });
  const addFiles = vi.fn((incoming: BinaryFileData[]) => {
    for (const file of incoming) {
      state.files[file.id] = file;
    }
  });
  const scrollToContent = vi.fn();
  const convertToExcalidrawElements = vi.fn(
    (elements: Array<Record<string, unknown>> | null) =>
      (elements ?? []).map((el, idx) => ({
        ...el,
        id: typeof el.id === "string" ? el.id : `el_${idx}`,
        x: typeof el.x === "number" ? el.x : 0,
        y: typeof el.y === "number" ? el.y : 0,
        width: typeof el.width === "number" ? el.width : 160,
        height: typeof el.height === "number" ? el.height : 70,
        isDeleted: false,
      })) as unknown as OrderedExcalidrawElement[],
  );

  return {
    mockGetSceneElements: getSceneElements,
    mockUpdateScene: updateScene,
    mockAddFiles: addFiles,
    mockScrollToContent: scrollToContent,
    mockConvertToExcalidrawElements: convertToExcalidrawElements,
    pointerHandlers: handlers,
    sceneState: state,
  };
});

vi.mock("@ricky0123/vad-web", () => ({
  MicVAD: {
    new: vi.fn(async () => ({
      listening: true,
      start: vi.fn(async () => {}),
      pause: vi.fn(async () => {}),
      destroy: vi.fn(async () => {}),
    })),
  },
}));

vi.mock("@excalidraw/excalidraw", () => ({
  convertToExcalidrawElements: mockConvertToExcalidrawElements,
  Excalidraw: ({
    excalidrawAPI,
    onPointerUpdate,
  }: {
    excalidrawAPI?: (api: ExcalidrawImperativeAPI) => void;
    onPointerUpdate?: (payload: { pointer: { x: number; y: number } }) => void;
  }) => {
    useEffect(() => {
      pointerHandlers.onPointerUpdate = onPointerUpdate ?? null;
      return () => {
        pointerHandlers.onPointerUpdate = null;
      };
    }, [onPointerUpdate]);

    useEffect(() => {
      excalidrawAPI?.({
        getSceneElements: mockGetSceneElements,
        updateScene: mockUpdateScene,
        addFiles: mockAddFiles,
        getAppState: () => ({
          scrollX: 0,
          scrollY: 0,
          width: 1200,
          height: 800,
          zoom: { value: 1 },
        }),
        getFiles: () => sceneState.files,
        scrollToContent: mockScrollToContent,
      } as unknown as ExcalidrawImperativeAPI);
    }, [excalidrawAPI]);

    return <div data-testid="excalidraw-mock" />;
  },
}));

import App from "../App";
import { TutorAudioPlayer } from "../audio/audioPlayer";
import { usePrepStore } from "../state/prepStore";
import { useSessionStore } from "../state/sessionStore";
import { useSystemStore } from "../state/systemStore";
import { TutorView } from "./TutorView";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  static CLOSED = 3;

  readyState = FakeWebSocket.OPEN;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  readonly url: string;
  readonly sent: ClientWsMessage[] = [];
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ClientWsMessage);
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({});
  }

  triggerOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({});
  }

  receive(msg: ServerWsMessage): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const healthyResponse: HealthResponse = {
  status: "ok",
  backend_status: "ok",
  llama_server: {
    status: "ok",
    url: "http://127.0.0.1:8081",
    models: ["qwen3.5-4b-uncensored.gguf"],
    managed: false,
    pid: null,
    detail: "",
  },
  obsidian_vault: {
    status: "valid",
    path: "D:\\Obsidian\\TutorVault",
    detail: "",
  },
  stt: {
    en: { status: "ready", path: "D:\\ai-cache\\small.en", detail: "" },
    "ar-EG": { status: "not_downloaded", path: null, detail: "" },
  },
  tts: {
    en: { status: "ready", path: "D:\\ai-cache\\piper-voices\\en_US-lessac-medium.onnx", detail: "" },
  },
  active_providers: {
    llm: "local_llama",
    vision: "local_llama_vision",
    stt: "faster_whisper_cpu",
    tts: "piper_local",
  },
  equation_render_mode: "unicode",
};

const sampleLecture: LectureSummary = {
  slug: "virtual-memory-basics",
  title: "Virtual Memory Basics",
  source_filename: "vm.pdf",
  objective_count: 2,
  diagram_count: 1,
  updated_at: "2026-12-26T10:00:00Z",
  warnings: [],
};

const sampleHandoff: SessionHandoffMeta = {
  session_id: "sess-prev",
  lecture_slug: "virtual-memory-basics",
  lecture_title: "Virtual Memory Basics",
  language: "en",
  current_objective_index: 1,
  current_objective_number: 2,
  completed_objective_numbers: [1],
  visual_step_index: 1,
  mode: "main",
  reason: "session_end",
  handoff_filename: "2026-12-26-virtual-memory-basics-obj2.md",
  board_filename: "2026-12-26-virtual-memory-basics-obj2.excalidraw",
  active_canvas_ids: ["tlb"],
  board_summary: "TLB cache node",
  compressed_summary: "Completed Obj 1; halfway through Obj 2.",
  token_count: 1400,
  created_at: "2026-12-26T12:00:00Z",
};

function makeSnapshot(overrides: Partial<SessionStateSnapshot> = {}): SessionStateSnapshot {
  return {
    session_id: "sess-live-1",
    lecture_slug: "virtual-memory-basics",
    lecture_title: "Virtual Memory Basics",
    language: "en",
    mode: "main",
    current_objective_index: 0,
    current_objective_number: 1,
    current_objective_title: "Page Tables & Address Translation",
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
    last_prompt_tokens: 1350,
    last_handoff_filename: null,
    last_board_filename: null,
    restored_board_scene: null,
    objectives: [
      {
        number: 1,
        slug: "page-tables",
        filename: "01-page-tables.md",
        title: "Page Tables & Address Translation",
        token_count: 600,
        source_pages: [1, 2],
      },
      {
        number: 2,
        slug: "tlb-caching",
        filename: "02-tlb-caching.md",
        title: "TLB Caching",
        token_count: 550,
        source_pages: [3, 4],
      },
    ],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function flushAsync(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function findBySemanticId(semanticId: string): ExcalidrawElement | undefined {
  return sceneState.elements.find(
    (el) =>
      (el.customData as { semanticId?: string } | undefined)?.semanticId ===
      semanticId,
  );
}

function resetStores() {
  sceneState.elements = [];
  sceneState.files = {};
  FakeWebSocket.instances = [];

  useSystemStore.setState({ health: healthyResponse, loading: false, error: null });
  usePrepStore.setState({
    activeView: "whiteboard",
    lectures: [],
    selectedLecture: null,
    activeJob: null,
    activeLesson: null,
    loadingLectures: false,
    uploading: false,
    error: null,
  });

  localStorage.removeItem("tutor.micMode");
  const s = useSessionStore.getState();
  s.engine.reset();
  useSessionStore.setState({
    sessionId: null,
    snapshot: null,
    wsConnected: false,
    status: "idle",
    isPaused: false,
    playbackSpeed: 1,
    isMuted: false,
    micMode: "off",
    activeVoiceCapture: null,
    latchedPointedElement: null,
    equationMode: "unicode",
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
}

describe("TutorView, LessonSidebar, Handoff Launcher & App integration", () => {
  const OriginalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
    mockGetSceneElements.mockImplementation(() => sceneState.elements);
    mockUpdateScene.mockImplementation(
      (scene: { elements?: readonly ExcalidrawElement[] }) => {
        if (scene.elements) {
          sceneState.elements = Array.from(scene.elements);
        }
      },
    );
    mockAddFiles.mockImplementation((incoming: BinaryFileData[]) => {
      for (const file of incoming) {
        sceneState.files[file.id] = file;
      }
    });
    mockConvertToExcalidrawElements.mockImplementation(
      (elements: Array<Record<string, unknown>> | null) =>
        (elements ?? []).map((el, idx) => ({
          ...el,
          id: typeof el.id === "string" ? el.id : `el_${idx}`,
          x: typeof el.x === "number" ? el.x : 0,
          y: typeof el.y === "number" ? el.y : 0,
          width: typeof el.width === "number" ? el.width : 160,
          height: typeof el.height === "number" ? el.height : 70,
          isDeleted: false,
        })) as unknown as OrderedExcalidrawElement[],
    );
    vi.spyOn(TutorAudioPlayer.prototype, "playBeatSpeech").mockResolvedValue({
      aborted: false,
      usedFallback: true,
    });
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket =
      FakeWebSocket as unknown as typeof WebSocket;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket =
      OriginalWebSocket;
  });

  it("renders_launcher_with_saved_obsidian_handoffs_and_resumes_in_one_click", async () => {
    const restoredSnapshot = makeSnapshot({
      session_id: "sess-resumed-1",
      current_objective_index: 1,
      current_objective_number: 2,
      current_objective_title: "TLB Caching",
      completed_objective_numbers: [1],
      restored_board_scene: {
        type: "excalidraw",
        version: 2,
        elements: [
          {
            id: "tlb",
            type: "rectangle",
            x: 100,
            y: 120,
            width: 180,
            height: 70,
            isDeleted: false,
            customData: { semanticId: "tlb", label: "TLB Cache", kind: "box" },
          },
        ],
        appState: {},
        files: {},
      },
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/health" && method === "GET") {
        return Promise.resolve(jsonResponse(healthyResponse));
      }
      if (url === "/api/sessions" && method === "GET") {
        return Promise.resolve(jsonResponse([sampleHandoff]));
      }
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([sampleLecture]));
      }
      if (url === "/api/sessions/resume" && method === "POST") {
        return Promise.resolve(jsonResponse(restoredSnapshot));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    render(<App />);

    // Initial mount must ONLY fetch /api/health (Phase 1-3 regression lock).
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/health");

    // Open Live Tutor tab -> fetches /api/sessions and /api/lectures.
    fireEvent.click(screen.getByRole("tab", { name: /live tutor/i }));

    expect(
      await screen.findByText(/virtual-memory-basics · Obj 2 · EN/i),
    ).toBeInTheDocument();

    // Click 1-click Resume button.
    fireEvent.click(screen.getByRole("button", { name: /resume in en/i }));

    await waitFor(() => {
      expect(
        fetchSpy.mock.calls.some(
          ([url, init]) => url === "/api/sessions/resume" && init?.method === "POST",
        ),
      ).toBe(true);
    });

    // Restores saved board via updateScene and connects /ws/session/sess-resumed-1.
    await waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
    expect(FakeWebSocket.instances[0]?.url).toContain("/ws/session/sess-resumed-1");
    await waitFor(() => {
      expect(mockUpdateScene).toHaveBeenCalled();
    });
    expect(sceneState.elements.some((el) => el.id === "tlb")).toBe(true);
  });

  it("full_text_mode_live_walkthrough_beats_pointer_interruption_branch_and_language_switch", async () => {
    const initialSnapshot = makeSnapshot({ session_id: "sess-en-1", language: "en" });
    const arabicSnapshot = makeSnapshot({
      session_id: "sess-ar-2",
      language: "ar-EG",
      current_objective_index: 1,
      current_objective_number: 2,
      current_objective_title: "TLB Caching",
      completed_objective_numbers: [1],
    });

    const resumePayloads: unknown[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/sessions" && method === "POST") {
        return Promise.resolve(jsonResponse(initialSnapshot));
      }
      if (url === "/api/sessions/resume" && method === "POST") {
        resumePayloads.push(JSON.parse(String(init?.body ?? "{}")));
        return Promise.resolve(jsonResponse(arabicSnapshot));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({
      activeView: "whiteboard",
      activeLesson: {
        slug: "virtual-memory-basics",
        title: "Virtual Memory Basics",
        language: "en",
      },
    });

    render(<TutorView />);

    await waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
    const ws1 = FakeWebSocket.instances[0]!;

    await act(async () => {
      ws1.triggerOpen();
      ws1.receive({ type: "SESSION_STATE", snapshot: initialSnapshot });
      await flushAsync();
    });

    // Verify Objective stepper pills (Obj 1 ●, Obj 2).
    expect(screen.getByText(/Obj 1 ●/)).toBeInTheDocument();
    expect(screen.getByText(/^Obj 2$/)).toBeInTheDocument();

    // Stream Agenda + 3 beats onto Excalidraw while displaying live captions.
    await act(async () => {
      ws1.receive({ type: "TURN_STARTED", turn_id: "turn-1", prompt_tokens: 1620 });
      ws1.receive({
        type: "BEAT_ACTIONS",
        turn_id: "turn-1",
        beat_id: "b1",
        beat: {
          beat_id: "b1",
          speech_text: "Today we cover Page Tables and Address Translation.",
          pause_ms: 0,
          actions: [
            {
              type: "add_node",
              id: "title",
              kind: "note",
              label: "Page Tables & Address Translation",
              zone: "header",
            },
            {
              type: "add_node",
              id: "va",
              kind: "box",
              label: "Virtual Address",
              zone: "left",
            },
          ],
        },
      });
      ws1.receive({ type: "BEAT_DONE", turn_id: "turn-1", beat_id: "b1" });
      ws1.receive({
        type: "BEAT_ACTIONS",
        turn_id: "turn-1",
        beat_id: "b2",
        beat: {
          beat_id: "b2",
          speech_text: "The CPU sends the virtual page number to the Page Table.",
          pause_ms: 0,
          actions: [
            {
              type: "add_node",
              id: "pt",
              kind: "box",
              label: "Page Table",
              zone: "center",
            },
            { type: "connect", from_id: "va", to_id: "pt", label: "VPN" },
          ],
        },
      });
      ws1.receive({ type: "BEAT_DONE", turn_id: "turn-1", beat_id: "b2" });
      ws1.receive({
        type: "BEAT_ACTIONS",
        turn_id: "turn-1",
        beat_id: "b3",
        beat: {
          beat_id: "b3",
          speech_text: "The Page Table maps it to a Physical Frame in RAM.",
          pause_ms: 0,
          actions: [
            {
              type: "add_node",
              id: "ram",
              kind: "box",
              label: "Physical Frame",
              zone: "right",
            },
            { type: "connect", from_id: "pt", to_id: "ram", label: "PFN" },
          ],
        },
      });
      ws1.receive({ type: "BEAT_DONE", turn_id: "turn-1", beat_id: "b3" });
      await flushAsync(20);
    });

    await waitFor(() => {
      expect(screen.getByTestId("live-caption")).toHaveTextContent(
        "The Page Table maps it to a Physical Frame in RAM.",
      );
    });
    expect(findBySemanticId("va")).toBeDefined();
    expect(findBySemanticId("pt")).toBeDefined();
    expect(findBySemanticId("ram")).toBeDefined();

    // Simulate pointer hover over the Page Table box.
    const ptEl = findBySemanticId("pt")!;
    await act(async () => {
      pointerHandlers.onPointerUpdate?.({
        pointer: { x: ptEl.x + 10, y: ptEl.y + 10 },
      });
      await flushAsync();
    });
    expect(screen.getByTestId("pointer-hud")).toHaveTextContent(
      /Pointing at: [“"]Page Table[”"] \(pt\)/,
    );

    // Submit text question mid-turn in LessonSidebar fallback bar.
    const input = screen.getByPlaceholderText(/ask a question/i);
    fireEvent.change(input, { target: { value: "What if the valid bit is 0?" } });
    fireEvent.submit(input.closest("form")!);

    const sentTypes = ws1.sent.map((m) => m.type);
    expect(sentTypes).toContain("CANCEL_TURN");
    expect(sentTypes).toContain("COMMITTED_BOARD_SYNC");
    const userTextMsg = ws1.sent.find((m) => m.type === "USER_TEXT");
    expect(userTextMsg).toEqual({
      type: "USER_TEXT",
      text: "What if the valid bit is 0?",
      pointed_element: {
        semantic_id: "pt",
        label: "Page Table",
        kind: "box",
      },
    });

    // Stream a branch beat (open_branch("Page Fault Trap")).
    const branchSnapshot = makeSnapshot({
      session_id: "sess-en-1",
      mode: "branch",
      branch_depth: 1,
      active_branch: {
        branch_id: "br-1",
        title: "Page Fault Trap",
        opened_at: "2026-12-26T12:05:00Z",
        saved_canvas_ids: ["pt"],
        saved_board_summary: "Page Table",
        notes: [],
      },
    });

    await act(async () => {
      ws1.receive({ type: "SESSION_STATE", snapshot: branchSnapshot });
      ws1.receive({ type: "TURN_STARTED", turn_id: "turn-2", prompt_tokens: 1840 });
      ws1.receive({
        type: "BEAT_ACTIONS",
        turn_id: "turn-2",
        beat_id: "b2",
        beat: {
          beat_id: "b2",
          speech_text: "A zero valid bit triggers a Page Fault Trap into the OS.",
          pause_ms: 0,
          actions: [
            { type: "open_branch", title: "Page Fault Trap" },
            {
              type: "add_node",
              id: "trap",
              kind: "box",
              label: "OS Trap Handler",
              zone: "center",
            },
          ],
        },
      });
      ws1.receive({ type: "BEAT_DONE", turn_id: "turn-2", beat_id: "b2" });
      await flushAsync(12);
    });

    const branchBanner = screen.getByTestId("branch-mode-banner");
    expect(branchBanner).toHaveTextContent(
      /Main:\s*Page Tables & Address Translation\s*›\s*Branch:\s*Page Fault Trap/,
    );
    expect(findBySemanticId("trap")).toBeDefined();
    expect(findBySemanticId("pt")).toBeUndefined();

    // Click [Return to Main] -> sends RETURN_FROM_BRANCH and restores Main Canvas verbatim.
    fireEvent.click(screen.getByRole("button", { name: /return to main/i }));
    await act(async () => {
      ws1.receive({ type: "SESSION_STATE", snapshot: initialSnapshot });
      await flushAsync(10);
    });

    expect(ws1.sent.some((m) => m.type === "RETURN_FROM_BRANCH")).toBe(true);
    expect(screen.queryByTestId("branch-mode-banner")).toBeNull();
    expect(findBySemanticId("pt")).toBeDefined();

    // Complete Objective 1 -> Objective Complete banner appears -> click Continue to Objective 2.
    const obj1DoneSnapshot = makeSnapshot({
      session_id: "sess-en-1",
      mode: "objective_complete",
      completed_objective_numbers: [1],
    });
    await act(async () => {
      ws1.receive({ type: "TURN_STARTED", turn_id: "turn-3" });
      ws1.receive({
        type: "TURN_DONE",
        turn_id: "turn-3",
        committed_beat_count: 1,
        objective_complete: true,
      });
      ws1.receive({ type: "SESSION_STATE", snapshot: obj1DoneSnapshot });
      await flushAsync();
    });

    expect(screen.getByTestId("objective-complete-banner")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /continue to objective 2/i }));

    expect(
      ws1.sent.some(
        (m) => m.type === "START_OBJECTIVE" && m.objective_index === 1,
      ),
    ).toBe(true);

    const obj2Snapshot = makeSnapshot({
      session_id: "sess-en-1",
      mode: "main",
      current_objective_index: 1,
      current_objective_number: 2,
      current_objective_title: "TLB Caching",
      completed_objective_numbers: [1],
    });
    await act(async () => {
      ws1.receive({ type: "SESSION_STATE", snapshot: obj2Snapshot });
      await flushAsync();
    });

    expect(screen.getByText(/Obj 1 ✓/)).toBeInTheDocument();
    expect(screen.getByText(/Obj 2 ●/)).toBeInTheDocument();

    // Click Switch Lang & Resume (EN -> ar-EG).
    fireEvent.click(screen.getByRole("button", { name: /switch lang/i }));

    const endMsg = ws1.sent.find((m) => m.type === "END_SESSION");
    expect(endMsg).toMatchObject({
      type: "END_SESSION",
      switch_to_language: "ar-EG",
    });

    await act(async () => {
      ws1.receive({
        type: "HANDOFF_WRITTEN",
        handoff: {
          ...sampleHandoff,
          handoff_filename: "2026-12-26-vm-lang-switch.md",
        },
        switch_to_language: "ar-EG",
      });
      await flushAsync(12);
    });

    await waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(2);
    });
    expect(resumePayloads).toEqual([
      {
        handoff_filename: "2026-12-26-vm-lang-switch.md",
        override_language: "ar-EG",
      },
    ]);

    const ws2 = FakeWebSocket.instances[1]!;
    await act(async () => {
      ws2.triggerOpen();
      ws2.receive({ type: "SESSION_STATE", snapshot: arabicSnapshot });
      ws2.receive({ type: "TURN_STARTED", turn_id: "turn-ar-1" });
      ws2.receive({
        type: "BEAT_ACTIONS",
        turn_id: "turn-ar-1",
        beat_id: "b-ar-1",
        beat: {
          beat_id: "b-ar-1",
          speech_text: "الـ `TLB` بيخزن آخر ترجمات للـ `Page Table` بسرعة.",
          pause_ms: 0,
          actions: [
            { type: "add_node", id: "tlb", kind: "box", label: "TLB", zone: "center" },
          ],
        },
      });
      ws2.receive({ type: "BEAT_DONE", turn_id: "turn-ar-1", beat_id: "b-ar-1" });
      await flushAsync(12);
    });

    expect(screen.getByTestId("session-language-badge")).toHaveTextContent("ar-EG");
    const captionEl = screen.getByTestId("live-caption");
    expect(captionEl).toHaveAttribute("dir", "rtl");
    const codeSpans = captionEl.querySelectorAll("code");
    expect(codeSpans.length).toBeGreaterThanOrEqual(2);
    expect(codeSpans[0]).toHaveAttribute("dir", "ltr");
    expect(codeSpans[0]).toHaveTextContent("TLB");
  });

  it("switching_back_to_whiteboard_tab_preserves_phase_3_sandbox", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/health" && method === "GET") {
        return Promise.resolve(jsonResponse(healthyResponse));
      }
      if (url === "/api/sessions" && method === "GET") {
        return Promise.resolve(jsonResponse([]));
      }
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([]));
      }
      if (url === "/api/sessions" && method === "POST") {
        return Promise.resolve(jsonResponse(makeSnapshot()));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({
      activeView: "whiteboard",
      activeLesson: {
        slug: "virtual-memory-basics",
        title: "Virtual Memory Basics",
        language: "en",
      },
    });

    render(<App />);

    // With activeLesson set, TutorView is active (no sandbox toolbar) and opens WS.
    await waitFor(() => {
      expect(screen.queryByTestId("sandbox-toolbar")).toBeNull();
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
    const ws = FakeWebSocket.instances[0]!;
    await act(async () => {
      ws.triggerOpen();
      await flushAsync();
    });
    expect(useSessionStore.getState().wsConnected).toBe(true);

    // Clicking Whiteboard tab closes WS, resets session, clears activeLesson, and restores Phase 3 Sandbox.
    fireEvent.click(screen.getByRole("tab", { name: /^whiteboard$/i }));

    expect(ws.closed).toBe(true);
    expect(useSessionStore.getState().wsConnected).toBe(false);
    expect(useSessionStore.getState().sessionId).toBeNull();
    expect(usePrepStore.getState().activeLesson).toBeNull();
    expect(usePrepStore.getState().activeView).toBe("whiteboard");
    expect(await screen.findByTestId("sandbox-toolbar")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /test draw/i })).toBeInTheDocument();
  });

  it("preserves_switched_language_and_equation_mode_across_remount_and_clears_state_on_back_to_lectures", async () => {
    let createCalls = 0;
    const enSnapshot = makeSnapshot({ session_id: "sess-en-remount", language: "en" });
    const arSnapshot = makeSnapshot({ session_id: "sess-ar-remount", language: "ar-EG" });

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/health" && method === "GET") {
        return Promise.resolve(
          jsonResponse({ ...healthyResponse, equation_render_mode: "svg" }),
        );
      }
      if (url === "/api/settings" && method === "GET") {
        return Promise.resolve(jsonResponse({ equation_render_mode: "unicode" }));
      }
      if (url === "/api/settings" && method === "POST") {
        return Promise.resolve(jsonResponse({ equation_render_mode: "svg" }));
      }
      if (url === "/api/sessions" && method === "POST") {
        createCalls += 1;
        return Promise.resolve(jsonResponse(enSnapshot));
      }
      if (url === "/api/sessions/resume" && method === "POST") {
        return Promise.resolve(jsonResponse(arSnapshot));
      }
      if (url === "/api/sessions" && method === "GET") {
        return Promise.resolve(jsonResponse([]));
      }
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([]));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({
      activeView: "whiteboard",
      activeLesson: {
        slug: "virtual-memory-basics",
        title: "Virtual Memory Basics",
        language: "en",
      },
    });

    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
    const ws1 = FakeWebSocket.instances[0]!;
    await act(async () => {
      ws1.triggerOpen();
      ws1.receive({ type: "SESSION_STATE", snapshot: enSnapshot });
      await flushAsync();
    });

    // Switch equation mode to SVG.
    fireEvent.click(screen.getByRole("button", { name: /^svg$/i }));
    await waitFor(() => {
      expect(useSessionStore.getState().equationMode).toBe("svg");
    });

    // Switch language EN -> ar-EG.
    fireEvent.click(screen.getByRole("button", { name: /switch lang/i }));
    await act(async () => {
      ws1.receive({
        type: "HANDOFF_WRITTEN",
        handoff: { ...sampleHandoff, handoff_filename: "switch-remount.md" },
        switch_to_language: "ar-EG",
      });
      await flushAsync(10);
    });

    await waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(2);
    });
    const ws2 = FakeWebSocket.instances[1]!;
    await act(async () => {
      ws2.triggerOpen();
      ws2.receive({ type: "SESSION_STATE", snapshot: arSnapshot });
      await flushAsync();
    });

    expect(screen.getByTestId("top-bar-lang-pill")).toHaveTextContent("ar-EG");
    expect(usePrepStore.getState().activeLesson?.language).toBe("ar-EG");

    // Navigate away to Prep Lecture and back to Live Tutor (remounts TutorView).
    fireEvent.click(screen.getByRole("tab", { name: /prep lecture/i }));
    fireEvent.click(screen.getByRole("tab", { name: /live tutor/i }));

    await waitFor(() => {
      expect(screen.getByTestId("session-language-badge")).toHaveTextContent("ar-EG");
    });
    // Must NOT restart in "en" and must preserve SVG equation mode.
    expect(createCalls).toBe(1);
    expect(useSessionStore.getState().equationMode).toBe("svg");

    // Clicking ← Lectures tears down session & clears engine/track state.
    fireEvent.click(screen.getByRole("button", { name: /lectures/i }));
    await act(async () => {
      ws2.receive({
        type: "HANDOFF_WRITTEN",
        handoff: { ...sampleHandoff, handoff_filename: "end-back.md" },
      });
      await flushAsync(10);
    });

    await waitFor(() => {
      expect(useSessionStore.getState().sessionId).toBeNull();
    });
    expect(useSessionStore.getState().lessonTrack).toEqual([]);
    expect(useSessionStore.getState().currentCaption).toBe("");
    expect(useSessionStore.getState().engine.getElements()).toEqual([]);

    unmount();
  });

  it("auto_sends_START_OBJECTIVE_once_when_fresh_main_mode_session_connects", async () => {
    const freshMainSnapshot = makeSnapshot({
      session_id: "sess-auto-1",
      language: "en",
      mode: "main",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/sessions" && method === "POST") {
        return Promise.resolve(jsonResponse(freshMainSnapshot));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({
      activeView: "whiteboard",
      activeLesson: {
        slug: "virtual-memory-basics",
        title: "Virtual Memory Basics",
        language: "en",
      },
    });

    render(<TutorView />);

    await waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
    const ws = FakeWebSocket.instances[0]!;

    await act(async () => {
      ws.triggerOpen();
      ws.receive({ type: "SESSION_STATE", snapshot: freshMainSnapshot });
      await flushAsync();
    });

    const startMsgs = ws.sent.filter((m) => m.type === "START_OBJECTIVE");
    expect(startMsgs).toHaveLength(1);
    expect(useSessionStore.getState().status).toBe("thinking");
  });

  it("voice_controls_toggle_auto_vad_and_space_ptt_interrupts_active_beat_with_pointer_context", async () => {
    const originalMediaDevices = navigator.mediaDevices;
    const originalAudioContext = window.AudioContext;

    const getUserMediaSpy = vi.fn(async () => ({
      getTracks: () => [{ readyState: "live", stop: vi.fn() }],
    })) as unknown as MediaDevices["getUserMedia"];

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: getUserMediaSpy },
    });

    let activeProcessor: {
      onaudioprocess: ((ev: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null;
    } | null = null;

    class FakeAudioContext {
      state = "running";
      sampleRate = 16000;
      destination = {};
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {
        this.state = "closed";
      });
      createMediaStreamSource = vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      createGain = vi.fn(() => ({
        gain: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      createScriptProcessor = vi.fn(() => {
        const proc = {
          onaudioprocess: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        activeProcessor = proc;
        return proc;
      });
    }

    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      value: FakeAudioContext,
    });

    let resolveBeatSpeech: ((res: { aborted: boolean; usedFallback: boolean }) => void) | null =
      null;
    vi.spyOn(TutorAudioPlayer.prototype, "playBeatSpeech").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBeatSpeech = resolve;
        }),
    );
    vi.spyOn(TutorAudioPlayer.prototype, "stopAll").mockImplementation(() => {
      resolveBeatSpeech?.({ aborted: true, usedFallback: false });
      resolveBeatSpeech = null;
    });

    const liveSnapshot = makeSnapshot({
      session_id: "sess-voice-ui",
      language: "en",
      mode: "main",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/sessions" && method === "POST") {
        return Promise.resolve(jsonResponse(liveSnapshot));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    try {
      usePrepStore.setState({
        activeView: "whiteboard",
        activeLesson: {
          slug: "virtual-memory-basics",
          title: "Virtual Memory Basics",
          language: "en",
        },
      });

      const { unmount } = render(<TutorView />);

      await waitFor(() => {
        expect(FakeWebSocket.instances).toHaveLength(1);
      });
      const ws = FakeWebSocket.instances[0]!;

      // Default Mic: Off + Hold Space rendered without touching navigator.mediaDevices on mount!
      expect(screen.getByTestId("mic-auto-vad-toggle")).toHaveTextContent("Mic: Off");
      expect(screen.getByTestId("ptt-space-button")).toHaveTextContent("Hold Space");
      expect(getUserMediaSpy).not.toHaveBeenCalled();

      await act(async () => {
        ws.triggerOpen();
        ws.receive({ type: "SESSION_STATE", snapshot: liveSnapshot });
        ws.receive({ type: "TURN_STARTED", turn_id: "turn-voice-1" });
        ws.receive({
          type: "BEAT_ACTIONS",
          turn_id: "turn-voice-1",
          beat_id: "b1",
          beat: {
            beat_id: "b1",
            speech_text: "Virtual Page Number indexes the Page Table.",
            pause_ms: 0,
            actions: [
              { type: "add_node", id: "vpn", kind: "box", label: "VPN", zone: "left" },
              {
                type: "add_node",
                id: "pt",
                kind: "box",
                label: "Page Table",
                zone: "center",
              },
              {
                type: "connect",
                from_id: "vpn",
                to_id: "pt",
                label: "Indexes",
              },
            ],
          },
        });
        ws.receive({
          type: "BEAT_ACTIONS",
          turn_id: "turn-voice-1",
          beat_id: "b2",
          beat: {
            beat_id: "b2",
            speech_text: "Unplayed second beat.",
            pause_ms: 0,
            actions: [
              {
                type: "add_node",
                id: "tlb_unplayed",
                kind: "box",
                label: "Unplayed TLB",
                zone: "right",
              },
            ],
          },
        });
        await flushAsync(12);
      });

      expect(screen.getByTestId("tutor-status-label")).toHaveTextContent("Speaking");
      expect(getUserMediaSpy).not.toHaveBeenCalled();

      // Hover the drawn arrow on the whiteboard.
      const arrowEl = sceneState.elements.find((el) => el.type === "arrow");
      expect(arrowEl).toBeDefined();
      const arrowSemanticId = (
        arrowEl!.customData as { semanticId: string }
      ).semanticId;
      const pts = (arrowEl as unknown as { points: [number, number][] }).points;
      act(() => {
        pointerHandlers.onPointerUpdate?.({
          pointer: {
            x: arrowEl!.x + pts[1]![0] / 2,
            y: arrowEl!.y + pts[1]![1] / 2,
          },
        });
      });
      expect(useSessionStore.getState().pointedElement?.semanticId).toBe(
        arrowSemanticId,
      );

      // Typing Space inside the text fallback input must NOT trigger Push-to-Talk.
      const textInput = screen.getByLabelText("Ask the tutor");
      textInput.focus();
      const inputSpaceEvent = new KeyboardEvent("keydown", {
        code: "Space",
        key: " ",
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        textInput.dispatchEvent(inputSpaceEvent);
      });
      expect(inputSpaceEvent.defaultPrevented).toBe(false);
      expect(screen.getByTestId("tutor-status-label")).toHaveTextContent("Speaking");
      textInput.blur();

      ws.sent.length = 0;

      // Hold Space to barge in synchronously.
      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            code: "Space",
            key: " ",
            repeat: false,
            bubbles: true,
            cancelable: true,
          }),
        );
        await flushAsync(6);
      });

      expect(screen.getByTestId("tutor-status-label")).toHaveTextContent("Listening");
      expect(screen.getByTestId("ptt-space-button")).toHaveTextContent(
        "Listening (Space)...",
      );
      expect(ws.sent[0]).toEqual({ type: "CANCEL_TURN" });
      expect(ws.sent[1]).toMatchObject({
        type: "COMMITTED_BOARD_SYNC",
        active_canvas_ids: ["vpn", "pt"],
      });
      expect(findBySemanticId("tlb_unplayed")).toBeUndefined();

      // Feed 300ms of 16 kHz PCM into the PTT capture node, drift pointer away, then release Space.
      const sampleChunk = new Float32Array(4800);
      sampleChunk.fill(0.15);
      act(() => {
        activeProcessor?.onaudioprocess?.({
          inputBuffer: { getChannelData: () => sampleChunk },
        });
        pointerHandlers.onPointerUpdate?.({ pointer: { x: 1180, y: 780 } });
      });
      expect(useSessionStore.getState().pointedElement).toBeNull();

      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent("keyup", {
            code: "Space",
            key: " ",
            bubbles: true,
            cancelable: true,
          }),
        );
        await flushAsync(8);
      });

      const voiceMsg = ws.sent.find((m) => m.type === "USER_VOICE_AUDIO");
      expect(voiceMsg).toBeDefined();
      expect(voiceMsg).toMatchObject({
        type: "USER_VOICE_AUDIO",
        filename: "speech.wav",
        pointed_element: {
          semantic_id: arrowSemanticId,
          label: "Indexes",
          kind: "connector",
        },
      });
      if (voiceMsg && voiceMsg.type === "USER_VOICE_AUDIO") {
        expect(voiceMsg.audio_b64.startsWith("UklGR")).toBe(true);
      }

      // Incoming VOICE_TRANSCRIPT renders "You: Wait, explain this arrow" in LessonSidebar.
      await act(async () => {
        ws.receive({
          type: "VOICE_TRANSCRIPT",
          text: "Wait, explain this arrow",
          language: "en",
          duration_s: 1.4,
        });
        await flushAsync(4);
      });

      expect(screen.getByTestId("lesson-track")).toHaveTextContent(
        "You: Wait, explain this arrow",
      );

      // Collapse sidebar and verify compact Auto-VAD toggle button renders in the 48px rail, then expand & toggle Auto-VAD pill.
      fireEvent.click(screen.getByRole("button", { name: /collapse sidebar/i }));
      const railMicBtn = screen.getByRole("button", { name: /enable auto-vad/i });
      expect(railMicBtn).toBeInTheDocument();
      fireEvent.click(railMicBtn);
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /disable auto-vad/i }),
        ).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole("button", { name: /expand sidebar/i }));
      expect(screen.getByTestId("mic-auto-vad-toggle")).toHaveTextContent(
        "Mic: Auto-VAD",
      );
      fireEvent.click(screen.getByTestId("mic-auto-vad-toggle"));
      await waitFor(() => {
        expect(screen.getByTestId("mic-auto-vad-toggle")).toHaveTextContent("Mic: Off");
      });

      unmount();
    } finally {
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: originalMediaDevices,
      });
      Object.defineProperty(window, "AudioContext", {
        configurable: true,
        value: originalAudioContext,
      });
    }
  });

  it("renders_start_quiz_button_and_activates_quiz_banner_and_panel_on_quiz_started", async () => {
    const objDoneSnapshot = makeSnapshot({
      session_id: "sess-quiz-1",
      mode: "objective_complete",
      completed_objective_numbers: [1],
    });

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/sessions" && method === "POST") {
        return Promise.resolve(jsonResponse(objDoneSnapshot));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({
      activeView: "whiteboard",
      activeLesson: {
        slug: "virtual-memory-basics",
        title: "Virtual Memory Basics",
        language: "en",
      },
    });

    render(<TutorView />);

    await waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
    const ws = FakeWebSocket.instances[0]!;

    await act(async () => {
      ws.triggerOpen();
      ws.receive({ type: "SESSION_STATE", snapshot: objDoneSnapshot });
      await flushAsync();
    });

    fireEvent.click(screen.getByRole("button", { name: /start quiz/i }));
    expect(ws.sent.some((m) => m.type === "START_QUIZ")).toBe(true);

    await act(async () => {
      ws.receive({
        type: "QUIZ_STARTED",
        objective_number: 1,
        quiz_prompt: "Draw the page table lookup.",
        items: [
          {
            item_id: "obj-01-wb-1",
            format: "whiteboard_draw",
            source: "default_whiteboard",
            exam_question_id: null,
            prompt: "Draw the page table lookup.",
            options: [],
            rubric: ["VPN", "PFN"],
            explanation_hint: "",
            starter_actions: [],
          },
        ],
        current_index: 0,
        vision_available: true,
        exam_alignment_mode: "none",
        exam_title: "",
        lesson_board_filename: null,
      });
      await flushAsync();
    });

    expect(screen.getByTestId("quiz-mode-banner")).toBeInTheDocument();
    expect(screen.getByTestId("quiz-panel")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /submit drawing/i })).toBeInTheDocument();
  });

  it("dismissing_reflection_modal_returns_to_lesson_launcher", async () => {
    const activeSnapshot = makeSnapshot({
      session_id: "sess-reflect-1",
      mode: "objective_complete",
      current_objective_index: 1,
      current_objective_number: 2,
      total_objectives: 2,
      completed_objective_numbers: [1, 2],
    });
    const reflectResponse = {
      session_id: "sess-reflect-1",
      skipped_llm: false,
      degraded: false,
      warning: null,
      handoff_filename: "2026-12-30-vm-obj2.md",
      study_summary_md: "Wrapped up paging.",
      profile_updated: false,
      profile_token_count: 100,
      profile_changes: [],
      feedback_questions: [
        {
          question_id: "q1",
          prompt: "Pacing ok?",
          choices: ["Yes", "Faster"],
          reason: "",
        },
      ],
      summary: {
        session_id: "sess-reflect-1",
        session_chain_ids: ["sess-reflect-1"],
        lecture_slug: "virtual-memory-basics",
        lecture_title: "Virtual Memory Basics",
        language: "en",
        duration_s: 120,
        total_interruptions: 0,
        triggers: {},
        branches: [],
        completed_objectives: [1, 2],
        total_objectives: 2,
        quiz: {
          total_attempts: 0,
          passed_count: 0,
          failed_count: 0,
          teaching_style_failures: 0,
          total_hints: 0,
          by_source: {},
          exam_slugs: [],
          answering_style_notes: [],
        },
        ambiguity_signals: [],
        is_empty_session: false,
      },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/sessions" && method === "POST") {
        return Promise.resolve(jsonResponse(activeSnapshot));
      }
      if (url === "/api/sessions/sess-reflect-1/reflect" && method === "POST") {
        return Promise.resolve(jsonResponse(reflectResponse));
      }
      if (url === "/api/sessions" && method === "GET") {
        return Promise.resolve(jsonResponse([sampleHandoff]));
      }
      if (url === "/api/lectures" && method === "GET") {
        return Promise.resolve(jsonResponse([sampleLecture]));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`));
    });

    usePrepStore.setState({
      activeView: "whiteboard",
      activeLesson: {
        slug: "virtual-memory-basics",
        title: "Virtual Memory Basics",
        language: "en",
      },
    });

    render(<TutorView />);

    await waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
    const ws = FakeWebSocket.instances[0]!;

    await act(async () => {
      ws.triggerOpen();
      ws.receive({ type: "SESSION_STATE", snapshot: activeSnapshot });
      await flushAsync();
    });

    fireEvent.click(screen.getByRole("button", { name: /end session/i }));

    await act(async () => {
      ws.receive({
        type: "HANDOFF_WRITTEN",
        handoff: {
          ...sampleHandoff,
          session_id: "sess-reflect-1",
          handoff_filename: "2026-12-30-vm-obj2.md",
        },
      });
      await flushAsync(12);
    });

    const skipBtn = await screen.findByRole("button", { name: /skip & close/i });
    fireEvent.click(skipBtn);

    expect(await screen.findByTestId("tutor-launcher")).toBeInTheDocument();
    expect(screen.queryByTestId("session-ended-banner")).toBeNull();
  });
});
