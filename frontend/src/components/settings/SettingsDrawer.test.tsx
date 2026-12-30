import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings, HealthResponse } from "../../types/system";
import * as systemApi from "../../api/system";
import { useSystemStore } from "../../state/systemStore";
import { AUDIO_SETTINGS_STORAGE_KEY, loadAudioSettings } from "../../audio/audioSettings";
import { SettingsDrawer } from "./SettingsDrawer";

vi.mock("../../api/system", () => ({
  fetchHealth: vi.fn<typeof systemApi.fetchHealth>(),
  fetchSettings: vi.fn<typeof systemApi.fetchSettings>(),
  saveSettings: vi.fn<typeof systemApi.saveSettings>(),
  startLlamaServer: vi.fn<typeof systemApi.startLlamaServer>(),
  stopLlamaServer: vi.fn<typeof systemApi.stopLlamaServer>(),
}));

const baseSettings: AppSettings = {
  obsidian_vault_path: "D:\\Vault",
  default_language: "en",
  equation_render_mode: "unicode",
  llama_server_url: "http://127.0.0.1:8081",
  llama_server_exe: "C:\\local-ai\\llama\\llama-server.exe",
  llama_model_path: "C:\\local-ai\\models\\qwen3.5-4b.gguf",
  llama_mmproj_path: "C:\\local-ai\\models\\mmproj.gguf",
  enable_local_vision: true,
  llama_ctx_size: 6144,
  llama_gpu_layers: 99,
  stt_cache_root: "D:\\ai-cache",
  docling_cache_dir: "D:\\ai-cache\\docling",
  piper_voices_dir: "D:\\ai-cache\\piper-voices",
  kokoro_models_dir: "D:\\ai-cache\\kokoro",
  providers: {
    llm_provider: "local_llama",
    llm_base_url: "",
    llm_model: "",
    llm_api_key: "",
    prep_reasoning_mode: "low",
    live_reasoning_mode: "low",
    llm_ctx_size: 16384,
    vision_provider: "local_llama_vision",
    vision_base_url: "",
    vision_model: "",
    vision_api_key: "",
    stt_provider: "faster_whisper_cpu",
    stt_base_url: "",
    stt_model: "",
    stt_api_key: "",
    tts_provider: "piper_local",
    piper_voice_en: "en_US-lessac-medium.onnx",
    piper_voice_ar: "ar_JO-kareem-medium.onnx",
    edge_voice_en: "en-US-AndrewNeural",
    edge_voice_ar: "ar-EG-ShakirNeural",
    kokoro_voice_en: "af_heart",
  },
};

const sampleHealth: HealthResponse = {
  status: "ok",
  backend_status: "ok",
  llama_server: {
    status: "unreachable",
    url: "http://127.0.0.1:8081",
    models: [],
    managed: false,
    pid: null,
    detail: "offline",
  },
  obsidian_vault: {
    status: "valid",
    path: "D:\\Vault",
    detail: "",
  },
  stt: {
    en: { status: "ready", path: "D:\\ai-cache\\small.en\\model.bin", detail: "" },
    "ar-EG": {
      status: "not_downloaded",
      path: "D:\\ai-cache\\ar-eg\\model.bin",
      detail: "Egyptian Arabic Whisper model not installed",
      install_command: "hf download moeshawky/faster-whisper-small-egyptian-arabic --local-dir D:\\ai-cache\\ar-eg",
    },
  },
  tts: {
    en: { status: "ready", path: "D:\\ai-cache\\piper-voices\\en_US-lessac-medium.onnx", detail: "" },
    "ar-EG": { status: "ready", path: "D:\\ai-cache\\piper-voices\\ar_JO-kareem-medium.onnx", detail: "" },
    kokoro_local: { status: "ready", detail: "Kokoro-82M INT8 offline English TTS" },
    edge_tts: { status: "available_online", detail: "Online neural TTS" },
  },
  active_providers: {
    llm: "local_llama",
    vision: "local_llama_vision",
    stt: "faster_whisper_cpu",
    tts: "piper_local",
  },
  equation_render_mode: "unicode",
};

function stubMediaDevices(enumerateDevices: () => Promise<MediaDeviceInfo[]>) {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { enumerateDevices },
  });
}

