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
  triggerLoadedMetadata: (duration: number) => void;
}

function createFakeAudioHarness(opts: { rejectPlay?: boolean; duration?: number } = {}) {
  const created: FakeAudioController[] = [];
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  const blobsByUrl = new Map<string, Blob>();
  let urlSeq = 0;

  const urlApi: UrlApiLike = {
    createObjectURL: vi.fn((blob: Blob) => {
      urlSeq += 1;
      const url = `blob:fake-audio-${urlSeq}`;
      createdUrls.push(url);
      blobsByUrl.set(url, blob);
      return url;
    }),
    revokeObjectURL: vi.fn((url: string) => {
      revokedUrls.push(url);
    }),
  };

  const createAudio = vi.fn((src: string): AudioLike => {
    let paused = true;
    let duration: number | undefined = opts.duration;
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
      get duration() {
        return duration;
      },
      get paused() {
        return paused;
      },
      onended: null,
      onerror: null,
      onloadedmetadata: null,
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
      triggerLoadedMetadata: (nextDuration: number) => {
        duration = nextDuration;
        audio.onloadedmetadata?.();
      },
    });
    return audio;
  });

  return { created, createdUrls, revokedUrls, blobsByUrl, urlApi, createAudio };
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

  it("test_sorts_out_of_order_chunks_and_isolates_turns", async () => {
    const harness = createFakeAudioHarness();
    const player = new TutorAudioPlayer({
      createAudio: harness.createAudio,
      urlApi: harness.urlApi,
    });

    // Stray chunk from turn-1 must NOT pollute turn-2:b1.
    player.enqueueChunk({
      turnId: "turn-1",
      beatId: "b1",
      audioB64: toBase64("STRAY-TURN-1"),
      mediaType: "audio/wav",
      chunkIndex: 0,
    });

    // Out-of-order chunks for turn-2:b1 (chunk 1 arrives before chunk 0, plus duplicate chunk 1).
    player.enqueueChunk({
      turnId: "turn-2",
      beatId: "b1",
      audioB64: toBase64("CHUNK-ONE"),
      mediaType: "audio/wav",
      chunkIndex: 1,
    });
    player.enqueueChunk({
      turnId: "turn-2",
      beatId: "b1",
      audioB64: toBase64("CHUNK-ONE-DUP"),
      mediaType: "audio/wav",
      chunkIndex: 1,
    });
    player.enqueueChunk({
      turnId: "turn-2",
      beatId: "b1",
      audioB64: toBase64("CHUNK-ZERO"),
      mediaType: "audio/wav",
      chunkIndex: 0,
    });
    player.markBeatAudioComplete("b1", "turn-2");

    const playPromise = player.playBeatSpeech("b1", "Ordered speech", 0, "turn-2");
    await flushMicrotasks();

    expect(harness.created).toHaveLength(1);
    const firstText = await harness.blobsByUrl.get(harness.created[0]!.audio.src)!.text();
    expect(firstText).toBe("CHUNK-ZERO");

    harness.created[0]!.triggerEnded();
    await flushMicrotasks();

    expect(harness.created).toHaveLength(2);
    const secondText = await harness.blobsByUrl.get(harness.created[1]!.audio.src)!.text();
    expect(secondText).toBe("CHUNK-ONE");

    harness.created[1]!.triggerEnded();
    const res = await playPromise;
    expect(res).toEqual({ aborted: false, usedFallback: false });
  });

  it("test_watchdog_advances_when_audio_onended_never_fires_and_respects_pause", async () => {
    vi.useFakeTimers();
    const harness = createFakeAudioHarness({ duration: 0.05 });
    const player = new TutorAudioPlayer({
      createAudio: harness.createAudio,
      urlApi: harness.urlApi,
    });

    player.enqueueChunk({
      turnId: "t1",
      beatId: "b-hang",
      audioB64: toBase64("RIFFshort"),
      mediaType: "audio/wav",
      chunkIndex: 0,
    });
    player.markBeatAudioComplete("b-hang", "t1");

    let settled = false;
    const playPromise = player.playBeatSpeech("b-hang", "Short clip", 0, "t1").then((r) => {
      settled = true;
      return r;
    });
    await flushMicrotasks();
    expect(harness.created).toHaveLength(1);

    // Advance partway into watchdog (duration 50ms + 1500ms = 1550ms), then pause.
    await vi.advanceTimersByTimeAsync(700);
    expect(settled).toBe(false);

    player.pause();
    await vi.advanceTimersByTimeAsync(5000);
    expect(settled).toBe(false);

    // Resume -> watchdog finishes remaining ~850ms and resolves without onended ever firing.
    player.resume();
    await vi.advanceTimersByTimeAsync(1000);
    const result = await playPromise;
    expect(settled).toBe(true);
    expect(result).toEqual({ aborted: false, usedFallback: false });
  });

  it("test_missing_beat_done_times_out_and_advances", async () => {
    vi.useFakeTimers();
    const harness = createFakeAudioHarness();
    const player = new TutorAudioPlayer({
      createAudio: harness.createAudio,
      urlApi: harness.urlApi,
      bufferWaitTimeoutMs: 250,
    });

    // Never call markBeatAudioComplete -> must time out and advance via reading fallback.
    const playPromise = player.playBeatSpeech("b-missing-done", "Fallback text.", 0, "t1");
    await vi.advanceTimersByTimeAsync(250 + estimateReadingDurationMs("Fallback text.", 1) + 100);
    const result = await playPromise;
    expect(result).toEqual({ aborted: false, usedFallback: true });
  });

  it("test_play_ephemeral_audio_plays_while_paused_and_preserves_replay", async () => {
    const harness = createFakeAudioHarness();
    const player = new TutorAudioPlayer({
      createAudio: harness.createAudio,
      urlApi: harness.urlApi,
    });

    // Complete a normal beat so lastCompletedBeat is populated.
    player.enqueueChunk({
      turnId: "t1",
      beatId: "b-lesson",
      audioB64: toBase64("LESSON-AUDIO"),
      mediaType: "audio/wav",
      chunkIndex: 0,
    });
    player.markBeatAudioComplete("b-lesson", "t1");
    const lessonPromise = player.playBeatSpeech("b-lesson", "Lesson beat", 0, "t1");
    await flushMicrotasks();
    harness.created[0]!.triggerEnded();
    await lessonPromise;
    expect(player.hasReplayableBeat()).toBe(true);

    // Pause player, then play ephemeral quiz feedback audio.
    player.pause();
    const ephemeralPromise = player.playEphemeralAudio({
      audioB64: toBase64("QUIZ-FEEDBACK"),
      mediaType: "audio/wav",
      fallbackText: "Nice job!",
    });
    await flushMicrotasks();

    // Ephemeral audio starts immediately even while paused.
    expect(harness.created).toHaveLength(2);
    const ephemeralText = await harness.blobsByUrl.get(harness.created[1]!.audio.src)!.text();
    expect(ephemeralText).toBe("QUIZ-FEEDBACK");

    harness.created[1]!.triggerEnded();
    await ephemeralPromise;

    // Replaying last beat must still play the original lesson beat, NOT the ephemeral quiz audio.
    player.resume();
    const replayPromise = player.replayLastBeat();
    await flushMicrotasks();
    expect(harness.created).toHaveLength(3);
    const replayText = await harness.blobsByUrl.get(harness.created[2]!.audio.src)!.text();
    expect(replayText).toBe("LESSON-AUDIO");
    harness.created[2]!.triggerEnded();
    await replayPromise;
  });

  it("test_watchdog_rearms_on_loadedmetadata_for_long_clips_with_initial_nan_duration", async () => {
    vi.useFakeTimers();
    const harness = createFakeAudioHarness({ duration: Number.NaN });
    const player = new TutorAudioPlayer({
      createAudio: harness.createAudio,
      urlApi: harness.urlApi,
    });

    let settled = false;
    const p = player
      .playEphemeralAudio({
        audioB64: toBase64("LONG-QUIZ-FEEDBACK"),
        mediaType: "audio/wav",
        fallbackText: "",
      })
      .then(() => {
        settled = true;
      });
    await flushMicrotasks();
    expect(harness.created).toHaveLength(1);

    // Real browser reports duration asynchronously via loadedmetadata (8s clip).
    harness.created[0]!.triggerLoadedMetadata(8.0);

    // Past the 4s fallback cutoff, audio must still be playing and NOT cut off.
    await vi.advanceTimersByTimeAsync(5000);
    expect(settled).toBe(false);
    expect(harness.created[0]!.pauseMock).not.toHaveBeenCalled();

    // Watchdog fires after 8s + 1.5s margin (9.5s total).
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    expect(settled).toBe(true);
  });

  it("test_overlapping_play_ephemeral_audio_does_not_orphan_newer_audio", async () => {
    const harness = createFakeAudioHarness();
    const player = new TutorAudioPlayer({
      createAudio: harness.createAudio,
      urlApi: harness.urlApi,
    });

    const p1 = player.playEphemeralAudio({
      audioB64: toBase64("EPHEMERAL-1"),
      mediaType: "audio/wav",
    });
    const p2 = player.playEphemeralAudio({
      audioB64: toBase64("EPHEMERAL-2"),
      mediaType: "audio/wav",
    });
    await flushMicrotasks();
    await p1;

    expect(harness.created).toHaveLength(2);
    // Audio #2 must remain tracked: setMuted/setPlaybackRate/stopAll must still affect it.
    player.setMuted(true);
    expect(harness.created[1]!.audio.muted).toBe(true);
    player.setPlaybackRate(1.5);
    expect(harness.created[1]!.audio.playbackRate).toBe(1.5);

    player.stopAll();
    await p2;
    expect(harness.created[1]!.pauseMock).toHaveBeenCalled();
  });
});
