import type { RealTimeVADOptions } from "@ricky0123/vad-web";
import { buildAudioConstraints, loadAudioSettings, resolveVadTuning, type AudioVadSettings } from "./audioSettings";
import { TARGET_SAMPLE_RATE, encodePcmToWavBase64 } from "./wavEncoder";

export const ECHO_CANCELLED_AUDIO_CONSTRAINTS: MediaStreamConstraints = buildAudioConstraints();

export const DEFAULT_VAD_TUNING = {
  model: "v5" as const,
  baseAssetPath: "/vad/",
  onnxWASMBasePath: "/vad/",
  positiveSpeechThreshold: 0.75,
  negativeSpeechThreshold: 0.6,
  minSpeechMs: 360,
  preSpeechPadMs: 320,
  redemptionMs: 900,
  MIN_PTT_DURATION_MS: 180,
} as const;

export type VadBargeInSource = "vad" | "ptt";

export type VadControllerErrorCode =
  | "mic_permission_denied"
  | "mic_unavailable"
  | "vad_init_failed";

export interface VadControllerError {
  code: VadControllerErrorCode;
  message: string;
}

export interface SpeechSegmentPayload {
  audioB64: string;
  durationMs: number;
  source: VadBargeInSource;
}

export interface VadControllerCallbacks {
  onBargeInStart: (source: VadBargeInSource) => void;
  onSpeechSegment: (payload: SpeechSegmentPayload) => void;
  onCaptureCancelled?: (reason: "too_short" | "aborted" | "error") => void;
  onVadMisfire?: () => void;
  onError?: (err: VadControllerError) => void;
}

export interface VadControllerLike {
  startAutoVad(): Promise<boolean>;
  stopAutoVad(): Promise<void>;
  startPushToTalk(): Promise<boolean>;
  stopPushToTalk(): Promise<void>;
  abortPushToTalk(): Promise<void>;
  isAutoVadActive(): boolean;
  isPttActive(): boolean;
  destroy(): Promise<void>;
}

export interface MicVadLike {
  listening?: boolean;
  start(): Promise<void>;
  pause(): Promise<void>;
  destroy(): Promise<void>;
}

export interface PcmCaptureResult {
  samples: Float32Array;
  sampleRate: number;
}

export interface PcmCaptureHandle {
  start(): Promise<void> | void;
  stop(): Promise<PcmCaptureResult> | PcmCaptureResult;
  abort(): Promise<void> | void;
  destroy(): Promise<void> | void;
}

export interface VadControllerDeps {
  createMicVad?: (options: Partial<RealTimeVADOptions>) => Promise<MicVadLike>;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createPcmCapture?: (getStream: () => Promise<MediaStream>) => PcmCaptureHandle;
  audioSettings?: AudioVadSettings;
}

function defaultGetUserMedia(
  constraints: MediaStreamConstraints,
): Promise<MediaStream> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return Promise.reject(
      new DOMException("Microphone API unavailable", "NotFoundError"),
    );
  }
  return navigator.mediaDevices.getUserMedia(constraints);
}

async function defaultCreateMicVad(
  options: Partial<RealTimeVADOptions>,
): Promise<MicVadLike> {
  const { MicVAD } = await import("@ricky0123/vad-web");
  return MicVAD.new(options);
}