describe("SettingsDrawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem(AUDIO_SETTINGS_STORAGE_KEY);
    useSystemStore.setState({ health: structuredClone(sampleHealth), loading: false, error: null });
    vi.mocked(systemApi.fetchSettings).mockResolvedValue(structuredClone(baseSettings));
    vi.mocked(systemApi.saveSettings).mockImplementation(async (payload) => structuredClone(payload));
    vi.mocked(systemApi.startLlamaServer).mockResolvedValue({
      state: "started",
      pid: 4242,
      url: "http://127.0.0.1:8081",
      models: ["qwen3.5-4b.gguf"],
      detail: "Started llama-server",
    });
    vi.mocked(systemApi.stopLlamaServer).mockResolvedValue({
      state: "stopped",
      pid: null,
      url: "http://127.0.0.1:8081",
      models: [],
      detail: "Stopped llama-server",
    });
    stubMediaDevices(vi.fn<() => Promise<MediaDeviceInfo[]>>().mockResolvedValue([]));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("test_vault_and_llama_section_saves_vault_path_and_calls_start_stop", async () => {
    const onSaved = vi.fn<() => void>();
    render(<SettingsDrawer onSaved={onSaved} />);

    fireEvent.click(screen.getByRole("button", { name: /^settings$/i }));

    const vaultInput = (await screen.findByLabelText(/obsidian vault path/i)) as HTMLInputElement;
    expect(screen.getByTestId("vault-status-badge").textContent).toMatch(/valid/i);

    fireEvent.change(vaultInput, { target: { value: "D:\\MyVault" } });
    fireEvent.change(vaultInput, { target: { value: "D:\\MyVault\\CS" } });
    expect(systemApi.saveSettings).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(systemApi.saveSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(systemApi.saveSettings).mock.calls[0][0].obsidian_vault_path).toBe("D:\\MyVault\\CS");
    expect(onSaved).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /start llama-server/i }));
    await waitFor(() => expect(systemApi.startLlamaServer).toHaveBeenCalledTimes(1));
    expect(onSaved).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: /stop llama-server/i }));
    await waitFor(() => expect(systemApi.stopLlamaServer).toHaveBeenCalledTimes(1));
    expect(onSaved).toHaveBeenCalledTimes(3);
  });

  it("test_providers_section_switches_tts_live_copies_ar_eg_command_and_rolls_back_on_error", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    vi.mocked(systemApi.saveSettings)
      .mockImplementationOnce(async (payload) => structuredClone(payload))
      .mockRejectedValueOnce(new Error("Invalid reasoning config"))
      .mockImplementationOnce(async (payload) => structuredClone(payload));

    render(<SettingsDrawer />);
    fireEvent.click(screen.getByRole("button", { name: /^settings$/i }));

    await screen.findByLabelText(/live reasoning/i);

    fireEvent.click(screen.getByRole("button", { name: /edge tts/i }));
    await waitFor(() => expect(systemApi.saveSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(systemApi.saveSettings).mock.calls[0][0].providers.tts_provider).toBe("edge_tts");

    expect(screen.getByTestId("stt-en-badge").textContent).toMatch(/ready/i);
    expect(screen.getByTestId("stt-ar-badge").textContent).toMatch(/not downloaded/i);

    fireEvent.click(screen.getByRole("button", { name: /copy install command/i }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(sampleHealth.stt["ar-EG"].install_command),
    );

    const liveReasoning = screen.getByLabelText(/live reasoning/i) as HTMLSelectElement;
    expect(liveReasoning.value).toBe("low");
    fireEvent.change(liveReasoning, { target: { value: "off" } });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Invalid reasoning config");
    expect(liveReasoning.value).toBe("low");

    const eqSelect = screen.getByLabelText(/equation rendering/i);
    fireEvent.change(eqSelect, { target: { value: "svg" } });
    await waitFor(() => expect(systemApi.saveSettings).toHaveBeenCalledTimes(3));
    const thirdPayload = vi.mocked(systemApi.saveSettings).mock.calls[2][0];
    expect(thirdPayload.equation_render_mode).toBe("svg");
    expect(thirdPayload.providers.live_reasoning_mode).toBe("low");
  });

  it("test_audio_vad_section_lists_microphones_and_updates_vad_threshold", async () => {
    const fakeDevices: MediaDeviceInfo[] = [
      { deviceId: "mic-1", groupId: "g1", kind: "audioinput", label: "USB Studio Mic", toJSON: () => ({}) },
      { deviceId: "mic-2", groupId: "g2", kind: "audioinput", label: "Headset Mic", toJSON: () => ({}) },
      { deviceId: "spk-1", groupId: "g3", kind: "audiooutput", label: "Speakers", toJSON: () => ({}) },
    ];
    stubMediaDevices(vi.fn<() => Promise<MediaDeviceInfo[]>>().mockResolvedValue(fakeDevices));

    render(<SettingsDrawer />);
    fireEvent.click(screen.getByRole("button", { name: /^settings$/i }));

    const micSelect = (await screen.findByLabelText(/microphone/i)) as HTMLSelectElement;
    await waitFor(() => expect(micSelect.options.length).toBeGreaterThanOrEqual(3));

    fireEvent.change(micSelect, { target: { value: "mic-2" } });
    const vadSlider = screen.getByLabelText(/vad sensitivity/i) as HTMLInputElement;
    fireEvent.change(vadSlider, { target: { value: "0.85" } });

    expect(loadAudioSettings().micDeviceId).toBe("mic-2");
    expect(loadAudioSettings().positiveSpeechThreshold).toBe(0.85);
    expect(systemApi.saveSettings).not.toHaveBeenCalled();
  });

  it("handles denied enumerateDevices and reopen fetch race cleanly", async () => {
    stubMediaDevices(vi.fn<() => Promise<MediaDeviceInfo[]>>().mockRejectedValue(new Error("Permission denied")));

    let resolveSecondFetch!: (value: AppSettings) => void;
    vi.mocked(systemApi.fetchSettings)
      .mockResolvedValueOnce(structuredClone(baseSettings))
      .mockImplementationOnce(
        () => new Promise<AppSettings>((resolve) => { resolveSecondFetch = resolve; }),
      );

    render(<SettingsDrawer />);
    const trigger = screen.getByRole("button", { name: /^settings$/i });

    fireEvent.click(trigger);
    await screen.findByLabelText(/live reasoning/i);
    expect(await screen.findByLabelText(/microphone/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /close settings/i }));
    fireEvent.click(trigger);

    const liveReasoning = screen.getByLabelText(/live reasoning/i) as HTMLSelectElement;
    fireEvent.change(liveReasoning, { target: { value: "off" } });
    await waitFor(() => expect(systemApi.saveSettings).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveSecondFetch(structuredClone(baseSettings));
      await Promise.resolve();
    });
    expect(liveReasoning.value).toBe("off");
  });

  it("saves llama-server URL via Section 2 Save URL button", async () => {
    const onSaved = vi.fn<() => void>();
    render(<SettingsDrawer onSaved={onSaved} />);
    fireEvent.click(screen.getByRole("button", { name: /^settings$/i }));

    const urlInput = (await screen.findByLabelText(/llama-server url/i)) as HTMLInputElement;
    fireEvent.change(urlInput, { target: { value: "http://127.0.0.1:9090" } });
    expect(systemApi.saveSettings).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /save url/i }));
    await waitFor(() => expect(systemApi.saveSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(systemApi.saveSettings).mock.calls[0][0].llama_server_url).toBe("http://127.0.0.1:9090");
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("preserves unsaved text drafts across reopen fetch and in-flight immediate saves", async () => {
    let resolveReopenFetch!: (value: AppSettings) => void;
    let resolveImmediateSave!: (value: AppSettings) => void;
    vi.mocked(systemApi.fetchSettings)
      .mockResolvedValueOnce(structuredClone(baseSettings))
      .mockImplementationOnce(
        () => new Promise<AppSettings>((resolve) => { resolveReopenFetch = resolve; }),
      );
    vi.mocked(systemApi.saveSettings).mockImplementationOnce(
      () => new Promise<AppSettings>((resolve) => { resolveImmediateSave = resolve; }),
    );

    render(<SettingsDrawer />);
    const trigger = screen.getByRole("button", { name: /^settings$/i });

    fireEvent.click(trigger);
    await screen.findByLabelText(/obsidian vault path/i);
    fireEvent.click(screen.getByRole("button", { name: /close settings/i }));
    fireEvent.click(trigger);

    const vaultInput = screen.getByLabelText(/obsidian vault path/i) as HTMLInputElement;
    fireEvent.change(vaultInput, { target: { value: "D:\\UnsavedVault" } });

    await act(async () => {
      resolveReopenFetch(structuredClone(baseSettings));
      await Promise.resolve();
    });
    expect(vaultInput.value).toBe("D:\\UnsavedVault");

    fireEvent.click(screen.getByRole("button", { name: /edge tts/i }));
    const urlInput = screen.getByLabelText(/llama-server url/i) as HTMLInputElement;
    fireEvent.change(urlInput, { target: { value: "http://127.0.0.1:8088" } });

    await act(async () => {
      resolveImmediateSave({
        ...structuredClone(baseSettings),
        providers: { ...baseSettings.providers, tts_provider: "edge_tts" },
      });
      await Promise.resolve();
    });
    expect(urlInput.value).toBe("http://127.0.0.1:8088");
    expect(vaultInput.value).toBe("D:\\UnsavedVault");
  });

  it("decouples immediate toggle saves and rollbacks from unsaved text drafts", async () => {
    vi.mocked(systemApi.saveSettings)
      .mockImplementationOnce(async (payload) => structuredClone(payload))
      .mockRejectedValueOnce(new Error("Toggle rejected"));

    render(<SettingsDrawer />);
    fireEvent.click(screen.getByRole("button", { name: /^settings$/i }));

    const urlInput = (await screen.findByLabelText(/llama-server url/i)) as HTMLInputElement;
    fireEvent.change(urlInput, { target: { value: "ht" } });

    fireEvent.click(screen.getByRole("button", { name: /edge tts/i }));
    await waitFor(() => expect(systemApi.saveSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(systemApi.saveSettings).mock.calls[0][0].llama_server_url).toBe("http://127.0.0.1:8081");
    expect(vi.mocked(systemApi.saveSettings).mock.calls[0][0].providers.tts_provider).toBe("edge_tts");
    expect(urlInput.value).toBe("ht");

    const liveReasoning = screen.getByLabelText(/live reasoning/i) as HTMLSelectElement;
    fireEvent.change(liveReasoning, { target: { value: "off" } });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Toggle rejected");
    expect(liveReasoning.value).toBe("low");
    expect(urlInput.value).toBe("ht");
  });
});
