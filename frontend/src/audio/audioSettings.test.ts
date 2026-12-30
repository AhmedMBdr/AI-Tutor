import type { RealTimeVADOptions } from "@ricky0123/vad-web";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUDIO_SETTINGS_STORAGE_KEY,
  DEFAULT_AUDIO_VAD_SETTINGS,
  buildAudioConstraints,
  loadAudioSettings,
  resolveVadTuning,
  saveAudioSettings,
  subscribeAudioSettings,
  type AudioVadSettings,
} from "./audioSettings";
import {
  VadController,
  type MicVadLike,
  type VadControllerDeps,
} from "./vadController";

function createFakeStream(): MediaStream {
  const tracks = [
    { stop: vi.fn<() => void>(), readyState: "live" },
  ] as unknown as MediaStreamTrack[];
  return { getTracks: () => tracks } as unknown as MediaStream;
}

describe("audioSettings", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("test_persists_clamps_and_notifies_subscribers", () => {
    expect(loadAudioSettings()).toEqual(DEFAULT_AUDIO_VAD_SETTINGS);

    const listener = vi.fn<(settings: AudioVadSettings) => void>();
    const unsubscribe = subscribeAudioSettings(listener);

    const saved = saveAudioSettings({
      micDeviceId: "mic-usb-1",
      positiveSpeechThreshold: 0.99,
      minSpeechMs: 100,
    });

    const expected: AudioVadSettings = {
      micDeviceId: "mic-usb-1",
      positiveSpeechThreshold: 0.9,
      minSpeechMs: 250,
    };
    expect(saved).toEqual(expected);
    expect(window.localStorage.getItem(AUDIO_SETTINGS_STORAGE_KEY)).toBe(
      JSON.stringify(expected),
    );
    expect(loadAudioSettings()).toEqual(expected);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(expected);

    unsubscribe();
    const savedLow = saveAudioSettings({
      positiveSpeechThreshold: 0.1,
      minSpeechMs: 9999,
    });
    expect(savedLow).toEqual({
      micDeviceId: "mic-usb-1",
      positiveSpeechThreshold: 0.5,
      minSpeechMs: 600,
    });
    expect(listener).toHaveBeenCalledTimes(1);

    window.localStorage.setItem(AUDIO_SETTINGS_STORAGE_KEY, "{broken-json");
    expect(loadAudioSettings()).toEqual(DEFAULT_AUDIO_VAD_SETTINGS);
  });

  it("test_build_audio_constraints_and_vad_controller_apply_custom_mic_and_threshold", async () => {
    expect(buildAudioConstraints("mic-usb-1")).toEqual({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        deviceId: { ideal: "mic-usb-1" },
      },
    });
    expect(buildAudioConstraints("   ")).toEqual({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    expect(
      resolveVadTuning({ positiveSpeechThreshold: 0.85, minSpeechMs: 420 }),
    ).toEqual({
      positiveSpeechThreshold: 0.85,
      negativeSpeechThreshold: 0.7,
      minSpeechMs: 420,
    });

    const stream = createFakeStream();
    const getUserMedia = vi.fn<NonNullable<VadControllerDeps["getUserMedia"]>>(
      async () => stream,
    );
    let capturedOptions: Partial<RealTimeVADOptions> | null = null;
    const micVad: MicVadLike = {
      listening: true,
      start: vi.fn<() => Promise<void>>(async () => {}),
      pause: vi.fn<() => Promise<void>>(async () => {}),
      destroy: vi.fn<() => Promise<void>>(async () => {}),
    };
    const createMicVad = vi.fn<NonNullable<VadControllerDeps["createMicVad"]>>(
      async (options) => {
        capturedOptions = options;
        return micVad;
      },
    );

    const controller = new VadController(
      {
        onBargeInStart: vi.fn(),
        onSpeechSegment: vi.fn(),
      },
      {
        getUserMedia,
        createMicVad,
        audioSettings: {
          micDeviceId: "mic-usb-1",
          positiveSpeechThreshold: 0.85,
          minSpeechMs: 420,
        },
      },
    );

    expect(await controller.startAutoVad()).toBe(true);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        deviceId: { ideal: "mic-usb-1" },
      },
    });
    expect(createMicVad).toHaveBeenCalledTimes(1);
    expect(capturedOptions).toMatchObject({
      positiveSpeechThreshold: 0.85,
      negativeSpeechThreshold: 0.7,
      minSpeechMs: 420,
    });
    await controller.destroy();
  });
});
