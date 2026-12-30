import { create } from "zustand";
import {
  alignLectureWithExam,
  fetchLectureDetail,
  fetchLectures,
  fetchPrepJob,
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

export type AppView = "whiteboard" | "prep" | "tutor";

const POLL_INTERVAL_MS = 1000;
const VISION_POLL_INTERVAL_MS = 2500;

interface PollSlot {
  timer: ReturnType<typeof setTimeout> | null;
  abort: AbortController | null;
  generation: number;
}

function createPollSlot(): PollSlot {
  return { timer: null, abort: null, generation: 0 };
}

function clearPollSlot(slot: PollSlot): void {
  slot.generation += 1;
  if (slot.timer !== null) {
    clearTimeout(slot.timer);
    slot.timer = null;
  }
  if (slot.abort !== null) {
    slot.abort.abort();
    slot.abort = null;
  }
}

const uploadSlot = createPollSlot();
const alignSlot = createPollSlot();
const visionSlot = createPollSlot();

type JobKind = "upload" | "align";
type SetPrepState = (
  partial: Partial<PrepState> | ((state: PrepState) => Partial<PrepState>),
) => void;
type GetPrepState = () => PrepState;

function isVisionActive(detail: LectureDetail | null): boolean {
  const status = detail?.index.vision_status;
  return status === "pending" || status === "running";
}

function isTerminal(job: PrepJobStatus | null): boolean {
  return job !== null && (job.stage === "ready" || job.stage === "failed");
}

function setSlotJob(kind: JobKind, job: PrepJobStatus | null, set: SetPrepState): void {
  set((state) => {
    const activeUploadJob = kind === "upload" ? job : state.activeUploadJob;
    const activeAlignJob = kind === "align" ? job : state.activeAlignJob;
    return {
      activeUploadJob,
      activeAlignJob,
      activeJob: activeUploadJob ?? activeAlignJob,
    };
  });
}

function scheduleVisionRefresh(slug: string, set: SetPrepState, get: GetPrepState): void {
  clearPollSlot(visionSlot);
  const gen = visionSlot.generation;

  const pollVision = async () => {
    if (gen !== visionSlot.generation) return;
    if (get().selectedLecture?.index.slug !== slug) return;

    const controller = new AbortController();
    visionSlot.abort = controller;
    try {
      const detail = await fetchLectureDetail(slug, controller.signal);
      if (controller.signal.aborted || gen !== visionSlot.generation) return;
      if (get().selectedLecture?.index.slug !== slug) return;

      set((state) => {
        const nextVision = detail.index.vision_status;
        const nextUpload =
          state.activeUploadJob?.lecture_slug === slug && nextVision
            ? {
                ...state.activeUploadJob,
                vision_status: nextVision,
                warnings: Array.from(
                  new Set([...state.activeUploadJob.warnings, ...detail.index.warnings]),
                ),
              }
            : state.activeUploadJob;
        return {
          selectedLecture: detail,
          lectures: state.lectures.map((lec) =>
            lec.slug === slug
              ? { ...lec, vision_status: nextVision, warnings: detail.index.warnings }
              : lec,
          ),
          activeUploadJob: nextUpload,
          activeJob: nextUpload ?? state.activeAlignJob,
        };
      });

      if (isVisionActive(detail)) {
        visionSlot.timer = setTimeout(() => {
          void pollVision();
        }, VISION_POLL_INTERVAL_MS);
      } else {
        clearPollSlot(visionSlot);
      }
    } catch {
      if (controller.signal.aborted || gen !== visionSlot.generation) return;
      clearPollSlot(visionSlot);
    }
  };

  visionSlot.timer = setTimeout(() => {
    void pollVision();
  }, VISION_POLL_INTERVAL_MS);
}

async function finishReadyJob(
  job: PrepJobStatus,
  slot: PollSlot,
  gen: number,
  get: GetPrepState,
): Promise<void> {
  await get().loadLectures();
  if (gen !== slot.generation) return;
  if (job.lecture_slug) {
    await get().selectLecture(job.lecture_slug);
  }
}

async function trackJob(
  kind: JobKind,
  slot: PollSlot,
  initialJob: PrepJobStatus,
  gen: number,
  set: SetPrepState,
  get: GetPrepState,
  onTerminal?: () => void,
): Promise<void> {
  if (initialJob.stage === "ready") {
    onTerminal?.();
    await finishReadyJob(initialJob, slot, gen, get);
    return;
  }
  if (initialJob.stage === "failed") {
    onTerminal?.();
    set({ error: initialJob.error ?? "Lecture preparation failed" });
    return;
  }

  const pollOnce = async (jobId: string) => {
    if (gen !== slot.generation) return;
    const controller = new AbortController();
    slot.abort = controller;
    try {
      const job = await fetchPrepJob(jobId, controller.signal);
      if (controller.signal.aborted || gen !== slot.generation) return;
      setSlotJob(kind, job, set);

      if (job.stage === "ready") {
        clearPollSlot(slot);
        const doneGen = slot.generation;
        onTerminal?.();
        await finishReadyJob(job, slot, doneGen, get);
        return;
      }
      if (job.stage === "failed") {
        clearPollSlot(slot);
        onTerminal?.();
        set({ error: job.error ?? "Lecture preparation failed" });
        return;
      }

      slot.timer = setTimeout(() => {
        void pollOnce(jobId);
      }, POLL_INTERVAL_MS);
    } catch (err) {
      if (controller.signal.aborted || gen !== slot.generation) return;
      clearPollSlot(slot);
      onTerminal?.();
      const message = err instanceof Error ? err.message : "Prep polling failed";
      set({ error: message });
    }
  };

  slot.timer = setTimeout(() => {
    void pollOnce(initialJob.job_id);
  }, POLL_INTERVAL_MS);
}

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
      examMode?: ExamModeChoice;
    },
  ) => Promise<void>;
  alignSelectedLectureWithExam: (
    examSlug: string | null,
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
      const nextUpload = isTerminal(state.activeUploadJob) ? state.activeUploadJob : null;
      const nextAlign = isTerminal(state.activeAlignJob) ? state.activeAlignJob : null;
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

  alignSelectedLectureWithExam: async (examSlug, mode) => {
    const slug = get().selectedLecture?.index.slug;
    if (!slug) return;
    clearPollSlot(alignSlot);
    const gen = alignSlot.generation;
    set({ aligningExam: true, error: null });

    try {
      const initialJob = await alignLectureWithExam(slug, {
        exam_slug: examSlug,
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
