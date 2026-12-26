import type { RealTimeVADOptions } from "@ricky0123/vad-web";
import { describe, expect, it, vi } from "vitest";
import {
  ECHO_CANCELLED_AUDIO_CONSTRAINTS,
  VadController,
  type MicVadLike,
  type PcmCaptureHandle,
  type VadControllerCallbacks,
} from "./vadController";

function createFakeStream() {
  const stopTrackA = vi.fn();
  const stopTrackB = vi.fn();
  const tracks = [
    { stop: stopTrackA, readyState: "live" },
    { stop: stopTrackB, readyState: "live" },
  ] as unknown as MediaStreamTrack[];
  const stream = {
    getTracks: () => tracks,
  } as unknown as MediaStream;
  return { stream, stopTrackA, stopTrackB };
}

function createFakeMicVadHarness() {
  let capturedOptions: Partial<RealTimeVADOptions> | null = null;
  const micVad: MicVadLike = {
    listening: true,
    start: vi.fn(async () => {
      micVad.listening = true;
    }),
    pause: vi.fn(async () => {
      micVad.listening = false;
    }),
    destroy: vi.fn(async () => {
      micVad.listening = false;
    }),
  };

  const createMicVad = vi.fn(async (options: Partial<RealTimeVADOptions>) => {
    capturedOptions = options;
    return micVad;
  });

  return {
    micVad,
    createMicVad,
    getOptions: () => {
      if (!capturedOptions) {
        throw new Error("MicVAD options were not captured");
      }
      return capturedOptions;
    },
  };
}

function createFakePcmCaptureHarness(sampleRate = 48000) {
  let chunks: Float32Array[] = [];
  let active = false;

  const startMock = vi.fn(async () => {
    chunks = [];
    active = true;
  });
  const stopMock = vi.fn(async () => {
    active = false;
    const total = chunks.reduce((acc, c) => acc + c.length, 0);
    const samples = new Float32Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    chunks = [];
    return { samples, sampleRate };
  });
  const abortMock = vi.fn(async () => {
    active = false;
    chunks = [];
  });
  const destroyMock = vi.fn(async () => {
    active = false;
    chunks = [];
  });

  let getStreamFn: (() => Promise<MediaStream>) | null = null;
  const handle: PcmCaptureHandle = {
    start: async () => {
      if (getStreamFn) {
        await getStreamFn();
      }
      await startMock();
    },
    stop: stopMock,
    abort: abortMock,
    destroy: destroyMock,
  };

  const createPcmCapture = vi.fn((getStream: () => Promise<MediaStream>) => {
    getStreamFn = getStream;
    return handle;
  });

  return {
    createPcmCapture,
    startMock,
    stopMock,
    abortMock,
    destroyMock,
    pushPcmMs: (durationMs: number, fillValue = 0.3) => {
      if (!active) {
        throw new Error("Cannot push PCM while PcmCapture is inactive");
      }
      const frameCount = Math.round((sampleRate * durationMs) / 1000);
      chunks.push(new Float32Array(frameCount).fill(fillValue));
    },
  };
}

function createCallbacks() {
  const onBargeInStart = vi.fn<VadControllerCallbacks["onBargeInStart"]>();
  const onSpeechSegment = vi.fn<VadControllerCallbacks["onSpeechSegment"]>();
  const onCaptureCancelled = vi.fn<NonNullable<VadControllerCallbacks["onCaptureCancelled"]>>();
  const onVadMisfire = vi.fn<NonNullable<VadControllerCallbacks["onVadMisfire"]>>();
  const onError = vi.fn<NonNullable<VadControllerCallbacks["onError"]>>();

  const callbacks: VadControllerCallbacks = {
    onBargeInStart,
    onSpeechSegment,
    onCaptureCancelled,
    onVadMisfire,
    onError,
  };

  return {
    callbacks,
    onBargeInStart,
    onSpeechSegment,
    onCaptureCancelled,
    onVadMisfire,
    onError,
  };
}

