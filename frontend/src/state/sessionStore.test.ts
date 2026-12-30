import { describe, expect, it, vi } from "vitest";
import type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";
import type {
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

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

import { TutorAudioPlayer, type PlayBeatResult } from "../audio/audioPlayer";
import type {
  ClientWsMessage,
  ServerWsMessage,
  SessionHandoffMeta,
  SessionStateSnapshot,
} from "../types/session";
import { createExcalidrawAdapter } from "../whiteboard/excalidraw/excalidrawAdapter";
import { WhiteboardLayoutEngine } from "../whiteboard/layoutEngine";
import { createSessionStore, type WebSocketLike } from "./sessionStore";

class MockWebSocket implements WebSocketLike {
  readyState = 1; // OPEN
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  readonly url: string;
  readonly sent: ClientWsMessage[] = [];
  closed = false;

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ClientWsMessage);
  }

  close(): void {
    this.closed = true;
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

function createMockBoardApi() {
  let sceneElements: ExcalidrawElement[] = [];
  const files: BinaryFiles = {};

  const updateScene = vi.fn((scene: { elements?: readonly ExcalidrawElement[] }) => {
    if (scene.elements) {
      sceneElements = Array.from(scene.elements);
    }
  });
  const addFiles = vi.fn((incoming: BinaryFileData[]) => {
    for (const file of incoming) {
      files[file.id] = file;
    }
  });
  const scrollToContent = vi.fn();

  const api = {
    updateScene,
    addFiles,
    getSceneElements: vi.fn(() => sceneElements),
    getAppState: vi.fn(() => ({
      scrollX: 0,
      scrollY: 0,
      width: 1400,
      height: 900,
      zoom: { value: 1 },
    })),
    getFiles: vi.fn(() => files),
    scrollToContent,
  } as unknown as ExcalidrawImperativeAPI;

  return {
    api,
    updateScene,
    addFiles,
    scrollToContent,
    getElements: () => sceneElements,
  };
}

function makeSnapshot(overrides: Partial<SessionStateSnapshot> = {}): SessionStateSnapshot {
  return {
    session_id: "sess-1",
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
    last_prompt_tokens: 1200,
    last_handoff_filename: null,
    last_board_filename: null,
    restored_board_scene: null,
    objectives: [
      {
        number: 1,
        slug: "virtual-address-translation",
        filename: "01-virtual-address-translation.md",
        title: "Virtual Address Translation",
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

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function flushAsync(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe("sessionStore", () => {
  it("connects, applies Beat 1 to WhiteboardLayoutEngine + Excalidraw API, and auto-sends NEXT_BEAT on TURN_DONE only when unpaused", async () => {
    const sockets: MockWebSocket[] = [];
    const board = createMockBoardApi();
    const engine = new WhiteboardLayoutEngine();

    const playResolvers: Array<(res: PlayBeatResult) => void> = [];
    const audioPlayer = {
      enqueueChunk: vi.fn(),
      markBeatAudioComplete: vi.fn(),
      playBeatSpeech: vi.fn(() => {
        const d = createDeferred<PlayBeatResult>();
        playResolvers.push(d.resolve);
        return d.promise;
      }),
      replayLastBeat: vi.fn(async () => ({ aborted: false, usedFallback: false })),
      pause: vi.fn(),
      resume: vi.fn(),
      stopAll: vi.fn(() => {
        while (playResolvers.length > 0) {
          playResolvers.shift()?.({ aborted: true, usedFallback: false });
        }
      }),
      setPlaybackRate: vi.fn(),
      getPlaybackRate: vi.fn(() => 1 as const),
      setMuted: vi.fn(),
      isMuted: vi.fn(() => false),
      hasReplayableBeat: vi.fn(() => true),
    } as unknown as TutorAudioPlayer;

    const initialSnapshot = makeSnapshot();
    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => initialSnapshot),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => initialSnapshot),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(createExcalidrawAdapter(board.api));
    await useStore.getState().startNewSession("os-paging", "en");

    expect(sockets).toHaveLength(1);
    const ws = sockets[0]!;
    ws.triggerOpen();
    ws.receive({ type: "SESSION_STATE", snapshot: initialSnapshot });

    useStore.getState().startObjective(0);
    expect(ws.sent[0]).toMatchObject({ type: "START_OBJECTIVE", objective_index: 0 });

    ws.receive({ type: "TURN_STARTED", turn_id: "t1", prompt_tokens: 1350 });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b1",
      beat_index: 0,
      beat: {
        beat_id: "b1",
        speech_text: "A virtual address splits into VPN and offset.",
        pause_ms: 200,
        actions: [
          {
            type: "add_node",
            id: "vpn_box",
            kind: "box",
            label: "Virtual Page Number",
            zone: "left",
          },
        ],
      },
    });
    ws.receive({ type: "BEAT_DONE", turn_id: "t1", beat_id: "b1", beat_index: 0 });
    ws.receive({
      type: "TURN_DONE",
      turn_id: "t1",
      committed_beat_count: 1,
      objective_complete: false,
    });
    await flushAsync();

    // Beat 1 drawn onto engine & Excalidraw API; NEXT_BEAT must NOT fire while b1 is still speaking.
    expect(engine.getNodes().map((n) => n.semanticId)).toEqual(["vpn_box"]);
    expect(board.updateScene).toHaveBeenCalled();
    expect(ws.sent.filter((m) => m.type === "NEXT_BEAT")).toHaveLength(0);

    // Finish Beat 1 speech while unpaused -> auto-sends NEXT_BEAT.
    playResolvers.shift()?.({ aborted: false, usedFallback: false });
    await flushAsync();
    expect(ws.sent.filter((m) => m.type === "NEXT_BEAT")).toHaveLength(1);

    // Now test paused behavior: while isPaused === true, TURN_DONE must NOT auto-send NEXT_BEAT.
    ws.receive({ type: "TURN_STARTED", turn_id: "t2", prompt_tokens: 1420 });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t2",
      beat_id: "b2",
      beat_index: 0,
      beat: {
        beat_id: "b2",
        speech_text: "The page table maps VPN to PFN.",
        actions: [
          {
            type: "add_node",
            id: "pt_box",
            kind: "box",
            label: "Page Table",
            zone: "center",
          },
        ],
      },
    });
    ws.receive({ type: "BEAT_DONE", turn_id: "t2", beat_id: "b2", beat_index: 0 });
    ws.receive({
      type: "TURN_DONE",
      turn_id: "t2",
      committed_beat_count: 1,
      objective_complete: false,
    });
    await flushAsync();

    useStore.getState().togglePause();
    expect(useStore.getState().isPaused).toBe(true);

    playResolvers.shift()?.({ aborted: false, usedFallback: false });
    await flushAsync();

    // Still only 1 NEXT_BEAT (none sent while paused).
    expect(ws.sent.filter((m) => m.type === "NEXT_BEAT")).toHaveLength(1);
  });

  it("mid-turn interruption stops audio, drops unplayed b2/b3, ignores stale turn_id chunks, and sends CANCEL_TURN -> COMMITTED_BOARD_SYNC (b1 only + pointed) -> USER_TEXT", async () => {
    const sockets: MockWebSocket[] = [];
    const board = createMockBoardApi();
    const engine = new WhiteboardLayoutEngine();

    const playResolvers: Array<(res: PlayBeatResult) => void> = [];
    const audioPlayer = {
      enqueueChunk: vi.fn(),
      markBeatAudioComplete: vi.fn(),
      playBeatSpeech: vi.fn(() => {
        const d = createDeferred<PlayBeatResult>();
        playResolvers.push(d.resolve);
        return d.promise;
      }),
      replayLastBeat: vi.fn(async () => ({ aborted: false, usedFallback: false })),
      pause: vi.fn(),
      resume: vi.fn(),
      stopAll: vi.fn(() => {
        while (playResolvers.length > 0) {
          playResolvers.shift()?.({ aborted: true, usedFallback: false });
        }
      }),
      setPlaybackRate: vi.fn(),
      getPlaybackRate: vi.fn(() => 1 as const),
      setMuted: vi.fn(),
      isMuted: vi.fn(() => false),
      hasReplayableBeat: vi.fn(() => false),
    } as unknown as TutorAudioPlayer;

    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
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

    useStore.getState().attachBoard(createExcalidrawAdapter(board.api));
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();
    ws.receive({ type: "SESSION_STATE", snapshot: makeSnapshot() });

    // Stream t1 with b1, b2, and b3 while b1 is still speaking.
    ws.receive({ type: "TURN_STARTED", turn_id: "t1" });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b1",
      beat: {
        beat_id: "b1",
        speech_text: "Here is the Page Table.",
        actions: [
          {
            type: "add_table",
            id: "pt",
            headers: ["VPN", "PFN"],
            rows: [
              ["0", "5"],
              ["1", "9"],
            ],
          },
        ],
      },
    });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b2",
      beat: {
        beat_id: "b2",
        speech_text: "Second beat should never draw.",
        actions: [{ type: "add_node", id: "node_b2", kind: "box", label: "Beat 2 Node" }],
      },
    });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b3",
      beat: {
        beat_id: "b3",
        speech_text: "Third beat should never draw.",
        actions: [{ type: "add_node", id: "node_b3", kind: "box", label: "Beat 3 Node" }],
      },
    });
    await flushAsync();

    // Only b1 is drawn so far.
    expect(engine.getNodes().map((n) => n.semanticId)).toEqual(["pt"]);

    // Point at Page Table Row 2 and interrupt.
    vi.mocked(audioPlayer.stopAll).mockClear();
    useStore.getState().setPointedElement({
      semanticId: "pt_r1_c0",
      label: "Page Table Row 2",
      kind: "table_cell",
    });
    useStore.getState().interruptAndSendText("Wait, explain this row");
    await flushAsync();

    expect(audioPlayer.stopAll).toHaveBeenCalledTimes(1);

    // Late stale messages from t1 arrive after interruption -> must be completely ignored.
    ws.receive({
      type: "TTS_AUDIO_CHUNK",
      turn_id: "t1",
      beat_id: "b2",
      media_type: "audio/wav",
      audio_b64: btoa("late"),
    });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b4",
      beat: {
        beat_id: "b4",
        speech_text: "Late beat",
        actions: [{ type: "add_node", id: "node_b4", kind: "box", label: "Late Node" }],
      },
    });
    await flushAsync();

    // Verify b2, b3, and late b4 were NEVER drawn onto engine/Excalidraw.
    const nodeIds = engine.getNodes().map((n) => n.semanticId);
    expect(nodeIds).toEqual(["pt"]);
    expect(nodeIds).not.toContain("node_b2");
    expect(nodeIds).not.toContain("node_b3");
    expect(nodeIds).not.toContain("node_b4");
    expect(audioPlayer.enqueueChunk).not.toHaveBeenCalled();

    // Verify exact WS ordering: CANCEL_TURN -> COMMITTED_BOARD_SYNC -> USER_TEXT.
    expect(ws.sent.map((m) => m.type)).toEqual([
      "CANCEL_TURN",
      "COMMITTED_BOARD_SYNC",
      "USER_TEXT",
    ]);

    const syncMsg = ws.sent[1]!;
    expect(syncMsg.type).toBe("COMMITTED_BOARD_SYNC");
    if (syncMsg.type === "COMMITTED_BOARD_SYNC") {
      expect(syncMsg.active_canvas_ids).toEqual(["pt"]);
      expect(syncMsg.board_summary).toContain('[Pointing at: "Page Table Row 2" (pt_r1_c0)]');
    }

    const userMsg = ws.sent[2]!;
    expect(userMsg).toMatchObject({
      type: "USER_TEXT",
      text: "Wait, explain this row",
      pointed_element: {
        semantic_id: "pt_r1_c0",
        label: "Page Table Row 2",
        kind: "table_cell",
      },
    });
  });

  it("keeps dual-canvas branch stack idempotent across close_branch beat + BRANCH_CLOSED WS event and direct returnFromBranch()", async () => {
    const sockets: MockWebSocket[] = [];
    const board = createMockBoardApi();
    const engine = new WhiteboardLayoutEngine();

    const audioPlayer = {
      enqueueChunk: vi.fn(),
      markBeatAudioComplete: vi.fn(),
      playBeatSpeech: vi.fn(async () => ({ aborted: false, usedFallback: true })),
      replayLastBeat: vi.fn(async () => ({ aborted: false, usedFallback: true })),
      pause: vi.fn(),
      resume: vi.fn(),
      stopAll: vi.fn(),
      setPlaybackRate: vi.fn(),
      getPlaybackRate: vi.fn(() => 1 as const),
      setMuted: vi.fn(),
      isMuted: vi.fn(() => false),
      hasReplayableBeat: vi.fn(() => false),
    } as unknown as TutorAudioPlayer;

    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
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

    useStore.getState().attachBoard(createExcalidrawAdapter(board.api));
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    // Draw Main Canvas node first.
    ws.receive({ type: "TURN_STARTED", turn_id: "t1" });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b-main",
      beat: {
        beat_id: "b-main",
        speech_text: "Main canvas node.",
        actions: [{ type: "add_node", id: "main_node", kind: "box", label: "Main Memory" }],
      },
    });
    await flushAsync();
    const mainSnapshotIds = board.getElements().map((e) => e.id);
    expect(mainSnapshotIds).toContain("main_node");

    // Open branch "Fragmentation" + add 1 branch node.
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b-branch",
      beat: {
        beat_id: "b-branch",
        speech_text: "Let us side-track into fragmentation.",
        actions: [
          { type: "open_branch", title: "Fragmentation" },
          { type: "add_node", id: "frag_node", kind: "box", label: "Internal Fragmentation" },
        ],
      },
    });
    await flushAsync();

    expect(engine.getBranchTitles()).toEqual(["Fragmentation"]);
    expect(useStore.getState().activeBranchTitle).toBe("Fragmentation");
    expect(engine.getNodes().map((n) => n.semanticId)).toEqual(["frag_node"]);

    // Server emits BOTH a beat with close_branch AND a BRANCH_CLOSED WS message -> no double-pop!
    ws.receive({
      type: "BRANCH_CLOSED",
      turn_id: "t1",
      branch: {
        branch_id: "br-1",
        title: "Fragmentation",
        opened_at: "2026-12-26T16:00:00Z",
        saved_canvas_ids: ["main_node"],
        saved_board_summary: "",
        notes: [],
      },
    });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b-close",
      beat: {
        beat_id: "b-close",
        speech_text: "Back to main canvas.",
        actions: [{ type: "close_branch" }],
      },
    });
    await flushAsync();

    expect(engine.getBranchTitles()).toEqual([]);
    expect(useStore.getState().activeBranchTitle).toBeNull();
    expect(board.getElements().map((e) => e.id)).toEqual(mainSnapshotIds);

    // Re-open branch and test direct returnFromBranch() button click + echoed BRANCH_CLOSED.
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b-branch-2",
      beat: {
        beat_id: "b-branch-2",
        speech_text: "Another side track.",
        actions: [
          { type: "open_branch", title: "Page Size" },
          { type: "add_node", id: "size_node", kind: "box", label: "4 KB Page" },
        ],
      },
    });
    await flushAsync();
    expect(engine.getBranchTitles()).toEqual(["Page Size"]);

    useStore.getState().returnFromBranch();
    await flushAsync();
    expect(ws.sent.some((m) => m.type === "RETURN_FROM_BRANCH")).toBe(true);

    // Server echoes BRANCH_CLOSED back.
    ws.receive({
      type: "BRANCH_CLOSED",
      branch: {
        branch_id: "br-2",
        title: "Page Size",
        opened_at: "2026-12-26T16:01:00Z",
        saved_canvas_ids: ["main_node"],
        saved_board_summary: "",
        notes: [],
      },
    });
    await flushAsync();

    expect(engine.getBranchTitles()).toEqual([]);
    expect(useStore.getState().activeBranchTitle).toBeNull();
    expect(board.getElements().map((e) => e.id)).toEqual(mainSnapshotIds);
  });

  it("switchLanguageAndResume('ar-EG') sends END_SESSION with board_scene, resumes via POST /api/sessions/resume, opens new WS, and restores saved board", async () => {
    const sockets: MockWebSocket[] = [];
    const board = createMockBoardApi();
    const engine = new WhiteboardLayoutEngine();

    const audioPlayer = {
      enqueueChunk: vi.fn(),
      markBeatAudioComplete: vi.fn(),
      playBeatSpeech: vi.fn(async () => ({ aborted: false, usedFallback: true })),
      replayLastBeat: vi.fn(async () => ({ aborted: false, usedFallback: true })),
      pause: vi.fn(),
      resume: vi.fn(),
      stopAll: vi.fn(),
      setPlaybackRate: vi.fn(),
      getPlaybackRate: vi.fn(() => 1 as const),
      setMuted: vi.fn(),
      isMuted: vi.fn(() => false),
      hasReplayableBeat: vi.fn(() => false),
    } as unknown as TutorAudioPlayer;

    let capturedBoardScene: Record<string, unknown> | null = null;

    const resumeSessionMock = vi.fn(async () =>
      makeSnapshot({
        session_id: "sess-ar-2",
        language: "ar-EG",
        restored_board_scene: capturedBoardScene,
      }),
    );

    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ session_id: "sess-en-1", language: "en" })),
        resumeSession: resumeSessionMock,
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot()),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(createExcalidrawAdapter(board.api));
    await useStore.getState().startNewSession("os-paging", "en");
    const ws1 = sockets[0]!;
    ws1.triggerOpen();

    // Draw one node so board_scene has real semantic elements.
    ws1.receive({ type: "TURN_STARTED", turn_id: "t1" });
    ws1.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b1",
      beat: {
        beat_id: "b1",
        speech_text: "Main memory box.",
        actions: [{ type: "add_node", id: "ram_node", kind: "box", label: "Physical RAM" }],
      },
    });
    await flushAsync();

    // Initiate language switch to ar-EG.
    const switchPromise = useStore.getState().switchLanguageAndResume("ar-EG");
    await flushAsync();

    const endMsg = ws1.sent.find((m) => m.type === "END_SESSION");
    expect(endMsg).toBeDefined();
    if (endMsg?.type === "END_SESSION") {
      expect(endMsg.switch_to_language).toBe("ar-EG");
      expect(endMsg.board_scene).toBeTruthy();
      expect((endMsg.board_scene as { type?: string }).type).toBe("excalidraw");
      capturedBoardScene = endMsg.board_scene as Record<string, unknown>;
    }

    const handoff: SessionHandoffMeta = {
      session_id: "sess-en-1",
      lecture_slug: "os-paging",
      lecture_title: "Operating Systems: Paging",
      language: "en",
      current_objective_index: 0,
      current_objective_number: 1,
      completed_objective_numbers: [],
      visual_step_index: 1,
      mode: "ended",
      reason: "session_end",
      handoff_filename: "2026-12-26-os-paging-01.md",
      board_filename: "2026-12-26-os-paging-01.excalidraw",
      active_canvas_ids: ["ram_node"],
      board_summary: "Nodes: Physical RAM (ram_node)",
      compressed_summary: "",
      token_count: 1200,
      created_at: "2026-12-26T16:05:00Z",
    };

    ws1.receive({
      type: "HANDOFF_WRITTEN",
      handoff,
      switch_to_language: "ar-EG",
    });

    await switchPromise;

    expect(resumeSessionMock).toHaveBeenCalledWith({
      handoff_filename: "2026-12-26-os-paging-01.md",
      override_language: "ar-EG",
    });
    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.url).toBe("ws://localhost/ws/session/sess-ar-2");
    expect(useStore.getState().sessionId).toBe("sess-ar-2");
    expect(useStore.getState().snapshot?.language).toBe("ar-EG");
    expect(engine.getNodes().map((n) => n.semanticId)).toEqual(["ram_node"]);
    expect(board.getElements().some((e) => e.id === "ram_node")).toBe(true);
  });

  it("exposes Task 4 alignment helpers: setPointedElement, setEquationMode, and clearLastError", () => {
    const engine = new WhiteboardLayoutEngine();
    const useStore = createSessionStore({ engine });

    useStore.getState().setPointedElement({
      semanticId: "n1",
      label: "Node 1",
      kind: "box",
    });
    expect(useStore.getState().pointedElement?.semanticId).toBe("n1");

    useStore.getState().setEquationMode("svg");
    expect(useStore.getState().equationMode).toBe("svg");
    expect(engine.getEquationMode()).toBe("svg");

    useStore.setState({ lastError: "Temporary error" });
    useStore.getState().clearLastError();
    expect(useStore.getState().lastError).toBeNull();
  });

  it("replayLastBeat() unpauses and completes cleanly when paused (does not hang)", async () => {
    vi.useFakeTimers();
    try {
      const sockets: MockWebSocket[] = [];
      const engine = new WhiteboardLayoutEngine();
      const realAudioPlayer = new TutorAudioPlayer({ muted: true });

      const useStore = createSessionStore({
        engine,
        audioPlayer: realAudioPlayer,
        createWebSocket: (url) => {
          const ws = new MockWebSocket(url);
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

      await useStore.getState().startNewSession("os-paging", "en");
      const ws = sockets[0]!;
      ws.triggerOpen();
      ws.receive({ type: "SESSION_STATE", snapshot: makeSnapshot() });

      ws.receive({ type: "TURN_STARTED", turn_id: "t1" });
      ws.receive({
        type: "BEAT_ACTIONS",
        turn_id: "t1",
        beat_id: "b1",
        beat: {
          beat_id: "b1",
          speech_text: "Short cached beat.",
          pause_ms: 0,
          actions: [{ type: "add_node", id: "n1", kind: "box", label: "Cache" }],
        },
      });
      ws.receive({ type: "BEAT_DONE", turn_id: "t1", beat_id: "b1" });
      ws.receive({
        type: "TURN_DONE",
        turn_id: "t1",
        committed_beat_count: 1,
        objective_complete: true,
      });

      await vi.advanceTimersByTimeAsync(2000);
      expect(useStore.getState().hasReplayableBeat).toBe(true);
      expect(useStore.getState().activeTurnId).toBeNull();

      // Pause, then trigger replayLastBeat -> must unpause and finish without hanging.
      useStore.getState().togglePause();
      expect(useStore.getState().isPaused).toBe(true);

      let settled = false;
      const replayPromise = useStore
        .getState()
        .replayLastBeat()
        .then(() => {
          settled = true;
        });

      expect(useStore.getState().isPaused).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      await replayPromise;

      expect(settled).toBe(true);
      expect(useStore.getState().status).toBe("idle");
    } finally {
      vi.useRealTimers();
    }
  });

  it("replayLastBeat() flushes pendingAutoNextBeat and sends NEXT_BEAT after replaying a paused non-final turn", async () => {
    vi.useFakeTimers();
    try {
      const sockets: MockWebSocket[] = [];
      const engine = new WhiteboardLayoutEngine();
      const realAudioPlayer = new TutorAudioPlayer({ muted: true });

      const useStore = createSessionStore({
        engine,
        audioPlayer: realAudioPlayer,
        createWebSocket: (url) => {
          const ws = new MockWebSocket(url);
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

      await useStore.getState().startNewSession("os-paging", "en");
      const ws = sockets[0]!;
      ws.triggerOpen();
      ws.receive({ type: "SESSION_STATE", snapshot: makeSnapshot() });

      // Non-final turn completes while paused -> sets pendingAutoNextBeat without sending NEXT_BEAT.
      ws.receive({ type: "TURN_STARTED", turn_id: "t1" });
      ws.receive({
        type: "BEAT_ACTIONS",
        turn_id: "t1",
        beat_id: "b1",
        beat: {
          beat_id: "b1",
          speech_text: "First beat before pause.",
          pause_ms: 0,
          actions: [{ type: "add_node", id: "n1", kind: "box", label: "Step 1" }],
        },
      });
      ws.receive({ type: "BEAT_DONE", turn_id: "t1", beat_id: "b1" });
      await vi.advanceTimersByTimeAsync(2000);
      expect(useStore.getState().hasReplayableBeat).toBe(true);

      // Pause before TURN_DONE arrives so maybeFinishTurn parks pendingAutoNextBeat = true.
      useStore.getState().togglePause();
      expect(useStore.getState().isPaused).toBe(true);

      ws.receive({
        type: "TURN_DONE",
        turn_id: "t1",
        committed_beat_count: 1,
        objective_complete: false,
      });
      expect(useStore.getState().activeTurnId).toBeNull();
      expect(ws.sent.filter((m) => m.type === "NEXT_BEAT")).toHaveLength(0);

      // Replay while paused -> replays beat, then automatically flushes NEXT_BEAT once replay finishes.
      const replayPromise = useStore.getState().replayLastBeat();
      expect(useStore.getState().isPaused).toBe(false);
      expect(ws.sent.filter((m) => m.type === "NEXT_BEAT")).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(2000);
      await replayPromise;

      expect(ws.sent.filter((m) => m.type === "NEXT_BEAT")).toHaveLength(1);
      expect(useStore.getState().status).toBe("thinking");
    } finally {
      vi.useRealTimers();
    }
  });

  it("replayLastBeat() is guarded during an active live turn so workQueue never wedges", async () => {
    const sockets: MockWebSocket[] = [];
    const board = createMockBoardApi();
    const engine = new WhiteboardLayoutEngine();

    const playResolvers: Array<(res: PlayBeatResult) => void> = [];
    const audioPlayer = {
      enqueueChunk: vi.fn(),
      markBeatAudioComplete: vi.fn(),
      playBeatSpeech: vi.fn(() => {
        const d = createDeferred<PlayBeatResult>();
        playResolvers.push(d.resolve);
        return d.promise;
      }),
      replayLastBeat: vi.fn(async () => {
        audioPlayer.stopAll();
        return { aborted: false, usedFallback: false };
      }),
      pause: vi.fn(),
      resume: vi.fn(),
      stopAll: vi.fn(() => {
        while (playResolvers.length > 0) {
          playResolvers.shift()?.({ aborted: true, usedFallback: false });
        }
      }),
      setPlaybackRate: vi.fn(),
      getPlaybackRate: vi.fn(() => 1 as const),
      setMuted: vi.fn(),
      isMuted: vi.fn(() => false),
      hasReplayableBeat: vi.fn(() => true),
    } as unknown as TutorAudioPlayer;

    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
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

    useStore.getState().attachBoard(createExcalidrawAdapter(board.api));
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();
    ws.receive({ type: "SESSION_STATE", snapshot: makeSnapshot() });

    ws.receive({ type: "TURN_STARTED", turn_id: "t1" });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b1",
      beat: {
        beat_id: "b1",
        speech_text: "Beat 1 active",
        actions: [{ type: "add_node", id: "n1", kind: "box", label: "Beat 1" }],
      },
    });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b2",
      beat: {
        beat_id: "b2",
        speech_text: "Beat 2 queued",
        actions: [{ type: "add_node", id: "n2", kind: "box", label: "Beat 2" }],
      },
    });
    ws.receive({
      type: "TURN_DONE",
      turn_id: "t1",
      committed_beat_count: 2,
      objective_complete: false,
    });
    await flushAsync();

    // Trigger replay while t1 is active -> must be ignored without aborting b1 or wedging b2.
    await useStore.getState().replayLastBeat();
    expect(audioPlayer.replayLastBeat).not.toHaveBeenCalled();

    // Finish b1 -> b2 must draw and play cleanly, then auto-send NEXT_BEAT.
    playResolvers.shift()?.({ aborted: false, usedFallback: false });
    await flushAsync();
    expect(engine.getNodes().map((n) => n.semanticId)).toEqual(["n1", "n2"]);

    playResolvers.shift()?.({ aborted: false, usedFallback: false });
    await flushAsync();
    expect(useStore.getState().activeTurnId).toBeNull();
    expect(ws.sent.filter((m) => m.type === "NEXT_BEAT")).toHaveLength(1);
  });

  it("clears activeTurnId and unblocks Replay on turn-ending llm_unavailable ERROR while preserving activeTurnId on tts_unavailable", async () => {
    const sockets: MockWebSocket[] = [];
    const engine = new WhiteboardLayoutEngine();
    const audioPlayer = {
      enqueueChunk: vi.fn(),
      markBeatAudioComplete: vi.fn(),
      playBeatSpeech: vi.fn(async () => ({ aborted: false, usedFallback: true })),
      replayLastBeat: vi.fn(async () => ({ aborted: false, usedFallback: false })),
      pause: vi.fn(),
      resume: vi.fn(),
      stopAll: vi.fn(),
      setPlaybackRate: vi.fn(),
      getPlaybackRate: vi.fn(() => 1 as const),
      setMuted: vi.fn(),
      isMuted: vi.fn(() => false),
      hasReplayableBeat: vi.fn(() => true),
    } as unknown as TutorAudioPlayer;

    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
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

    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    ws.receive({ type: "TURN_STARTED", turn_id: "t-err" });
    expect(useStore.getState().activeTurnId).toBe("t-err");
    expect(useStore.getState().status).toBe("thinking");

    // Non-fatal tts_unavailable must NOT clear activeTurnId.
    ws.receive({
      type: "ERROR",
      turn_id: "t-err",
      code: "tts_unavailable",
      message: "Piper voice missing",
      recoverable: true,
    });
    expect(useStore.getState().activeTurnId).toBe("t-err");
    expect(useStore.getState().status).toBe("thinking");

    // Turn-ending llm_unavailable must clear activeTurnId and leave "thinking" so controls/Replay never wedge.
    ws.receive({
      type: "ERROR",
      turn_id: "t-err",
      code: "llm_unavailable",
      message: "llama-server crashed",
      recoverable: true,
    });
    expect(useStore.getState().activeTurnId).toBeNull();
    expect(useStore.getState().status).toBe("error");
    expect(useStore.getState().lastError).toBe("llama-server crashed");

    await useStore.getState().replayLastBeat();
    expect(audioPlayer.replayLastBeat).toHaveBeenCalledTimes(1);
  });

  it("does not double-pop depth-2 nested branches on BRANCH_CLOSED + close_branch beat or returnFromBranch() + echoed BRANCH_CLOSED", async () => {
    const sockets: MockWebSocket[] = [];
    const board = createMockBoardApi();
    const engine = new WhiteboardLayoutEngine();

    const audioPlayer = {
      enqueueChunk: vi.fn(),
      markBeatAudioComplete: vi.fn(),
      playBeatSpeech: vi.fn(async () => ({ aborted: false, usedFallback: true })),
      replayLastBeat: vi.fn(async () => ({ aborted: false, usedFallback: true })),
      pause: vi.fn(),
      resume: vi.fn(),
      stopAll: vi.fn(),
      setPlaybackRate: vi.fn(),
      getPlaybackRate: vi.fn(() => 1 as const),
      setMuted: vi.fn(),
      isMuted: vi.fn(() => false),
      hasReplayableBeat: vi.fn(() => false),
    } as unknown as TutorAudioPlayer;

    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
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

    useStore.getState().attachBoard(createExcalidrawAdapter(board.api));
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    // Open outer branch "A", then inner branch "B".
    ws.receive({ type: "TURN_STARTED", turn_id: "t1" });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b-open-a",
      beat: {
        beat_id: "b-open-a",
        speech_text: "Open branch A.",
        actions: [
          { type: "open_branch", title: "A" },
          { type: "add_node", id: "node_a", kind: "box", label: "Branch A" },
        ],
      },
    });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b-open-b",
      beat: {
        beat_id: "b-open-b",
        speech_text: "Open nested branch B.",
        actions: [
          { type: "open_branch", title: "B" },
          { type: "add_node", id: "node_b", kind: "box", label: "Branch B" },
        ],
      },
    });
    await flushAsync();
    expect(engine.getBranchTitles()).toEqual(["A", "B"]);

    // Case 1: WS emits BRANCH_CLOSED("B") followed by beat containing close_branch -> only "B" pops!
    ws.receive({
      type: "BRANCH_CLOSED",
      turn_id: "t1",
      branch: {
        branch_id: "br-b",
        title: "B",
        opened_at: "2026-12-26T16:10:00Z",
        saved_canvas_ids: ["node_a"],
        saved_board_summary: "",
        notes: [],
      },
    });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b-close-b",
      beat: {
        beat_id: "b-close-b",
        speech_text: "Back to branch A.",
        actions: [{ type: "close_branch" }],
      },
    });
    await flushAsync();

    expect(engine.getBranchTitles()).toEqual(["A"]);
    expect(useStore.getState().activeBranchTitle).toBe("A");
    expect(engine.getNodes().map((n) => n.semanticId)).toEqual(["node_a"]);

    // Case 2: Re-open "B", click returnFromBranch(), then server echoes BRANCH_CLOSED("B") -> only "B" pops!
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b-reopen-b",
      beat: {
        beat_id: "b-reopen-b",
        speech_text: "Re-open nested branch B.",
        actions: [
          { type: "open_branch", title: "B" },
          { type: "add_node", id: "node_b2", kind: "box", label: "Branch B2" },
        ],
      },
    });
    await flushAsync();
    expect(engine.getBranchTitles()).toEqual(["A", "B"]);

    useStore.getState().returnFromBranch();
    await flushAsync();
    expect(engine.getBranchTitles()).toEqual(["A"]);

    ws.receive({
      type: "BRANCH_CLOSED",
      branch: {
        branch_id: "br-b2",
        title: "B",
        opened_at: "2026-12-26T16:11:00Z",
        saved_canvas_ids: ["node_a"],
        saved_board_summary: "",
        notes: [],
      },
    });
    await flushAsync();

    expect(engine.getBranchTitles()).toEqual(["A"]);
    expect(useStore.getState().activeBranchTitle).toBe("A");
    expect(engine.getNodes().map((n) => n.semanticId)).toEqual(["node_a"]);
  });

  it("leaveSession() settles pendingLanguageSwitch so a later session's HANDOFF_WRITTEN cannot trigger resumeFromHandoff", async () => {
    const sockets: MockWebSocket[] = [];
    const engine = new WhiteboardLayoutEngine();
    const resumeSessionMock = vi.fn(async () =>
      makeSnapshot({ session_id: "sess-unexpected-resume", language: "ar-EG" }),
    );
    let createCount = 0;

    const useStore = createSessionStore({
      engine,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => {
          createCount += 1;
          return makeSnapshot({ session_id: `sess-${createCount}`, language: "en" });
        }),
        resumeSession: resumeSessionMock,
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot()),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    await useStore.getState().startNewSession("os-paging", "en");
    const ws1 = sockets[0]!;
    ws1.triggerOpen();

    // Start an in-flight language switch, then leaveSession() before HANDOFF_WRITTEN arrives.
    const switchPromise = useStore.getState().switchLanguageAndResume("ar-EG");
    let switchError: Error | null = null;
    const handled = switchPromise.catch((err: Error) => {
      switchError = err;
    });

    useStore.getState().leaveSession();
    await Promise.race([handled, new Promise((resolve) => setTimeout(resolve, 50))]);
    expect(switchError).toBeInstanceOf(Error);

    // Start a new session and receive a normal HANDOFF_WRITTEN -> must NOT trigger resumeFromHandoff!
    await useStore.getState().startNewSession("os-paging", "en");
    const ws2 = sockets[1]!;
    ws2.triggerOpen();

    ws2.receive({
      type: "HANDOFF_WRITTEN",
      handoff: {
        session_id: "sess-2",
        lecture_slug: "os-paging",
        lecture_title: "Operating Systems: Paging",
        language: "en",
        current_objective_index: 0,
        current_objective_number: 1,
        completed_objective_numbers: [],
        visual_step_index: 0,
        mode: "main",
        reason: "context_budget_75pct",
        handoff_filename: "2026-12-26-os-paging-01.md",
        board_filename: null,
        active_canvas_ids: [],
        board_summary: "",
        compressed_summary: "",
        token_count: 3500,
        created_at: "2026-12-26T16:12:00Z",
      },
      switch_to_language: null,
    });
    await flushAsync();

    expect(resumeSessionMock).not.toHaveBeenCalled();
    expect(useStore.getState().sessionId).toBe("sess-2");
  });

  it("voice_barge_in_halts_audio_discards_queued_beats_latches_pointer_and_renders_voice_transcript", async () => {
    localStorage.removeItem("tutor.micMode");
    const sockets: MockWebSocket[] = [];
    const board = createMockBoardApi();
    const engine = new WhiteboardLayoutEngine();

    const playResolvers: Array<(res: PlayBeatResult) => void> = [];
    const audioPlayer = {
      enqueueChunk: vi.fn(),
      markBeatAudioComplete: vi.fn(),
      playBeatSpeech: vi.fn(() => {
        const d = createDeferred<PlayBeatResult>();
        playResolvers.push(d.resolve);
        return d.promise;
      }),
      replayLastBeat: vi.fn(async () => ({ aborted: false, usedFallback: false })),
      pause: vi.fn(),
      resume: vi.fn(),
      stopAll: vi.fn(() => {
        while (playResolvers.length > 0) {
          playResolvers.shift()?.({ aborted: true, usedFallback: false });
        }
      }),
      setPlaybackRate: vi.fn(),
      getPlaybackRate: vi.fn(() => 1 as const),
      setMuted: vi.fn(),
      isMuted: vi.fn(() => false),
      hasReplayableBeat: vi.fn(() => true),
    } as unknown as TutorAudioPlayer;

    const initialSnapshot = makeSnapshot();
    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => initialSnapshot),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => initialSnapshot),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    expect(useStore.getState().micMode).toBe("off");
    useStore.getState().attachBoard(createExcalidrawAdapter(board.api));
    await useStore.getState().startNewSession("os-paging", "en");

    const ws = sockets[0]!;
    ws.triggerOpen();
    ws.receive({ type: "SESSION_STATE", snapshot: initialSnapshot });

    ws.receive({ type: "TURN_STARTED", turn_id: "t1", prompt_tokens: 1400 });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b1",
      beat_index: 0,
      beat: {
        beat_id: "b1",
        speech_text: "First beat draws VPN box.",
        pause_ms: 200,
        actions: [
          {
            type: "add_node",
            id: "b1",
            kind: "box",
            label: "VPN Box",
            zone: "left",
          },
        ],
      },
    });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      beat_id: "b2",
      beat_index: 1,
      beat: {
        beat_id: "b2",
        speech_text: "Second beat should never draw after barge-in.",
        pause_ms: 200,
        actions: [
          {
            type: "add_node",
            id: "b2",
            kind: "box",
            label: "Unplayed Beat 2",
            zone: "right",
          },
        ],
      },
    });

    await flushAsync();
    expect(useStore.getState().status).toBe("speaking");
    expect(engine.getNodes().map((n) => n.semanticId)).toEqual(["b1"]);

    // User points at an arrow right as speech starts.
    useStore.getState().setPointedElement({
      semanticId: "arrow_1",
      label: "VPN Arrow",
      kind: "arrow",
    });
    ws.sent.length = 0;
    vi.mocked(audioPlayer.stopAll).mockClear();

    // Synchronous voice barge-in.
    useStore.getState().beginVoiceBargeIn("vad");
    expect(audioPlayer.stopAll).toHaveBeenCalledTimes(1);
    expect(useStore.getState().status).toBe("listening");
    expect(useStore.getState().activeVoiceCapture).toBe("vad");

    await flushAsync();
    // b2 was discarded from workQueue and never drawn.
    expect(engine.getNodes().map((n) => n.semanticId)).toEqual(["b1"]);
    expect(audioPlayer.playBeatSpeech).toHaveBeenCalledTimes(1);

    expect(ws.sent[0]).toEqual({ type: "CANCEL_TURN" });
    expect(ws.sent[1]).toMatchObject({
      type: "COMMITTED_BOARD_SYNC",
      active_canvas_ids: ["b1"],
    });

    // Cursor drifts off the arrow while user finishes speaking.
    useStore.getState().setPointedElement(null);
    useStore.getState().completeVoiceBargeIn("UklGRg==");

    expect(useStore.getState().status).toBe("thinking");
    expect(useStore.getState().activeVoiceCapture).toBeNull();
    expect(useStore.getState().latchedPointedElement).toBeNull();

    const voiceMsg = ws.sent.find((m) => m.type === "USER_VOICE_AUDIO");
    expect(voiceMsg).toEqual({
      type: "USER_VOICE_AUDIO",
      audio_b64: "UklGRg==",
      filename: "speech.wav",
      pointed_element: {
        semantic_id: "arrow_1",
        label: "VPN Arrow",
        kind: "arrow",
      },
    });

    // Server emits VOICE_TRANSCRIPT before TURN_STARTED.
    ws.receive({
      type: "VOICE_TRANSCRIPT",
      text: "Wait, what does that arrow mean?",
      language: "en",
      duration_s: 1.9,
    });

    const userItems = useStore
      .getState()
      .lessonTrack.filter((item) => item.kind === "user");
    expect(userItems[userItems.length - 1]).toMatchObject({
      kind: "user",
      text: "Wait, what does that arrow mean?",
      language: "en",
    });

    // Recoverable empty_transcript error returns status cleanly to "idle".
    ws.receive({
      type: "ERROR",
      code: "empty_transcript",
      message: "No speech detected in audio clip.",
      recoverable: true,
    });
    expect(useStore.getState().status).toBe("idle");
    expect(useStore.getState().lastError).toContain("No speech detected");
  });

  it("hydrates_micMode_from_localStorage_and_reverts_to_off_on_stt_not_installed", async () => {
    localStorage.setItem("tutor.micMode", "auto-vad");
    const sockets: MockWebSocket[] = [];
    const useStore = createSessionStore({
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ language: "ar-EG" })),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot({ language: "ar-EG" })),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    expect(useStore.getState().micMode).toBe("auto-vad");
    await useStore.getState().startNewSession("os-paging", "ar-EG");
    const ws = sockets[0]!;
    ws.triggerOpen();

    useStore.getState().beginVoiceBargeIn("ptt");
    useStore.getState().completeVoiceBargeIn("UklGRg==");
    expect(useStore.getState().status).toBe("thinking");

    ws.receive({
      type: "ERROR",
      code: "stt_not_installed",
      message: "Arabic STT model missing",
      recoverable: true,
    });

    expect(useStore.getState().micMode).toBe("off");
    expect(localStorage.getItem("tutor.micMode")).toBe("off");
    expect(useStore.getState().status).toBe("idle");
    expect(useStore.getState().lastError).toMatch(/install/i);
    localStorage.removeItem("tutor.micMode");
  });

  it("test_start_quiz_saves_board_activates_drawing_mode_and_restores_on_exit", async () => {
    const sockets: MockWebSocket[] = [];
    const engine = new WhiteboardLayoutEngine();
    const savedScene = {
      type: "excalidraw",
      version: 2,
      elements: [
        {
          id: "lesson_node",
          type: "rectangle",
          x: 100,
          y: 100,
          width: 160,
          height: 60,
          isDeleted: false,
          customData: { semanticId: "lesson_node", label: "Lesson Node", kind: "box" },
        },
      ],
      appState: {},
      files: {},
    };
    const boardAdapter = {
      render: vi.fn(),
      serialize: vi.fn(() => savedScene),
      restore: vi.fn((raw: Record<string, unknown> | string | null) =>
        raw && typeof raw === "object"
          ? {
              elements: (raw as { elements?: unknown[] }).elements ?? [],
              appState: {},
              files: {},
            }
          : null,
      ),
      isEditingText: vi.fn(() => false),
      setDrawingMode: vi.fn(),
      exportImage: vi.fn(async () => ({ pngBase64: "AQID", width: 800, height: 600 })),
      getStudentElements: vi.fn(() => []),
      clearForQuiz: vi.fn(),
    };

    const useStore = createSessionStore({
      engine,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ mode: "objective_complete" })),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot({ mode: "objective_complete" })),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(boardAdapter);
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    useStore.getState().startQuiz();
    expect(ws.sent[0]).toEqual({ type: "CANCEL_TURN" });
    expect(ws.sent[1]).toEqual({
      type: "START_QUIZ",
      board_scene: savedScene,
      format_override: null,
    });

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
      lesson_board_filename: "lesson-1.excalidraw",
    });

    expect(boardAdapter.clearForQuiz).toHaveBeenCalledTimes(1);
    expect(boardAdapter.setDrawingMode).toHaveBeenCalledWith(true);
    expect(useStore.getState().quiz?.activeItem?.item_id).toBe("obj-01-wb-1");

    useStore.getState().exitQuiz();
    expect(boardAdapter.setDrawingMode).toHaveBeenLastCalledWith(false);
    expect(boardAdapter.restore).toHaveBeenCalledWith(savedScene);
    expect(useStore.getState().quiz).toBeNull();
    expect(ws.sent[ws.sent.length - 1]).toEqual({ type: "EXIT_QUIZ" });
  });

  it("test_voice_finish_requested_auto_exports_png_and_submits", async () => {
    const sockets: MockWebSocket[] = [];
    const engine = new WhiteboardLayoutEngine();
    const audioPlayer = {
      enqueueChunk: vi.fn(),
      markBeatAudioComplete: vi.fn(),
      playBeatSpeech: vi.fn(async () => ({ aborted: false, usedFallback: false })),
      playEphemeralAudio: vi.fn(async () => {}),
      replayLastBeat: vi.fn(async () => ({ aborted: false, usedFallback: false })),
      pause: vi.fn(),
      resume: vi.fn(),
      stopAll: vi.fn(),
      setPlaybackRate: vi.fn(),
      getPlaybackRate: vi.fn(() => 1 as const),
      setMuted: vi.fn(),
      isMuted: vi.fn(() => false),
      hasReplayableBeat: vi.fn(() => false),
    } as unknown as TutorAudioPlayer;

    const studentEls = [
      { id: "s1", type: "rectangle", text: "VPN", x: 10, y: 20, width: 100, height: 50 },
    ];
    const studentCanvasScene = {
      type: "excalidraw",
      version: 2,
      elements: [
        {
          id: "s1",
          type: "freedraw",
          x: 10,
          y: 20,
          width: 100,
          height: 50,
          isDeleted: false,
        },
      ],
      appState: {},
      files: {},
    };
    const boardAdapter = {
      render: vi.fn(),
      serialize: vi.fn(() => studentCanvasScene),
      restore: vi.fn(() => ({
        elements: studentCanvasScene.elements,
        appState: {},
        files: {},
      })),
      isEditingText: vi.fn(() => false),
      setDrawingMode: vi.fn(),
      exportImage: vi.fn(async () => ({
        pngBase64: "iVBORw0KGgo=",
        width: 1024,
        height: 512,
      })),
      getStudentElements: vi.fn(() => studentEls),
      clearForQuiz: vi.fn(),
    };

    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(boardAdapter);
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    ws.receive({
      type: "QUIZ_STARTED",
      objective_number: 1,
      quiz_prompt: "Draw the translation flow.",
      items: [
        {
          item_id: "obj-01-wb-1",
          format: "whiteboard_draw",
          source: "default_whiteboard",
          exam_question_id: null,
          prompt: "Draw the translation flow.",
          options: [],
          rubric: ["VPN"],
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

    ws.receive({
      type: "QUIZ_FINISH_REQUESTED",
      item_id: "obj-01-wb-1",
      transcript: "I'm done",
      source: "voice",
    });
    await flushAsync();

    expect(boardAdapter.exportImage).toHaveBeenCalledWith({ maxSidePx: 1024 });
    expect(boardAdapter.getStudentElements).toHaveBeenCalledTimes(1);
    expect(ws.sent).toContainEqual({
      type: "SUBMIT_QUIZ",
      item_id: "obj-01-wb-1",
      canvas_png_b64: "iVBORw0KGgo=",
      student_elements: studentEls,
    });

    // QUIZ_RESULT with board_actions preserves student strokes in SceneGraph.baseSnapshot and renders annotations.
    boardAdapter.render.mockClear();
    ws.receive({
      type: "QUIZ_RESULT",
      item_id: "obj-01-wb-1",
      passed: false,
      feedback: "Good start, add the offset path.",
      correct_answer: null,
      mistake_notes: ["Missing offset arrow"],
      board_actions: [
        { type: "add_node", id: "offset_fix", kind: "note", label: "Add Offset", zone: "right" },
      ],
      graded_via: "vision",
      answering_style_notes: "",
      hints_used: 0,
      attempt_number: 1,
      can_retry: true,
      has_next_item: false,
      next_index: null,
    });
    await flushAsync();

    expect(useStore.getState().quiz?.lastResult?.feedback).toBe(
      "Good start, add the offset path.",
    );
    expect(engine.getSceneGraph().baseSnapshot?.elements).toHaveLength(1);
    expect(boardAdapter.render).toHaveBeenCalled();

    // QUIZ_FEEDBACK_AUDIO plays via ephemeral audio without overwriting replay cache.
    ws.receive({
      type: "QUIZ_FEEDBACK_AUDIO",
      item_id: "obj-01-wb-1",
      media_type: "audio/wav",
      voice: "en_US-lessac-medium",
      audio_b64: btoa("fake-wav"),
    });
    expect(audioPlayer.playEphemeralAudio).toHaveBeenCalledWith({
      audioB64: btoa("fake-wav"),
      mediaType: "audio/wav",
      fallbackText: "Good start, add the offset path.",
    });
  });

  it("test_voice_finish_with_empty_mcq_or_short_answer_resets_status_to_idle", async () => {
    const sockets: MockWebSocket[] = [];
    const useStore = createSessionStore({
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    ws.receive({
      type: "QUIZ_STARTED",
      objective_number: 1,
      quiz_prompt: "Which component caches translations?",
      items: [
        {
          item_id: "obj-01-q1",
          format: "mcq",
          source: "exam_matched",
          exam_question_id: "q1",
          prompt: "Which component caches translations?",
          options: [{ label: "A", text: "TLB" }],
          rubric: [],
          explanation_hint: "",
          starter_actions: [],
        },
        {
          item_id: "obj-01-q2",
          format: "short_answer",
          source: "exam_style_generated",
          exam_question_id: null,
          prompt: "Explain TLB shootdown.",
          options: [],
          rubric: [],
          explanation_hint: "",
          starter_actions: [],
        },
      ],
      current_index: 0,
      vision_available: true,
      exam_alignment_mode: "matched_questions",
      exam_title: "Midterm",
      lesson_board_filename: null,
    });

    useStore.setState({ status: "thinking" });
    ws.receive({
      type: "QUIZ_FINISH_REQUESTED",
      item_id: "obj-01-q1",
      transcript: "I'm done",
      source: "voice",
    });

    expect(useStore.getState().status).toBe("idle");
    expect(useStore.getState().lastError).toMatch(/select an answer/i);
    expect(ws.sent.some((m) => m.type === "SUBMIT_QUIZ")).toBe(false);

    ws.receive({
      type: "QUIZ_ITEM_READY",
      objective_number: 1,
      item: {
        item_id: "obj-01-q2",
        format: "short_answer",
        source: "exam_style_generated",
        exam_question_id: null,
        prompt: "Explain TLB shootdown.",
        options: [],
        rubric: [],
        explanation_hint: "",
        starter_actions: [],
      },
      current_index: 1,
      total_items: 2,
      is_retry: false,
    });

    useStore.setState({ status: "thinking" });
    ws.receive({
      type: "QUIZ_FINISH_REQUESTED",
      item_id: "obj-01-q2",
      transcript: "I'm done",
      source: "text",
    });

    expect(useStore.getState().status).toBe("idle");
    expect(useStore.getState().lastError).toMatch(/enter an answer/i);
    expect(ws.sent.some((m) => m.type === "SUBMIT_QUIZ")).toBe(false);
  });

  it("test_mid_quiz_end_session_and_start_objective_preserve_lesson_board_and_clear_quiz", async () => {
    const sockets: MockWebSocket[] = [];
    const savedLessonScene = {
      type: "excalidraw",
      version: 2,
      elements: [{ id: "lesson_box", type: "rectangle", isDeleted: false }],
      appState: {},
      files: {},
    };
    const quizCanvasScene = {
      type: "excalidraw",
      version: 2,
      elements: [{ id: "student_scribble", type: "freedraw", isDeleted: false }],
      appState: {},
      files: {},
    };
    let activeScene = savedLessonScene;
    const boardAdapter = {
      render: vi.fn(),
      serialize: vi.fn(() => activeScene),
      restore: vi.fn(() => ({ elements: [], appState: {}, files: {} })),
      isEditingText: vi.fn(() => false),
      setDrawingMode: vi.fn(),
      exportImage: vi.fn(async () => null),
      getStudentElements: vi.fn(() => []),
      clearForQuiz: vi.fn(() => {
        activeScene = quizCanvasScene;
      }),
    };

    const useStore = createSessionStore({
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ mode: "objective_complete" })),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot({ mode: "objective_complete" })),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(boardAdapter);
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    const wbQuizStarted: ServerWsMessage = {
      type: "QUIZ_STARTED",
      objective_number: 1,
      quiz_prompt: "Draw the page table.",
      items: [
        {
          item_id: "obj-01-wb-1",
          format: "whiteboard_draw",
          source: "default_whiteboard",
          exam_question_id: null,
          prompt: "Draw the page table.",
          options: [],
          rubric: [],
          explanation_hint: "",
          starter_actions: [],
        },
      ],
      current_index: 0,
      vision_available: true,
      exam_alignment_mode: "none",
      exam_title: "",
      lesson_board_filename: null,
    };

    // Case 1: Switching objective mid-quiz preserves savedLessonScene and clears quiz.
    useStore.getState().startQuiz();
    ws.receive(wbQuizStarted);
    expect(activeScene).toBe(quizCanvasScene);

    useStore.getState().startObjective(1);
    const startObjMsg = ws.sent.find((m) => m.type === "START_OBJECTIVE");
    expect(startObjMsg).toEqual({
      type: "START_OBJECTIVE",
      objective_index: 1,
      board_scene: savedLessonScene,
    });
    expect(useStore.getState().quiz).toBeNull();
    expect(boardAdapter.setDrawingMode).toHaveBeenLastCalledWith(false);

    // Case 2: Ending session mid-quiz preserves savedLessonScene, exits drawing mode, and clears quiz.
    activeScene = savedLessonScene;
    useStore.getState().startQuiz();
    ws.receive(wbQuizStarted);
    expect(activeScene).toBe(quizCanvasScene);

    const endPromise = useStore.getState().endSession();
    const endMsg = ws.sent.find((m) => m.type === "END_SESSION");
    expect(endMsg).toEqual({
      type: "END_SESSION",
      switch_to_language: null,
      board_scene: savedLessonScene,
    });
    expect(useStore.getState().quiz).toBeNull();
    expect(boardAdapter.setDrawingMode).toHaveBeenLastCalledWith(false);

    ws.receive({
      type: "HANDOFF_WRITTEN",
      handoff: {
        session_id: "sess-1",
        lecture_slug: "os-paging",
        lecture_title: "Operating Systems: Paging",
        language: "en",
        current_objective_index: 0,
        current_objective_number: 1,
        completed_objective_numbers: [],
        visual_step_index: 0,
        mode: "ended",
        reason: "session_end",
        handoff_filename: "handoff.md",
        board_filename: "board.excalidraw",
        active_canvas_ids: [],
        board_summary: "",
        compressed_summary: "",
        token_count: 1000,
        created_at: "2026-12-29T21:00:00Z",
      },
      switch_to_language: null,
    });
    await endPromise;
    expect(useStore.getState().quiz).toBeNull();
  });

  it("test_quiz_hint_turn_does_not_auto_next_beat_or_wipe_whiteboard_drawing", async () => {
    const sockets: MockWebSocket[] = [];
    const studentStroke = { id: "freehand-1", type: "freedraw", isDeleted: false };
    const quizScene = {
      type: "excalidraw",
      version: 2,
      elements: [studentStroke],
      appState: {},
      files: {},
    };
    const boardAdapter = {
      render: vi.fn(),
      serialize: vi.fn(() => quizScene),
      restore: vi.fn(() => ({ elements: [studentStroke], appState: {}, files: {} })),
      isEditingText: vi.fn(() => false),
      setDrawingMode: vi.fn(),
      exportImage: vi.fn(async () => ({ pngBase64: "abc", width: 100, height: 100 })),
      getStudentElements: vi.fn(() => [studentStroke]),
      clearForQuiz: vi.fn(),
    };
    const audioPlayer = {
      enqueueChunk: vi.fn(),
      markBeatAudioComplete: vi.fn(),
      playBeatSpeech: vi.fn(async () => ({ aborted: false, usedFallback: true })),
      replayLastBeat: vi.fn(async () => ({ aborted: false, usedFallback: true })),
      pause: vi.fn(),
      resume: vi.fn(),
      stopAll: vi.fn(),
      setPlaybackRate: vi.fn(),
      getPlaybackRate: vi.fn(() => 1 as const),
      setMuted: vi.fn(),
      isMuted: vi.fn(() => false),
      hasReplayableBeat: vi.fn(() => true),
    } as unknown as TutorAudioPlayer;

    const engine = new WhiteboardLayoutEngine();
    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(boardAdapter);
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    ws.receive({
      type: "QUIZ_STARTED",
      objective_number: 1,
      quiz_prompt: "Draw the page table.",
      items: [
        {
          item_id: "obj-01-wb-1",
          format: "whiteboard_draw",
          source: "default_whiteboard",
          exam_question_id: null,
          prompt: "Draw the page table.",
          options: [],
          rubric: [],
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
    boardAdapter.render.mockClear();

    // 1. Speech-only hint beat (actions: []) must NOT render over student drawing and must NOT send NEXT_BEAT.
    ws.receive({ type: "TURN_STARTED", turn_id: "t-hint-1" });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t-hint-1",
      beat_id: "b-hint-1",
      beat: { beat_id: "b-hint-1", speech_text: "Check the offset bits first.", actions: [] },
    });
    ws.receive({ type: "TURN_DONE", turn_id: "t-hint-1", objective_complete: false });
    await flushAsync();

    expect(boardAdapter.render).not.toHaveBeenCalled();
    expect(ws.sent.some((m) => m.type === "NEXT_BEAT")).toBe(false);
    expect(useStore.getState().status).toBe("idle");

    // 2. If a hint beat unexpectedly includes actions, student strokes MUST be snapshotted into baseSnapshot first.
    ws.receive({ type: "TURN_STARTED", turn_id: "t-hint-2" });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t-hint-2",
      beat_id: "b-hint-2",
      beat: {
        beat_id: "b-hint-2",
        speech_text: "Here is a reminder note.",
        actions: [{ type: "add_node", id: "hint_note", kind: "note", label: "4KB = 2^12" }],
      },
    });
    ws.receive({ type: "TURN_DONE", turn_id: "t-hint-2", objective_complete: false });
    await flushAsync();

    expect(engine.getSceneGraph().baseSnapshot?.elements).toHaveLength(1);
    expect(ws.sent.some((m) => m.type === "NEXT_BEAT")).toBe(false);
    expect(useStore.getState().status).toBe("idle");
  });

  it("test_empty_whiteboard_submit_shows_error_without_sending_submit_quiz", async () => {
    const sockets: MockWebSocket[] = [];
    const boardAdapter = {
      render: vi.fn(),
      serialize: vi.fn(() => ({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} })),
      restore: vi.fn(() => ({ elements: [], appState: {}, files: {} })),
      isEditingText: vi.fn(() => false),
      setDrawingMode: vi.fn(),
      exportImage: vi.fn(async () => null),
      getStudentElements: vi.fn(() => []),
      clearForQuiz: vi.fn(),
    };

    const useStore = createSessionStore({
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(boardAdapter);
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    ws.receive({
      type: "QUIZ_STARTED",
      objective_number: 1,
      quiz_prompt: "Draw the page table.",
      items: [
        {
          item_id: "obj-01-wb-1",
          format: "whiteboard_draw",
          source: "default_whiteboard",
          exam_question_id: null,
          prompt: "Draw the page table.",
          options: [],
          rubric: [],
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

    await useStore.getState().submitQuizDrawing();
    expect(ws.sent.some((m) => m.type === "SUBMIT_QUIZ")).toBe(false);
    expect(useStore.getState().quiz?.submitting).toBe(false);
    expect(useStore.getState().status).toBe("idle");
    expect(useStore.getState().lastError).toBe("Draw on the whiteboard before submitting.");
  });

  it("test_start_objective_current_pill_mid_quiz_restores_saved_lesson_board", async () => {
    const sockets: MockWebSocket[] = [];
    const savedLessonScene = {
      type: "excalidraw",
      version: 2,
      elements: [{ id: "lesson_box", type: "rectangle", isDeleted: false }],
      appState: {},
      files: {},
    };
    const boardAdapter = {
      render: vi.fn(),
      serialize: vi.fn(() => savedLessonScene),
      restore: vi.fn(() => ({
        elements: savedLessonScene.elements,
        appState: {},
        files: {},
      })),
      isEditingText: vi.fn(() => false),
      setDrawingMode: vi.fn(),
      exportImage: vi.fn(async () => null),
      getStudentElements: vi.fn(() => []),
      clearForQuiz: vi.fn(),
    };

    const useStore = createSessionStore({
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () =>
          makeSnapshot({ mode: "objective_complete", current_objective_index: 0 }),
        ),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () =>
          makeSnapshot({ mode: "objective_complete", current_objective_index: 0 }),
        ),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(boardAdapter);
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    useStore.getState().startQuiz();
    ws.receive({
      type: "QUIZ_STARTED",
      objective_number: 1,
      quiz_prompt: "Draw the page table.",
      items: [
        {
          item_id: "obj-01-wb-1",
          format: "whiteboard_draw",
          source: "default_whiteboard",
          exam_question_id: null,
          prompt: "Draw the page table.",
          options: [],
          rubric: [],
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
    boardAdapter.restore.mockClear();

    // Clicking the CURRENT objective pill (index 0) mid-quiz restores savedLessonScene.
    useStore.getState().startObjective(0);
    expect(boardAdapter.restore).toHaveBeenCalledWith(savedLessonScene);
    expect(useStore.getState().quiz).toBeNull();
    expect(boardAdapter.setDrawingMode).toHaveBeenLastCalledWith(false);
  });

  it("endSession() returns EndedSessionInfo, marks snapshot ended, guards concurrent/repeat calls, and ignores stale lastHandoff", async () => {
    const sockets: MockWebSocket[] = [];
    const useStore = createSessionStore({
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () =>
          makeSnapshot({
            session_id: "sess-b",
            lecture_slug: "os-paging",
            language: "ar-EG",
            prior_session_ids: [],
            last_handoff_filename: null,
          }),
        ),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot()),
        buildSessionWsUrl: (id) => `ws://localhost/ws/session/${id}`,
        saveBoard: vi.fn(),
      },
    });

    // Inactive store returns null.
    expect(await useStore.getState().endSession()).toBeNull();

    await useStore.getState().startNewSession("os-paging", "ar-EG");
    const ws1 = sockets[0]!;
    ws1.triggerOpen();

    // Start endSession() and fire a concurrent duplicate call while HANDOFF_WRITTEN is in flight.
    const firstEnd = useStore.getState().endSession();
    const duplicateEnd = await useStore.getState().endSession();
    expect(duplicateEnd).toBeNull();
    expect(ws1.sent.filter((m) => m.type === "END_SESSION")).toHaveLength(1);

    ws1.receive({
      type: "HANDOFF_WRITTEN",
      handoff: {
        session_id: "sess-b",
        lecture_slug: "os-paging",
        lecture_title: "Operating Systems: Paging",
        language: "ar-EG",
        current_objective_index: 0,
        current_objective_number: 1,
        completed_objective_numbers: [1],
        visual_step_index: 0,
        mode: "ended",
        reason: "session_end",
        handoff_filename: "2026-12-30-os-paging-b.md",
        board_filename: null,
        active_canvas_ids: [],
        board_summary: "",
        compressed_summary: "",
        token_count: 900,
        created_at: "2026-12-30T20:00:00Z",
        prior_session_ids: ["sess-a"],
      },
      switch_to_language: null,
    });

    const endedInfo = await firstEnd;
    expect(endedInfo).toEqual({
      sessionId: "sess-b",
      lectureSlug: "os-paging",
      handoffFilename: "2026-12-30-os-paging-b.md",
      language: "ar-EG",
      priorSessionIds: ["sess-a"],
    });
    expect(useStore.getState().wsConnected).toBe(false);
    expect(useStore.getState().snapshot?.mode).toBe("ended");
    expect(useStore.getState().snapshot?.last_handoff_filename).toBe(
      "2026-12-30-os-paging-b.md",
    );

    // Calling endSession() again after session is already ended returns null.
    expect(await useStore.getState().endSession()).toBeNull();

    // Stale lastHandoff from sess-b must NOT leak when a new session (sess-c) ends without HANDOFF_WRITTEN.
    useStore.setState({
      sessionId: "sess-c",
      wsConnected: false,
      snapshot: makeSnapshot({
        session_id: "sess-c",
        lecture_slug: "os-paging",
        language: "en",
        mode: "main",
        last_handoff_filename: null,
        prior_session_ids: [],
      }),
    });

    const staleSafeInfo = await useStore.getState().endSession();
    expect(staleSafeInfo).toEqual({
      sessionId: "sess-c",
      lectureSlug: "os-paging",
      handoffFilename: null,
      language: "en",
      priorSessionIds: [],
    });
    expect(useStore.getState().snapshot?.mode).toBe("ended");
  });
});
