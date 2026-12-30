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

interface DraftPatch {
  top: Partial<AppSettings>;
  providers: Partial<ProviderSettings>;
}

const EMPTY_DRAFT: DraftPatch = { top: {}, providers: {} };

function hasDraft(d: DraftPatch): boolean {
  return Object.keys(d.top).length > 0 || Object.keys(d.providers).length > 0;
}

function mergeDraft(base: AppSettings, draft: DraftPatch): AppSettings {
  return {
    ...base,
    ...draft.top,
    providers: { ...base.providers, ...draft.providers },
  };
}

export function SettingsDrawer({ onSaved }: SettingsDrawerProps): JSX.Element {
  const health = useSystemStore((s) => s.health);
  const [open, setOpen] = useState(false);
  const [base, setBase] = useState<AppSettings | null>(null);
  const [draft, setDraft] = useState<DraftPatch>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const baseRef = useRef<AppSettings | null>(null);
  const confirmedRef = useRef<AppSettings | null>(null);
  const draftRef = useRef<DraftPatch>(EMPTY_DRAFT);
  const saveSeqRef = useRef(0);
  const confirmedSeqRef = useRef(0);
  const draftSeqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const loadSeq = saveSeqRef.current;
    setError(null);
    setStatusText(hasDraft(draftRef.current) ? "Unsaved changes" : "Loading...");
    fetchSettings()
      .then((loaded) => {
        if (!active || saveSeqRef.current !== loadSeq) return;
        confirmedRef.current = loaded;
        baseRef.current = loaded;
        setBase(loaded);
        setStatusText(hasDraft(draftRef.current) ? "Unsaved changes" : "");
      })
      .catch((err) => {
        if (!active || saveSeqRef.current !== loadSeq) return;
        setError(err instanceof Error ? err.message : "Failed to load settings");
        setStatusText(hasDraft(draftRef.current) ? "Unsaved changes" : "");
      });
    return () => { active = false; };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  async function persist(next: AppSettings, clearDraftSeq: number | null) {
    if (clearDraftSeq === null) {
      baseRef.current = next;
      setBase(next);
    }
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
      if (clearDraftSeq !== null && draftSeqRef.current === clearDraftSeq) {
        draftRef.current = EMPTY_DRAFT;
        setDraft(EMPTY_DRAFT);
      }
      if (seq === saveSeqRef.current) {
        baseRef.current = saved;
        setBase(saved);
        setSaving(false);
        setStatusText(hasDraft(draftRef.current) ? "Unsaved changes" : "Saved");
      }
      onSaved?.();
    } catch (err) {
      if (seq === saveSeqRef.current) {
        baseRef.current = confirmedRef.current;
        setBase(confirmedRef.current);
        setSaving(false);
        setError(err instanceof Error ? err.message : "Failed to save settings");
        setStatusText(hasDraft(draftRef.current) ? "Unsaved changes" : "");
      }
    }
  }

  function updateDraftField<K extends "obsidian_vault_path" | "llama_server_url">(
    key: K,
    value: AppSettings[K],
  ) {
    draftSeqRef.current += 1;
    const next: DraftPatch = { ...draftRef.current, top: { ...draftRef.current.top, [key]: value } };
    draftRef.current = next;
    setDraft(next);
    setStatusText("Unsaved changes");
  }

  function updateDraftProvider<K extends keyof ProviderSettings>(key: K, value: ProviderSettings[K]) {
    draftSeqRef.current += 1;
    const next: DraftPatch = {
      ...draftRef.current,
      providers: { ...draftRef.current.providers, [key]: value },
    };
    draftRef.current = next;
    setDraft(next);
    setStatusText("Unsaved changes");
  }

  function updateImmediate(updater: (cur: AppSettings) => AppSettings) {
    const cur = baseRef.current;
    if (cur) void persist(updater(cur), null);
  }

  function updateImmediateProvider<K extends keyof ProviderSettings>(key: K, value: ProviderSettings[K]) {
    updateImmediate((cur) => ({ ...cur, providers: { ...cur.providers, [key]: value } }));
  }

  function handleSaveDraft() {
    const cur = baseRef.current;
    if (!cur) return;
    const snapSeq = draftSeqRef.current;
    void persist(mergeDraft(cur, draftRef.current), snapSeq);
  }

  const effectiveSettings = base ? mergeDraft(base, draft) : null;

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
                height: "48px", padding: "0 16px", borderBottom: "1px solid var(--border-subtle)",
                display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0,
              }}
            >
              <span style={{ fontSize: "14px", fontWeight: 600, color: "var(--text-primary)" }}>Settings</span>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                {statusText && <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>{statusText}</span>}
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
                flex: 1, overflowY: "auto", padding: "14px 16px 20px",
                display: "flex", flexDirection: "column", gap: "12px",
              }}
            >
              {error && (
                <div
                  role="alert"
                  style={{
                    padding: "8px 10px", borderRadius: "6px", fontSize: "12px", color: "var(--state-warn)",
                    border: "1px solid rgba(239, 68, 68, 0.4)", backgroundColor: "rgba(239, 68, 68, 0.1)",
                  }}
                >
                  {error}
                </div>
              )}

              {effectiveSettings && (
                <>
                  <VaultAndLlamaSection
                    settings={effectiveSettings}
                    health={health}
                    saving={saving}
                    onDraftField={updateDraftField}
                    onImmediateChange={updateImmediate}
                    onSaveDraft={handleSaveDraft}
                    onLlamaChanged={() => onSaved?.()}
                    onError={setError}
                  />
                  <ProvidersSection
                    settings={effectiveSettings}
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
