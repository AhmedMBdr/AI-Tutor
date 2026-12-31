import { create } from "zustand";
import { reflectSession, submitReflectionFeedback } from "../api/reflection";
import type {
  ReflectSessionResponse,
  ReflectionFeedbackAnswer,
} from "../types/reflection";
import type { EndedSessionInfo } from "./session/actions/lifecycle";

export interface ReflectionAnswerDraft {
  selectedChoice: string;
  freeText: string;
}

export interface ReflectionStoreState {
  open: boolean;
  loading: boolean;
  submittingFeedback: boolean;
  error: string | null;
  result: ReflectSessionResponse | null;
  answers: Record<string, ReflectionAnswerDraft>;
  startReflection: (info: EndedSessionInfo) => Promise<void>;
  setAnswerChoice: (questionId: string, choice: string) => void;
  setAnswerFreeText: (questionId: string, text: string) => void;
  submitFeedback: () => Promise<boolean>;
  dismiss: () => void;
}

const INITIAL_STATE = {
  open: false,
  loading: false,
  submittingFeedback: false,
  error: null as string | null,
  result: null as ReflectSessionResponse | null,
  answers: {} as Record<string, ReflectionAnswerDraft>,
};

let activeRequestToken = 0;

export const useReflectionStore = create<ReflectionStoreState>((set, get) => ({
  ...INITIAL_STATE,

  startReflection: async (info) => {
    const token = ++activeRequestToken;
    set({ ...INITIAL_STATE, open: true, loading: true });

    try {
      const result = await reflectSession(info.sessionId, {
        lecture_slug: info.lectureSlug,
        handoff_filename: info.handoffFilename,
        language: info.language,
        prior_session_ids: info.priorSessionIds,
      });
      if (token !== activeRequestToken) return;
      set({ loading: false, result, error: null, answers: {} });
    } catch (err) {
      if (token !== activeRequestToken) return;
      set({
        loading: false,
        error: err instanceof Error ? err.message : "Failed to reflect on session",
      });
    }
  },

  setAnswerChoice: (questionId, choice) =>
    set((state) => {
      const prev = state.answers[questionId] ?? { selectedChoice: "", freeText: "" };
      const selectedChoice = prev.selectedChoice === choice ? "" : choice;
      return { answers: { ...state.answers, [questionId]: { ...prev, selectedChoice } } };
    }),

  setAnswerFreeText: (questionId, freeText) =>
    set((state) => {
      const prev = state.answers[questionId] ?? { selectedChoice: "", freeText: "" };
      return { answers: { ...state.answers, [questionId]: { ...prev, freeText } } };
    }),

  submitFeedback: async () => {
    const { result, answers, submittingFeedback } = get();
    if (!result || submittingFeedback) return false;

    const payloadAnswers: ReflectionFeedbackAnswer[] = result.feedback_questions
      .map((q) => {
        const draft = answers[q.question_id];
        return {
          question_id: q.question_id,
          prompt: q.prompt,
          selected_choice: draft?.selectedChoice.trim() ?? "",
          free_text: draft?.freeText.trim() ?? "",
        };
      })
      .filter((a) => a.selected_choice || a.free_text);

    if (payloadAnswers.length === 0) {
      get().dismiss();
      return true;
    }

    const token = activeRequestToken;
    set({ submittingFeedback: true, error: null });
    try {
      await submitReflectionFeedback(result.session_id, { answers: payloadAnswers });
      if (token !== activeRequestToken) return false;
      get().dismiss();
      return true;
    } catch (err) {
      if (token !== activeRequestToken) return false;
      set({
        submittingFeedback: false,
        error:
          err instanceof Error ? err.message : "Failed to save reflection feedback",
      });
      return false;
    }
  },

  dismiss: () => {
    activeRequestToken += 1;
    set(INITIAL_STATE);
  },
}));

export function endSessionWithReflection(
  endSession: () => Promise<EndedSessionInfo | null>,
): void {
  void endSession()
    .then((info) => {
      if (info) void useReflectionStore.getState().startReflection(info);
    })
    .catch(() => {});
}