function defaultCreatePcmCapture(
  getStream: () => Promise<MediaStream>,
): PcmCaptureHandle {
  let audioContext: AudioContext | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let processorNode: ScriptProcessorNode | null = null;
  let muteGainNode: GainNode | null = null;
  let currentStream: MediaStream | null = null;
  let recording = false;
  let chunks: Float32Array[] = [];
  let totalSamples = 0;

  const disconnectGraph = () => {
    if (processorNode) {
      processorNode.onaudioprocess = null;
      processorNode.disconnect();
      processorNode = null;
    }
    if (sourceNode) {
      sourceNode.disconnect();
      sourceNode = null;
    }
    if (muteGainNode) {
      muteGainNode.disconnect();
      muteGainNode = null;
    }
    currentStream = null;
  };

  return {
    async start() {
      const stream = await getStream();
      if (!audioContext || audioContext.state === "closed") {
        const AudioCtx =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtx) {
          throw new Error("Web Audio API AudioContext is unavailable.");
        }
        audioContext = new AudioCtx();
      }
      if (audioContext.state === "suspended") {
        await audioContext.resume();
      }
      if (!processorNode || currentStream !== stream) {
        disconnectGraph();
        currentStream = stream;
        sourceNode = audioContext.createMediaStreamSource(stream);
        processorNode = audioContext.createScriptProcessor(2048, 1, 1);
        muteGainNode = audioContext.createGain();
        muteGainNode.gain.value = 0;

        processorNode.onaudioprocess = (event: AudioProcessingEvent) => {
          if (!recording) {
            return;
          }
          const input = event.inputBuffer.getChannelData(0);
          const copy = new Float32Array(input.length);
          copy.set(input);
          chunks.push(copy);
          totalSamples += copy.length;
        };

        sourceNode.connect(processorNode);
        processorNode.connect(muteGainNode);
        muteGainNode.connect(audioContext.destination);
      }

      chunks = [];
      totalSamples = 0;
      recording = true;
    },

    stop() {
      recording = false;
      const merged = new Float32Array(totalSamples);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      chunks = [];
      totalSamples = 0;
      return {
        samples: merged,
        sampleRate: audioContext?.sampleRate ?? TARGET_SAMPLE_RATE,
      };
    },

    abort() {
      recording = false;
      chunks = [];
      totalSamples = 0;
    },

    async destroy() {
      recording = false;
      chunks = [];
      totalSamples = 0;
      disconnectGraph();
      if (audioContext && audioContext.state !== "closed") {
        await audioContext.close();
      }
      audioContext = null;
    },
  };
}

function classifyError(err: unknown, phase: "mic" | "vad"): VadControllerError {
  const errName =
    err instanceof Error
      ? err.name
      : typeof err === "object" && err !== null && "name" in err
        ? String((err as { name?: unknown }).name)
        : "";
  const errMessage =
    err instanceof Error && err.message ? err.message : String(err ?? "");

  if (
    errName === "NotAllowedError" ||
    errName === "PermissionDeniedError" ||
    errName === "SecurityError"
  ) {
    return {
      code: "mic_permission_denied",
      message: errMessage || "Microphone permission denied.",
    };
  }

  if (
    errName === "NotFoundError" ||
    errName === "DevicesNotFoundError" ||
    errName === "NotReadableError" ||
    errName === "TrackStartError" ||
    errName === "OverconstrainedError"
  ) {
    return {
      code: "mic_unavailable",
      message: errMessage || "Microphone unavailable.",
    };
  }

  if (phase === "mic") {
    return {
      code: "mic_unavailable",
      message: errMessage || "Microphone unavailable.",
    };
  }

  return {
    code: "vad_init_failed",
    message: errMessage || "Failed to initialize voice activity detection.",
  };
}

function isStreamLive(stream: MediaStream | null): stream is MediaStream {
  if (!stream) {
    return false;
  }
  const tracks = stream.getTracks();
  return tracks.length === 0 || tracks.some((t) => t.readyState !== "ended");
}

export class VadController implements VadControllerLike {
  private readonly callbacks: VadControllerCallbacks;
  private readonly createMicVad: (
    options: Partial<RealTimeVADOptions>,
  ) => Promise<MicVadLike>;
  private readonly getUserMedia: (
    constraints: MediaStreamConstraints,
  ) => Promise<MediaStream>;
  private readonly createPcmCapture: (
    getStream: () => Promise<MediaStream>,
  ) => PcmCaptureHandle;
  private readonly audioSettings: AudioVadSettings;

  private activeStream: MediaStream | null = null;
  private pendingStreamPromise: Promise<MediaStream> | null = null;
  private trackedStreams = new Set<MediaStream>();

  private micVad: MicVadLike | null = null;
  private pcmCapture: PcmCaptureHandle | null = null;

