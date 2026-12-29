import { create } from "zustand";
import { deleteExam, fetchExamJob, fetchExams, uploadExam } from "../api/exams";
import type { ExamIndex, ExamJobStatus } from "../types/exam";
import type { OcrModeChoice } from "../types/prep";

const POLL_INTERVAL_MS = 1000;

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollAbort: AbortController | null = null;
let pollGeneration = 0;

function clearExamPollResources(): void {
  pollGeneration += 1;
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (pollAbort !== null) {
    pollAbort.abort();
    pollAbort = null;
  }
}

function isNonFatalExamLoadError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return /\(404\)|Unexpected fetch/i.test(err.message);
}

interface ExamState {
  exams: ExamIndex[];
  activeExamJob: ExamJobStatus | null;
  uploadingExam: boolean;
  error: string | null;

  loadExams: () => Promise<void>;
  uploadExamFile: (file: File, ocrMode?: OcrModeChoice) => Promise<void>;
  removeExam: (slug: string) => Promise<void>;
  stopExamPolling: () => void;
}

export const useExamStore = create<ExamState>((set, get) => ({
  exams: [],
  activeExamJob: null,
  uploadingExam: false,
  error: null,

  stopExamPolling: () => {
    clearExamPollResources();
    set((state) => ({
      uploadingExam: false,
      activeExamJob:
        state.activeExamJob &&
        state.activeExamJob.stage !== "ready" &&
        state.activeExamJob.stage !== "failed"
          ? null
          : state.activeExamJob,
    }));
  },

  loadExams: async () => {
    try {
      const exams = await fetchExams();
      set({ exams, error: null });
    } catch (err) {
      if (isNonFatalExamLoadError(err)) {
        return;
      }
      const message = err instanceof Error ? err.message : "Failed to load exams";
      set({ error: message });
    }
  },

  uploadExamFile: async (file, ocrMode = "standard") => {
    clearExamPollResources();
    const gen = pollGeneration;
    set({ uploadingExam: true, error: null });

    try {
      const initialJob = await uploadExam(file, ocrMode);
      if (gen !== pollGeneration) {
        set({ uploadingExam: false });
        return;
      }
      set({ activeExamJob: initialJob, uploadingExam: false });

      if (initialJob.stage === "ready") {
        await get().loadExams();
        return;
      }
      if (initialJob.stage === "failed") {
        set({ error: initialJob.error ?? "Exam analysis failed" });
        return;
      }

      const pollOnce = async (jobId: string) => {
        if (gen !== pollGeneration) {
          return;
        }
        const controller = new AbortController();
        pollAbort = controller;
        try {
          const job = await fetchExamJob(jobId, controller.signal);
          if (controller.signal.aborted || gen !== pollGeneration) {
            return;
          }
          set({ activeExamJob: job });

          if (job.stage === "ready") {
            clearExamPollResources();
            await get().loadExams();
            return;
          }
          if (job.stage === "failed") {
            clearExamPollResources();
            set({ error: job.error ?? "Exam analysis failed" });
            return;
          }

          pollTimer = setTimeout(() => {
            void pollOnce(jobId);
          }, POLL_INTERVAL_MS);
        } catch (err) {
          if (controller.signal.aborted || gen !== pollGeneration) {
            return;
          }
          clearExamPollResources();
          const message = err instanceof Error ? err.message : "Exam polling failed";
          set({ error: message });
        }
      };

      pollTimer = setTimeout(() => {
        void pollOnce(initialJob.job_id);
      }, POLL_INTERVAL_MS);
    } catch (err) {
      if (gen !== pollGeneration) {
        set({ uploadingExam: false });
        return;
      }
      const message = err instanceof Error ? err.message : "Exam upload failed";
      set({ uploadingExam: false, error: message });
    }
  },

  removeExam: async (slug) => {
    try {
      await deleteExam(slug);
      set((state) => ({
        exams: state.exams.filter((exam) => exam.slug !== slug),
        error: null,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to delete exam";
      set({ error: message });
    }
  },
}));
