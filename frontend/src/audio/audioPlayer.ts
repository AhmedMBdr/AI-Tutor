import type { PlaybackSpeed } from "../types/session";
import {
  decodeBase64, estimateReadingDurationMs, playChunkWithWatchdog, stopAudioElement,
  type AudioLike, type DecodedChunk, type UrlApiLike,
} from "./chunkPlayback";
import { PauseableTimerPool } from "./pauseableTimer";

export { estimateReadingDurationMs, type AudioLike, type UrlApiLike };

export interface AudioChunkInput {
  turnId?: string;
  beatId: string;
  audioB64: string;
  mediaType?: string;
  chunkIndex?: number;
}

export interface EphemeralAudioInput {
  audioB64: string;
  mediaType?: string;
  fallbackText?: string;
}

export interface AudioPlayerOptions {
  createAudio?: (src: string) => AudioLike;
  urlApi?: UrlApiLike;
  playbackRate?: PlaybackSpeed;
  muted?: boolean;
  bufferWaitTimeoutMs?: number;
}

export interface PlayBeatResult {
  aborted: boolean;
  usedFallback: boolean;
}

interface PendingBeatBuffer {
  chunksByIndex: Map<number, DecodedChunk>;
  nextAutoIndex: number;
  complete: boolean;
  waiters: Array<() => void>;
}

interface CachedBeat {
  speechText: string;
  pauseMs: number;
  chunks: DecodedChunk[];
}

const DEFAULT_BUFFER_WAIT_TIMEOUT_MS = 15_000;
const defaultCreateAudio = (src: string): AudioLike => new Audio(src) as unknown as AudioLike;
const defaultUrlApi = (): UrlApiLike => ({
  createObjectURL: (blob) => URL.createObjectURL(blob),
  revokeObjectURL: (url) => URL.revokeObjectURL(url),
});
const beatKey = (beatId: string, turnId?: string): string => `${turnId ?? "default"}:${beatId}`;
const sortedRemaining = (map: Map<number, DecodedChunk>, played: Set<number>): number[] =>
  Array.from(map.keys()).filter((i) => !played.has(i)).sort((a, b) => a - b);

export class TutorAudioPlayer {
  private readonly createAudio: (src: string) => AudioLike;
  private readonly urlApi: UrlApiLike;
  private readonly bufferWaitTimeoutMs: number;
  private readonly timers = new PauseableTimerPool();

  private playbackRate: PlaybackSpeed;
  private muted: boolean;
  private stopGeneration = 0;

  private pendingBeats = new Map<string, PendingBeatBuffer>();
  private activeAudio: AudioLike | null = null;
  private activeAudioFail: (() => void) | null = null;
  private ephemeralAudio: AudioLike | null = null;
  private ephemeralAbort: (() => void) | null = null;
  private activeBlobUrls = new Set<string>();
  private abortCallbacks = new Set<() => void>();
  private lastCompletedBeat: CachedBeat | null = null;

  constructor(options: AudioPlayerOptions = {}) {
    this.createAudio = options.createAudio ?? defaultCreateAudio;
    this.urlApi = options.urlApi ?? defaultUrlApi();
    this.playbackRate = options.playbackRate ?? 1;
    this.muted = options.muted ?? false;
    this.bufferWaitTimeoutMs = options.bufferWaitTimeoutMs ?? DEFAULT_BUFFER_WAIT_TIMEOUT_MS;
  }

  private getOrCreateBuffer(key: string): PendingBeatBuffer {
    let buf = this.pendingBeats.get(key);
    if (!buf) {
      buf = { chunksByIndex: new Map(), nextAutoIndex: 0, complete: false, waiters: [] };
      this.pendingBeats.set(key, buf);
    }
    return buf;
  }

  private notifyBuffer(buf: PendingBeatBuffer): void {
    for (const wake of buf.waiters.splice(0, buf.waiters.length)) wake();
  }

  enqueueChunk(chunk: AudioChunkInput): void {
    const bytes = decodeBase64(chunk.audioB64);
    if (!bytes) return;
    const buf = this.getOrCreateBuffer(beatKey(chunk.beatId, chunk.turnId));
    let idx: number;
    if (typeof chunk.chunkIndex === "number" && Number.isFinite(chunk.chunkIndex)) {
      idx = chunk.chunkIndex;
    } else {
      while (buf.chunksByIndex.has(buf.nextAutoIndex)) buf.nextAutoIndex += 1;
      idx = buf.nextAutoIndex++;
    }
    if (!buf.chunksByIndex.has(idx)) {
      buf.chunksByIndex.set(idx, { bytes, mediaType: chunk.mediaType || "audio/wav" });
    }
    this.notifyBuffer(buf);
  }