  private autoVadDesired = false;
  private autoVadEnabled = false;
  private autoVadStartPromise: Promise<boolean> | null = null;
  private pttActive = false;
  private pttReleasePending: "stop" | "abort" | null = null;
  private pttStartPromise: Promise<boolean> | null = null;
  private destroyed = false;
  private destroyPromise: Promise<void> | null = null;

  constructor(callbacks: VadControllerCallbacks, deps: VadControllerDeps = {}) {
    this.callbacks = callbacks;
    this.createMicVad = deps.createMicVad ?? defaultCreateMicVad;
    this.getUserMedia = deps.getUserMedia ?? defaultGetUserMedia;
    this.createPcmCapture = deps.createPcmCapture ?? defaultCreatePcmCapture;
    this.audioSettings = deps.audioSettings ?? loadAudioSettings();
  }

  private async ensureStream(): Promise<MediaStream> {
    if (this.destroyed) {
      throw new Error("VadController is destroyed.");
    }
    if (isStreamLive(this.activeStream)) {
      return this.activeStream;
    }
    if (this.pendingStreamPromise) {
      return this.pendingStreamPromise;
    }

    const req = this.getUserMedia(buildAudioConstraints(this.audioSettings.micDeviceId))
      .then((stream) => {
        if (this.destroyed) {
          for (const track of stream.getTracks()) {
            try {
              track.stop();
            } catch {
              // Ignore teardown errors.
            }
          }
          throw new Error("VadController was destroyed during mic acquisition.");
        }
        this.activeStream = stream;
        this.trackedStreams.add(stream);
        return stream;
      })
      .finally(() => {
        this.pendingStreamPromise = null;
      });

    this.pendingStreamPromise = req;
    return req;
  }

  private async resumeAutoVadIfNeeded(): Promise<void> {
    if (this.destroyed || !this.autoVadEnabled || !this.micVad || this.pttActive) {
      return;
    }
    try {
      await this.micVad.start();
    } catch (err) {
      this.autoVadDesired = false;
      this.autoVadEnabled = false;
      if (!this.destroyed) {
        this.callbacks.onError?.(classifyError(err, "vad"));
      }
    }
  }

  private buildVadOptions(): Partial<RealTimeVADOptions> {
    const tuning = resolveVadTuning(this.audioSettings);
    return {
      model: DEFAULT_VAD_TUNING.model,
      baseAssetPath: DEFAULT_VAD_TUNING.baseAssetPath,
      onnxWASMBasePath: DEFAULT_VAD_TUNING.onnxWASMBasePath,
      positiveSpeechThreshold: tuning.positiveSpeechThreshold,
      negativeSpeechThreshold: tuning.negativeSpeechThreshold,
      minSpeechMs: tuning.minSpeechMs,
      preSpeechPadMs: DEFAULT_VAD_TUNING.preSpeechPadMs,
      redemptionMs: DEFAULT_VAD_TUNING.redemptionMs,
      submitUserSpeechOnPause: false,
      startOnLoad: true,
      getStream: () => this.ensureStream(),
      pauseStream: async () => {
        // Keep stream warm across PTT pauses; tracks are stopped on destroy().
      },
      resumeStream: () => this.ensureStream(),
      ortConfig: (ort) => {
        ort.env.wasm.numThreads = 1;
        ort.env.logLevel = "error";
      },
      onSpeechStart: () => {
        // Ignore frame-1 speech start for <360ms cough/clap immunity.
      },
      onSpeechRealStart: () => {
        if (!this.autoVadEnabled || this.pttActive || this.destroyed) {
          return;
        }
        this.callbacks.onBargeInStart("vad");
      },
      onVADMisfire: () => {
        if (!this.autoVadEnabled || this.pttActive || this.destroyed) {
          return;
        }
        this.callbacks.onVadMisfire?.();
      },
      onSpeechEnd: (audio: Float32Array) => {
        if (!this.autoVadEnabled || this.pttActive || this.destroyed) {
          return;
        }
        if (!audio || audio.length === 0) {
          return;
        }
        const { audioB64, durationMs } = encodePcmToWavBase64(
          audio,
          TARGET_SAMPLE_RATE,
        );
        this.callbacks.onSpeechSegment({
          audioB64,
          durationMs,
          source: "vad",
        });
      },
    };
  }

