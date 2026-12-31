import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  reflectSession as ReflectSessionFn,
  submitReflectionFeedback as SubmitFeedbackFn,
} from "../../api/reflection";
import type { ReflectSessionResponse } from "../../types/reflection";
import type { EndedSessionInfo } from "../../state/session/actions/lifecycle";
import type { SessionLanguage, SessionStateSnapshot } from "../../types/session";
import type { EquationRenderMode } from "../../types/system";

interface MockSessionState {
  snapshot: SessionStateSnapshot | null;
  wsConnected: boolean;
  equationMode: EquationRenderMode;
  quiz: unknown;
  activeBranchTitle: string | null;
  lastHandoff: { handoff_filename: string } | null;
  lastError: string | null;
  clearLastError: () => void;
  advanceToNextObjective: () => void;
  returnFromBranch: () => void;
  startQuiz: () => void;
  startObjective: (idx?: number) => void;
  switchLanguageAndResume: (targetLang?: SessionLanguage) => Promise<void>;
  endSession: () => Promise<EndedSessionInfo | null>;
}

const {
  mockReflectSession,
  mockSubmitReflectionFeedback,
  mockSessionState,
} = vi.hoisted(() => ({
  mockReflectSession: vi.fn<typeof ReflectSessionFn>(),
  mockSubmitReflectionFeedback: vi.fn<typeof SubmitFeedbackFn>(),
  mockSessionState: {
    snapshot: null as SessionStateSnapshot | null,
    wsConnected: true,
    equationMode: "unicode" as EquationRenderMode,
    quiz: null as unknown,
    activeBranchTitle: null as string | null,
    lastHandoff: null as { handoff_filename: string } | null,
    lastError: null as string | null,
    clearLastError: vi.fn<() => void>(),
    advanceToNextObjective: vi.fn<() => void>(),
    returnFromBranch: vi.fn<() => void>(),
    startQuiz: vi.fn<() => void>(),
    startObjective: vi.fn<(idx?: number) => void>(),
    switchLanguageAndResume: vi.fn<(targetLang?: SessionLanguage) => Promise<void>>(),
    endSession: vi.fn<() => Promise<EndedSessionInfo | null>>(),
  } satisfies MockSessionState,
}));

vi.mock("../../api/reflection", () => ({
  reflectSession: mockReflectSession,
  submitReflectionFeedback: mockSubmitReflectionFeedback,
}));

vi.mock("../../state/sessionStore", () => ({
  useSessionStore: <T,>(selector: (state: MockSessionState) => T): T =>
    selector(mockSessionState),
}));

import { useReflectionStore } from "../../state/reflectionStore";
import { TutorHeaderBar } from "../tutor/TutorHeaderBar";
import { TutorModeBanners } from "../tutor/TutorModeBanners";
import { ReflectionModal } from "./ReflectionModal";

const sampleEndedInfo: EndedSessionInfo = {
  sessionId: "sess-101",
  lectureSlug: "os-paging",
  handoffFilename: "2026-12-30-os-paging-obj2.md",
  language: "en",
  priorSessionIds: ["sess-100"],
};

