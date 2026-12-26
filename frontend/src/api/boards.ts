import type { ExcalidrawScenePayload } from "../whiteboard/sceneSerializer";

export interface BoardSaveResponse {
  filename: string;
  path: string;
  element_count: number;
}

async function readErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { detail?: unknown };
    if (typeof data.detail === "string" && data.detail.trim()) {
      return data.detail;
    }
  } catch {
    // Non-JSON error response; fall through to default message.
  }
  return `${fallback} (${res.status})`;
}

export async function listBoards(signal?: AbortSignal): Promise<string[]> {
  const res = await fetch("/api/boards", { signal });
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, "Failed to list boards"));
  }
  return (await res.json()) as string[];
}

export async function saveBoard(
  filename: string,
  payload: ExcalidrawScenePayload,
): Promise<BoardSaveResponse> {
  const res = await fetch(`/api/boards/${encodeURIComponent(filename)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, "Failed to save board"));
  }
  return (await res.json()) as BoardSaveResponse;
}

export async function loadBoard(
  filename: string,
  signal?: AbortSignal,
): Promise<ExcalidrawScenePayload> {
  const res = await fetch(`/api/boards/${encodeURIComponent(filename)}`, { signal });
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, "Failed to load board"));
  }
  return (await res.json()) as ExcalidrawScenePayload;
}
