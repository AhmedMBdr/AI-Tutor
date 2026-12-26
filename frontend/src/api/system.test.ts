import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchHealth } from "./system";
import { useSystemStore } from "../state/systemStore";
import type { HealthResponse } from "../types/system";

const healthyResponse: HealthResponse = {
  status: "ok",
  backend_status: "ok",
  llama_server: {
    status: "ok",
    url: "http://127.0.0.1:8081",
    models: ["qwen3.5-4b-uncensored.gguf"],
    managed: true,
    pid: 1234,
    detail: "",
  },
  obsidian_vault: {
    status: "valid",
    path: "D:\\Vault",
    detail: "",
  },
  stt: {
    en: { status: "ready", path: "D:\\ai-cache\\small.en", detail: "" },
    "ar-EG": {
      status: "not_downloaded",
      path: null,
      detail: "Model not installed",
      install_command: null,
    },
  },
  tts: {
    en: { status: "ready", path: "D:\\ai-cache\\piper-voices\\en_US-lessac-medium.onnx", detail: "" },
  },
  active_providers: {
    llm: "local_llama",
    vision: "local_llama_vision",
    stt: "faster_whisper_cpu",
    tts: "piper_local",
  },
};

describe("system API and store", () => {
  beforeEach(() => {
    useSystemStore.setState({ health: null, loading: false, error: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetchHealth parses /api/health and useSystemStore reflects online status", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify(healthyResponse), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    const parsed = await fetchHealth();
    expect(fetchMock).toHaveBeenCalledWith("/api/health", { signal: undefined });
    expect(parsed.backend_status).toBe("ok");
    expect(parsed.stt.en.status).toBe("ready");
    expect(parsed.stt["ar-EG"].status).toBe("not_downloaded");

    await useSystemStore.getState().refreshHealth();
    const state = useSystemStore.getState();
    expect(state.health?.backend_status).toBe("ok");
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
  });

  it("useSystemStore degrades cleanly to offline state when /api/health fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));

    await useSystemStore.getState().refreshHealth();
    const state = useSystemStore.getState();
    expect(state.health).toBeNull();
    expect(state.loading).toBe(false);
    expect(state.error).toBeTruthy();
  });
});
