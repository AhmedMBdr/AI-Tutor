import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@excalidraw/excalidraw", () => ({
  convertToExcalidrawElements: vi.fn((skeletons: Array<Record<string, unknown>>) =>
    skeletons.map((s, idx) => ({
      id: (s.id as string) ?? `el-${idx}`,
      type: (s.type as string) ?? "rectangle",
      x: (s.x as number) ?? 0,
      y: (s.y as number) ?? 0,
      width: (s.width as number) ?? 120,
      height: (s.height as number) ?? 60,
      isDeleted: false,
      customData: s.customData,
    })),
  ),
}));

import { TutorAudioPlayer } from "../../audio/audioPlayer";
import type { ClientWsMessage, ServerWsMessage, SessionStateSnapshot } from "../../types/session";
import type { BoardAdapter, StudentBoardElement } from "../../whiteboard/boardAdapter";
import { WhiteboardLayoutEngine } from "../../whiteboard/layoutEngine";
import { createSessionStore, type WebSocketLike } from "../sessionStore";

class FakeWebSocket implements WebSocketLike {
  readyState = 0;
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
  triggerClose(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
  receive(msg: ServerWsMessage): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

function makeSnapshot(overrides: Partial<SessionStateSnapshot> = {}): SessionStateSnapshot {
  return {
    session_id: "sess-bq-1",
    lecture_slug: "os-paging",
    lecture_title: "OS Paging",
    language: "en",
    mode: "main",
    current_objective_index: 0,
    current_objective_number: 1,
    current_objective_title: "Paging",
    total_objectives: 2,
    completed_objective_numbers: [],
    visual_step_index: 0,
    total_visual_steps: 2,
    active_branch: null,
    branch_depth: 0,
    active_canvas_ids: [],
    board_summary: "",
    compressed_summary: "",
    rolling_turn_count: 0,
    last_prompt_tokens: 800,
    last_handoff_filename: null,
    last_board_filename: null,
    restored_board_scene: null,
    objectives: [],
    ...overrides,
  };
}

function createFakeAudioPlayer() {
  return {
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
  } as unknown as TutorAudioPlayer & {
    enqueueChunk: ReturnType<typeof vi.fn>;
    markBeatAudioComplete: ReturnType<typeof vi.fn>;
    playBeatSpeech: ReturnType<typeof vi.fn>;
    playEphemeralAudio: ReturnType<typeof vi.fn>;
    stopAll: ReturnType<typeof vi.fn>;
  };
}

function createMockBoard(studentElements: StudentBoardElement[] = []): BoardAdapter & {
  render: ReturnType<typeof vi.fn>;
  setDrawingMode: ReturnType<typeof vi.fn>;
  clearForQuiz: ReturnType<typeof vi.fn>;
  exportImage: ReturnType<typeof vi.fn>;
  getStudentElements: ReturnType<typeof vi.fn>;
} {
  return {
    render: vi.fn((_payload, _newIds) => {}),
    serialize: vi.fn(() => ({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} })),
    restore: vi.fn(() => ({ elements: [], appState: {}, files: {} })),
    isEditingText: vi.fn(() => false),
    setDrawingMode: vi.fn((_enabled) => {}),
    exportImage: vi.fn(async () => ({ pngBase64: "iVBORw0KGgo=", width: 512, height: 512 })),
    getStudentElements: vi.fn(() => studentElements),
    clearForQuiz: vi.fn((_starterPayload) => {}),
  };
}

async function flushAsync(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

describe("BeatQueue, Monotonic Turn Guards, WS Close & Quiz Stabilization", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("test_monotonic_turn_seq_drops_stale_turn_started_after_barge_in", async () => {
    const sockets: FakeWebSocket[] = [];
    const audioPlayer = createFakeAudioPlayer();
    const useStore = createSessionStore({
      audioPlayer,
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot()),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot()),
        buildSessionWsUrl: (id) => `ws://localhost/ws/${id}`,
        saveBoard: vi.fn(),
      },
    });

    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    // Advance lastSeenTurnSeq to 2 via active turn.
    ws.receive({ type: "TURN_STARTED", turn_id: "t2", turn_seq: 2 } as ServerWsMessage);
    expect(useStore.getState().activeTurnId).toBe("t2");

    // User barges in -> cancels t2 while lastSeenTurnSeq === 2.
    useStore.getState().interruptAndSendText("Wait, explain VPN again");
    expect(useStore.getState().activeTurnId).toBeNull();

    // Stale TURN_STARTED with turn_seq=2 (even new turn_id) must be dropped.
    ws.receive({ type: "TURN_STARTED", turn_id: "t2-stale", turn_seq: 2 } as ServerWsMessage);
    expect(useStore.getState().activeTurnId).toBeNull();

    // Fresh TURN_STARTED with turn_seq=3 must be accepted.
    ws.receive({ type: "TURN_STARTED", turn_id: "t3", turn_seq: 3 } as ServerWsMessage);
    expect(useStore.getState().activeTurnId).toBe("t3");
  });

  it("test_socket_close_resets_draining_and_quiz_submitting", async () => {
    const sockets: FakeWebSocket[] = [];
    let resolveSpeech!: (v: { aborted: boolean; usedFallback: boolean }) => void;
    const audioPlayer = createFakeAudioPlayer();
    audioPlayer.playBeatSpeech.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSpeech = resolve;
        }),
    );

    const useStore = createSessionStore({
      audioPlayer,
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        buildSessionWsUrl: (id) => `ws://localhost/ws/${id}`,
        saveBoard: vi.fn(),
      },
    });

    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    // Start quiz and enter submitting state + start an active beat draining.
    ws.receive({
      type: "QUIZ_STARTED",
      objective_number: 1,
      quiz_prompt: "Choose the answer",
      items: [
        {
          item_id: "q1",
          format: "mcq",
          source: "exam_matched",
          exam_question_id: "e1",
          prompt: "Which?",
          options: [{ label: "A", text: "TLB" }],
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
    useStore.getState().submitQuizAnswer({ selectedOption: "A" });
    expect(useStore.getState().quiz?.submitting).toBe(true);

    ws.receive({ type: "TURN_STARTED", turn_id: "t-drain" });
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t-drain",
      beat_id: "b1",
      beat: { beat_id: "b1", speech_text: "Speaking...", actions: [], pause_ms: 0 },
    });
    await flushAsync();
    expect(useStore.getState().activeTurnId).toBe("t-drain");

    // Simulate abrupt WebSocket disconnect during active grading & playback.
    ws.triggerClose();

    expect(useStore.getState().wsConnected).toBe(false);
    expect(useStore.getState().quiz?.submitting).toBe(false);
    expect(useStore.getState().activeTurnId).toBeNull();
    expect(useStore.getState().status).toBe("idle");
    expect(audioPlayer.stopAll).toHaveBeenCalled();

    // Clean up pending promise.
    resolveSpeech?.({ aborted: true, usedFallback: false });
  });

  it("test_starter_actions_awaited_before_drawing_mode_and_blank_starter_blocked", async () => {
    const sockets: FakeWebSocket[] = [];
    const engine = new WhiteboardLayoutEngine();
    const audioPlayer = createFakeAudioPlayer();
    const board = createMockBoard([]);

    const origApplyActions = engine.applyActions.bind(engine);
    vi.spyOn(engine, "applyActions").mockImplementation(async (actions) => {
      await new Promise((r) => setTimeout(r, 20));
      return origApplyActions(actions);
    });

    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        buildSessionWsUrl: (id) => `ws://localhost/ws/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(board);
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();
    board.setDrawingMode.mockClear();

    ws.receive({
      type: "QUIZ_STARTED",
      objective_number: 1,
      quiz_prompt: "Complete the diagram",
      items: [
        {
          item_id: "wb-starter-1",
          format: "whiteboard_draw",
          source: "default_whiteboard",
          exam_question_id: null,
          prompt: "Complete the diagram",
          options: [],
          rubric: ["Arrow to RAM"],
          explanation_hint: "",
          starter_actions: [
            { type: "add_node", id: "cpu", kind: "box", label: "CPU", zone: "left" },
          ],
        },
      ],
      current_index: 0,
      vision_available: true,
      exam_alignment_mode: "none",
      exam_title: "",
      lesson_board_filename: null,
    });

    // Immediately after QUIZ_STARTED (before 20ms starter_actions resolves), drawing mode must NOT be enabled yet.
    expect(board.setDrawingMode).not.toHaveBeenCalledWith(true);

    // Wait for starter_actions to resolve -> clearForQuiz then setDrawingMode(true).
    await new Promise((r) => setTimeout(r, 40));
    expect(board.clearForQuiz).toHaveBeenCalledTimes(1);
    expect(board.setDrawingMode).toHaveBeenCalledWith(true);

    // Submitting with 0 studentElements when starter_actions exist must block & set error instead of sending SUBMIT_QUIZ.
    ws.sent.length = 0;
    await useStore.getState().submitQuizDrawing();
    expect(ws.sent.some((m) => m.type === "SUBMIT_QUIZ")).toBe(false);
    expect(useStore.getState().lastError).toMatch(/draw/i);
    expect(useStore.getState().quiz?.submitting).toBe(false);
  });

  it("test_barge_in_during_async_apply_actions_rolls_back_engine_snapshot", async () => {
    const sockets: FakeWebSocket[] = [];
    const engine = new WhiteboardLayoutEngine();
    const audioPlayer = createFakeAudioPlayer();
    const board = createMockBoard([]);

    const origApply = engine.applyActions.bind(engine);
    let releaseApply!: () => void;
    let firstApply = true;
    vi.spyOn(engine, "applyActions").mockImplementation(async (actions) => {
      const res = await origApply(actions);
      if (firstApply) {
        firstApply = false;
        await new Promise<void>((resolve) => {
          releaseApply = resolve;
        });
      }
      return res;
    });

    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot()),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot()),
        buildSessionWsUrl: (id) => `ws://localhost/ws/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(board);
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    ws.receive({ type: "TURN_STARTED", turn_id: "t1", turn_seq: 1 } as ServerWsMessage);
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      turn_seq: 1,
      beat_id: "b1",
      beat: {
        beat_id: "b1",
        speech_text: "Adding box",
        actions: [{ type: "add_node", id: "uncommitted_box", kind: "box", label: "Uncommitted", zone: "center" }],
        pause_ms: 0,
      },
    } as ServerWsMessage);
    await flushAsync();

    // Barge in while engine.applyActions is suspended mid-await.
    useStore.getState().interruptAndSendText("Stop!");
    releaseApply();
    await flushAsync();

    // Uncommitted node must be rolled back out of engine.
    expect(engine.getNodes().map((n) => n.semanticId)).toEqual([]);
  });

  it("test_quiz_finish_during_verbal_fallback_and_hint_syncs_student_elements", async () => {
    const sockets: FakeWebSocket[] = [];
    const audioPlayer = createFakeAudioPlayer();
    const studentEls: StudentBoardElement[] = [
      { id: "s1", type: "rectangle", text: "TLB", x: 10, y: 10, width: 80, height: 40 },
    ];
    const board = createMockBoard(studentEls);

    const useStore = createSessionStore({
      audioPlayer,
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        buildSessionWsUrl: (id) => `ws://localhost/ws/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(board);
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    ws.receive({
      type: "QUIZ_STARTED",
      objective_number: 1,
      quiz_prompt: "Draw TLB flow",
      items: [
        {
          item_id: "wb-1",
          format: "whiteboard_draw",
          source: "default_whiteboard",
          exam_question_id: null,
          prompt: "Draw TLB flow",
          options: [],
          rubric: ["TLB"],
          explanation_hint: "",
          starter_actions: [],
        },
      ],
      current_index: 0,
      vision_available: false,
      exam_alignment_mode: "none",
      exam_title: "",
      lesson_board_filename: null,
    });

    // Asking a hint during whiteboard_draw appends student elements summary to COMMITTED_BOARD_SYNC.
    useStore.getState().interruptAndSendText("Give me a hint");
    const syncMsg = ws.sent.find((m) => m.type === "COMMITTED_BOARD_SYNC");
    expect(syncMsg).toBeDefined();
    expect(syncMsg?.type === "COMMITTED_BOARD_SYNC" && syncMsg.board_summary).toContain("TLB");

    // Enter verbalFallback -> QUIZ_FINISH_REQUESTED must route to submitVerbalWalkthrough.
    ws.sent.length = 0;
    ws.receive({
      type: "QUIZ_NEEDS_VERBAL_WALKTHROUGH",
      item_id: "wb-1",
      reason: "No vision model",
      prompt: "Explain your drawing",
    });
    ws.receive({
      type: "QUIZ_FINISH_REQUESTED",
      item_id: "wb-1",
      transcript: "CPU checks TLB first, then page table",
      source: "voice",
    });
    await flushAsync();

    expect(ws.sent).toContainEqual({
      type: "SUBMIT_QUIZ",
      item_id: "wb-1",
      verbal_walkthrough: "CPU checks TLB first, then page table",
      student_elements: studentEls,
    });
  });

  it("test_barge_in_during_suspended_apply_actions_drains_fast_next_turn_without_stalling", async () => {
    const sockets: FakeWebSocket[] = [];
    const engine = new WhiteboardLayoutEngine();
    const audioPlayer = createFakeAudioPlayer();
    const board = createMockBoard([]);

    const origApply = engine.applyActions.bind(engine);
    let releaseFirstApply!: () => void;
    let callCount = 0;
    vi.spyOn(engine, "applyActions").mockImplementation(async (actions) => {
      callCount += 1;
      const res = await origApply(actions);
      if (callCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstApply = resolve;
        });
      }
      return res;
    });

    const useStore = createSessionStore({
      engine,
      audioPlayer,
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot()),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot()),
        buildSessionWsUrl: (id) => `ws://localhost/ws/${id}`,
        saveBoard: vi.fn(),
      },
    });

    useStore.getState().attachBoard(board);
    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    // Turn 1 starts and suspends inside async engine.applyActions.
    ws.receive({ type: "TURN_STARTED", turn_id: "t1", turn_seq: 1 } as ServerWsMessage);
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      turn_seq: 1,
      beat_id: "b1",
      beat: {
        beat_id: "b1",
        speech_text: "Slow beat",
        actions: [{ type: "add_node", id: "slow_box", kind: "box", label: "Slow", zone: "left" }],
        pause_ms: 0,
      },
    } as ServerWsMessage);
    await flushAsync();

    // User barges in BEFORE t1's applyActions resolves.
    useStore.getState().interruptAndSendText("Explain TLB instead");

    // Fast Turn 2 arrives while t1's drainWorkQueue is STILL suspended in applyActions.
    ws.receive({ type: "TURN_STARTED", turn_id: "t2", turn_seq: 2 } as ServerWsMessage);
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t2",
      turn_seq: 2,
      beat_id: "b2",
      beat: {
        beat_id: "b2",
        speech_text: "Fast TLB beat",
        actions: [{ type: "add_node", id: "tlb_box", kind: "box", label: "TLB", zone: "center" }],
        pause_ms: 0,
      },
    } as ServerWsMessage);

    // Now t1's applyActions finishes -> must unwind, roll back slow_box, release lock, AND drain t2's b2!
    releaseFirstApply();
    await flushAsync();

    expect(engine.getNodes().map((n) => n.semanticId)).toEqual(["tlb_box"]);
    expect(audioPlayer.playBeatSpeech).toHaveBeenCalledWith("b2", "Fast TLB beat", 0, "t2");
  });

  it("test_voice_barge_in_pre_turn_error_with_advanced_turn_seq_recovers_from_thinking", async () => {
    const sockets: FakeWebSocket[] = [];
    const audioPlayer = createFakeAudioPlayer();
    const useStore = createSessionStore({
      audioPlayer,
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot()),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot()),
        buildSessionWsUrl: (id) => `ws://localhost/ws/${id}`,
        saveBoard: vi.fn(),
      },
    });

    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    // Turn #1 completes with turn_seq=1.
    ws.receive({ type: "TURN_STARTED", turn_id: "t1", turn_seq: 1 } as ServerWsMessage);
    ws.receive({
      type: "BEAT_ACTIONS",
      turn_id: "t1",
      turn_seq: 1,
      beat_id: "b1",
      beat: { beat_id: "b1", speech_text: "Hello", actions: [], pause_ms: 0 },
    } as ServerWsMessage);
    ws.receive({ type: "TURN_DONE", turn_id: "t1", turn_seq: 1, objective_complete: false } as ServerWsMessage);
    await flushAsync();

    // Voice barge-in raises minAcceptedTurnSeq to 2 and enters thinking after audio upload.
    useStore.getState().beginVoiceBargeIn("ptt");
    useStore.getState().completeVoiceBargeIn("UklGRg==");
    expect(useStore.getState().status).toBe("thinking");

    // Pre-turn empty_transcript ERROR with advanced turn_seq=2 must not be dropped.
    ws.receive({
      type: "ERROR",
      turn_seq: 2,
      code: "empty_transcript",
      message: "No speech detected.",
      recoverable: true,
    } as ServerWsMessage);

    expect(useStore.getState().status).toBe("idle");
    expect(useStore.getState().lastError).toBe("No speech detected.");
    expect(useStore.getState().activeVoiceCapture).toBeNull();
  });

  it("test_quiz_submitting_gates_interrupt_send_text_and_voice_barge_in", async () => {
    const sockets: FakeWebSocket[] = [];
    const audioPlayer = createFakeAudioPlayer();
    const useStore = createSessionStore({
      audioPlayer,
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      api: {
        createSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        resumeSession: vi.fn(),
        listSessionHandoffs: vi.fn(async () => []),
        fetchSession: vi.fn(async () => makeSnapshot({ mode: "quiz" })),
        buildSessionWsUrl: (id) => `ws://localhost/ws/${id}`,
        saveBoard: vi.fn(),
      },
    });

    await useStore.getState().startNewSession("os-paging", "en");
    const ws = sockets[0]!;
    ws.triggerOpen();

    ws.receive({
      type: "QUIZ_STARTED",
      objective_number: 1,
      quiz_prompt: "Choose the answer",
      items: [
        {
          item_id: "q1",
          format: "mcq",
          source: "exam_matched",
          exam_question_id: "e1",
          prompt: "Which?",
          options: [{ label: "A", text: "TLB" }],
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
    useStore.getState().submitQuizAnswer({ selectedOption: "A" });
    expect(useStore.getState().quiz?.submitting).toBe(true);

    ws.sent.length = 0;
    useStore.getState().interruptAndSendText("Wait a second");
    useStore.getState().requestRedrawSimpler();
    useStore.getState().beginVoiceBargeIn("ptt");
    useStore.getState().beginVoiceBargeIn("vad");

    expect(ws.sent).toEqual([]);
    expect(useStore.getState().quiz?.submitting).toBe(true);
    expect(useStore.getState().activeVoiceCapture).toBeNull();
  });
});
