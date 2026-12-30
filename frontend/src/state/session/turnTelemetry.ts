export interface TurnTimings {
  turn_id: string;
  turn_seq?: number;
  stt_ms?: number | null;
  llm_ttft_ms?: number | null;
  llm_total_ms?: number | null;
  sanitizer_ms?: number;
  tts_beat_ms?: number[];
  ws_dispatch_ms?: number;
  total_ms?: number;
  warnings_count?: number;
  dropped_actions_count?: number;
}

interface ActiveTurnMarks {
  startedAtMs: number;
  firstBeatAtMs?: number;
  firstAudioAtMs?: number;
}

function fmtSec(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

export class ClientTurnTelemetry {
  private readonly turns = new Map<string, ActiveTurnMarks>();

  markTurnStarted(turnId: string, nowMs = performance.now()): void {
    this.turns.set(turnId, { startedAtMs: nowMs });
  }

  markFirstBeat(turnId: string, nowMs = performance.now()): void {
    const entry = this.turns.get(turnId);
    if (entry && entry.firstBeatAtMs === undefined) {
      entry.firstBeatAtMs = nowMs;
    }
  }

  markFirstAudio(turnId: string, nowMs = performance.now()): void {
    const entry = this.turns.get(turnId);
    if (entry && entry.firstAudioAtMs === undefined) {
      entry.firstAudioAtMs = nowMs;
    }
  }

  finishTurn(
    turnId: string,
    serverTimings?: TurnTimings,
    nowMs = performance.now(),
  ): string {
    const entry = this.turns.get(turnId);
    this.turns.delete(turnId);

    const seq = serverTimings?.turn_seq ?? 0;
    const parts: string[] = [];

    if (typeof serverTimings?.llm_total_ms === "number") {
      let llmPart = `LLM: ${fmtSec(serverTimings.llm_total_ms)}`;
      if (typeof serverTimings.llm_ttft_ms === "number") {
        llmPart += ` (ttft ${fmtSec(serverTimings.llm_ttft_ms)})`;
      }
      parts.push(llmPart);
    }

    if (serverTimings?.tts_beat_ms && serverTimings.tts_beat_ms.length > 0) {
      const list = serverTimings.tts_beat_ms.map(fmtSec).join(", ");
      parts.push(`TTS: [${list}]`);
    }

    if (entry && entry.firstAudioAtMs !== undefined) {
      const hopMs = Math.round(entry.firstAudioAtMs - entry.startedAtMs);
      parts.push(`Client first-audio: ${hopMs}ms`);
    }

    const totalMs =
      typeof serverTimings?.total_ms === "number"
        ? serverTimings.total_ms
        : entry
          ? nowMs - entry.startedAtMs
          : undefined;
    if (totalMs !== undefined) {
      parts.push(`Total: ${fmtSec(totalMs)}`);
    }

    if (
      (serverTimings?.warnings_count ?? 0) > 0 ||
      (serverTimings?.dropped_actions_count ?? 0) > 0
    ) {
      parts.push(
        `warn=${serverTimings?.warnings_count ?? 0} dropped=${serverTimings?.dropped_actions_count ?? 0}`,
      );
    }

    return `[Turn #${seq}] ${parts.join(" | ")}`;
  }
}
