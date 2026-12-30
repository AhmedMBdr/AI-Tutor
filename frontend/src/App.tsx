import { useEffect, type CSSProperties } from "react";
import { RefreshCw } from "lucide-react";
import { useSystemStore } from "./state/systemStore";
import { usePrepStore } from "./state/prepStore";
import { useSessionStore } from "./state/sessionStore";
import { PrepView } from "./components/PrepView";
import { TutorView } from "./components/TutorView";
import { SettingsPopover } from "./components/settings/SettingsPopover";
import { WhiteboardSandbox } from "./dev/WhiteboardSandbox";

function tabButtonStyle(active: boolean): CSSProperties {
  return {
    height: "24px",
    padding: "0 10px",
    borderRadius: "5px",
    border: "none",
    backgroundColor: active ? "var(--bg-elevated)" : "transparent",
    color: active ? "var(--text-primary)" : "var(--text-secondary)",
    fontSize: "12px",
    fontWeight: active ? 600 : 500,
    cursor: "pointer",
  };
}

const statusBadgeStyle: CSSProperties = {
  fontSize: "11px",
  padding: "3px 8px",
  borderRadius: "999px",
  backgroundColor: "var(--bg-surface)",
  border: "1px solid var(--border-subtle)",
  fontFamily: "var(--font-mono)",
};

const pillBase: CSSProperties = {
  fontSize: "11px",
  padding: "2px 8px",
  borderRadius: "999px",
};

const shellStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  height: "100vh",
  width: "100vw",
  overflow: "hidden",
  backgroundColor: "var(--bg-app)",
  color: "var(--text-primary)",
};

const headerStyle: CSSProperties = {
  height: "48px",
  flexShrink: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "0 16px",
  backgroundColor: "var(--bg-app)",
  borderBottom: "1px solid var(--border-subtle)",
  gap: "12px",
};

export default function App() {
  const health = useSystemStore((s) => s.health);
  const loading = useSystemStore((s) => s.loading);
  const refreshHealth = useSystemStore((s) => s.refreshHealth);
  const activeView = usePrepStore((s) => s.activeView);
  const activeLesson = usePrepStore((s) => s.activeLesson);
  const setActiveView = usePrepStore((s) => s.setActiveView);
  const clearActiveLesson = usePrepStore((s) => s.clearActiveLesson);
  const sessionSnapshot = useSessionStore((s) => s.snapshot);
  const leaveSession = useSessionStore((s) => s.leaveSession);

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  const isOnline = health?.backend_status === "ok";
  const llamaReady = health?.llama_server.status === "ok";
  const sttEnReady = health?.stt?.en?.status === "ready";
  const isTutorVisible =
    activeView === "tutor" || (activeView === "whiteboard" && activeLesson !== null);
  const isSandboxVisible = activeView === "whiteboard" && activeLesson === null;
  const displayLang = sessionSnapshot?.language ?? activeLesson?.language ?? "en";
  const langLabel = displayLang === "ar-EG" ? "ar-EG" : "EN";

  return (
    <div style={shellStyle}>
      <header style={headerStyle}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <h1 style={{ margin: 0, fontSize: "16px", fontWeight: 600, letterSpacing: "-0.01em", color: "var(--text-primary)" }}>
            Local AI CS Tutor
          </h1>
          <div
            role="tablist"
            aria-label="Workspace view"
            style={{ display: "inline-flex", padding: "2px", borderRadius: "7px", backgroundColor: "var(--bg-surface)", border: "1px solid var(--border-subtle)", gap: "2px" }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isSandboxVisible}
              onClick={() => { leaveSession(); clearActiveLesson(); setActiveView("whiteboard"); }}
              style={tabButtonStyle(isSandboxVisible)}
            >
              Whiteboard
            </button>
            <button type="button" role="tab" aria-selected={activeView === "prep"} onClick={() => setActiveView("prep")} style={tabButtonStyle(activeView === "prep")}>
              Prep Lecture
            </button>
            <button type="button" role="tab" aria-selected={isTutorVisible} onClick={() => setActiveView("tutor")} style={tabButtonStyle(isTutorVisible)}>
              Live Tutor
            </button>
          </div>
          <span
            data-testid="top-bar-lang-pill"
            style={{ ...pillBase, fontWeight: 600, backgroundColor: "var(--bg-elevated)", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            {langLabel}
          </span>
          {activeLesson && (
            <span
              style={{
                ...pillBase,
                fontWeight: 500,
                backgroundColor: "rgba(79, 140, 255, 0.14)",
                border: "1px solid var(--accent-main)",
                color: "var(--text-primary)",
                maxWidth: "240px",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {activeLesson.title} · {langLabel}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <SettingsPopover onSaved={() => void refreshHealth()} />

          <button
            type="button"
            onClick={() => void refreshHealth()}
            disabled={loading}
            aria-label="Refresh health"
            title="Refresh health"
            style={{
              height: "28px",
              width: "28px",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              borderRadius: "6px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-surface)",
              color: "var(--text-secondary)",
              cursor: loading ? "wait" : "pointer",
            }}
          >
            <RefreshCw size={14} />
          </button>

          <span style={{ ...statusBadgeStyle, color: "var(--text-secondary)" }}>
            llama-server: {llamaReady ? "ready" : "offline"}
          </span>

          <span style={{ ...statusBadgeStyle, color: sttEnReady ? "var(--text-secondary)" : "var(--accent-branch)" }}>
            STT: small.en
          </span>

          <div
            data-testid="health-pill"
            data-status={isOnline ? "online" : "offline"}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              height: "28px",
              padding: "0 10px",
              borderRadius: "999px",
              backgroundColor: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              fontSize: "12px",
              fontWeight: 500,
              color: "var(--text-primary)",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: "8px",
                height: "8px",
                borderRadius: "999px",
                backgroundColor: isOnline ? "var(--state-listening)" : "var(--state-warn)",
              }}
            />
            {isOnline ? "Backend Online" : "Backend Offline"}
          </div>
        </div>
      </header>

      <main style={{ flex: 1, minHeight: 0, position: "relative", backgroundColor: "var(--bg-canvas)" }}>
        {isTutorVisible ? <TutorView /> : activeView === "whiteboard" ? <WhiteboardSandbox /> : <PrepView />}
      </main>
    </div>
  );
}
