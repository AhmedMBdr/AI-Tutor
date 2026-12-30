import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@excalidraw/excalidraw", () => ({
  convertToExcalidrawElements: vi.fn(() => []),
}));

import { useSessionStore } from "../../state/sessionStore";
import type { ClientQuizItem, QuizGradeResultPayload, QuizUiState } from "../../types/quiz";
import type { SessionStateSnapshot } from "../../types/session";
import { TutorModeBanners } from "../tutor/TutorModeBanners";
import { QuizModeBanner } from "./QuizModeBanner";
import { QuizPanel } from "./QuizPanel";

const mcqItem: ClientQuizItem = {
  item_id: "obj-01-q1",
  format: "mcq",
  source: "exam_matched",
  exam_question_id: "q-4",
  prompt: "Which component caches recent virtual-to-physical translations?",
  options: [
    { label: "A", text: "Disk Controller" },
    { label: "B", text: "Translation Lookaside Buffer (TLB)" },
    { label: "C", text: "ALU" },
    { label: "D", text: "Interrupt Vector Table" },
  ],
  rubric: [],
  explanation_hint: "Look at the fast hardware associative cache.",
  starter_actions: [],
};

const drawItem: ClientQuizItem = {
  item_id: "obj-01-wb-1",
  format: "whiteboard_draw",
  source: "default_whiteboard",
  exam_question_id: null,
  prompt: "Draw the virtual address translation pipeline from CPU to RAM.",
  options: [],
  rubric: ["VPN", "Page Table", "PFN"],
  explanation_hint: "",
  starter_actions: [],
};