function makeReflectResponse(
  overrides: Partial<ReflectSessionResponse> = {},
): ReflectSessionResponse {
  return {
    session_id: "sess-101",
    skipped_llm: false,
    degraded: false,
    warning: null,
    handoff_filename: "2026-12-30-os-paging-obj2.md",
    study_summary_md: "Covered page tables and TLB hit/miss tradeoffs.",
    profile_updated: true,
    profile_token_count: 185,
    profile_changes: [
      "Prefer step-by-step diagrams before formulas",
      "Use concise numerical examples for address translation",
    ],
    feedback_questions: [
      {
        question_id: "q-pace",
        prompt: "How did the pacing feel during TLB walkthroughs?",
        choices: ["Too fast", "Just right", "More examples"],
        reason: "Noticed 2 redraw_simpler requests",
      },
    ],
    summary: {
      session_id: "sess-101",
      session_chain_ids: ["sess-100", "sess-101"],
      lecture_slug: "os-paging",
      lecture_title: "Operating Systems: Paging",
      language: "en",
      duration_s: 750,
      total_interruptions: 3,
      triggers: { redraw_simpler: 2, general_question: 1 },
      branches: [{ title: "Page Fault Trap", duration_s: 90 }],
      completed_objectives: [1, 2],
      total_objectives: 3,
      quiz: {
        total_attempts: 2,
        passed_count: 2,
        failed_count: 0,
        teaching_style_failures: 0,
        total_hints: 0,
        by_source: {},
        exam_slugs: [],
        answering_style_notes: [],
      },
      ambiguity_signals: ["multiple_redraw_simpler"],
      is_empty_session: false,
    },
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SessionStateSnapshot> = {}): SessionStateSnapshot {
  return {
    session_id: "sess-101",
    lecture_slug: "os-paging",
    lecture_title: "Operating Systems: Paging",
    language: "en",
    mode: "main",
    current_objective_index: 0,
    current_objective_number: 1,
    current_objective_title: "Page Tables",
    total_objectives: 2,
    completed_objective_numbers: [],
    visual_step_index: 0,
    total_visual_steps: 2,
    active_branch: null,
    branch_depth: 0,
    active_canvas_ids: [],
    board_summary: "",
    compressed_summary: "",
    rolling_turn_count: 1,
    last_prompt_tokens: 1200,
    last_handoff_filename: null,
    last_board_filename: null,
    restored_board_scene: null,
    objectives: [],
    prior_session_ids: ["sess-100"],
    ...overrides,
  };
}

describe("ReflectionModal & reflectionStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useReflectionStore.getState().dismiss();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useReflectionStore.getState().dismiss();
  });

  it("test_renders_loading_then_summary_collapsible_profile_and_quick_pick_feedback", async () => {
    let resolveReflect!: (res: ReflectSessionResponse) => void;
    mockReflectSession.mockImplementation(
      () =>
        new Promise<ReflectSessionResponse>((resolve) => {
          resolveReflect = resolve;
        }),
    );
    mockSubmitReflectionFeedback.mockResolvedValue({
      profile_updated: true,
      profile_token_count: 210,
      profile_changes: ["Added pacing preference"],
    });

    render(<ReflectionModal />);
    expect(screen.queryByRole("dialog")).toBeNull();

    let startPromise!: Promise<void>;
    act(() => {
      startPromise = useReflectionStore.getState().startReflection(sampleEndedInfo);
    });

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/analyzing session/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /close without waiting/i }),
    ).toBeInTheDocument();

    await act(async () => {
      resolveReflect(makeReflectResponse());
      await startPromise;
    });

    expect(mockReflectSession).toHaveBeenCalledWith("sess-101", {
      lecture_slug: "os-paging",
      handoff_filename: "2026-12-30-os-paging-obj2.md",
      language: "en",
      prior_session_ids: ["sess-100"],
    });

    expect(screen.getByText(/12m 30s/i)).toBeInTheDocument();
    expect(screen.getByText(/2\s*\/\s*3 objectives/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Saved to AI-Tutor\/sessions\/2026-12-30-os-paging-obj2\.md/i),
    ).toBeInTheDocument();

    // Profile changes collapsed by default.
    expect(
      screen.queryByText(/Prefer step-by-step diagrams before formulas/i),
    ).toBeNull();

    const profileToggle = screen.getByRole("button", {
      name: /learning profile/i,
    });
    expect(profileToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(profileToggle);

    expect(profileToggle).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText(/Prefer step-by-step diagrams before formulas/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/185\s*\/\s*400 tok/i)).toBeInTheDocument();

    // Select quick-pick chip and submit feedback.
    const chip = screen.getByRole("button", { name: "More examples" });
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(
      screen.getByRole("button", { name: /save feedback & close/i }),
    );

    await waitFor(() => {
      expect(mockSubmitReflectionFeedback).toHaveBeenCalledWith("sess-101", {
        answers: [
          {
            question_id: "q-pace",
            prompt: "How did the pacing feel during TLB walkthroughs?",
            selected_choice: "More examples",
            free_text: "",
          },
        ],
      });
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("test_skip_and_close_dismisses_without_feedback_api_call", async () => {
    const response = makeReflectResponse({
      feedback_questions: [
        {
          question_id: "q1",
          prompt: "More code walkthroughs?",
          choices: ["Yes", "Keep balanced"],
          reason: "",
        },
        {
          question_id: "q2",
          prompt: "Prefer Arabic analogies?",
          choices: ["Yes", "English only"],
          reason: "",
        },
      ],
    });
    mockReflectSession.mockResolvedValue(response);

    render(<ReflectionModal />);

    await act(async () => {
      await useReflectionStore.getState().startReflection(sampleEndedInfo);
    });

    expect(screen.getByText("More code walkthroughs?")).toBeInTheDocument();
    expect(screen.getByText("Prefer Arabic analogies?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /skip & close/i }));

    expect(mockSubmitReflectionFeedback).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("test_degraded_or_error_state_remains_dismissible", async () => {
    mockReflectSession.mockRejectedValueOnce(new Error("LLM server offline (503)"));

    render(<ReflectionModal />);

    await act(async () => {
      await useReflectionStore.getState().startReflection(sampleEndedInfo);
    });

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/LLM server offline \(503\)/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^close$/i }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // Also verify degraded response warning + Escape dismissal.
    mockReflectSession.mockResolvedValueOnce(
      makeReflectResponse({
        degraded: true,
        warning: "Reflection LLM timed out; telemetry summary saved.",
        feedback_questions: [],
      }),
    );

    await act(async () => {
      await useReflectionStore.getState().startReflection(sampleEndedInfo);
    });

    expect(
      screen.getByText(/Reflection LLM timed out; telemetry summary saved\./i),
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("test_close_without_waiting_ignores_stale_inflight_response", async () => {
    let resolveReflect!: (res: ReflectSessionResponse) => void;
    mockReflectSession.mockImplementation(
      () =>
        new Promise<ReflectSessionResponse>((resolve) => {
          resolveReflect = resolve;
        }),
    );

    render(<ReflectionModal />);

    let startPromise!: Promise<void>;
    act(() => {
      startPromise = useReflectionStore.getState().startReflection(sampleEndedInfo);
    });

    fireEvent.click(
      screen.getByRole("button", { name: /close without waiting/i }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => {
      resolveReflect(makeReflectResponse());
      await startPromise;
    });

    expect(useReflectionStore.getState().open).toBe(false);
    expect(useReflectionStore.getState().result).toBeNull();
  });

  it("test_end_session_opens_reflection_but_switch_language_does_not", async () => {
    const startReflectionSpy = vi
      .spyOn(useReflectionStore.getState(), "startReflection")
      .mockResolvedValue();
    mockSessionState.snapshot = makeSnapshot();
    mockSessionState.wsConnected = true;
    mockSessionState.switchLanguageAndResume.mockResolvedValue();
    mockSessionState.endSession.mockResolvedValue(sampleEndedInfo);

    const onBackToLauncher = vi.fn<() => Promise<void>>().mockResolvedValue();
    render(
      <TutorHeaderBar
        onBackToLauncher={onBackToLauncher}
        onEquationModeChange={vi.fn<() => Promise<void>>().mockResolvedValue()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /lectures/i }));
    await waitFor(() => {
      expect(onBackToLauncher).toHaveBeenCalledTimes(1);
    });
    expect(startReflectionSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /switch lang/i }));
    await waitFor(() => {
      expect(mockSessionState.switchLanguageAndResume).toHaveBeenCalledWith("ar-EG");
    });
    expect(startReflectionSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /end session/i }));
    await waitFor(() => {
      expect(mockSessionState.endSession).toHaveBeenCalledTimes(1);
      expect(startReflectionSpy).toHaveBeenCalledWith(sampleEndedInfo);
    });
  });

  it("test_finish_session_banner_triggers_reflection", async () => {
    const startReflectionSpy = vi
      .spyOn(useReflectionStore.getState(), "startReflection")
      .mockResolvedValue();
    mockSessionState.snapshot = makeSnapshot({
      mode: "objective_complete",
      current_objective_index: 1,
      current_objective_number: 2,
      total_objectives: 2,
      completed_objective_numbers: [1, 2],
    });
    mockSessionState.quiz = null;
    mockSessionState.activeBranchTitle = null;
    mockSessionState.endSession.mockResolvedValue(sampleEndedInfo);

    render(
      <TutorModeBanners
        onBackToLauncher={vi.fn<() => Promise<void>>().mockResolvedValue()}
        onResume={vi.fn<() => Promise<void>>().mockResolvedValue()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /finish session/i }));

    await waitFor(() => {
      expect(mockSessionState.endSession).toHaveBeenCalledTimes(1);
      expect(startReflectionSpy).toHaveBeenCalledWith(sampleEndedInfo);
    });
  });

  it("test_on_close_called_on_dismiss_and_successful_submit_but_not_on_submit_error", async () => {
    const onClose = vi.fn<() => void>();
    mockReflectSession.mockResolvedValue(makeReflectResponse());
    mockSubmitReflectionFeedback
      .mockRejectedValueOnce(new Error("Save failed"))
      .mockResolvedValueOnce({
        profile_updated: true,
        profile_token_count: 195,
        profile_changes: ["Saved"],
      });

    render(<ReflectionModal onClose={onClose} />);

    // 1. Skip & Close invokes onClose.
    await act(async () => {
      await useReflectionStore.getState().startReflection(sampleEndedInfo);
    });
    fireEvent.click(screen.getByRole("button", { name: /skip & close/i }));
    expect(onClose).toHaveBeenCalledTimes(1);

    // 2. Failed Save Feedback & Close must NOT invoke onClose; retry success DOES invoke onClose.
    await act(async () => {
      await useReflectionStore.getState().startReflection(sampleEndedInfo);
    });
    fireEvent.click(screen.getByRole("button", { name: "More examples" }));
    fireEvent.click(screen.getByRole("button", { name: /save feedback & close/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/save failed/i);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /save feedback & close/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
