import { describe, expect, it } from "vitest";
import {
  TARGET_SAMPLE_RATE,
  encodePcmToWavBase64,
  encodeWav16kMonoPcm16,
} from "./wavEncoder";

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

describe("wavEncoder", () => {
  it("encodes_16khz_float32_to_valid_riff_pcm16_wav_header_and_clamped_int16_samples", () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1.5, -1.5]);
    const buffer = encodeWav16kMonoPcm16(samples, TARGET_SAMPLE_RATE);
    const view = new DataView(buffer);

    expect(buffer.byteLength).toBe(44 + 10);
    expect(readAscii(view, 0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + 10);
    expect(readAscii(view, 8, 4)).toBe("WAVE");
    expect(readAscii(view, 12, 4)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(readAscii(view, 36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(10);

    const decodedSamples = [
      view.getInt16(44, true),
      view.getInt16(46, true),
      view.getInt16(48, true),
      view.getInt16(50, true),
      view.getInt16(52, true),
    ];
    expect(decodedSamples).toEqual([0, 16383, -16384, 32767, -32768]);
  });

  it("downsamples_48khz_pcm_to_16khz_mono_with_preserved_duration_and_sine_energy", () => {
    const sourceSampleRate = 48000;
    const amplitude = 0.8;
    const freqHz = 440;
    const samples = new Float32Array(sourceSampleRate);
    for (let i = 0; i < sourceSampleRate; i += 1) {
      samples[i] = Math.sin((2 * Math.PI * freqHz * i) / sourceSampleRate) * amplitude;
    }

    const { audioB64, durationMs, sampleCount16k } = encodePcmToWavBase64(
      samples,
      sourceSampleRate,
    );

    expect(sampleCount16k).toBe(16000);
    expect(Math.round(durationMs)).toBe(1000);

    const wavBuffer = base64ToArrayBuffer(audioB64);
    expect(wavBuffer.byteLength).toBe(44 + 32000);

    const view = new DataView(wavBuffer);
    expect(readAscii(view, 0, 4)).toBe("RIFF");
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);

    let sumSquares = 0;
    for (let i = 0; i < 16000; i += 1) {
      const normalized = view.getInt16(44 + i * 2, true) / 32768;
      sumSquares += normalized * normalized;
    }
    const rms = Math.sqrt(sumSquares / 16000);
    const expectedRms = amplitude / Math.SQRT2;
    expect(Math.abs(rms - expectedRms)).toBeLessThan(0.01);
  });

  it("encodes_large_12_second_utterance_to_base64_without_call_stack_overflow", () => {
    const samples = new Float32Array(192000);
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = ((i % 200) - 100) / 100;
    }

    const result = encodePcmToWavBase64(samples, 16000);

    expect(result.sampleCount16k).toBe(192000);
    expect(result.durationMs).toBe(12000);
    expect(atob(result.audioB64).slice(0, 4)).toBe("RIFF");
  });
});
