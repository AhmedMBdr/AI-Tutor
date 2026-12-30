import type {
  ReflectSessionRequest,
  ReflectSessionResponse,
  SubmitReflectionFeedbackRequest,
  SubmitReflectionFeedbackResponse,
} from "../types/reflection";

async function parseErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { detail?: unknown };
    if (typeof data.detail === "string" && data.detail.trim()) {
      return data.detail;
    }
  } catch {
    // Non-JSON error response; fall through to status fallback.
  }
  return `${fallback} (${res.status})`;
}

export async function reflectSession(
  sessionId: string,
  payload: ReflectSessionRequest,
  signal?: AbortSignal,
): Promise<ReflectSessionResponse> {
  const res = await fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/reflect`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    },
  );
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to reflect on session"));
  }
  return (await res.json()) as ReflectSessionResponse;
}

export async function submitReflectionFeedback(
  sessionId: string,
  payload: SubmitReflectionFeedbackRequest,
  signal?: AbortSignal,
): Promise<SubmitReflectionFeedbackResponse> {
  const res = await fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/reflection/feedback`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorDetail(res, "Failed to save reflection feedback"),
    );
  }
  return (await res.json()) as SubmitReflectionFeedbackResponse;
}
