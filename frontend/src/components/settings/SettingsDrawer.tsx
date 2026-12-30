import { useEffect, useRef, useState, type JSX } from "react";
import { Settings, X } from "lucide-react";
import { fetchSettings, saveSettings } from "../../api/system";
import { useSystemStore } from "../../state/systemStore";
import type { AppSettings, ProviderSettings } from "../../types/system";
import { AudioVadSection } from "./AudioVadSection";
import { ProvidersSection } from "./ProvidersSection";
import { VaultAndLlamaSection } from "./VaultAndLlamaSection";
import { backdropStyle, drawerStyle, triggerBtnStyle } from "./settingsStyles";

export interface SettingsDrawerProps {
  onSaved?: () => void;
}

export function SettingsDrawer({ onSaved }: SettingsDrawerProps): JSX.Element {
  const health = useSystemStore((s) => s.health);
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [error, setError] = useState<string | null>(null);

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
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  async function persist(next: AppSettings) {
    settingsRef.current = next;
    setSettings(next);
    setError(null);
    setSaving(true);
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
        setSaving(false);
        setStatusText("Saved");
      }
      onSaved?.();
    } catch (err) {
      if (seq === saveSeqRef.current) {
        settingsRef.current = confirmedRef.current;
        setSettings(confirmedRef.current);
        setSaving(false);
        setError(err instanceof Error ? err.message : "Failed to save settings");
        setStatusText("");
      }
    }
  }

  function updateDraft(updater: (cur: AppSettings) => AppSettings) {
    const cur = settingsRef.current;
    if (!cur) return;
    const next = updater(cur);
    settingsRef.current = next;
    setSettings(next);
    setStatusText("Unsaved changes");
  }

  function updateImmediate(updater: (cur: AppSettings) => AppSettings) {
    const cur = settingsRef.current;
    if (cur) void persist(updater(cur));
  }

  function updateDraftProvider<K extends keyof ProviderSettings>(key: K, value: ProviderSettings[K]) {
    updateDraft((cur) => ({ ...cur, providers: { ...cur.providers, [key]: value } }));
  }

  function updateImmediateProvider<K extends keyof ProviderSettings>(key: K, value: ProviderSettings[K]) {
    updateImmediate((cur) => ({ ...cur, providers: { ...cur.providers, [key]: value } }));
  }

  function handleSaveDraft() {
    const cur = settingsRef.current;
    if (cur) void persist(cur);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label="Settings"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Settings"
        style={triggerBtnStyle}
      >
        <Settings size={14} />
      </button>

      {open && (
        <>
          <div style={backdropStyle} onClick={() => setOpen(false)} aria-hidden="true" />
          <aside role="dialog" aria-label="Settings" style={drawerStyle}>
            <div
              style={{
                height: "48px",
                padding: "0 16px",
                borderBottom: "1px solid var(--border-subtle)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexShrink: 0,
              }}
            >
              <span style={{ fontSize: "14px", fontWeight: 600, color: "var(--text-primary)" }}>
                Settings
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                {statusText && (
                  <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>{statusText}</span>
                )}
                <button
                  type="button"
                  aria-label="Close settings"
                  onClick={() => setOpen(false)}
                  style={{ ...triggerBtnStyle, height: "24px", width: "24px", border: "none" }}
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            <div
              style={{
                flex: 1,
                overflowY: "auto",
                padding: "14px 16px 20px",
                display: "flex",
                flexDirection: "column",
                gap: "12px",
              }}
            >
              {error && (
                <div
                  role="alert"
                  style={{
                    padding: "8px 10px",
                    borderRadius: "6px",
                    border: "1px solid rgba(239, 68, 68, 0.4)",
                    backgroundColor: "rgba(239, 68, 68, 0.1)",
                    fontSize: "12px",
                    color: "var(--state-warn)",
                  }}
                >
                  {error}
                </div>
              )}

              {settings && (
                <>
                  <VaultAndLlamaSection
                    settings={settings}
                    health={health}
                    saving={saving}
                    onDraftChange={updateDraft}
                    onImmediateChange={updateImmediate}
                    onSaveDraft={handleSaveDraft}
                    onLlamaChanged={() => onSaved?.()}
                    onError={setError}
                  />
                  <ProvidersSection
                    settings={settings}
                    health={health}
                    saving={saving}
                    onDraftProvider={updateDraftProvider}
                    onImmediateProvider={updateImmediateProvider}
                    onSaveDraft={handleSaveDraft}
                  />
                </>
              )}

              <AudioVadSection />
            </div>
          </aside>
        </>
      )}
    </>
  );
}
