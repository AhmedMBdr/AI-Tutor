import type { JSX } from "react";
import { Save } from "lucide-react";
import type { AppSettings, EquationRenderMode, HealthResponse } from "../../types/system";
import {
  badgeStyle,
  fieldStyle,
  hintTextStyle,
  inputStyle,
  primaryBtnStyle,
  sectionCardStyle,
  sectionHeaderStyle,
  type BadgeTone,
} from "./settingsStyles";

export interface VaultSectionProps {
  settings: AppSettings;
  health: HealthResponse | null;
  saving: boolean;
  onDraftField: <K extends "obsidian_vault_path">(key: K, value: AppSettings[K]) => void;
  onImmediateChange: (updater: (cur: AppSettings) => AppSettings) => void;
  onSaveDraft: () => void;
}

function vaultBadge(health: HealthResponse | null): {
  label: string;
  tone: BadgeTone;
  detail: string;
} {
  const vault = health?.obsidian_vault;
  if (!vault || vault.status === "unconfigured") {
    return {
      label: "Unconfigured",
      tone: "warn",
      detail: vault?.detail ?? "Set your Obsidian vault folder",
    };
  }
  if (vault.status === "valid") {
    return { label: "Valid", tone: "ok", detail: vault.detail };
  }
  return { label: "Invalid", tone: "err", detail: vault.detail || "Directory does not exist" };
}

export function VaultSection({
  settings,
  health,
  saving,
  onDraftField,
  onImmediateChange,
  onSaveDraft,
}: VaultSectionProps): JSX.Element {
  const vaultInfo = vaultBadge(health);

  return (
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
          <button type="button" style={primaryBtnStyle} disabled={saving} onClick={onSaveDraft}>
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
  );
}
