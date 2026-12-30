export const AUDIO_SETTINGS_STORAGE_KEY = "local-ai-tutor:audio-settings";

export interface AudioVadSettings {
  micDeviceId: string;
  positiveSpeechThreshold: number; // clamped 0.50..0.90, default 0.75
  minSpeechMs: number; // clamped 250..600, default 360
}

export const DEFAULT_AUDIO_VAD_SETTINGS: AudioVadSettings = {
  micDeviceId: "",
  positiveSpeechThreshold: 0.75,
  minSpeechMs: 360,
};

const THRESHOLD_MIN = 0.5;
const THRESHOLD_MAX = 0.9;
const MIN_SPEECH_MS_MIN = 250;
const MIN_SPEECH_MS_MAX = 600;
const HYSTERESIS_GAP = 0.15;

type AudioSettingsListener = (settings: AudioVadSettings) => void;
const subscribers = new Set<AudioSettingsListener>();

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function normalizeAudioSettings(raw: unknown): AudioVadSettings {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const micDeviceId = typeof input.micDeviceId === "string" ? input.micDeviceId.trim() : "";
  const positiveSpeechThreshold = Number(
    clampNumber(input.positiveSpeechThreshold, THRESHOLD_MIN, THRESHOLD_MAX, DEFAULT_AUDIO_VAD_SETTINGS.positiveSpeechThreshold).toFixed(2),
  );
  const minSpeechMs = Math.round(
    clampNumber(input.minSpeechMs, MIN_SPEECH_MS_MIN, MIN_SPEECH_MS_MAX, DEFAULT_AUDIO_VAD_SETTINGS.minSpeechMs),
  );
  return { micDeviceId, positiveSpeechThreshold, minSpeechMs };
}

export function loadAudioSettings(): AudioVadSettings {
  if (typeof window === "undefined") return { ...DEFAULT_AUDIO_VAD_SETTINGS };
  try {
    const raw = window.localStorage.getItem(AUDIO_SETTINGS_STORAGE_KEY);
    return raw ? normalizeAudioSettings(JSON.parse(raw)) : { ...DEFAULT_AUDIO_VAD_SETTINGS };
  } catch {
    return { ...DEFAULT_AUDIO_VAD_SETTINGS };
  }
}

export function saveAudioSettings(patch: Partial<AudioVadSettings>): AudioVadSettings {
  const next = normalizeAudioSettings({ ...loadAudioSettings(), ...patch });
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(AUDIO_SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
  }
  for (const listener of subscribers) listener(next);
  return next;
}

export function subscribeAudioSettings(listener: AudioSettingsListener): () => void {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

export function buildAudioConstraints(micDeviceId?: string): MediaStreamConstraints {
  const trimmed = micDeviceId?.trim() ?? "";
  return {
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      ...(trimmed ? { deviceId: { ideal: trimmed } } : {}),
    },
  };
}

export function resolveVadTuning(settings?: Partial<AudioVadSettings>): {
  positiveSpeechThreshold: number;
  negativeSpeechThreshold: number;
  minSpeechMs: number;
} {
  const normalized = normalizeAudioSettings({ ...DEFAULT_AUDIO_VAD_SETTINGS, ...settings });
  return {
    positiveSpeechThreshold: normalized.positiveSpeechThreshold,
    negativeSpeechThreshold: Math.max(0.1, Number((normalized.positiveSpeechThreshold - HYSTERESIS_GAP).toFixed(2))),
    minSpeechMs: normalized.minSpeechMs,
  };
}
