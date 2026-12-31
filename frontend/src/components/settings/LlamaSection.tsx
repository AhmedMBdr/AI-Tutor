import { useState, type JSX } from "react";
import { ChevronDown, ChevronRight, Play, Save, Square } from "lucide-react";
import { startLlamaServer, stopLlamaServer } from "../../api/system";
import type { AppSettings, HealthResponse } from "../../types/system";
import {
  actionBtnStyle,
  badgeStyle,
  fieldStyle,
  hintTextStyle,
  inputStyle,
  primaryBtnStyle,
  sectionCardStyle,
  sectionHeaderStyle,
} from "./settingsStyles";

export type LlamaDraftField =
  | "llama_server_url"
  | "llama_server_exe"
  | "llama_model_path"
  | "llama_mmproj_path"
  | "llama_ctx_size"
  | "llama_gpu_layers";

export interface LlamaSectionProps {
  settings: AppSettings;
  health: HealthResponse | null;
  saving: boolean;
  onDraftField: <K extends LlamaDraftField>(key: K, value: AppSettings[K]) => void;
  onImmediateChange: (updater: (cur: AppSettings) => AppSettings) => void;
  onSaveDraft: () => void;
  onLlamaChanged: () => void;
  onError: (message: string) => void;
}

const TWO_COL = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" } as const;

export function LlamaSection({
  settings,
  health,
  saving,
  onDraftField,
  onImmediateChange,
  onSaveDraft,
  onLlamaChanged,
  onError,
}: LlamaSectionProps): JSX.Element {
  const [llamaBusy, setLlamaBusy] = useState<"start" | "stop" | null>(null);
  const [llamaNote, setLlamaNote] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const llama = health?.llama_server;
  const llamaOk = llama?.status === "ok";
  const llamaLabel = llamaOk
    ? llama?.managed && llama.pid
      ? `Ready (PID ${llama.pid})`
      : "Ready"
    : "Offline";

  async function runLlamaAction(action: "start" | "stop") {
    setLlamaBusy(action);
    setLlamaNote("");
    try {
      const res = action === "start" ? await startLlamaServer() : await stopLlamaServer();
      setLlamaNote(res.detail || res.state);
      onLlamaChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : `Failed to ${action} llama-server`);
    } finally {
      setLlamaBusy(null);
    }
  }

  function updateNumberField(key: "llama_ctx_size" | "llama_gpu_layers", raw: string) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed)) onDraftField(key, parsed);
  }

  return (
    <section style={sectionCardStyle} aria-label="Local LLM">
      <div style={sectionHeaderStyle}>
        <span>2. Local LLM (llama-server)</span>
        <span data-testid="llama-status-badge" style={badgeStyle(llamaOk ? "ok" : "err")}>
          {llamaLabel}
        </span>
      </div>

      <label style={fieldStyle}>
        <span>llama-server URL</span>
        <div style={{ display: "flex", gap: "6px" }}>
          <input
            type="text"
            aria-label="llama-server URL"
            style={inputStyle}
            value={settings.llama_server_url}
            onChange={(e) => onDraftField("llama_server_url", e.target.value)}
          />
          <button type="button" style={primaryBtnStyle} disabled={saving} onClick={onSaveDraft}>
            <Save size={12} />
            Save URL
          </button>
        </div>
      </label>

      <div style={hintTextStyle}>
        4 GB VRAM ceiling · -c {settings.llama_ctx_size} · -ngl {settings.llama_gpu_layers}
      </div>

      <div style={{ borderRadius: "6px", border: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-surface)" }}>
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
          style={{
            width: "100%", padding: "7px 9px", background: "transparent", border: "none",
            color: "var(--text-primary)", display: "flex", alignItems: "center", gap: "6px",
            cursor: "pointer", fontSize: "12px", fontWeight: 500,
          }}
        >
          {advancedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span>Advanced Paths &amp; Context</span>
        </button>

        {advancedOpen && (
          <div style={{ padding: "0 9px 9px", display: "flex", flexDirection: "column", gap: "8px" }}>
            <label style={fieldStyle}>
              <span>llama-server Executable</span>
              <input
                type="text"
                aria-label="llama-server Executable"
                style={inputStyle}
                value={settings.llama_server_exe}
                onChange={(e) => onDraftField("llama_server_exe", e.target.value)}
              />
            </label>
            <label style={fieldStyle}>
              <span>Model Path (GGUF)</span>
              <input
                type="text"
                aria-label="Model Path (GGUF)"
                style={inputStyle}
                value={settings.llama_model_path}
                onChange={(e) => onDraftField("llama_model_path", e.target.value)}
              />
            </label>
            <label style={fieldStyle}>
              <span>Vision mmproj Path</span>
              <input
                type="text"
                aria-label="Vision mmproj Path"
                style={inputStyle}
                value={settings.llama_mmproj_path}
                onChange={(e) => onDraftField("llama_mmproj_path", e.target.value)}
              />
            </label>
            <div style={TWO_COL}>
              <label style={fieldStyle}>
                <span>Context Size</span>
                <input
                  type="number"
                  aria-label="Context Size"
                  min={2048}
                  max={8192}
                  step={512}
                  style={inputStyle}
                  value={settings.llama_ctx_size}
                  onChange={(e) => updateNumberField("llama_ctx_size", e.target.value)}
                />
              </label>
              <label style={fieldStyle}>
                <span>GPU Layers (-ngl)</span>
                <input
                  type="number"
                  aria-label="GPU Layers (-ngl)"
                  min={0}
                  max={999}
                  style={inputStyle}
                  value={settings.llama_gpu_layers}
                  onChange={(e) => updateNumberField("llama_gpu_layers", e.target.value)}
                />
              </label>
            </div>
            <span style={hintTextStyle}>6144 recommended for 4 GB VRAM (range: 2048–8192)</span>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="button" style={primaryBtnStyle} disabled={saving} onClick={onSaveDraft}>
                <Save size={12} />
                Save Llama Settings
              </button>
            </div>
          </div>
        )}
      </div>

      <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: "var(--text-secondary)", cursor: "pointer" }}>
        <input
          type="checkbox"
          checked={settings.enable_local_vision}
          onChange={(e) => {
            const checked = e.target.checked;
            onImmediateChange((cur) => ({ ...cur, enable_local_vision: checked }));
          }}
        />
        <span>Enable Local Vision (mmproj on CPU)</span>
      </label>

      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
        <button type="button" style={actionBtnStyle} disabled={llamaBusy !== null} onClick={() => void runLlamaAction("start")}>
          <Play size={12} />
          {llamaBusy === "start" ? "Starting..." : "Start llama-server"}
        </button>
        <button type="button" style={actionBtnStyle} disabled={llamaBusy !== null} onClick={() => void runLlamaAction("stop")}>
          <Square size={12} />
          {llamaBusy === "stop" ? "Stopping..." : "Stop llama-server"}
        </button>
      </div>
      {llamaNote && <span style={hintTextStyle}>{llamaNote}</span>}
    </section>
  );
}
