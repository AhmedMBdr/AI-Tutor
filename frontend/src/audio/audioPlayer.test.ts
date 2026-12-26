import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TutorAudioPlayer,
  estimateReadingDurationMs,
  type AudioLike,
  type UrlApiLike,
} from "./audioPlayer";

interface FakeAudioController {
  audio: AudioLike;
  playMock: ReturnType<typeof vi.fn>;
  pauseMock: ReturnType<typeof vi.fn>;
  triggerEnded: () => void;
  triggerError: () => void;
}

function createFakeAudioHarness(opts: { rejectPlay?: boolean } = {}) {
  const created: FakeAudioController[] = [];
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let urlSeq = 0;

  const urlApi: UrlApiLike = {
    createObjectURL: vi.fn(() => {
      urlSeq += 1;
      const url = `blob:fake-audio-${urlSeq}`;
      createdUrls.push(url);
      return url;
    }),
    revokeObjectURL: vi.fn((url: string) => {
      revokedUrls.push(url);
    }),
  };

  const createAudio = vi.fn((src: string): AudioLike => {
    let paused = true;
    const pauseMock = vi.fn(() => {
      paused = true;
    });
    const playMock = vi.fn(async () => {
      if (opts.rejectPlay) {
        throw new Error("NotAllowedError: autoplay blocked");
      }
      paused = false;
    });

    const audio: AudioLike = {
      src,
      playbackRate: 1,
      currentTime: 0,
      get paused() {
        return paused;
      },
      onended: null,
      onerror: null,
      play: playMock,
      pause: pauseMock,
    };

    created.push({
      audio,
      playMock,
      pauseMock,
      triggerEnded: () => {
        paused = true;
        audio.onended?.();
      },
      triggerError: () => {
        paused = true;
        audio.onerror?.();
      },
    });
    return audio;
  });

  return { created, createdUrls, revokedUrls, urlApi, createAudio };
}

