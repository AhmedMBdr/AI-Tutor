import type { PlaybackSpeed } from "../types/session";

export interface AudioChunkInput {
  beatId: string;
  audioB64: string;
  mediaType: string;
  chunkIndex?: number;
}

export interface AudioLike {
  src: string;
  playbackRate: number;
  currentTime: number;
  readonly paused?: boolean;
  onended: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  play(): Promise<void>;
  pause(): void;
}

export interface UrlApiLike {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
}

export interface AudioPlayerOptions {
  createAudio?: (src: string) => AudioLike;
  urlApi?: UrlApiLike;
  playbackRate?: PlaybackSpeed;
  muted?: boolean;
}

export interface PlayBeatResult {
  aborted: boolean;
  usedFallback: boolean;
}

interface DecodedChunk {
  bytes: Uint8Array<ArrayBuffer>;
  mediaType: string;
}

interface PendingBeatBuffer {
  chunks: DecodedChunk[];
  complete: boolean;
  waiters: Array<() => void>;
}

interface CachedBeat {
  speechText: string;
  pauseMs: number;
  chunks: DecodedChunk[];
}

interface PauseableTimer {
  remainingMs: number;
  startedAt: number | null;
  timerId: ReturnType<typeof setTimeout> | null;
  resolve: (completed: boolean) => void;
}

const DEFAULT_WORDS_PER_SECOND = 2.8;
const MIN_READING_MS = 600;
const MAX_READING_MS = 12_000;

