import type { PauseableTimerPool, TimerHandle } from "./pauseableTimer";

export interface AudioLike {
  src: string;
  playbackRate: number;
  currentTime: number;
  muted?: boolean;
  readonly duration?: number;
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

export interface DecodedChunk {
  bytes: Uint8Array<ArrayBuffer>;
  mediaType: string;
}

export type ChunkPlayOutcome = "ok" | "aborted" | "error";

const WATCHDOG_MARGIN_MS = 1500;
const MIN_FALLBACK_WATCHDOG_MS = 4000;
const DEFAULT_WORDS_PER_SECOND = 2.8;
const MIN_READING_MS = 600;
const MAX_READING_MS = 12_000;

export function estimateReadingDurationMs(text: string, rate = 1): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const words = trimmed.split(/\s+/).length;
  const safeRate = rate > 0 ? rate : 1;
  const baseMs = Math.max(
    MIN_READING_MS,
    Math.min(MAX_READING_MS, Math.round((words / DEFAULT_WORDS_PER_SECOND) * 1000)),
  );
  return Math.max(100, Math.round(baseMs / safeRate));
}

export function stopAudioElement(audio: AudioLike | null, resetTime: boolean): void {
  if (!audio) return;
  audio.onended = null;
  audio.onerror = null;
  audio.pause();
  if (resetTime) try { audio.currentTime = 0; } catch { /* ignore */ }
}

export function decodeBase64(b64: string): Uint8Array<ArrayBuffer> | null {
  if (!b64) return null;
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export function computeWatchdogMs(
  audio: AudioLike,
  playbackRate: number,
  fallbackReadingMs: number,
): number {
  const safeRate = playbackRate > 0 ? playbackRate : 1;
  if (typeof audio.duration === "number" && Number.isFinite(audio.duration) && audio.duration > 0) {
    return Math.ceil((audio.duration / safeRate) * 1000) + WATCHDOG_MARGIN_MS;
  }
  return Math.max(MIN_FALLBACK_WATCHDOG_MS, fallbackReadingMs + WATCHDOG_MARGIN_MS);
}

export interface PlayChunkParams {
  chunk: DecodedChunk;
  playbackRate: number;
  muted: boolean;
  fallbackReadingMs: number;
  createAudio: (src: string) => AudioLike;
  urlApi: UrlApiLike;
  activeBlobUrls: Set<string>;
  timers?: PauseableTimerPool;
  registerAbort: (onAbort: () => void) => () => void;
  onActiveAudio: (audio: AudioLike | null, onFail: (() => void) | null) => void;
}

export async function playChunkWithWatchdog(params: PlayChunkParams): Promise<ChunkPlayOutcome> {
  const {
    chunk, playbackRate, muted, fallbackReadingMs,
    createAudio, urlApi, activeBlobUrls, timers, registerAbort, onActiveAudio,
  } = params;

  const blob = new Blob([chunk.bytes], { type: chunk.mediaType });
  const url = urlApi.createObjectURL(blob);
  activeBlobUrls.add(url);

  let audio: AudioLike | null = null;
  try {
    audio = createAudio(url);
    audio.playbackRate = playbackRate;
    audio.muted = muted;

    return await new Promise<ChunkPlayOutcome>((resolve) => {
      let settled = false;
      let watchdogHandle: TimerHandle | null = null;
      let rawTimeoutId: ReturnType<typeof setTimeout> | null = null;
      let unregisterAbort = () => {};

      const clearWatchdog = () => {
        watchdogHandle?.cancel();
        watchdogHandle = null;
        if (rawTimeoutId !== null) clearTimeout(rawTimeoutId);
        rawTimeoutId = null;
      };

      const finish = (outcome: ChunkPlayOutcome, stopElement = false) => {
        if (settled) return;
        settled = true;
        clearWatchdog();
        unregisterAbort();
        onActiveAudio(null, null);
        if (audio) {
          audio.onended = null;
          audio.onerror = null;
          if (stopElement) {
            try { audio.pause(); } catch { /* ignore cleanup error */ }
          }
        }
        resolve(outcome);
      };

      unregisterAbort = registerAbort(() => finish("aborted", true));
      onActiveAudio(audio, () => finish("error", true));

      const watchdogMs = computeWatchdogMs(audio!, playbackRate, fallbackReadingMs);
      if (timers) {
        watchdogHandle = timers.schedule(watchdogMs, () => finish("ok", true), () => finish("aborted", true));
      } else {
        rawTimeoutId = setTimeout(() => finish("ok", true), watchdogMs);
      }

      audio!.onended = () => finish("ok");
      audio!.onerror = () => finish("error");
      void audio!.play().catch(() => finish("error"));
    });
  } finally {
    onActiveAudio(null, null);
    if (activeBlobUrls.delete(url)) urlApi.revokeObjectURL(url);
  }
}
