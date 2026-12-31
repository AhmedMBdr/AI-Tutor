import { useState, type JSX } from "react";
import { Check, Copy, Save } from "lucide-react";
import type { AppSettings, HealthResponse, ProviderSettings, ReasoningMode } from "../../types/system";
import {
  actionBtnStyle, badgeStyle, fieldStyle, hintTextStyle, inputStyle, primaryBtnStyle,
  sectionCardStyle, sectionHeaderStyle, segmentedBtnStyle, segmentedTrackStyle,
} from "./settingsStyles";

export interface ProvidersSectionProps {
  settings: AppSettings;
  health: HealthResponse | null;
  saving: boolean;
  onDraftProvider: <K extends keyof ProviderSettings>(key: K, value: ProviderSettings[K]) => void;
  onImmediateProvider: <K extends keyof ProviderSettings>(key: K, value: ProviderSettings[K]) => void;
  onSaveDraft: () => void;
}

const REASONING_OPTIONS: readonly ReasoningMode[] = ["low", "off", "default"];
const EDGE_EN_VOICES = ["en-US-AndrewNeural", "en-US-AriaNeural"] as const;
const EDGE_AR_VOICES = ["ar-EG-ShakirNeural", "ar-EG-SalmaNeural"] as const;
const KOKORO_EN_VOICES = ["af_heart", "am_michael", "af_bella"] as const;
const TWO_COL = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" } as const;
const STACK_6 = { display: "flex", flexDirection: "column", gap: "6px" } as const;
const ROW_BETWEEN = { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px" } as const;

function SegmentedToggle<T extends string>({
  label, value, options, onChange,
}: {
  label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void;
}): JSX.Element {
  return (
    <div style={fieldStyle}>
      <span>{label}</span>
      <div role="group" aria-label={label} style={segmentedTrackStyle}>
        {options.map((opt) => (
          <button key={opt.value} type="button" aria-pressed={value === opt.value} style={segmentedBtnStyle(value === opt.value)} onClick={() => onChange(opt.value)}>
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function SelectRow({
  label, value, options, onChange,
}: {
  label: string; value: string; options: readonly string[]; onChange: (value: string) => void;
}): JSX.Element {
  return (
    <label style={fieldStyle}>
      <span>{label}</span>
      <select aria-label={label} style={inputStyle} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
      </select>
    </label>
  );
}

export function ProvidersSection({
  settings, health, saving, onDraftProvider, onImmediateProvider, onSaveDraft,
}: ProvidersSectionProps): JSX.Element {
  const [copiedCmd, setCopiedCmd] = useState(false);
  const p = settings.providers;
  const sttEn = health?.stt?.en;
  const sttAr = health?.stt?.["ar-EG"];
  const kokoroHealth = health?.tts?.kokoro_local;
  const needsRemoteKeys =
    p.llm_provider === "openai_compatible" ||
    p.vision_provider !== "local_llama_vision" ||
    p.stt_provider === "openai_compatible_stt";

  async function copyInstallCommand(cmd: string) {
    if (!navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      setCopiedCmd(false);
    }
  }

  return (
    <section style={sectionCardStyle} aria-label="Providers">
      <div style={sectionHeaderStyle}>
        <span>3. Providers ($0 Offline-First)</span>
      </div>

      <SegmentedToggle
        label="LLM Provider"
        value={p.llm_provider}
        options={[
          { value: "local_llama", label: "Local llama" },
          { value: "openai_compatible", label: "OpenAI-Compat" },
        ]}
        onChange={(v) => onImmediateProvider("llm_provider", v)}
      />

      <div style={TWO_COL}>
        <SelectRow label="Live Reasoning" value={p.live_reasoning_mode ?? "low"} options={REASONING_OPTIONS} onChange={(v) => onImmediateProvider("live_reasoning_mode", v as ReasoningMode)} />
        <SelectRow label="Prep Reasoning" value={p.prep_reasoning_mode ?? "low"} options={REASONING_OPTIONS} onChange={(v) => onImmediateProvider("prep_reasoning_mode", v as ReasoningMode)} />
      </div>

      {p.llm_provider === "openai_compatible" && (
        <div style={STACK_6}>
          <input aria-label="LLM Base URL" style={inputStyle} placeholder="LLM Base URL" value={p.llm_base_url} onChange={(e) => onDraftProvider("llm_base_url", e.target.value)} />
          <div style={TWO_COL}>
            <input aria-label="LLM Model" style={inputStyle} placeholder="Model name" value={p.llm_model} onChange={(e) => onDraftProvider("llm_model", e.target.value)} />
            <input aria-label="LLM API Key" type="password" style={inputStyle} placeholder="API Key" value={p.llm_api_key} onChange={(e) => onDraftProvider("llm_api_key", e.target.value)} />
          </div>
          <label style={fieldStyle}>
            <span>LLM Context Size</span>
            <input
              type="number" aria-label="LLM Context Size" min={2048} max={262144} step={1024} style={inputStyle}
              value={p.llm_ctx_size ?? 16384}
              onChange={(e) => { const n = Number.parseInt(e.target.value, 10); if (Number.isFinite(n)) onDraftProvider("llm_ctx_size", n); }}
            />
          </label>
        </div>
      )}

      <SegmentedToggle
        label="Vision Provider"
        value={p.vision_provider}
        options={[
          { value: "local_llama_vision", label: "Local" },
          { value: "openai_compatible_vision", label: "OpenAI-Compat" },
          { value: "gemini_free_vision", label: "Gemini Free" },
        ]}
        onChange={(v) => onImmediateProvider("vision_provider", v)}
      />

      {p.vision_provider !== "local_llama_vision" && (
        <div style={STACK_6}>
          {p.vision_provider === "openai_compatible_vision" && (
            <input aria-label="Vision Base URL" style={inputStyle} placeholder="Vision Base URL" value={p.vision_base_url} onChange={(e) => onDraftProvider("vision_base_url", e.target.value)} />
          )}
          <div style={TWO_COL}>
            <input aria-label="Vision Model" style={inputStyle} placeholder="Vision model" value={p.vision_model} onChange={(e) => onDraftProvider("vision_model", e.target.value)} />
            <input aria-label="Vision API Key" type="password" style={inputStyle} placeholder="Vision API Key" value={p.vision_api_key} onChange={(e) => onDraftProvider("vision_api_key", e.target.value)} />
          </div>
        </div>
      )}

      <SegmentedToggle
        label="STT Provider"
        value={p.stt_provider}
        options={[
          { value: "faster_whisper_cpu", label: "Whisper CPU" },
          { value: "openai_compatible_stt", label: "OpenAI-Compat" },
        ]}
        onChange={(v) => onImmediateProvider("stt_provider", v)}
      />

      {p.stt_provider === "faster_whisper_cpu" ? (
        <div style={STACK_6}>
          <div style={ROW_BETWEEN}>
            <span style={{ color: "var(--text-secondary)" }}>small.en (English)</span>
            <span data-testid="stt-en-badge" style={badgeStyle(sttEn?.status === "ready" ? "ok" : "warn")}>
              {sttEn?.status === "ready" ? "Ready" : "Not Downloaded"}
            </span>
          </div>
          <div style={ROW_BETWEEN}>
            <span style={{ color: "var(--text-secondary)" }}>ar-EG (Egyptian Arabic)</span>
            <span data-testid="stt-ar-badge" style={badgeStyle(sttAr?.status === "ready" ? "ok" : "warn")}>
              {sttAr?.status === "ready" ? "Ready" : "Not Downloaded"}
            </span>
          </div>
          {sttAr?.status !== "ready" && sttAr?.install_command && (
            <button type="button" style={actionBtnStyle} onClick={() => void copyInstallCommand(sttAr.install_command!)}>
              {copiedCmd ? <Check size={12} /> : <Copy size={12} />}
              {copiedCmd ? "Copied Install Command" : "Copy Install Command"}
            </button>
          )}
        </div>
      ) : (
        <div style={STACK_6}>
          <input aria-label="STT Base URL" style={inputStyle} placeholder="STT Base URL" value={p.stt_base_url} onChange={(e) => onDraftProvider("stt_base_url", e.target.value)} />
          <div style={TWO_COL}>
            <input aria-label="STT Model" style={inputStyle} placeholder="STT model" value={p.stt_model} onChange={(e) => onDraftProvider("stt_model", e.target.value)} />
            <input aria-label="STT API Key" type="password" style={inputStyle} placeholder="STT API Key" value={p.stt_api_key} onChange={(e) => onDraftProvider("stt_api_key", e.target.value)} />
          </div>
        </div>
      )}

      <SegmentedToggle
        label="TTS Provider"
        value={p.tts_provider}
        options={[
          { value: "edge_tts", label: "$0 Edge TTS" },
          { value: "kokoro_local", label: "Kokoro Local" },
          { value: "piper_local", label: "Piper Local" },
        ]}
        onChange={(v) => onImmediateProvider("tts_provider", v)}
      />

      {p.tts_provider === "edge_tts" && (
        <div style={TWO_COL}>
          <SelectRow label="Edge Voice (EN)" value={p.edge_voice_en} options={EDGE_EN_VOICES} onChange={(v) => onImmediateProvider("edge_voice_en", v)} />
          <SelectRow label="Edge Voice (ar-EG)" value={p.edge_voice_ar} options={EDGE_AR_VOICES} onChange={(v) => onImmediateProvider("edge_voice_ar", v)} />
        </div>
      )}
      {p.tts_provider === "kokoro_local" && (
        <div style={STACK_6}>
          <SelectRow label="Kokoro Voice (EN)" value={p.kokoro_voice_en ?? "af_heart"} options={KOKORO_EN_VOICES} onChange={(v) => onImmediateProvider("kokoro_voice_en", v)} />
          <div style={ROW_BETWEEN}>
            <span style={{ color: "var(--text-secondary)" }}>Kokoro-82M INT8 (EN)</span>
            <span data-testid="tts-kokoro-badge" style={badgeStyle(kokoroHealth?.status === "ready" ? "ok" : "warn")}>
              {kokoroHealth?.status === "ready" ? "Ready" : "Not Downloaded"}
            </span>
          </div>
          {kokoroHealth?.detail && <span style={hintTextStyle}>{kokoroHealth.detail}</span>}
        </div>
      )}
      {p.tts_provider === "piper_local" && (
        <span style={hintTextStyle}>EN: {p.piper_voice_en} · ar-EG: {p.piper_voice_ar}</span>
      )}

      {needsRemoteKeys && (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="button" style={primaryBtnStyle} disabled={saving} onClick={onSaveDraft}>
            <Save size={12} />
            Save Provider Keys
          </button>
        </div>
      )}
    </section>
  );
}