export function estimateReadingDurationMs(text: string, rate = 1): number {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  const words = trimmed.split(/\s+/).length;
  const safeRate = rate > 0 ? rate : 1;
  const baseMs = Math.max(
    MIN_READING_MS,
    Math.min(MAX_READING_MS, Math.round((words / DEFAULT_WORDS_PER_SECOND) * 1000)),
  );
  return Math.max(100, Math.round(baseMs / safeRate));
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function defaultCreateAudio(src: string): AudioLike {
  return new Audio(src) as unknown as AudioLike;
}

function defaultUrlApi(): UrlApiLike {
  return {
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
  };
}

export class TutorAudioPlayer {
  private readonly createAudio: (src: string) => AudioLike;
  private readonly urlApi: UrlApiLike;

  private playbackRate: PlaybackSpeed;
  private muted: boolean;
  private paused = false;
  private stopGeneration = 0;

  private pendingBeats = new Map<string, PendingBeatBuffer>();
  private activeAudio: AudioLike | null = null;
  private activeAudioFail: (() => void) | null = null;
  private activeBlobUrls = new Set<string>();
  private activeTimers = new Set<PauseableTimer>();
  private resumeWaiters = new Set<() => void>();
  private abortCallbacks = new Set<() => void>();
  private lastCompletedBeat: CachedBeat | null = null;

  constructor(options: AudioPlayerOptions = {}) {
    this.createAudio = options.createAudio ?? defaultCreateAudio;
    this.urlApi = options.urlApi ?? defaultUrlApi();
    this.playbackRate = options.playbackRate ?? 1;
    this.muted = options.muted ?? false;
  }

  private getOrCreateBuffer(beatId: string): PendingBeatBuffer {
    let buf = this.pendingBeats.get(beatId);
    if (!buf) {
      buf = { chunks: [], complete: false, waiters: [] };
      this.pendingBeats.set(beatId, buf);
    }
    return buf;
  }

  private notifyBuffer(buf: PendingBeatBuffer): void {
    const waiters = buf.waiters.splice(0, buf.waiters.length);
    for (const wake of waiters) {
      wake();
    }
  }

  enqueueChunk(chunk: AudioChunkInput): void {
    if (!chunk.audioB64) {
      return;
    }
    const buf = this.getOrCreateBuffer(chunk.beatId);
    buf.chunks.push({
      bytes: decodeBase64(chunk.audioB64),
      mediaType: chunk.mediaType || "audio/wav",
    });
    this.notifyBuffer(buf);
  }

  markBeatAudioComplete(beatId: string): void {
    const buf = this.getOrCreateBuffer(beatId);
    buf.complete = true;
    this.notifyBuffer(buf);
  }

  setPlaybackRate(rate: PlaybackSpeed): void {
    this.playbackRate = rate;
    if (this.activeAudio) {
      this.activeAudio.playbackRate = rate;
    }
  }

  getPlaybackRate(): PlaybackSpeed {
    return this.playbackRate;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  hasReplayableBeat(): boolean {
    return this.lastCompletedBeat !== null;
  }

  pause(): void {
    if (this.paused) {
      return;
    }
    this.paused = true;
    if (this.activeAudio) {
      this.activeAudio.pause();
    }
    const now = Date.now();
    for (const timer of this.activeTimers) {
      if (timer.timerId !== null) {
        clearTimeout(timer.timerId);
        timer.timerId = null;
      }
      if (timer.startedAt !== null) {
        timer.remainingMs = Math.max(0, timer.remainingMs - (now - timer.startedAt));
        timer.startedAt = null;
      }
    }
  }

  resume(): void {
    if (!this.paused) {
      return;
    }
    this.paused = false;

    const waiters = Array.from(this.resumeWaiters);
    this.resumeWaiters.clear();
    for (const wake of waiters) {
      wake();
    }

    if (this.activeAudio) {
      this.activeAudio.playbackRate = this.playbackRate;
      const fail = this.activeAudioFail;
      void this.activeAudio.play().catch(() => {
        fail?.();
      });
    }

    for (const timer of this.activeTimers) {
      if (timer.timerId === null) {
        this.armTimer(timer);
      }
    }
  }

  stopAll(): void {
    this.stopGeneration += 1;

    if (this.activeAudio) {
      const audio = this.activeAudio;
      this.activeAudio = null;
      this.activeAudioFail = null;
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore read-only currentTime on uninitialized media elements.
      }
    }

    for (const url of this.activeBlobUrls) {
      this.urlApi.revokeObjectURL(url);
    }
    this.activeBlobUrls.clear();

    const timers = Array.from(this.activeTimers);
    this.activeTimers.clear();
    for (const timer of timers) {
      if (timer.timerId !== null) {
        clearTimeout(timer.timerId);
        timer.timerId = null;
      }
      timer.resolve(false);
    }

    const aborts = Array.from(this.abortCallbacks);
    this.abortCallbacks.clear();
    for (const abort of aborts) {
      abort();
    }

    const waiters = Array.from(this.resumeWaiters);
    this.resumeWaiters.clear();
    for (const wake of waiters) {
      wake();
    }

    for (const buf of this.pendingBeats.values()) {
      buf.complete = true;
      this.notifyBuffer(buf);
    }
    this.pendingBeats.clear();
  }

  private armTimer(timer: PauseableTimer): void {
    timer.startedAt = Date.now();
    timer.timerId = setTimeout(() => {
      timer.timerId = null;
      timer.startedAt = null;
      this.activeTimers.delete(timer);
      timer.resolve(true);
    }, Math.max(0, timer.remainingMs));
  }

  private sleepPauseAware(ms: number, token: number): Promise<boolean> {
    if (token !== this.stopGeneration) {
      return Promise.resolve(false);
    }
    if (ms <= 0) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const timer: PauseableTimer = {
        remainingMs: ms,
        startedAt: null,
        timerId: null,
        resolve,
      };
      this.activeTimers.add(timer);
      if (!this.paused) {
        this.armTimer(timer);
      }
    });
  }

  private waitIfPaused(token: number): Promise<boolean> {
    if (token !== this.stopGeneration) {
      return Promise.resolve(false);
    }
    if (!this.paused) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const wake = () => {
        resolve(token === this.stopGeneration);
      };
      this.resumeWaiters.add(wake);
    });
  }

  private revokeUrl(url: string): void {
    if (this.activeBlobUrls.delete(url)) {
      this.urlApi.revokeObjectURL(url);
    }
  }

  private async playDecodedChunk(
    chunk: DecodedChunk,
    token: number,
  ): Promise<"ok" | "aborted" | "error"> {
    if (!(await this.waitIfPaused(token))) {
      return "aborted";
    }
    if (token !== this.stopGeneration) {
      return "aborted";
    }

    const blob = new Blob([chunk.bytes], { type: chunk.mediaType });
    const url = this.urlApi.createObjectURL(blob);
    this.activeBlobUrls.add(url);

    let audio: AudioLike | null = null;
    try {
      audio = this.createAudio(url);
      audio.playbackRate = this.playbackRate;
      this.activeAudio = audio;

      return await new Promise<"ok" | "aborted" | "error">((resolve) => {
        let settled = false;
        const finish = (outcome: "ok" | "aborted" | "error") => {
          if (settled) {
            return;
          }
          settled = true;
          this.abortCallbacks.delete(onAbort);
          if (this.activeAudio === audio) {
            this.activeAudio = null;
            this.activeAudioFail = null;
          }
          if (audio) {
            audio.onended = null;
            audio.onerror = null;
          }
          resolve(outcome);
        };

        const onAbort = () => finish("aborted");
        this.abortCallbacks.add(onAbort);
        this.activeAudioFail = () => finish("error");

        audio!.onended = () => finish("ok");
        audio!.onerror = () => finish("error");

        void audio!.play().catch(() => {
          finish("error");
        });
      });
    } finally {
      if (this.activeAudio === audio) {
        this.activeAudio = null;
        this.activeAudioFail = null;
      }
      this.revokeUrl(url);
    }
  }

  private waitForBufferUpdate(buf: PendingBeatBuffer, token: number): Promise<boolean> {
    if (token !== this.stopGeneration) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) {
          return;
        }
        settled = true;
        this.abortCallbacks.delete(onAbort);
        resolve(ok);
      };
      const onWake = () => done(token === this.stopGeneration);
      const onAbort = () => done(false);
      buf.waiters.push(onWake);
      this.abortCallbacks.add(onAbort);
    });
  }

  async playBeatSpeech(
    beatId: string,
    speechText: string,
    pauseMs = 0,
  ): Promise<PlayBeatResult> {
    const token = this.stopGeneration;
    const buf = this.getOrCreateBuffer(beatId);
    const collectedChunks: DecodedChunk[] = [];
    let usedFallback = false;

    if (this.muted) {
      usedFallback = true;
      collectedChunks.push(...buf.chunks);
      const readingMs = estimateReadingDurationMs(speechText, this.playbackRate);
      const ok = await this.sleepPauseAware(readingMs, token);
      if (!ok || token !== this.stopGeneration) {
        return { aborted: true, usedFallback };
      }
    } else {
      let cursor = 0;
      let playedAnyAudio = false;
      let audioFailed = false;

      while (token === this.stopGeneration) {
        if (cursor < buf.chunks.length) {
          const chunk = buf.chunks[cursor]!;
          cursor += 1;
          collectedChunks.push(chunk);
          const outcome = await this.playDecodedChunk(chunk, token);
          if (outcome === "aborted") {
            return { aborted: true, usedFallback: false };
          }
          if (outcome === "error") {
            audioFailed = true;
            break;
          }
          playedAnyAudio = true;
          continue;
        }
        if (buf.complete) {
          break;
        }
        const stillAlive = await this.waitForBufferUpdate(buf, token);
        if (!stillAlive) {
          return { aborted: true, usedFallback: false };
        }
      }

      if (token !== this.stopGeneration) {
        return { aborted: true, usedFallback: false };
      }

      if (audioFailed || !playedAnyAudio) {
        usedFallback = true;
        // Preserve any remaining queued chunks for potential replay after user gesture.
        while (cursor < buf.chunks.length) {
          collectedChunks.push(buf.chunks[cursor]!);
          cursor += 1;
        }
        const readingMs = estimateReadingDurationMs(speechText, this.playbackRate);
        const ok = await this.sleepPauseAware(readingMs, token);
        if (!ok || token !== this.stopGeneration) {
          return { aborted: true, usedFallback };
        }
      }
    }

    if (pauseMs > 0) {
      const scaledPause = Math.round(pauseMs / this.playbackRate);
      const ok = await this.sleepPauseAware(scaledPause, token);
      if (!ok || token !== this.stopGeneration) {
        return { aborted: true, usedFallback };
      }
    }

    if (token !== this.stopGeneration) {
      return { aborted: true, usedFallback };
    }

    this.lastCompletedBeat = {
      speechText,
      pauseMs,
      chunks: collectedChunks,
    };
    this.pendingBeats.delete(beatId);
    return { aborted: false, usedFallback };
  }

  async replayLastBeat(): Promise<PlayBeatResult> {
    const cached = this.lastCompletedBeat;
    if (!cached) {
      return { aborted: false, usedFallback: false };
    }
    this.stopAll();
    const token = this.stopGeneration;
    let usedFallback = false;

    if (this.muted || cached.chunks.length === 0) {
      usedFallback = true;
      const ok = await this.sleepPauseAware(
        estimateReadingDurationMs(cached.speechText, this.playbackRate),
        token,
      );
      if (!ok || token !== this.stopGeneration) {
        return { aborted: true, usedFallback };
      }
    } else {
      let audioFailed = false;
      for (const chunk of cached.chunks) {
        const outcome = await this.playDecodedChunk(chunk, token);
        if (outcome === "aborted") {
          return { aborted: true, usedFallback: false };
        }
        if (outcome === "error") {
          audioFailed = true;
          break;
        }
      }
      if (audioFailed) {
        usedFallback = true;
        const ok = await this.sleepPauseAware(
          estimateReadingDurationMs(cached.speechText, this.playbackRate),
          token,
        );
        if (!ok || token !== this.stopGeneration) {
          return { aborted: true, usedFallback };
        }
      }
    }

    if (cached.pauseMs > 0) {
      const ok = await this.sleepPauseAware(
        Math.round(cached.pauseMs / this.playbackRate),
        token,
      );
      if (!ok || token !== this.stopGeneration) {
        return { aborted: true, usedFallback };
      }
    }

    return { aborted: token !== this.stopGeneration, usedFallback };
  }
}