  async startAutoVad(): Promise<boolean> {
    if (this.destroyed) {
      return false;
    }
    this.autoVadDesired = true;
    if (this.autoVadEnabled && this.micVad) {
      return true;
    }
    if (this.autoVadStartPromise) {
      return this.autoVadStartPromise;
    }

    const run = async (): Promise<boolean> => {
      try {
        await this.ensureStream();
      } catch (err) {
        this.autoVadDesired = false;
        if (!this.destroyed) {
          this.callbacks.onError?.(classifyError(err, "mic"));
        }
        return false;
      }

      if (this.destroyed || !this.autoVadDesired) {
        return false;
      }

      this.autoVadEnabled = true;
      try {
        if (!this.micVad) {
          const createdVad = await this.createMicVad(this.buildVadOptions());
          if (this.destroyed) {
            this.autoVadDesired = false;
            this.autoVadEnabled = false;
            try {
              await createdVad.destroy();
            } catch {
              // Ignore teardown errors.
            }
            return false;
          }
          this.micVad = createdVad;
          if (this.pttActive || !this.autoVadDesired) {
            await this.micVad.pause();
          }
        } else if (!this.pttActive && this.autoVadDesired) {
          await this.micVad.start();
        }

        if (this.destroyed) {
          this.autoVadDesired = false;
          this.autoVadEnabled = false;
          const vad = this.micVad;
          this.micVad = null;
          try {
            await vad?.destroy();
          } catch {
            // Ignore teardown errors.
          }
          return false;
        }
        if (!this.autoVadDesired) {
          this.autoVadEnabled = false;
          return false;
        }
        return true;
      } catch (err) {
        this.autoVadDesired = false;
        this.autoVadEnabled = false;
        if (!this.destroyed) {
          this.callbacks.onError?.(classifyError(err, "vad"));
        }
        return false;
      }
    };

    this.autoVadStartPromise = run().finally(() => {
      this.autoVadStartPromise = null;
    });
    return this.autoVadStartPromise;
  }

  async stopAutoVad(): Promise<void> {
    this.autoVadDesired = false;
    this.autoVadEnabled = false;
    if (this.autoVadStartPromise) {
      await this.autoVadStartPromise;
    }
    if (this.micVad && !this.pttActive) {
      await this.micVad.pause();
    }
  }

  async startPushToTalk(): Promise<boolean> {
    if (this.destroyed) {
      return false;
    }
    if (this.pttActive) {
      return true;
    }
    if (this.pttStartPromise) {
      return this.pttStartPromise;
    }

    this.pttReleasePending = null;
    const run = async (): Promise<boolean> => {
      try {
        await this.ensureStream();
      } catch (err) {
        this.pttReleasePending = null;
        if (!this.destroyed) {
          this.callbacks.onError?.(classifyError(err, "mic"));
        }
        return false;
      }

      if (this.destroyed || this.pttReleasePending !== null) {
        const reason =
          this.pttReleasePending === "abort" ? "aborted" : "too_short";
        const wasReleased = this.pttReleasePending !== null;
        this.pttReleasePending = null;
        if (!this.destroyed && wasReleased) {
          this.callbacks.onCaptureCancelled?.(reason);
        }
        return false;
      }

      this.pttActive = true;
      try {
        if (this.autoVadEnabled && this.micVad) {
          await this.micVad.pause();
        }
        if (!this.pcmCapture) {
          this.pcmCapture = this.createPcmCapture(() => this.ensureStream());
        }
        await this.pcmCapture.start();
      } catch (err) {
        this.pttActive = false;
        this.pttReleasePending = null;
        if (!this.destroyed) {
          this.callbacks.onCaptureCancelled?.("error");
          this.callbacks.onError?.(classifyError(err, "mic"));
          await this.resumeAutoVadIfNeeded();
        }
        return false;
      }

      if (this.destroyed || this.pttReleasePending !== null) {
        const releaseKind = this.pttReleasePending;
        this.pttActive = false;
        this.pttReleasePending = null;
        try {
          await this.pcmCapture?.abort();
        } catch {
          // Ignore teardown errors.
        }
        if (!this.destroyed) {
          if (releaseKind !== null) {
            this.callbacks.onCaptureCancelled?.(
              releaseKind === "abort" ? "aborted" : "too_short",
            );
          }
          await this.resumeAutoVadIfNeeded();
        }
        return false;
      }

      this.callbacks.onBargeInStart("ptt");
      return true;
    };

    this.pttStartPromise = run().finally(() => {
      this.pttStartPromise = null;
    });
    return this.pttStartPromise;
  }

