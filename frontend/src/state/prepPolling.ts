import { fetchLectureDetail, fetchPrepJob } from "../api/prep";
import type { LectureDetail, LectureSummary, PrepJobStatus } from "../types/prep";

const POLL_INTERVAL_MS = 1000;
const VISION_POLL_INTERVAL_MS = 2500;

export interface PollSlot {
  timer: ReturnType<typeof setTimeout> | null;
  abort: AbortController | null;
  generation: number;
}

export type JobKind = "upload" | "align";

export interface PrepPollingSlice {
  lectures: LectureSummary[];
  selectedLecture: LectureDetail | null;
  activeJob: PrepJobStatus | null;
  activeUploadJob: PrepJobStatus | null;
  activeAlignJob: PrepJobStatus | null;
  error: string | null;
  loadLectures: () => Promise<void>;
  selectLecture: (slug: string) => Promise<void>;
}

export type SetPrepPollingState = (
  partial: Partial<PrepPollingSlice> | ((state: PrepPollingSlice) => Partial<PrepPollingSlice>),
) => void;
export type GetPrepPollingState = () => PrepPollingSlice;

const createPollSlot = (): PollSlot => ({ timer: null, abort: null, generation: 0 });

export function clearPollSlot(slot: PollSlot): void {
  slot.generation += 1;
  if (slot.timer !== null) { clearTimeout(slot.timer); slot.timer = null; }
  if (slot.abort !== null) { slot.abort.abort(); slot.abort = null; }
}

export const uploadSlot = createPollSlot();
export const alignSlot = createPollSlot();
export const visionSlot = createPollSlot();

export function isVisionActive(detail: LectureDetail | null): boolean {
  const status = detail?.index.vision_status;
  return status === "pending" || status === "running";
}

export function isTerminalJob(job: PrepJobStatus | null): boolean {
  return job !== null && (job.stage === "ready" || job.stage === "failed");
}

export function setSlotJob(kind: JobKind, job: PrepJobStatus | null, set: SetPrepPollingState): void {
  set((state) => {
    const activeUploadJob = kind === "upload" ? job : state.activeUploadJob;
    const activeAlignJob = kind === "align" ? job : state.activeAlignJob;
    return { activeUploadJob, activeAlignJob, activeJob: activeUploadJob ?? activeAlignJob };
  });
}

export function scheduleVisionRefresh(slug: string, set: SetPrepPollingState, get: GetPrepPollingState): void {
  clearPollSlot(visionSlot);
  const gen = visionSlot.generation;

  const pollVision = async () => {
    if (gen !== visionSlot.generation || get().selectedLecture?.index.slug !== slug) return;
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
                warnings: Array.from(new Set([...state.activeUploadJob.warnings, ...detail.index.warnings])),
              }
            : state.activeUploadJob;
        return {
          selectedLecture: detail,
          lectures: state.lectures.map((lec) =>
            lec.slug === slug ? { ...lec, vision_status: nextVision, warnings: detail.index.warnings } : lec,
          ),
          activeUploadJob: nextUpload,
          activeJob: nextUpload ?? state.activeAlignJob,
        };
      });
      if (isVisionActive(detail)) {
        visionSlot.timer = setTimeout(() => { void pollVision(); }, VISION_POLL_INTERVAL_MS);
      } else {
        clearPollSlot(visionSlot);
      }
    } catch {
      if (!controller.signal.aborted && gen === visionSlot.generation) clearPollSlot(visionSlot);
    }
  };

  visionSlot.timer = setTimeout(() => { void pollVision(); }, VISION_POLL_INTERVAL_MS);
}

async function finishReadyJob(job: PrepJobStatus, slot: PollSlot, gen: number, get: GetPrepPollingState): Promise<void> {
  await get().loadLectures();
  if (gen !== slot.generation) return;
  if (job.lecture_slug) await get().selectLecture(job.lecture_slug);
}

export async function trackJob(
  kind: JobKind,
  slot: PollSlot,
  initialJob: PrepJobStatus,
  gen: number,
  set: SetPrepPollingState,
  get: GetPrepPollingState,
  onTerminal?: () => void,
): Promise<void> {
  if (initialJob.stage === "ready") { onTerminal?.(); await finishReadyJob(initialJob, slot, gen, get); return; }
  if (initialJob.stage === "failed") { onTerminal?.(); set({ error: initialJob.error ?? "Lecture preparation failed" }); return; }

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
      slot.timer = setTimeout(() => { void pollOnce(jobId); }, POLL_INTERVAL_MS);
    } catch (err) {
      if (controller.signal.aborted || gen !== slot.generation) return;
      clearPollSlot(slot);
      onTerminal?.();
      set({ error: err instanceof Error ? err.message : "Prep polling failed" });
    }
  };

  slot.timer = setTimeout(() => { void pollOnce(initialJob.job_id); }, POLL_INTERVAL_MS);
}
