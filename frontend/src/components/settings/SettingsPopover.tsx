import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Settings, X } from "lucide-react";
import { fetchSettings, saveSettings } from "../../api/system";
import type { AppSettings, EquationRenderMode, ProviderSettings, ReasoningMode } from "../../types/system";

interface SettingsPopoverProps {
  onSaved?: () => void;
}

const triggerStyle: CSSProperties = {
  height: "28px", width: "28px", display: "inline-flex", alignItems: "center", justifyContent: "center",
  borderRadius: "6px", border: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-surface)",
  color: "var(--text-secondary)", cursor: "pointer",
};

const panelStyle: CSSProperties = {
  position: "absolute", top: "36px", right: 0, width: "300px", zIndex: 50, padding: "12px",
  borderRadius: "8px", backgroundColor: "var(--bg-surface)", border: "1px solid var(--border-subtle)",
  boxShadow: "0 12px 28px rgba(0, 0, 0, 0.45)", display: "flex", flexDirection: "column", gap: "10px",
};

const fieldStyle: CSSProperties = {
  display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px", color: "var(--text-secondary)",
};

const selectStyle: CSSProperties = {
  height: "30px", padding: "0 8px", borderRadius: "6px", border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-elevated)", color: "var(--text-primary)", fontSize: "12px",
};

const REASONING_OPTIONS: readonly ReasoningMode[] = ["low", "off", "default"];
const TTS_PROVIDERS: readonly ProviderSettings["tts_provider"][] = ["edge_tts", "kokoro_local", "piper_local"];
const EDGE_EN_VOICES = ["en-US-AndrewNeural", "en-US-AriaNeural"] as const;
const EDGE_AR_VOICES = ["ar-EG-ShakirNeural", "ar-EG-SalmaNeural"] as const;
const KOKORO_EN_VOICES = ["af_heart", "am_michael", "af_bella"] as const;
const EQUATION_MODES: readonly EquationRenderMode[] = ["unicode", "svg"];

function SelectField({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
}) {
  return (
    <label style={fieldStyle}>
      <span>{label}</span>
      <select aria-label={label} style={selectStyle} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((opt) => (
          <option key={opt} value={opt}>{opt}</option>
        ))}
      </select>
    </label>
  );
}

export function SettingsPopover({ onSaved }: SettingsPopoverProps) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [statusText, setStatusText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const settingsRef = useRef<AppSettings | null>(null);
  const confirmedRef = useRef<AppSettings | null>(null);
  const saveSeqRef = useRef(0);
  const confirmedSeqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const loadSeq = saveSeqRef.current;
    setError(null);
    setStatusText("Loading...");
    fetchSettings()
      .then((loaded) => {
        if (!active || saveSeqRef.current !== loadSeq) return;
        confirmedRef.current = loaded;
        settingsRef.current = loaded;
        setSettings(loaded);
        setStatusText("");
      })
      .catch((err) => {
        if (!active || saveSeqRef.current !== loadSeq) return;
        setError(err instanceof Error ? err.message : "Failed to load settings");
        setStatusText("");
      });
    return () => { active = false; };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [open]);

  async function persist(next: AppSettings) {
    settingsRef.current = next;
    setSettings(next);
    setError(null);
    setStatusText("Saving...");
    const seq = ++saveSeqRef.current;
    try {
      const saved = await saveSettings(next);
      if (seq > confirmedSeqRef.current) {
        confirmedSeqRef.current = seq;
        confirmedRef.current = saved;
      }
      if (seq === saveSeqRef.current) {
        settingsRef.current = saved;
        setSettings(saved);
        setStatusText("Saved");
      }
      onSaved?.();
    } catch (err) {
      if (seq === saveSeqRef.current) {
        settingsRef.current = confirmedRef.current;
        setSettings(confirmedRef.current);
        setError(err instanceof Error ? err.message : "Failed to save settings");
        setStatusText("");
      }
    }
  }

  function updateProvider<K extends keyof ProviderSettings>(key: K, value: ProviderSettings[K]) {
    const current = settingsRef.current;
    if (current) void persist({ ...current, providers: { ...current.providers, [key]: value } });
  }

  const p = settings?.providers;
  const ttsProvider = p?.tts_provider ?? "edge_tts";

  return (
    <div ref={containerRef} style={{ position: "relative", display: "inline-flex" }}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label="Settings"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Settings"
        style={triggerStyle}
      >
        <Settings size={14} />
      </button>

      {open && (
        <div role="dialog" aria-label="Quick settings" style={panelStyle}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: "13px", fontWeight: 600, color: "var(--text-primary)" }}>Quick Settings</span>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              {statusText && <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>{statusText}</span>}
              <button
                type="button"
                aria-label="Close settings"
                onClick={() => setOpen(false)}
                style={{ ...triggerStyle, height: "22px", width: "22px", border: "none" }}
              >
                <X size={13} />
              </button>
            </div>
          </div>

          {error && <div style={{ fontSize: "11.5px", color: "var(--state-warn)" }} role="alert">{error}</div>}

          {settings && p && (
            <>
              <SelectField label="Live Reasoning" value={p.live_reasoning_mode ?? "low"} options={REASONING_OPTIONS} onChange={(v) => updateProvider("live_reasoning_mode", v as ReasoningMode)} />
              <SelectField label="Prep Reasoning" value={p.prep_reasoning_mode ?? "low"} options={REASONING_OPTIONS} onChange={(v) => updateProvider("prep_reasoning_mode", v as ReasoningMode)} />
              <SelectField label="TTS Provider" value={ttsProvider} options={TTS_PROVIDERS} onChange={(v) => updateProvider("tts_provider", v as ProviderSettings["tts_provider"])} />
              {ttsProvider === "edge_tts" && (
                <>
                  <SelectField label="Edge Voice (EN)" value={p.edge_voice_en} options={EDGE_EN_VOICES} onChange={(v) => updateProvider("edge_voice_en", v)} />
                  <SelectField label="Edge Voice (ar-EG)" value={p.edge_voice_ar} options={EDGE_AR_VOICES} onChange={(v) => updateProvider("edge_voice_ar", v)} />
                </>
              )}
              {ttsProvider === "kokoro_local" && (
                <SelectField label="Kokoro Voice (EN)" value={p.kokoro_voice_en ?? "af_heart"} options={KOKORO_EN_VOICES} onChange={(v) => updateProvider("kokoro_voice_en", v)} />
              )}
              <SelectField
                label="Equation Rendering"
                value={settings.equation_render_mode ?? "unicode"}
                options={EQUATION_MODES}
                onChange={(v) => {
                  const cur = settingsRef.current;
                  if (cur) void persist({ ...cur, equation_render_mode: v as EquationRenderMode });
                }}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}