function toBase64(text: string): string {
  return btoa(text);
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("TutorAudioPlayer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("plays two enqueued base64 audio chunks sequentially at playbackRate 1.25, revokes blob URLs, and replays cached beat cleanly", async () => {
    const harness = createFakeAudioHarness();
    const player = new TutorAudioPlayer({
      createAudio: harness.createAudio,
      urlApi: harness.urlApi,
      playbackRate: 1.25,
    });

    expect(player.getPlaybackRate()).toBe(1.25);
    expect(player.hasReplayableBeat()).toBe(false);

    player.enqueueChunk({
      beatId: "b1",
      audioB64: toBase64("RIFFchunk1"),
      mediaType: "audio/wav",
      chunkIndex: 0,
    });
    player.enqueueChunk({
      beatId: "b1",
      audioB64: toBase64("RIFFchunk2"),
      mediaType: "audio/wav",
      chunkIndex: 1,
    });
    player.markBeatAudioComplete("b1");

    const playPromise = player.playBeatSpeech("b1", "Paging maps virtual pages to frames.", 0);
    await flushMicrotasks();

    // Only chunk 1 should be active right now.
    expect(harness.created).toHaveLength(1);
    expect(harness.created[0]!.audio.playbackRate).toBe(1.25);
    expect(harness.created[0]!.audio.src).toBe("blob:fake-audio-1");
    expect(harness.revokedUrls).toEqual([]);

    // Finish chunk 1 -> blob URL revoked and chunk 2 starts.
    harness.created[0]!.triggerEnded();
    await flushMicrotasks();

    expect(harness.revokedUrls).toEqual(["blob:fake-audio-1"]);
    expect(harness.created).toHaveLength(2);
    expect(harness.created[1]!.audio.playbackRate).toBe(1.25);
    expect(harness.created[1]!.audio.src).toBe("blob:fake-audio-2");

    // Finish chunk 2 -> blob URL revoked and beat finishes.
    harness.created[1]!.triggerEnded();
    const result = await playPromise;

    expect(result).toEqual({ aborted: false, usedFallback: false });
    expect(harness.revokedUrls).toEqual(["blob:fake-audio-1", "blob:fake-audio-2"]);
    expect(player.hasReplayableBeat()).toBe(true);

    // Replay cached beat without new chunks/network requests.
    const replayPromise = player.replayLastBeat();
    await flushMicrotasks();

    expect(harness.created).toHaveLength(3);
    expect(harness.created[2]!.audio.src).toBe("blob:fake-audio-3");
    expect(harness.created[2]!.audio.playbackRate).toBe(1.25);
    harness.created[2]!.triggerEnded();
    await flushMicrotasks();

    expect(harness.created).toHaveLength(4);
    expect(harness.created[3]!.audio.src).toBe("blob:fake-audio-4");
    harness.created[3]!.triggerEnded();

    const replayResult = await replayPromise;
    expect(replayResult).toEqual({ aborted: false, usedFallback: false });
    expect(harness.revokedUrls).toEqual([
      "blob:fake-audio-1",
      "blob:fake-audio-2",
      "blob:fake-audio-3",
      "blob:fake-audio-4",
    ]);
  });

  it("pause() pauses active audio and resume() continues to completion", async () => {
    const harness = createFakeAudioHarness();
    const player = new TutorAudioPlayer({
      createAudio: harness.createAudio,
      urlApi: harness.urlApi,
    });

    player.enqueueChunk({
      beatId: "b1",
      audioB64: toBase64("RIFFchunk1"),
      mediaType: "audio/wav",
    });
    player.markBeatAudioComplete("b1");

    const playPromise = player.playBeatSpeech("b1", "One beat", 0);
    await flushMicrotasks();

    expect(harness.created).toHaveLength(1);
    expect(harness.created[0]!.playMock).toHaveBeenCalledTimes(1);

    player.pause();
    expect(harness.created[0]!.pauseMock).toHaveBeenCalledTimes(1);

    player.resume();
    expect(harness.created[0]!.playMock).toHaveBeenCalledTimes(2);

    harness.created[0]!.triggerEnded();
    const result = await playPromise;
    expect(result).toEqual({ aborted: false, usedFallback: false });
  });

  it("pause() freezes remaining reading-timer ms and resume() completes it", async () => {
    vi.useFakeTimers();
    const harness = createFakeAudioHarness();
    const player = new TutorAudioPlayer({
      createAudio: harness.createAudio,
      urlApi: harness.urlApi,
      muted: true,
    });

    const text = "Virtual memory divides address space into fixed size pages.";
    const expectedMs = estimateReadingDurationMs(text, 1);
    expect(expectedMs).toBeGreaterThan(500);

    let resolved = false;
    const playPromise = player.playBeatSpeech("b-timer", text, 0).then((res) => {
      resolved = true;
      return res;
    });

    await vi.advanceTimersByTimeAsync(Math.floor(expectedMs / 2));
    expect(resolved).toBe(false);

    player.pause();
    await vi.advanceTimersByTimeAsync(expectedMs * 3);
    expect(resolved).toBe(false);

    player.resume();
    await vi.advanceTimersByTimeAsync(expectedMs);
    const result = await playPromise;
    expect(resolved).toBe(true);
    expect(result).toEqual({ aborted: false, usedFallback: true });
  });

  it("stopAll() pauses and resets active audio, revokes blob URLs, clears timers, and resolves playBeatSpeech with { aborted: true } in < 10 ms", async () => {
    const harness = createFakeAudioHarness();
    const player = new TutorAudioPlayer({
      createAudio: harness.createAudio,
      urlApi: harness.urlApi,
    });

    player.enqueueChunk({
      beatId: "b-abort",
      audioB64: toBase64("RIFFchunk1"),
      mediaType: "audio/wav",
    });
    player.enqueueChunk({
      beatId: "b-abort",
      audioB64: toBase64("RIFFchunk2"),
      mediaType: "audio/wav",
    });

    const playPromise = player.playBeatSpeech("b-abort", "Long explanation", 400);
    await flushMicrotasks();

    expect(harness.created).toHaveLength(1);
    harness.created[0]!.audio.currentTime = 2.4;

    const start = performance.now();
    player.stopAll();
    const result = await playPromise;
    const elapsedMs = performance.now() - start;

    expect(result.aborted).toBe(true);
    expect(elapsedMs).toBeLessThan(10);
    expect(harness.created[0]!.pauseMock).toHaveBeenCalled();
    expect(harness.created[0]!.audio.currentTime).toBe(0);
    expect(harness.revokedUrls).toEqual(["blob:fake-audio-1"]);
    // Chunk 2 must never be instantiated after stopAll.
    expect(harness.created).toHaveLength(1);
  });

  it("falls back cleanly to estimateReadingDurationMs scaled by playbackRate when muted, TTS offline (0 chunks), or autoplay blocked", async () => {
    vi.useFakeTimers();

    const text = "A page table translates virtual page numbers into physical frame numbers.";
    const durAt1x = estimateReadingDurationMs(text, 1);
    const durAt15x = estimateReadingDurationMs(text, 1.5);
    expect(durAt15x).toBeLessThan(durAt1x);

    // 1) Muted mode
    const mutedHarness = createFakeAudioHarness();
    const mutedPlayer = new TutorAudioPlayer({
      createAudio: mutedHarness.createAudio,
      urlApi: mutedHarness.urlApi,
      muted: true,
      playbackRate: 1.5,
    });
    const pMuted = mutedPlayer.playBeatSpeech("b-muted", text, 0);
    await vi.advanceTimersByTimeAsync(durAt15x + 5);
    expect(await pMuted).toEqual({ aborted: false, usedFallback: true });
    expect(mutedHarness.createAudio).not.toHaveBeenCalled();

    // 2) TTS offline (0 chunks arrived before markBeatAudioComplete)
    const offlineHarness = createFakeAudioHarness();
    const offlinePlayer = new TutorAudioPlayer({
      createAudio: offlineHarness.createAudio,
      urlApi: offlineHarness.urlApi,
      playbackRate: 1.5,
    });
    const pOffline = offlinePlayer.playBeatSpeech("b-offline", text, 0);
    offlinePlayer.markBeatAudioComplete("b-offline");
    await vi.advanceTimersByTimeAsync(durAt15x + 5);
    expect(await pOffline).toEqual({ aborted: false, usedFallback: true });
    expect(offlineHarness.createAudio).not.toHaveBeenCalled();

    // 3) Autoplay blocked (audio.play() rejects)
    const blockedHarness = createFakeAudioHarness({ rejectPlay: true });
    const blockedPlayer = new TutorAudioPlayer({
      createAudio: blockedHarness.createAudio,
      urlApi: blockedHarness.urlApi,
      playbackRate: 1.5,
    });
    blockedPlayer.enqueueChunk({
      beatId: "b-blocked",
      audioB64: toBase64("RIFFblocked"),
      mediaType: "audio/wav",
    });
    blockedPlayer.markBeatAudioComplete("b-blocked");

    const pBlocked = blockedPlayer.playBeatSpeech("b-blocked", text, 0);
    await vi.advanceTimersByTimeAsync(durAt15x + 50);
    expect(await pBlocked).toEqual({ aborted: false, usedFallback: true });
    expect(blockedHarness.revokedUrls).toEqual(["blob:fake-audio-1"]);
  });
});