  markBeatAudioComplete(beatId: string, turnId?: string): void {
    const buf = this.getOrCreateBuffer(beatKey(beatId, turnId));
    buf.complete = true;
    this.notifyBuffer(buf);
  }

  setPlaybackRate(rate: PlaybackSpeed): void {
    this.playbackRate = rate;
    if (this.activeAudio) this.activeAudio.playbackRate = rate;
    if (this.ephemeralAudio) this.ephemeralAudio.playbackRate = rate;
  }

  getPlaybackRate(): PlaybackSpeed { return this.playbackRate; }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.activeAudio) this.activeAudio.muted = muted;
    if (this.ephemeralAudio) this.ephemeralAudio.muted = muted;
  }

  isMuted(): boolean { return this.muted; }
  hasReplayableBeat(): boolean { return this.lastCompletedBeat !== null; }

  pause(): void {
    if (this.timers.isPaused()) return;
    this.timers.pause();
    this.activeAudio?.pause();
  }

  resume(): void {
    if (!this.timers.isPaused()) return;
    this.timers.resume();
    if (this.activeAudio) {
      this.activeAudio.playbackRate = this.playbackRate;
      const fail = this.activeAudioFail;
      void this.activeAudio.play().catch(() => fail?.());
    }
  }

  private stopEphemeral(): void {
    const abort = this.ephemeralAbort;
    this.ephemeralAbort = null;
    abort?.();
    stopAudioElement(this.ephemeralAudio, false);
    this.ephemeralAudio = null;
  }

  stopAll(): void {
    this.stopGeneration += 1;
    this.stopEphemeral();
    stopAudioElement(this.activeAudio, true);
    this.activeAudio = null;
    this.activeAudioFail = null;
    for (const url of this.activeBlobUrls) this.urlApi.revokeObjectURL(url);
    this.activeBlobUrls.clear();
    this.timers.cancelAll();
    for (const abort of Array.from(this.abortCallbacks)) abort();
    this.abortCallbacks.clear();
    for (const buf of this.pendingBeats.values()) {
      buf.complete = true;
      this.notifyBuffer(buf);
    }
    this.pendingBeats.clear();
  }

  private waitForBufferUpdate(
    buf: PendingBeatBuffer,
    token: number,
  ): Promise<"updated" | "timeout" | "aborted"> {
    if (token !== this.stopGeneration) return Promise.resolve("aborted");
    return new Promise((resolve) => {
      let settled = false;
      let timeoutHandle: { cancel: () => void } | null = null;
      const done = (status: "updated" | "timeout" | "aborted") => {
        if (settled) return;
        settled = true;
        timeoutHandle?.cancel();
        this.abortCallbacks.delete(onAbort);
        resolve(status);
      };
      const onAbort = () => done("aborted");
      buf.waiters.push(() => done(token === this.stopGeneration ? "updated" : "aborted"));
      this.abortCallbacks.add(onAbort);
      timeoutHandle = this.timers.schedule(this.bufferWaitTimeoutMs, () => done("timeout"), onAbort);
    });
  }

  private playManagedChunk(
    chunk: DecodedChunk,
    token: number,
    fallbackReadingMs: number,
  ): Promise<"ok" | "aborted" | "error"> {
    const alive = () => token === this.stopGeneration;
    const start = (): Promise<"ok" | "aborted" | "error"> => {
      if (!alive()) return Promise.resolve("aborted");
      return playChunkWithWatchdog({
        chunk,
        playbackRate: this.playbackRate,
        muted: this.muted,
        fallbackReadingMs,
        createAudio: this.createAudio,
        urlApi: this.urlApi,
        activeBlobUrls: this.activeBlobUrls,
        timers: this.timers,
        registerAbort: (cb) => {
          this.abortCallbacks.add(cb);
          return () => this.abortCallbacks.delete(cb);
        },
        setActiveAudio: (audio, onFail) => {
          this.activeAudio = audio;
          this.activeAudioFail = onFail;
        },
        clearActiveAudio: (audio) => {
          if (this.activeAudio === audio) {
            this.activeAudio = null;
            this.activeAudioFail = null;
          }
        },
      });
    };
    return this.timers.isPaused()
      ? this.timers.waitIfPaused(alive).then((ok) => (ok ? start() : "aborted"))
      : start();
  }

  async playEphemeralAudio(input: EphemeralAudioInput): Promise<void> {
    this.stopEphemeral();
    if (this.muted || !input.audioB64) return;
    const bytes = decodeBase64(input.audioB64);
    if (!bytes) return;
    await playChunkWithWatchdog({
      chunk: { bytes, mediaType: input.mediaType || "audio/wav" },
      playbackRate: this.playbackRate,
      muted: this.muted,
      fallbackReadingMs: estimateReadingDurationMs(input.fallbackText ?? "", this.playbackRate),
      createAudio: this.createAudio,
      urlApi: this.urlApi,
      activeBlobUrls: this.activeBlobUrls,
      registerAbort: (cb) => {
        this.ephemeralAbort = cb;
        return () => { if (this.ephemeralAbort === cb) this.ephemeralAbort = null; };
      },
      setActiveAudio: (audio) => { this.ephemeralAudio = audio; },
      clearActiveAudio: (audio) => { if (this.ephemeralAudio === audio) this.ephemeralAudio = null; },
    });
  }

  private async finishPause(pauseMs: number, alive: () => boolean, usedFallback: boolean): Promise<PlayBeatResult | null> {
    if (pauseMs <= 0) return null;
    const ok = await this.timers.sleep(Math.round(pauseMs / this.playbackRate), alive);
    return !ok || !alive() ? { aborted: true, usedFallback } : null;
  }

  async playBeatSpeech(
    beatId: string,
    speechText: string,
    pauseMs = 0,
    turnId?: string,
  ): Promise<PlayBeatResult> {
    const token = this.stopGeneration;
    const alive = () => token === this.stopGeneration;
    const key = beatKey(beatId, turnId);
    const buf = this.getOrCreateBuffer(key);
    const collectedChunks: DecodedChunk[] = [];
    const readingMs = estimateReadingDurationMs(speechText, this.playbackRate);
    let usedFallback = false;

    if (this.muted) {
      usedFallback = true;
      for (const idx of sortedRemaining(buf.chunksByIndex, new Set())) collectedChunks.push(buf.chunksByIndex.get(idx)!);
      if (!(await this.timers.sleep(readingMs, alive)) || !alive()) return { aborted: true, usedFallback };
    } else {
      let nextExpected = 0;
      const played = new Set<number>();
      let playedAnyAudio = false;
      let audioFailed = false;
      let timedOut = false;

      while (alive()) {
        let nextIdx: number | null = null;
        if (!timedOut && buf.chunksByIndex.has(nextExpected) && !played.has(nextExpected)) nextIdx = nextExpected++;
        else if (buf.complete || timedOut) nextIdx = sortedRemaining(buf.chunksByIndex, played)[0] ?? null;

        if (nextIdx !== null) {
          const chunk = buf.chunksByIndex.get(nextIdx)!;
          played.add(nextIdx);
          collectedChunks.push(chunk);
          const outcome = await this.playManagedChunk(chunk, token, readingMs);
          if (outcome === "aborted") return { aborted: true, usedFallback: false };
          if (outcome === "error") { audioFailed = true; break; }
          playedAnyAudio = true;
          continue;
        }
        if (buf.complete || timedOut) break;
        const waitStatus = await this.waitForBufferUpdate(buf, token);
        if (waitStatus === "aborted") return { aborted: true, usedFallback: false };
        if (waitStatus === "timeout") timedOut = true;
      }

      if (!alive()) return { aborted: true, usedFallback: false };
      if (audioFailed || !playedAnyAudio) {
        usedFallback = true;
        for (const idx of sortedRemaining(buf.chunksByIndex, played)) collectedChunks.push(buf.chunksByIndex.get(idx)!);
        if (!(await this.timers.sleep(readingMs, alive)) || !alive()) return { aborted: true, usedFallback };
      }
    }

    const pauseAbort = await this.finishPause(pauseMs, alive, usedFallback);
    if (pauseAbort || !alive()) return { aborted: true, usedFallback };
    this.lastCompletedBeat = { speechText, pauseMs, chunks: collectedChunks };
    this.pendingBeats.delete(key);
    return { aborted: false, usedFallback };
  }

  async replayLastBeat(): Promise<PlayBeatResult> {
    const cached = this.lastCompletedBeat;
    if (!cached) return { aborted: false, usedFallback: false };
    this.stopAll();
    const token = this.stopGeneration;
    const alive = () => token === this.stopGeneration;
    const readingMs = estimateReadingDurationMs(cached.speechText, this.playbackRate);
    let usedFallback = false;

    if (this.muted || cached.chunks.length === 0) {
      usedFallback = true;
      if (!(await this.timers.sleep(readingMs, alive)) || !alive()) return { aborted: true, usedFallback };
    } else {
      let audioFailed = false;
      for (const chunk of cached.chunks) {
        const outcome = await this.playManagedChunk(chunk, token, readingMs);
        if (outcome === "aborted") return { aborted: true, usedFallback: false };
        if (outcome === "error") { audioFailed = true; break; }
      }
      if (audioFailed) {
        usedFallback = true;
        if (!(await this.timers.sleep(readingMs, alive)) || !alive()) return { aborted: true, usedFallback };
      }
    }
    const pauseAbort = await this.finishPause(cached.pauseMs, alive, usedFallback);
    return pauseAbort ?? { aborted: !alive(), usedFallback };
  }
}
