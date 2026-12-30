import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "../../types/system";
import * as systemApi from "../../api/system";
import { SettingsPopover } from "./SettingsPopover";

vi.mock("../../api/system", () => ({
  fetchSettings: vi.fn(),
  saveSettings: vi.fn(),
}));

const initialSettings: AppSettings = {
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
    llm_provider: "openai_compatible",
    llm_base_url: "https://api.example.com/v1",
    llm_model: "qwen-4b",
    llm_api_key: "sk-keep-me",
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
    tts_provider: "edge_tts",
    piper_voice_en: "en_US-lessac-medium.onnx",
    piper_voice_ar: "ar_JO-kareem-medium.onnx",
    edge_voice_en: "en-US-AndrewNeural",
    edge_voice_ar: "ar-EG-ShakirNeural",
    kokoro_voice_en: "af_heart",
  },
};

describe("SettingsPopover", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(systemApi.fetchSettings).mockResolvedValue(structuredClone(initialSettings));
    vi.mocked(systemApi.saveSettings).mockImplementation(async (payload) => structuredClone(payload));
  });

  it("test_toggles_live_reasoning_mode_and_tts_provider_voice_and_saves_settings", async () => {
    render(<SettingsPopover />);

    fireEvent.click(screen.getByRole("button", { name: /settings/i }));

    const liveReasoningSelect = await screen.findByLabelText(/live reasoning/i);
    expect((liveReasoningSelect as HTMLSelectElement).value).toBe("low");

    fireEvent.change(liveReasoningSelect, { target: { value: "off" } });
    await waitFor(() => expect(systemApi.saveSettings).toHaveBeenCalledTimes(1));

    const ttsProviderSelect = screen.getByLabelText(/tts provider/i);
    fireEvent.change(ttsProviderSelect, { target: { value: "kokoro_local" } });
    await waitFor(() => expect(systemApi.saveSettings).toHaveBeenCalledTimes(2));

    const kokoroVoiceSelect = await screen.findByLabelText(/kokoro voice/i);
    fireEvent.change(kokoroVoiceSelect, { target: { value: "am_michael" } });
    await waitFor(() => expect(systemApi.saveSettings).toHaveBeenCalledTimes(3));

    const finalPayload = vi.mocked(systemApi.saveSettings).mock.calls[2][0];
    expect(finalPayload.obsidian_vault_path).toBe("D:\\Vault");
    expect(finalPayload.kokoro_models_dir).toBe("D:\\ai-cache\\kokoro");
    expect(finalPayload.providers.llm_api_key).toBe("sk-keep-me");
    expect(finalPayload.providers.llm_ctx_size).toBe(16384);
    expect(finalPayload.providers.live_reasoning_mode).toBe("off");
    expect(finalPayload.providers.tts_provider).toBe("kokoro_local");
    expect(finalPayload.providers.kokoro_voice_en).toBe("am_michael");
  });

  it("rolls back optimistic state and shows error when saveSettings rejects", async () => {
    vi.mocked(systemApi.saveSettings)
      .mockRejectedValueOnce(new Error("Invalid provider config"))
      .mockImplementationOnce(async (payload) => structuredClone(payload));

    render(<SettingsPopover />);
    fireEvent.click(screen.getByRole("button", { name: /settings/i }));

    const liveReasoningSelect = (await screen.findByLabelText(/live reasoning/i)) as HTMLSelectElement;
    expect(liveReasoningSelect.value).toBe("low");

    fireEvent.change(liveReasoningSelect, { target: { value: "off" } });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Invalid provider config");
    expect(liveReasoningSelect.value).toBe("low");

    const eqSelect = screen.getByLabelText(/equation rendering/i);
    fireEvent.change(eqSelect, { target: { value: "svg" } });
    await waitFor(() => expect(systemApi.saveSettings).toHaveBeenCalledTimes(2));

    const secondPayload = vi.mocked(systemApi.saveSettings).mock.calls[1][0];
    expect(secondPayload.equation_render_mode).toBe("svg");
    expect(secondPayload.providers.live_reasoning_mode).toBe("low");
  });

  it("does not clobber fast edits made before reopen fetchSettings resolves", async () => {
    let resolveSecondFetch!: (value: AppSettings) => void;
    vi.mocked(systemApi.fetchSettings)
      .mockResolvedValueOnce(structuredClone(initialSettings))
      .mockImplementationOnce(
        () =>
          new Promise<AppSettings>((resolve) => {
            resolveSecondFetch = resolve;
          }),
      );

    render(<SettingsPopover />);
    const trigger = screen.getByRole("button", { name: /settings/i });

    fireEvent.click(trigger);
    await screen.findByLabelText(/live reasoning/i);

    fireEvent.click(trigger);
    fireEvent.click(trigger);

    const liveReasoningSelect = screen.getByLabelText(/live reasoning/i) as HTMLSelectElement;
    fireEvent.change(liveReasoningSelect, { target: { value: "off" } });
    await waitFor(() => expect(systemApi.saveSettings).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveSecondFetch(structuredClone(initialSettings));
      await Promise.resolve();
    });
    expect(liveReasoningSelect.value).toBe("off");
  });
});