  async stopPushToTalk(): Promise<void> {
    if (this.pttStartPromise) {
      this.pttReleasePending ??= "stop";
      await this.pttStartPromise;
    }
    if (!this.pttActive || !this.pcmCapture) {
      return;
    }

    this.pttActive = false;
    this.pttReleasePending = null;
    try {
      const { samples, sampleRate } = await this.pcmCapture.stop();
      const rawDurationMs =
        sampleRate > 0 ? (samples.length / sampleRate) * 1000 : 0;
      if (
        samples.length === 0 ||
        rawDurationMs < DEFAULT_VAD_TUNING.MIN_PTT_DURATION_MS
      ) {
        if (!this.destroyed) {
          this.callbacks.onCaptureCancelled?.("too_short");
        }
        return;
      }

      const { audioB64, durationMs } = encodePcmToWavBase64(samples, sampleRate);
      if (!this.destroyed) {
        this.callbacks.onSpeechSegment({
          audioB64,
          durationMs,
          source: "ptt",
        });
      }
    } catch (err) {
      if (!this.destroyed) {
        this.callbacks.onCaptureCancelled?.("error");
        this.callbacks.onError?.(classifyError(err, "mic"));
      }
    } finally {
      await this.resumeAutoVadIfNeeded();
    }
  }

  async abortPushToTalk(): Promise<void> {
    if (this.pttStartPromise) {
      this.pttReleasePending = "abort";
      await this.pttStartPromise;
    }
    if (!this.pttActive) {
      return;
    }

    this.pttActive = false;
    this.pttReleasePending = null;
    try {
      await this.pcmCapture?.abort();
    } finally {
      if (!this.destroyed) {
        this.callbacks.onCaptureCancelled?.("aborted");
      }
      await this.resumeAutoVadIfNeeded();
    }
  }

  isAutoVadActive(): boolean {
    return this.autoVadEnabled && !this.destroyed;
  }

  isPttActive(): boolean {
    return this.pttActive && !this.destroyed;
  }

  async destroy(): Promise<void> {
    if (this.destroyPromise) {
      return this.destroyPromise;
    }
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.autoVadDesired = false;
    this.autoVadEnabled = false;
    this.pttReleasePending = null;

    const runTeardown = async (): Promise<void> => {
      const pendingInits: Array<Promise<unknown>> = [];
      if (this.autoVadStartPromise) {
        pendingInits.push(this.autoVadStartPromise);
      }
      if (this.pttStartPromise) {
        pendingInits.push(this.pttStartPromise);
      }
      if (pendingInits.length > 0) {
        await Promise.allSettled(pendingInits);
      }

      if (this.pttActive) {
        this.pttActive = false;
        try {
          await this.pcmCapture?.abort();
        } catch {
          // Ignore teardown errors.
        }
      }

      if (this.pcmCapture) {
        const cap = this.pcmCapture;
        this.pcmCapture = null;
        try {
          await cap.destroy();
        } catch {
          // Ignore teardown errors.
        }
      }

      if (this.micVad) {
        const vad = this.micVad;
        this.micVad = null;
        try {
          await vad.destroy();
        } catch {
          // Ignore teardown errors.
        }
      }

      for (const stream of this.trackedStreams) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore teardown errors.
          }
        }
      }
      this.trackedStreams.clear();
      this.activeStream = null;
    };

    this.destroyPromise = runTeardown();
    return this.destroyPromise;
  }
}
