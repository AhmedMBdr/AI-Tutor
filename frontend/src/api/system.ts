import type { AppSettings, HealthResponse, LlamaActionResponse } from "../types/system";

async function readErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { detail?: unknown };
    if (typeof data.detail === "string" && data.detail.trim()) {
      return data.detail;
    }
  } catch {
    // Non-JSON error body; fall through to default message.
  }
  return `${fallback} (${res.status})`;
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const res = await fetch("/api/health", { signal });
  if (!res.ok) {
    throw new Error(`Health check failed (${res.status})`);
  }
  return (await res.json()) as HealthResponse;
}

export async function fetchSettings(signal?: AbortSignal): Promise<AppSettings> {
  const res = await fetch("/api/settings", { signal });
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, "Failed to load settings"));
  }
  return (await res.json()) as AppSettings;
}

export async function saveSettings(payload: AppSettings): Promise<AppSettings> {
  const res = await fetch("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, "Failed to save settings"));
  }
  return (await res.json()) as AppSettings;
}

export async function startLlamaServer(): Promise<LlamaActionResponse> {
  const res = await fetch("/api/llama/start", { method: "POST" });
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, "Failed to start llama-server"));
  }
  return (await res.json()) as LlamaActionResponse;
}

export async function stopLlamaServer(): Promise<LlamaActionResponse> {
  const res = await fetch("/api/llama/stop", { method: "POST" });
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, "Failed to stop llama-server"));
  }
  return (await res.json()) as LlamaActionResponse;
}
