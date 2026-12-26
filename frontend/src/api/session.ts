import type {
  SessionHandoffMeta,
  SessionLanguage,
  SessionStateSnapshot,
} from "../types/session";

export interface CreateSessionPayload {
  lecture_slug: string;
  language?: SessionLanguage;
  objective_index?: number;
}

export interface ResumeSessionPayload {
  handoff_filename: string;
  override_language?: SessionLanguage;
}

async function parseErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { detail?: unknown };
    if (typeof data.detail === "string" && data.detail.trim()) {
      return data.detail;
    }
  } catch {
    // Non-JSON error response; fall through to fallback status.
  }
  return `${fallback} (${res.status})`;
}

export async function listSessionHandoffs(
  signal?: AbortSignal,
): Promise<SessionHandoffMeta[]> {
  const res = await fetch("/api/sessions", { signal });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to list sessions"));
  }
  return (await res.json()) as SessionHandoffMeta[];
}

export async function createSession(
  payload: CreateSessionPayload,
): Promise<SessionStateSnapshot> {
  const res = await fetch("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to create session"));
  }
  return (await res.json()) as SessionStateSnapshot;
}

export async function resumeSession(
  payload: ResumeSessionPayload,
): Promise<SessionStateSnapshot> {
  const res = await fetch("/api/sessions/resume", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to resume session"));
  }
  return (await res.json()) as SessionStateSnapshot;
}

export async function fetchSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionStateSnapshot> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    signal,
  });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, "Failed to fetch session"));
  }
  return (await res.json()) as SessionStateSnapshot;
}

export function buildSessionWsUrl(
  sessionId: string,
  loc?: Pick<Location, "protocol" | "host">,
): string {
  const target =
    loc ?? (typeof window !== "undefined" ? window.location : null);
  const protocol = target?.protocol === "https:" ? "wss:" : "ws:";
  const host = target?.host || "127.0.0.1:8000";
  return `${protocol}//${host}/ws/session/${encodeURIComponent(sessionId)}`;
}
