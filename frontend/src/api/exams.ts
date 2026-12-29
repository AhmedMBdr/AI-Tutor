import type { ExamDocument, ExamIndex, ExamJobStatus } from "../types/exam";
import type { OcrModeChoice } from "../types/prep";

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

export async function uploadExam(
  file: File,
  ocrMode: OcrModeChoice = "standard",
): Promise<ExamJobStatus> {
  const form = new FormData();
  form.append("file", file);
  form.append("ocr_mode", ocrMode);

  const res = await fetch("/api/exams/upload", {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Exam upload failed"));
  }
  return (await res.json()) as ExamJobStatus;
}

export async function fetchExamJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<ExamJobStatus> {
  const res = await fetch(`/api/exams/jobs/${encodeURIComponent(jobId)}`, { signal });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to fetch exam job status"));
  }
  return (await res.json()) as ExamJobStatus;
}

export async function fetchExams(signal?: AbortSignal): Promise<ExamIndex[]> {
  const res = await fetch("/api/exams", { signal });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to load exams"));
  }
  return (await res.json()) as ExamIndex[];
}

export async function fetchExamDetail(
  slug: string,
  signal?: AbortSignal,
): Promise<ExamDocument> {
  const res = await fetch(`/api/exams/${encodeURIComponent(slug)}`, { signal });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to load exam"));
  }
  return (await res.json()) as ExamDocument;
}

export async function deleteExam(slug: string): Promise<{ deleted: string }> {
  const res = await fetch(`/api/exams/${encodeURIComponent(slug)}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to delete exam"));
  }
  return (await res.json()) as { deleted: string };
}
