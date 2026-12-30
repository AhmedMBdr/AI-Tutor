import { useState, type JSX } from "react";
import { Play, Save, Square } from "lucide-react";
import { startLlamaServer, stopLlamaServer } from "../../api/system";
import type { AppSettings, EquationRenderMode, HealthResponse } from "../../types/system";
import {
  actionBtnStyle,
  badgeStyle,
  fieldStyle,
  hintTextStyle,
  inputStyle,
  primaryBtnStyle,
  sectionCardStyle,
  sectionHeaderStyle,
  type BadgeTone,
} from "./settingsStyles";

export interface VaultAndLlamaSectionProps {
  settings: AppSettings;
  health: HealthResponse | null;
  saving: boolean;
  onDraftField: <K extends "obsidian_vault_path" | "llama_server_url">(
    key: K,
    value: AppSettings[K],
  ) => void;
  onImmediateChange: (updater: (cur: AppSettings) => AppSettings) => void;
  onSaveDraft: () => void;
  onLlamaChanged: () => void;
  onError: (message: string) => void;
}

function vaultBadge(health: HealthResponse | null): { label: string; tone: BadgeTone; detail: string } {
  const vault = health?.obsidian_vault;
  if (!vault || vault.status === "unconfigured") {
    return { label: "Unconfigured", tone: "warn", detail: vault?.detail ?? "Set your Obsidian vault folder" };
  }
  if (vault.status === "valid") {
    return { label: "Valid", tone: "ok", detail: vault.detail };
  }
  return { label: "Invalid", tone: "err", detail: vault.detail || "Directory does not exist" };
}

export function VaultAndLlamaSection({
  settings,
  health,
  saving,
  onDraftField,
  onImmediateChange,
  onSaveDraft,
  onLlamaChanged,
  onError,
}: VaultAndLlamaSectionProps): JSX.Element {
  const [llamaBusy, setLlamaBusy] = useState<"start" | "stop" | null>(null);
  const [llamaNote, setLlamaNote] = useState("");

  const vaultInfo = vaultBadge(health);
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

  return (
    <>
      <section style={sectionCardStyle} aria-label="Obsidian Vault">
        <div style={sectionHeaderStyle}>
          <span>1. Obsidian Vault</span>
          <span data-testid="vault-status-badge" style={badgeStyle(vaultInfo.tone)}>
            {vaultInfo.label}
          </span>
        </div>

        <label style={fieldStyle}>
          <span>Obsidian Vault Path</span>
          <div style={{ display: "flex", gap: "6px" }}>
            <input
              type="text"
              aria-label="Obsidian Vault Path"
              style={inputStyle}
              value={settings.obsidian_vault_path}
              placeholder="D:\Obsidian\MyVault"
              onChange={(e) => onDraftField("obsidian_vault_path", e.target.value)}
            />
            <button
              type="button"
              style={primaryBtnStyle}
              disabled={saving}
              onClick={onSaveDraft}
            >
              <Save size={12} />
              Save
            </button>
          </div>
        </label>
        {vaultInfo.detail && <span style={hintTextStyle}>{vaultInfo.detail}</span>}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
          <label style={fieldStyle}>
            <span>Default Language</span>
            <select
              aria-label="Default Language"
              style={inputStyle}
              value={settings.default_language}
              onChange={(e) => {
                const lang = e.target.value as AppSettings["default_language"];
                onImmediateChange((cur) => ({ ...cur, default_language: lang }));
              }}
            >
              <option value="en">English (en)</option>
              <option value="ar-EG">Egyptian Arabic (ar-EG)</option>
            </select>
          </label>
          <label style={fieldStyle}>
            <span>Equation Rendering</span>
            <select
              aria-label="Equation Rendering"
              style={inputStyle}
              value={settings.equation_render_mode ?? "unicode"}
              onChange={(e) => {
                const mode = e.target.value as EquationRenderMode;
                onImmediateChange((cur) => ({ ...cur, equation_render_mode: mode }));
              }}
            >
              <option value="unicode">unicode</option>
              <option value="svg">svg</option>
            </select>
          </label>
        </div>
      </section>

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

        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            fontSize: "12px",
            color: "var(--text-secondary)",
            cursor: "pointer",
          }}
        >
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
          <button
            type="button"
            style={actionBtnStyle}
            disabled={llamaBusy !== null}
            onClick={() => void runLlamaAction("start")}
          >
            <Play size={12} />
            {llamaBusy === "start" ? "Starting..." : "Start llama-server"}
          </button>
          <button
            type="button"
            style={actionBtnStyle}
            disabled={llamaBusy !== null}
            onClick={() => void runLlamaAction("stop")}
          >
            <Square size={12} />
            {llamaBusy === "stop" ? "Stopping..." : "Stop llama-server"}
          </button>
        </div>
        {llamaNote && <span style={hintTextStyle}>{llamaNote}</span>}
      </section>
    </>
  );
}
