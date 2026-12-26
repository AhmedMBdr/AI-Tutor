export const TARGET_SAMPLE_RATE = 16000;

const WAV_HEADER_BYTES = 44;
const BYTES_PER_SAMPLE = 2;
const NUM_CHANNELS = 1;
const BITS_PER_SAMPLE = 16;
const PCM_AUDIO_FORMAT = 1;
const BASE64_CHUNK_BYTES = 8192;

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

export function downsampleFloat32(
  samples: Float32Array,
  sourceSampleRate: number,
  targetSampleRate = TARGET_SAMPLE_RATE,
): Float32Array {
  if (
    !Number.isFinite(sourceSampleRate) ||
    sourceSampleRate <= 0 ||
    !Number.isFinite(targetSampleRate) ||
    targetSampleRate <= 0
  ) {
    throw new RangeError("Sample rates must be positive finite numbers");
  }
  if (samples.length === 0) {
    return new Float32Array(0);
  }
  if (sourceSampleRate === targetSampleRate) {
    return samples;
  }

  const ratio = sourceSampleRate / targetSampleRate;
  const outLength = Math.round(samples.length / ratio);
  if (outLength <= 0) {
    return new Float32Array(0);
  }

  const out = new Float32Array(outLength);

  if (sourceSampleRate > targetSampleRate) {
    // Box-average downsampling acts as a lightweight anti-aliasing filter.
    for (let i = 0; i < outLength; i += 1) {
      const start = Math.min(samples.length - 1, Math.floor(i * ratio));
      const end = Math.min(
        samples.length,
        Math.max(start + 1, Math.floor((i + 1) * ratio)),
      );
      let sum = 0;
      for (let j = start; j < end; j += 1) {
        sum += samples[j]!;
      }
      out[i] = sum / (end - start);
    }
    return out;
  }

  // Linear interpolation fallback when upsampling from < targetSampleRate.
  const maxIndex = samples.length - 1;
  for (let i = 0; i < outLength; i += 1) {
    const pos = Math.min(maxIndex, i * ratio);
    const idx0 = Math.floor(pos);
    const idx1 = Math.min(maxIndex, idx0 + 1);
    const frac = pos - idx0;
    out[i] = samples[idx0]! * (1 - frac) + samples[idx1]! * frac;
  }
  return out;
}

export function encodeWav16kMonoPcm16(
  samples: Float32Array,
  sourceSampleRate = TARGET_SAMPLE_RATE,
): ArrayBuffer {
  const pcm16k =
    sourceSampleRate === TARGET_SAMPLE_RATE
      ? samples
      : downsampleFloat32(samples, sourceSampleRate, TARGET_SAMPLE_RATE);

  const dataByteLength = pcm16k.length * BYTES_PER_SAMPLE;
  const blockAlign = NUM_CHANNELS * BYTES_PER_SAMPLE;
  const byteRate = TARGET_SAMPLE_RATE * blockAlign;
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataByteLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, PCM_AUDIO_FORMAT, true);
  view.setUint16(22, NUM_CHANNELS, true);
  view.setUint32(24, TARGET_SAMPLE_RATE, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, BITS_PER_SAMPLE, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataByteLength, true);

  let offset = WAV_HEADER_BYTES;
  for (let i = 0; i < pcm16k.length; i += 1, offset += BYTES_PER_SAMPLE) {
    const raw = pcm16k[i]!;
    const s = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return buffer;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const slice = bytes.subarray(offset, offset + BASE64_CHUNK_BYTES);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
}

export function encodePcmToWavBase64(
  samples: Float32Array,
  sourceSampleRate = TARGET_SAMPLE_RATE,
): { audioB64: string; durationMs: number; sampleCount16k: number } {
  const pcm16k =
    sourceSampleRate === TARGET_SAMPLE_RATE
      ? samples
      : downsampleFloat32(samples, sourceSampleRate, TARGET_SAMPLE_RATE);
  const wavBuffer = encodeWav16kMonoPcm16(pcm16k, TARGET_SAMPLE_RATE);
  const sampleCount16k = pcm16k.length;
  const durationMs = (sampleCount16k / TARGET_SAMPLE_RATE) * 1000;
  return {
    audioB64: arrayBufferToBase64(wavBuffer),
    durationMs,
    sampleCount16k,
  };
}
