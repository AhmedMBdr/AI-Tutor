import { describe, expect, it } from "vitest";
import { ClientTurnTelemetry } from "./turnTelemetry";

describe("ClientTurnTelemetry", () => {
  it("formats single-line console summary with server and client hops", () => {
    const telemetry = new ClientTurnTelemetry();
    telemetry.markTurnStarted("turn-2", 1000);
    telemetry.markFirstBeat("turn-2", 1300);
    telemetry.markFirstAudio("turn-2", 1450);

    const summary = telemetry.finishTurn(
      "turn-2",
      {
        turn_id: "turn-2",
        turn_seq: 2,
        llm_ttft_ms: 400,
        llm_total_ms: 1500,
        tts_beat_ms: [300],
        total_ms: 1900,
      },
      2900,
    );

    expect(summary).toBe(
      "[Turn #2] LLM: 1.50s (ttft 0.40s) | TTS: [0.30s] | Client first-audio: 450ms | Total: 1.90s",
    );
  });
});