function makeQuizState(overrides: Partial<QuizUiState> = {}): QuizUiState {
  return {
    objectiveNumber: 1,
    items: [mcqItem, drawItem],
    currentIndex: 0,
    activeItem: mcqItem,
    visionAvailable: true,
    examAlignmentMode: "matched_questions",
    examTitle: "Midterm 2025",
    lessonBoardFilename: "lesson-board.excalidraw",
    selectedOption: "",
    textAnswer: "",
    submitting: false,
    lastResult: null,
    verbalFallback: null,
    passedItemIds: [],
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SessionStateSnapshot> = {}): SessionStateSnapshot {
  return {
    session_id: "sess-1",
    lecture_slug: "os-paging",
    lecture_title: "Operating Systems: Paging",
    language: "en",
    mode: "objective_complete",
    current_objective_index: 0,
    current_objective_number: 1,
    current_objective_title: "Virtual Address Translation",
    total_objectives: 2,
    completed_objective_numbers: [1],
    visual_step_index: 3,
    total_visual_steps: 3,
    active_branch: null,
    branch_depth: 0,
    active_canvas_ids: [],
    board_summary: "",
    compressed_summary: "",
    rolling_turn_count: 3,
    last_prompt_tokens: 1400,
    last_handoff_filename: null,
    last_board_filename: null,
    restored_board_scene: null,
    objectives: [],
    ...overrides,
  };
}

describe("QuizPanel, QuizModeBanner & TutorModeBanners", () => {
  const originalActions = {
    startQuiz: useSessionStore.getState().startQuiz,
    interruptAndSendText: useSessionStore.getState().interruptAndSendText,
    submitQuizAnswer: useSessionStore.getState().submitQuizAnswer,
    submitQuizDrawing: useSessionStore.getState().submitQuizDrawing,
    submitVerbalWalkthrough: useSessionStore.getState().submitVerbalWalkthrough,
    retryQuizItem: useSessionStore.getState().retryQuizItem,
    nextQuizItem: useSessionStore.getState().nextQuizItem,
    exitQuiz: useSessionStore.getState().exitQuiz,
  };

  beforeEach(() => {
    useSessionStore.setState({
      snapshot: makeSnapshot({ mode: "quiz" }),
      activeBranchTitle: null,
      lastHandoff: null,
      lastError: null,
      quiz: null,
    });
  });

  afterEach(() => {
    act(() => {
      useSessionStore.setState({
        ...originalActions,
        quiz: null,
        snapshot: null,
      });
    });
    vi.restoreAllMocks();
  });

  it("test_mcq_quiz_card_selection_submission_and_result", () => {
    const submitQuizAnswer = vi.fn();
    const retryQuizItem = vi.fn();
    const nextQuizItem = vi.fn();

    useSessionStore.setState({
      quiz: makeQuizState(),
      submitQuizAnswer,
      retryQuizItem,
      nextQuizItem,
    });

    const { rerender } = render(<QuizPanel />);

    fireEvent.click(
      screen.getByRole("radio", { name: /B.*Translation Lookaside Buffer/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /submit answer/i }));

    expect(submitQuizAnswer).toHaveBeenCalledWith({ selectedOption: "B" });

    const result: QuizGradeResultPayload = {
      item_id: "obj-01-q1",
      passed: true,
      feedback: "Correct! The TLB caches recent VPN-to-PFN translations.",
      correct_answer: "B",
      mistake_notes: [],
      board_actions: [],
      graded_via: "answer_key",
      answering_style_notes: "",
      hints_used: 0,
      attempt_number: 1,
      can_retry: true,
      has_next_item: true,
      next_index: 1,
    };

    act(() => {
      useSessionStore.setState({
        quiz: makeQuizState({ selectedOption: "B", lastResult: result }),
      });
    });
    rerender(<QuizPanel />);

    expect(
      screen.getByText(/Correct! The TLB caches recent VPN-to-PFN translations\./i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Answer Key/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(retryQuizItem).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /next question/i }));
    expect(nextQuizItem).toHaveBeenCalledTimes(1);
  });

  it("test_verbal_fallback_bar_renders_and_submits_walkthrough", () => {
    const submitVerbalWalkthrough = vi.fn();

    useSessionStore.setState({
      quiz: makeQuizState({
        currentIndex: 1,
        activeItem: drawItem,
        visionAvailable: false,
        verbalFallback: {
          itemId: "obj-01-wb-1",
          reason: "No vision model is configured for canvas grading.",
          prompt: "Walk me through the boxes and arrows you drew.",
        },
      }),
      submitVerbalWalkthrough,
    });

    render(<QuizPanel />);

    const fallbackBar = screen.getByTestId("quiz-verbal-fallback-bar");
    expect(fallbackBar).toBeInTheDocument();
    expect(fallbackBar).toHaveTextContent(/No vision model/i);
    expect(
      screen.getByText(/Walk me through the boxes and arrows you drew\./i),
    ).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText(/explain your drawing/i);
    fireEvent.change(textarea, {
      target: { value: "CPU sends VPN to Page Table, which maps to PFN in RAM." },
    });
    fireEvent.click(screen.getByRole("button", { name: /submit explanation/i }));

    expect(submitVerbalWalkthrough).toHaveBeenCalledWith(
      "CPU sends VPN to Page Table, which maps to PFN in RAM.",
    );
  });

  it("test_objective_complete_banner_shows_start_quiz_button", () => {
    const startQuiz = vi.fn();

    useSessionStore.setState({
      snapshot: makeSnapshot({ mode: "objective_complete" }),
      quiz: null,
      startQuiz,
    });

    render(
      <TutorModeBanners
        onBackToLauncher={vi.fn(async () => {})}
        onResume={vi.fn(async () => {})}
      />,
    );

    const startBtn = screen.getByRole("button", { name: /start quiz/i });
    expect(startBtn).toBeInTheDocument();
    fireEvent.click(startBtn);
    expect(startQuiz).toHaveBeenCalledTimes(1);
  });

  it("renders_quiz_mode_banner_with_progress_and_exit_quiz_button", () => {
    const exitQuiz = vi.fn();
    useSessionStore.setState({
      quiz: makeQuizState({ currentIndex: 0 }),
      exitQuiz,
    });

    render(<QuizModeBanner />);

    const banner = screen.getByTestId("quiz-mode-banner");
    expect(banner).toHaveTextContent(/Objective 1 Quiz/i);
    expect(banner).toHaveTextContent(/Question 1 \/ 2/i);
    fireEvent.click(screen.getByRole("button", { name: /exit quiz/i }));
    expect(exitQuiz).toHaveBeenCalledTimes(1);
  });

  it("renders_ask_hint_and_practice_on_whiteboard_controls_in_quiz_mode_banner", () => {
    const interruptAndSendText = vi.fn();
    const startQuiz = vi.fn();
    useSessionStore.setState({
      status: "idle",
      quiz: makeQuizState({ currentIndex: 0, activeItem: mcqItem, submitting: false }),
      interruptAndSendText,
      startQuiz,
    });

    const { rerender } = render(<QuizModeBanner />);

    const hintBtn = screen.getByRole("button", { name: /ask hint/i });
    const practiceBtn = screen.getByRole("button", { name: /practice on whiteboard/i });
    expect(hintBtn).not.toBeDisabled();
    expect(practiceBtn).not.toBeDisabled();

    fireEvent.click(hintBtn);
    expect(interruptAndSendText).toHaveBeenCalledWith(
      "Give me a Socratic hint for this quiz question.",
    );

    fireEvent.click(practiceBtn);
    expect(startQuiz).toHaveBeenCalledWith("whiteboard_draw");

    // Disabled while thinking/submitting; Practice on Whiteboard hidden on whiteboard_draw item.
    act(() => {
      useSessionStore.setState({
        status: "thinking",
        quiz: makeQuizState({ currentIndex: 1, activeItem: drawItem, submitting: false }),
      });
    });
    rerender(<QuizModeBanner />);
    expect(screen.getByRole("button", { name: /ask hint/i })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /practice on whiteboard/i })).toBeNull();
  });

  it("test_quiz_panel_collapses_renders_answering_style_notes_and_resets_verbal_draft", () => {
    const resultWithStyle: QuizGradeResultPayload = {
      item_id: "obj-01-q1",
      passed: true,
      feedback: "Good answer.",
      correct_answer: "B",
      mistake_notes: [],
      board_actions: [],
      graded_via: "answer_key",
      answering_style_notes: "State both the cache hit latency and miss penalty explicitly.",
      hints_used: 0,
      attempt_number: 1,
      can_retry: false,
      has_next_item: true,
      next_index: 1,
    };

    useSessionStore.setState({
      quiz: makeQuizState({ lastResult: resultWithStyle }),
    });

    const { rerender } = render(<QuizPanel />);

    // Answering style notes must render inside QuizResultCard.
    expect(
      screen.getByText(/State both the cache hit latency and miss penalty explicitly\./i),
    ).toBeInTheDocument();

    // Collapse toggle hides the panel body, expand shows it again.
    const toggleBtn = screen.getByTestId("quiz-panel-toggle");
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByText(/Which component caches recent virtual-to-physical translations/i),
    ).toBeNull();

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText(/Which component caches recent virtual-to-physical translations/i),
    ).toBeInTheDocument();

    // Changing fallback.itemId resets the verbal walkthrough draft textarea.
    act(() => {
      useSessionStore.setState({
        quiz: makeQuizState({
          currentIndex: 1,
          activeItem: drawItem,
          verbalFallback: {
            itemId: "obj-01-wb-1",
            reason: "No vision model",
            prompt: "Walk through item 1.",
          },
        }),
      });
    });
    rerender(<QuizPanel />);

    const textarea = screen.getByLabelText(/verbal walkthrough/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Draft for item 1" } });
    expect(textarea.value).toBe("Draft for item 1");

    act(() => {
      useSessionStore.setState({
        quiz: makeQuizState({
          currentIndex: 1,
          activeItem: { ...drawItem, item_id: "obj-01-wb-2" },
          verbalFallback: {
            itemId: "obj-01-wb-2",
            reason: "No vision model",
            prompt: "Walk through item 2.",
          },
        }),
      });
    });
    rerender(<QuizPanel />);

    expect((screen.getByLabelText(/verbal walkthrough/i) as HTMLTextAreaElement).value).toBe("");
  });

  it("test_renders_exam_figure_strip_and_toggles_lightbox_on_click", () => {
    const itemWithFigure: ClientQuizItem = {
      ...mcqItem,
      figure_urls: ["/api/exams/os-mid/assets/fig-001.png"],
      figure_captions: ["Page Table Layout"],
    };

    useSessionStore.setState({
      quiz: makeQuizState({
        items: [itemWithFigure],
        activeItem: itemWithFigure,
      }),
    });

    render(<QuizPanel />);

    const thumb = screen.getByRole("img", { name: "Page Table Layout" });
    expect(thumb).toHaveAttribute("src", "/api/exams/os-mid/assets/fig-001.png");

    // Clicking thumbnail opens lightbox dialog
    fireEvent.click(thumb);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();

    // Clicking close button dismisses lightbox
    fireEvent.click(screen.getByRole("button", { name: /close/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Re-open and dismiss with Escape key
    fireEvent.click(thumb);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
