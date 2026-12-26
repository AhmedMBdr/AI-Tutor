import { create } from "zustand";
import {
  fetchLectureDetail,
  fetchLectures,
  fetchPrepJob,
  updateObjective,
  uploadLecture,
} from "../api/prep";
import type {
  ActiveLesson,
  LectureDetail,
  LectureSummary,
  ObjectiveChunk,
  ObjectiveUpdateRequest,
  OcrModeChoice,
  PrepJobStatus,
  VisionModeChoice,
} from "../types/prep";

export type AppView = "whiteboard" | "prep" | "tutor";

const POLL_INTERVAL_MS = 1000;

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollAbort: AbortController | null = null;
let pollGeneration = 0;

function clearPollResources(): void {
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

interface PrepState {
  activeView: AppView;
  lectures: LectureSummary[];
  selectedLecture: LectureDetail | null;
  activeJob: PrepJobStatus | null;
  activeLesson: ActiveLesson | null;
  loadingLectures: boolean;
  uploading: boolean;
  error: string | null;

  setActiveView: (view: AppView) => void;
  loadLectures: () => Promise<void>;
  selectLecture: (slug: string) => Promise<void>;
  startUpload: (
    file: File,
    opts: { ocrMode: OcrModeChoice; visionMode: VisionModeChoice },
  ) => Promise<void>;
  stopPolling: () => void;
  saveObjectiveEdit: (
    slug: string,
    objectiveNumber: number,
    payload: ObjectiveUpdateRequest,
  ) => Promise<ObjectiveChunk>;
  startLesson: (slug: string, title: string, language: "en" | "ar-EG") => void;
  clearActiveLesson: () => void;
}

export const usePrepStore = create<PrepState>((set, get) => ({
  activeView: "whiteboard",
  lectures: [],
  selectedLecture: null,
  activeJob: null,
  activeLesson: null,
  loadingLectures: false,
  uploading: false,
  error: null,

  setActiveView: (view) => set({ activeView: view }),

  stopPolling: () => {
    clearPollResources();
  },

  loadLectures: async () => {
    set({ loadingLectures: true });
    try {
      const lectures = await fetchLectures();
      set({ lectures, loadingLectures: false, error: null });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to load lectures";
      set({ loadingLectures: false, error: message });
    }
  },

  selectLecture: async (slug) => {
    try {
      const detail = await fetchLectureDetail(slug);
      set({ selectedLecture: detail, error: null });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to load lecture";
      set({ error: message });
    }
  },

  startUpload: async (file, opts) => {
    clearPollResources();
    const gen = pollGeneration;
    set({ uploading: true, error: null });

    try {
      const initialJob = await uploadLecture(file, opts);
      if (gen !== pollGeneration) {
        set({ uploading: false });
        return;
      }
      set({ activeJob: initialJob, uploading: false });

      if (initialJob.stage === "ready") {
        await get().loadLectures();
        if (gen !== pollGeneration) {
          return;
        }
        if (initialJob.lecture_slug) {
          await get().selectLecture(initialJob.lecture_slug);
        }
        return;
      }
      if (initialJob.stage === "failed") {
        set({ error: initialJob.error ?? "Lecture preparation failed" });
        return;
      }

      const pollOnce = async (jobId: string) => {
        if (gen !== pollGeneration) {
          return;
        }
        const controller = new AbortController();
        pollAbort = controller;
        try {
          const job = await fetchPrepJob(jobId, controller.signal);
          if (controller.signal.aborted || gen !== pollGeneration) {
            return;
          }
          set({ activeJob: job });

          if (job.stage === "ready") {
            clearPollResources();
            const readyGen = pollGeneration;
            await get().loadLectures();
            if (readyGen !== pollGeneration) {
              return;
            }
            if (job.lecture_slug) {
              await get().selectLecture(job.lecture_slug);
            }
            return;
          }
          if (job.stage === "failed") {
            clearPollResources();
            set({ error: job.error ?? "Lecture preparation failed" });
            return;
          }

          pollTimer = setTimeout(() => {
            void pollOnce(jobId);
          }, POLL_INTERVAL_MS);
        } catch (err) {
          if (controller.signal.aborted || gen !== pollGeneration) {
            return;
          }
          clearPollResources();
          const message = err instanceof Error ? err.message : "Polling failed";
          set({ error: message });
        }
      };

      pollTimer = setTimeout(() => {
        void pollOnce(initialJob.job_id);
      }, POLL_INTERVAL_MS);
    } catch (err) {
      if (gen !== pollGeneration) {
        set({ uploading: false });
        return;
      }
      const message = err instanceof Error ? err.message : "Lecture upload failed";
      set({ uploading: false, error: message });
    }
  },

  saveObjectiveEdit: async (slug, objectiveNumber, payload) => {
    const updated = await updateObjective(slug, objectiveNumber, payload);
    set((state) => {
      if (!state.selectedLecture || state.selectedLecture.index.slug !== slug) {
        return state;
      }
      return {
        selectedLecture: {
          ...state.selectedLecture,
          objectives: state.selectedLecture.objectives.map((obj) =>
            obj.number === objectiveNumber ? updated : obj,
          ),
          index: {
            ...state.selectedLecture.index,
            objectives: state.selectedLecture.index.objectives.map((summary) =>
              summary.number === objectiveNumber
                ? {
                    ...summary,
                    title: updated.title,
                    token_count: updated.token_count,
                    source_pages: updated.source_pages,
                  }
                : summary,
            ),
          },
        },
      };
    });
    return updated;
  },

  startLesson: (slug, title, language) => {
    set({
      activeLesson: { slug, title, language },
      activeView: "whiteboard",
    });
  },

  clearActiveLesson: () => set({ activeLesson: null }),
}));
