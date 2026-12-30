import { create } from "zustand";
import {
  alignLectureWithExam,
  fetchLectureDetail,
  fetchLectures,
  normalizeExamSlugs,
  updateObjective,
  uploadLecture,
} from "../api/prep";
import type { ExamAlignMode, ExamModeChoice } from "../types/exam";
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
import {
  alignSlot,
  clearPollSlot,
  isTerminalJob,
  isVisionActive,
  scheduleVisionRefresh,
  setSlotJob,
  trackJob,
  uploadSlot,
  visionSlot,
} from "./prepPolling";

export type AppView = "whiteboard" | "prep" | "tutor";

interface PrepState {
  activeView: AppView;
  lectures: LectureSummary[];
  selectedLecture: LectureDetail | null;
  activeJob: PrepJobStatus | null;
  activeUploadJob: PrepJobStatus | null;
  activeAlignJob: PrepJobStatus | null;
  activeLesson: ActiveLesson | null;
  loadingLectures: boolean;
  uploading: boolean;
  aligningExam: boolean;
  error: string | null;

  setActiveView: (view: AppView) => void;
  loadLectures: () => Promise<void>;
  selectLecture: (slug: string) => Promise<void>;
  startUpload: (
    file: File,
    opts: {
      ocrMode: OcrModeChoice;
      visionMode: VisionModeChoice;
      examSlug?: string | null;
      examSlugs?: string[];
      examMode?: ExamModeChoice;
    },
  ) => Promise<void>;
  alignSelectedLectureWithExam: (
    examSlugs: string | string[] | null,
    mode: ExamAlignMode,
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
  activeUploadJob: null,
  activeAlignJob: null,
  activeLesson: null,
  loadingLectures: false,
  uploading: false,
  aligningExam: false,
  error: null,

  setActiveView: (view) => set({ activeView: view }),

  stopPolling: () => {
    clearPollSlot(uploadSlot);
    clearPollSlot(alignSlot);
    clearPollSlot(visionSlot);
    set((state) => {
      const nextUpload = isTerminalJob(state.activeUploadJob) ? state.activeUploadJob : null;
      const nextAlign = isTerminalJob(state.activeAlignJob) ? state.activeAlignJob : null;
      return {
        uploading: false,
        aligningExam: false,
        activeUploadJob: nextUpload,
        activeAlignJob: nextAlign,
        activeJob: nextUpload ?? nextAlign,
      };
    });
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
    clearPollSlot(visionSlot);
    const gen = visionSlot.generation;
    const controller = new AbortController();
    visionSlot.abort = controller;
    try {
      const detail = await fetchLectureDetail(slug, controller.signal);
      if (controller.signal.aborted || gen !== visionSlot.generation) return;
      set({ selectedLecture: detail, error: null });
      if (isVisionActive(detail)) {
        scheduleVisionRefresh(slug, set, get);
      }
    } catch (err) {
      if (controller.signal.aborted || gen !== visionSlot.generation) return;
      const message = err instanceof Error ? err.message : "Failed to load lecture";
      set({ error: message });
    }
  },

  startUpload: async (file, opts) => {
    clearPollSlot(uploadSlot);
    const gen = uploadSlot.generation;
    set({ uploading: true, error: null });

    try {
      const initialJob = await uploadLecture(file, opts);
      if (gen !== uploadSlot.generation) {
        set({ uploading: false });
        return;
      }
      setSlotJob("upload", initialJob, set);
      set({ uploading: false });
      await trackJob("upload", uploadSlot, initialJob, gen, set, get);
    } catch (err) {
      if (gen !== uploadSlot.generation) {
        set({ uploading: false });
        return;
      }
      const message = err instanceof Error ? err.message : "Lecture upload failed";
      set({ uploading: false, error: message });
    }
  },

  alignSelectedLectureWithExam: async (examSlugs, mode) => {
    const slug = get().selectedLecture?.index.slug;
    if (!slug) return;
    clearPollSlot(alignSlot);
    const gen = alignSlot.generation;
    set({ aligningExam: true, error: null });

    const normalized = Array.isArray(examSlugs)
      ? normalizeExamSlugs(null, examSlugs)
      : normalizeExamSlugs(examSlugs, null);

    try {
      const initialJob = await alignLectureWithExam(slug, {
        exam_slug: normalized[0] ?? null,
        exam_slugs: normalized,
        mode,
      });
      if (gen !== alignSlot.generation) {
        set({ aligningExam: false });
        return;
      }
      setSlotJob("align", initialJob, set);
      await trackJob("align", alignSlot, initialJob, gen, set, get, () =>
        set({ aligningExam: false }),
      );
    } catch (err) {
      if (gen !== alignSlot.generation) {
        set({ aligningExam: false });
        return;
      }
      const message = err instanceof Error ? err.message : "Exam alignment failed";
      set({ aligningExam: false, error: message });
    }
  },

  saveObjectiveEdit: async (slug, objectiveNumber, payload) => {
    const updated = await updateObjective(slug, objectiveNumber, payload);
    set((state) => {
      if (!state.selectedLecture || state.selectedLecture.index.slug !== slug) return state;
      return {
        selectedLecture: {
          ...state.selectedLecture,
          objectives: state.selectedLecture.objectives.map((obj) =>
            obj.number === objectiveNumber ? updated : obj,
          ),
          index: {
            ...state.selectedLecture.index,
            objectives: state.selectedLecture.index.objectives.map((s) =>
              s.number === objectiveNumber
                ? { ...s, title: updated.title, token_count: updated.token_count, source_pages: updated.source_pages }
                : s,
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
