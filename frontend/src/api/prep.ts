import type {
  LectureDetail,
  LectureSummary,
  ObjectiveChunk,
  ObjectiveUpdateRequest,
  OcrModeChoice,
  PrepJobStatus,
  VisionModeChoice,
} from "../types/prep";

async function parseErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { detail?: unknown };
    if (typeof data.detail === "string" && data.detail.trim()) {
      return data.detail;
    }
  } catch {
    // Non-JSON response body.
  }
  return `${fallback} (${res.status})`;
}

export async function uploadLecture(
  file: File,
  opts: { ocrMode: OcrModeChoice; visionMode: VisionModeChoice },
): Promise<PrepJobStatus> {
  const form = new FormData();
  form.append("file", file);
  form.append("ocr_mode", opts.ocrMode);
  form.append("vision_mode", opts.visionMode);

  const res = await fetch("/api/prep/upload", {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Lecture upload failed"));
  }
  return (await res.json()) as PrepJobStatus;
}

export async function fetchPrepJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<PrepJobStatus> {
  const res = await fetch(`/api/prep/jobs/${encodeURIComponent(jobId)}`, { signal });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to fetch prep job status"));
  }
  return (await res.json()) as PrepJobStatus;
}

export async function fetchLectures(signal?: AbortSignal): Promise<LectureSummary[]> {
  const res = await fetch("/api/lectures", { signal });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to load lectures"));
  }
  return (await res.json()) as LectureSummary[];
}

export async function fetchLectureDetail(
  slug: string,
  signal?: AbortSignal,
): Promise<LectureDetail> {
  const res = await fetch(`/api/lectures/${encodeURIComponent(slug)}`, { signal });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to load lecture"));
  }
  return (await res.json()) as LectureDetail;
}

export async function updateObjective(
  slug: string,
  objectiveNumber: number,
  payload: ObjectiveUpdateRequest,
): Promise<ObjectiveChunk> {
  const res = await fetch(
    `/api/lectures/${encodeURIComponent(slug)}/objectives/${objectiveNumber}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to update objective"));
  }
  return (await res.json()) as ObjectiveChunk;
}

export function lectureAssetUrl(slug: string, filename: string): string {
  return `/api/lectures/${encodeURIComponent(slug)}/assets/${encodeURIComponent(filename)}`;
}