describe("VadController", () => {
  it("cough_or_clap_firing_onSpeechStart_then_onVADMisfire_never_triggers_barge_in", async () => {
    const { stream } = createFakeStream();
    const getUserMedia = vi.fn(async () => stream);
    const vadHarness = createFakeMicVadHarness();
    const cb = createCallbacks();

    const controller = new VadController(cb.callbacks, {
      getUserMedia,
      createMicVad: vadHarness.createMicVad,
    });

    const started = await controller.startAutoVad();
    expect(started).toBe(true);
    expect(controller.isAutoVadActive()).toBe(true);
    expect(getUserMedia).toHaveBeenCalledWith(ECHO_CANCELLED_AUDIO_CONSTRAINTS);

    const options = vadHarness.getOptions();
    expect(options.model).toBe("v5");
    expect(options.positiveSpeechThreshold).toBe(0.75);
    expect(options.negativeSpeechThreshold).toBe(0.6);
    expect(options.minSpeechMs).toBe(360);
    expect(options.preSpeechPadMs).toBe(320);
    expect(options.redemptionMs).toBe(900);
    expect(options.baseAssetPath).toBe("/vad/");
    expect(options.onnxWASMBasePath).toBe("/vad/");
    expect(options.submitUserSpeechOnPause).toBe(false);

    const fakeOrt = { env: { wasm: { numThreads: 4 }, logLevel: "warning" } };
    options.ortConfig?.(fakeOrt as never);
    expect(fakeOrt.env.wasm.numThreads).toBe(1);
    expect(fakeOrt.env.logLevel).toBe("error");

    await options.onSpeechStart?.();
    await options.onVADMisfire?.();

    expect(cb.onBargeInStart).toHaveBeenCalledTimes(0);
    expect(cb.onSpeechSegment).toHaveBeenCalledTimes(0);
    expect(cb.onVadMisfire).toHaveBeenCalledTimes(1);
  });

  it("confirmed_speech_onSpeechRealStart_fires_barge_in_and_onSpeechEnd_emits_pcm16_wav", async () => {
    const { stream } = createFakeStream();
    const vadHarness = createFakeMicVadHarness();
    const cb = createCallbacks();

    const controller = new VadController(cb.callbacks, {
      getUserMedia: vi.fn(async () => stream),
      createMicVad: vadHarness.createMicVad,
    });

    await controller.startAutoVad();
    const options = vadHarness.getOptions();

    await options.onSpeechStart?.();
    expect(cb.onBargeInStart).toHaveBeenCalledTimes(0);

    await options.onSpeechRealStart?.();
    expect(cb.onBargeInStart).toHaveBeenCalledTimes(1);
    expect(cb.onBargeInStart).toHaveBeenCalledWith("vad");

    await options.onSpeechEnd?.(new Float32Array(8000).fill(0.25));
    expect(cb.onSpeechSegment).toHaveBeenCalledTimes(1);

    const payload = cb.onSpeechSegment.mock.calls[0]![0];
    expect(payload.source).toBe("vad");
    expect(payload.durationMs).toBe(500);

    const wavBinary = atob(payload.audioB64);
    expect(wavBinary.slice(0, 4)).toBe("RIFF");
    expect(wavBinary.length).toBe(44 + 8000 * 2);

    const bytes = new Uint8Array(wavBinary.length);
    for (let i = 0; i < wavBinary.length; i += 1) {
      bytes[i] = wavBinary.charCodeAt(i);
    }
    const view = new DataView(bytes.buffer);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16);
  });

  it("push_to_talk_pauses_auto_vad_without_double_submit_records_raw_pcm_and_resumes_auto_vad", async () => {
    const { stream } = createFakeStream();
    const vadHarness = createFakeMicVadHarness();
    const pttHarness = createFakePcmCaptureHarness(48000);
    const cb = createCallbacks();

    const controller = new VadController(cb.callbacks, {
      getUserMedia: vi.fn(async () => stream),
      createMicVad: vadHarness.createMicVad,
      createPcmCapture: pttHarness.createPcmCapture,
    });

    await controller.startAutoVad();
    const options = vadHarness.getOptions();

    const pttStarted = await controller.startPushToTalk();
    expect(pttStarted).toBe(true);
    expect(controller.isPttActive()).toBe(true);
    expect(vadHarness.micVad.pause).toHaveBeenCalledTimes(1);
    expect(cb.onBargeInStart).toHaveBeenCalledTimes(1);
    expect(cb.onBargeInStart).toHaveBeenCalledWith("ptt");

    // Any stray VAD speech-end while PTT is active must be ignored (no double submit).
    await options.onSpeechEnd?.(new Float32Array(8000).fill(0.2));
    expect(cb.onSpeechSegment).toHaveBeenCalledTimes(0);

    pttHarness.pushPcmMs(400, 0.35);
    await controller.stopPushToTalk();

    expect(controller.isPttActive()).toBe(false);
    expect(cb.onSpeechSegment).toHaveBeenCalledTimes(1);
    const payload = cb.onSpeechSegment.mock.calls[0]![0];
    expect(payload.source).toBe("ptt");
    expect(Math.round(payload.durationMs)).toBe(400);

    const wavBinary = atob(payload.audioB64);
    expect(wavBinary.slice(0, 4)).toBe("RIFF");
    expect(wavBinary.length).toBe(44 + 6400 * 2);

    expect(vadHarness.micVad.start).toHaveBeenCalledTimes(1);
    expect(controller.isAutoVadActive()).toBe(true);
  });

  it("short_accidental_ptt_tap_under_180ms_discards_clip_and_notifies_cancelled", async () => {
    const { stream } = createFakeStream();
    const pttHarness = createFakePcmCaptureHarness(48000);
    const cb = createCallbacks();

    const controller = new VadController(cb.callbacks, {
      getUserMedia: vi.fn(async () => stream),
      createPcmCapture: pttHarness.createPcmCapture,
    });

    await controller.startPushToTalk();
    pttHarness.pushPcmMs(80, 0.4);
    await controller.stopPushToTalk();

    expect(cb.onSpeechSegment).not.toHaveBeenCalled();
    expect(cb.onCaptureCancelled).toHaveBeenCalledTimes(1);
    expect(cb.onCaptureCancelled).toHaveBeenCalledWith("too_short");

    await controller.startPushToTalk();
    pttHarness.pushPcmMs(300, 0.4);
    await controller.abortPushToTalk();

    expect(cb.onSpeechSegment).not.toHaveBeenCalled();
    expect(cb.onCaptureCancelled).toHaveBeenCalledTimes(2);
    expect(cb.onCaptureCancelled).toHaveBeenLastCalledWith("aborted");
  });

  it("mic_permission_denied_surfaces_clean_error_and_destroy_stops_all_media_tracks", async () => {
    const deniedCb = createCallbacks();
    const deniedGetUserMedia = vi.fn(async () => {
      throw new DOMException("Permission denied", "NotAllowedError");
    });

    const deniedController = new VadController(deniedCb.callbacks, {
      getUserMedia: deniedGetUserMedia,
      createMicVad: createFakeMicVadHarness().createMicVad,
    });

    const started = await deniedController.startAutoVad();
    expect(started).toBe(false);
    expect(deniedController.isAutoVadActive()).toBe(false);
    expect(deniedCb.onError).toHaveBeenCalledTimes(1);
    expect(deniedCb.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "mic_permission_denied",
      }),
    );

    const { stream, stopTrackA, stopTrackB } = createFakeStream();
    const vadHarness = createFakeMicVadHarness();
    const pttHarness = createFakePcmCaptureHarness(48000);
    const activeCb = createCallbacks();

    const activeController = new VadController(activeCb.callbacks, {
      getUserMedia: vi.fn(async () => stream),
      createMicVad: vadHarness.createMicVad,
      createPcmCapture: pttHarness.createPcmCapture,
    });

    await activeController.startAutoVad();
    await activeController.startPushToTalk();
    await activeController.destroy();

    expect(stopTrackA).toHaveBeenCalledTimes(1);
    expect(stopTrackB).toHaveBeenCalledTimes(1);
    expect(vadHarness.micVad.destroy).toHaveBeenCalledTimes(1);
    expect(pttHarness.destroyMock).toHaveBeenCalledTimes(1);
    expect(activeController.isAutoVadActive()).toBe(false);
    expect(activeController.isPttActive()).toBe(false);
  });

  it("handles_stopAutoVad_mid_init_and_ptt_release_before_permission_resolves", async () => {
    const { stream } = createFakeStream();
    let resolveMicVad!: (vad: MicVadLike) => void;
    const vadHarness = createFakeMicVadHarness();
    const slowCreateMicVad = vi.fn(
      (options: Partial<RealTimeVADOptions>) =>
        new Promise<MicVadLike>((resolve) => {
          void vadHarness.createMicVad(options);
          resolveMicVad = resolve;
        }),
    );
    const cb = createCallbacks();

    const controller = new VadController(cb.callbacks, {
      getUserMedia: vi.fn(async () => stream),
      createMicVad: slowCreateMicVad,
    });

    const startPromise = controller.startAutoVad();
    await vi.waitFor(() => {
      expect(slowCreateMicVad).toHaveBeenCalledTimes(1);
    });
    const stopPromise = controller.stopAutoVad();
    resolveMicVad(vadHarness.micVad);

    const started = await startPromise;
    await stopPromise;
    expect(started).toBe(false);
    expect(controller.isAutoVadActive()).toBe(false);
    expect(vadHarness.micVad.pause).toHaveBeenCalled();

    // PTT released while getUserMedia prompt is still pending must not fire late barge-in.
    let resolveStream!: (s: MediaStream) => void;
    const pttCb = createCallbacks();
    const pttHarness = createFakePcmCaptureHarness(48000);
    const pttController = new VadController(pttCb.callbacks, {
      getUserMedia: vi.fn(
        () =>
          new Promise<MediaStream>((resolve) => {
            resolveStream = resolve;
          }),
      ),
      createPcmCapture: pttHarness.createPcmCapture,
    });

    const pttStart = pttController.startPushToTalk();
    const pttStop = pttController.stopPushToTalk();
    resolveStream(stream);

    expect(await pttStart).toBe(false);
    await pttStop;
    expect(pttCb.onBargeInStart).not.toHaveBeenCalled();
    expect(pttCb.onCaptureCancelled).toHaveBeenCalledWith("too_short");
  });

  it("destroy_during_pending_createMicVad_does_not_reacquire_mic_or_emit_post_destroy_error", async () => {
    // Sub-case A: pending createMicVad invokes options.getStream() after destroy() begins.
    const { stream: streamA, stopTrackA, stopTrackB } = createFakeStream();
    const getUserMediaA = vi.fn(async () => streamA);
    const cbA = createCallbacks();

    let capturedOptionsA: Partial<RealTimeVADOptions> | null = null;
    let triggerLateGetStream!: () => void;
    const createMicVadA = vi.fn(
      (options: Partial<RealTimeVADOptions>) =>
        new Promise<MicVadLike>((resolve, reject) => {
          capturedOptionsA = options;
          triggerLateGetStream = () => {
            options
              .getStream!()
              .then(() => {
                resolve(createFakeMicVadHarness().micVad);
              })
              .catch(reject);
          };
        }),
    );

    const controllerA = new VadController(cbA.callbacks, {
      getUserMedia: getUserMediaA,
      createMicVad: createMicVadA,
    });

    const startPromiseA = controllerA.startAutoVad();
    await vi.waitFor(() => {
      expect(capturedOptionsA).not.toBeNull();
    });
    expect(getUserMediaA).toHaveBeenCalledTimes(1);

    let destroySettledA = false;
    const destroyPromiseA = controllerA.destroy().then(() => {
      destroySettledA = true;
    });

    // destroy() must wait for in-flight startAutoVad() to settle.
    await Promise.resolve();
    expect(destroySettledA).toBe(false);

    triggerLateGetStream();
    expect(await startPromiseA).toBe(false);
    await destroyPromiseA;

    expect(destroySettledA).toBe(true);
    expect(getUserMediaA).toHaveBeenCalledTimes(1);
    expect(cbA.onError).not.toHaveBeenCalled();
    expect(stopTrackA).toHaveBeenCalledTimes(1);
    expect(stopTrackB).toHaveBeenCalledTimes(1);

    // Sub-case B: pending createMicVad resolves with a MicVAD instance during destroy().
    const { stream: streamB, stopTrackA: stopB1 } = createFakeStream();
    const vadHarnessB = createFakeMicVadHarness();
    const cbB = createCallbacks();
    let resolveVadB!: (vad: MicVadLike) => void;

    const controllerB = new VadController(cbB.callbacks, {
      getUserMedia: vi.fn(async () => streamB),
      createMicVad: vi.fn(
        () =>
          new Promise<MicVadLike>((resolve) => {
            resolveVadB = resolve;
          }),
      ),
    });

    const startPromiseB = controllerB.startAutoVad();
    await vi.waitFor(() => {
      expect(resolveVadB).toBeTypeOf("function");
    });

    const destroyPromiseB = controllerB.destroy();
    resolveVadB(vadHarnessB.micVad);

    expect(await startPromiseB).toBe(false);
    await destroyPromiseB;
    expect(vadHarnessB.micVad.destroy).toHaveBeenCalled();
    expect(stopB1).toHaveBeenCalledTimes(1);
    expect(cbB.onError).not.toHaveBeenCalled();
  });

  it("ptt_release_or_abort_during_pcmCapture_start_cancels_without_barge_in_and_catches_vad_resume_error", async () => {
    const { stream } = createFakeStream();
    const vadHarness = createFakeMicVadHarness();
    const cb = createCallbacks();

    let resolvePcmStart!: () => void;
    const abortMock = vi.fn(async () => {});
    const stopMock = vi.fn(async () => ({
      samples: new Float32Array(48000),
      sampleRate: 48000,
    }));
    const startMock = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvePcmStart = resolve;
        }),
    );

    const controller = new VadController(cb.callbacks, {
      getUserMedia: vi.fn(async () => stream),
      createMicVad: vadHarness.createMicVad,
      createPcmCapture: () => ({
        start: startMock,
        stop: stopMock,
        abort: abortMock,
        destroy: vi.fn(),
      }),
    });

    await controller.startAutoVad();

    // 1. Release (stopPushToTalk) while pcmCapture.start() is still pending.
    const pttStart1 = controller.startPushToTalk();
    await vi.waitFor(() => {
      expect(startMock).toHaveBeenCalledTimes(1);
    });
    const pttStop1 = controller.stopPushToTalk();
    resolvePcmStart();

    expect(await pttStart1).toBe(false);
    await pttStop1;
    expect(cb.onBargeInStart).not.toHaveBeenCalled();
    expect(abortMock).toHaveBeenCalledTimes(1);
    expect(stopMock).not.toHaveBeenCalled();
    expect(cb.onCaptureCancelled).toHaveBeenCalledTimes(1);
    expect(cb.onCaptureCancelled).toHaveBeenLastCalledWith("too_short");
    expect(vadHarness.micVad.start).toHaveBeenCalledTimes(1);

    // 2. Abort (abortPushToTalk) while pcmCapture.start() is still pending.
    const pttStart2 = controller.startPushToTalk();
    await vi.waitFor(() => {
      expect(startMock).toHaveBeenCalledTimes(2);
    });
    const pttAbort2 = controller.abortPushToTalk();
    resolvePcmStart();

    expect(await pttStart2).toBe(false);
    await pttAbort2;
    expect(cb.onBargeInStart).not.toHaveBeenCalled();
    expect(abortMock).toHaveBeenCalledTimes(2);
    expect(cb.onCaptureCancelled).toHaveBeenCalledTimes(2);
    expect(cb.onCaptureCancelled).toHaveBeenLastCalledWith("aborted");
    expect(vadHarness.micVad.start).toHaveBeenCalledTimes(2);

    // 3. Failing micVad.start() on PTT release is caught, disables Auto-VAD, and emits onError.
    vi.mocked(vadHarness.micVad.start).mockRejectedValueOnce(
      new Error("AudioContext resume failed"),
    );
    startMock.mockImplementationOnce(async () => {});

    expect(await controller.startPushToTalk()).toBe(true);
    await expect(controller.stopPushToTalk()).resolves.toBeUndefined();

    expect(controller.isAutoVadActive()).toBe(false);
    expect(cb.onError).toHaveBeenCalledTimes(1);
    expect(cb.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "vad_init_failed",
        message: expect.stringContaining("AudioContext resume failed"),
      }),
    );
  });
});
