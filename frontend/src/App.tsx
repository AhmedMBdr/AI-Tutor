import { useCallback, useEffect, useRef } from "react";
import { RefreshCw } from "lucide-react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useSystemStore } from "./state/systemStore";
import { usePrepStore } from "./state/prepStore";
import { PrepView } from "./components/PrepView";
import {
  ExcalidrawBoard,
  applySemanticElements,
  type SemanticElementSkeleton,
} from "./whiteboard/ExcalidrawBoard";

let testDrawCount = 0;

function createSampleBox(): SemanticElementSkeleton {
  const idx = testDrawCount++;
  const semanticId = `sample_node_${idx}`;
  return {
    type: "rectangle",
    id: semanticId,
    x: 80 + (idx % 4) * 240,
    y: 80 + Math.floor(idx / 4) * 120,
    width: 200,
    height: 80,
    strokeColor: "#4F8CFF",
    // Logical light fill inverts to dark --bg-elevated under Excalidraw's dark theme filter.
    backgroundColor: "#E1E9F6",
    fillStyle: "solid",
    label: { text: `Test Node ${idx + 1}` },
    customData: {
      semanticId,
      label: `Test Node ${idx + 1}`,
      kind: "box",
    },
  };
}

export default function App() {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const health = useSystemStore((s) => s.health);
  const loading = useSystemStore((s) => s.loading);
  const refreshHealth = useSystemStore((s) => s.refreshHealth);
  const activeView = usePrepStore((s) => s.activeView);
  const activeLesson = usePrepStore((s) => s.activeLesson);
  const setActiveView = usePrepStore((s) => s.setActiveView);

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  const handleApiReady = useCallback((api: ExcalidrawImperativeAPI) => {
    apiRef.current = api;
  }, []);

  const handleTestDraw = useCallback(() => {
    if (!apiRef.current) {
      return;
    }
    applySemanticElements(apiRef.current, [createSampleBox()]);
  }, []);

  const isOnline = health?.backend_status === "ok";
  const llamaReady = health?.llama_server.status === "ok";
  const sttEnReady = health?.stt?.en?.status === "ready";

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100vh",
        width: "100vw",
        overflow: "hidden",
        backgroundColor: "var(--bg-app)",
        color: "var(--text-primary)",
      }}
    >
      <header
        style={{
          height: "48px",
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 16px",
          backgroundColor: "var(--bg-app)",
          borderBottom: "1px solid var(--border-subtle)",
          gap: "12px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <h1
            style={{
              margin: 0,
              fontSize: "16px",
              fontWeight: 600,
              letterSpacing: "-0.01em",
              color: "var(--text-primary)",
            }}
          >
            Local AI CS Tutor
          </h1>
          <div
            role="tablist"
            aria-label="Workspace view"
            style={{
              display: "inline-flex",
              padding: "2px",
              borderRadius: "7px",
              backgroundColor: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              gap: "2px",
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeView === "whiteboard"}
              onClick={() => setActiveView("whiteboard")}
              style={{
                height: "24px",
                padding: "0 10px",
                borderRadius: "5px",
                border: "none",
                backgroundColor:
                  activeView === "whiteboard" ? "var(--bg-elevated)" : "transparent",
                color:
                  activeView === "whiteboard"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                fontSize: "12px",
                fontWeight: activeView === "whiteboard" ? 600 : 500,
                cursor: "pointer",
              }}
            >
              Whiteboard
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeView === "prep"}
              onClick={() => setActiveView("prep")}
              style={{
                height: "24px",
                padding: "0 10px",
                borderRadius: "5px",
                border: "none",
                backgroundColor:
                  activeView === "prep" ? "var(--bg-elevated)" : "transparent",
                color:
                  activeView === "prep"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                fontSize: "12px",
                fontWeight: activeView === "prep" ? 600 : 500,
                cursor: "pointer",
              }}
            >
              Prep Lecture
            </button>
          </div>
          <span
            style={{
              fontSize: "11px",
              fontWeight: 600,
              padding: "2px 8px",
              borderRadius: "999px",
              backgroundColor: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            {activeLesson?.language === "ar-EG" ? "ar-EG" : "EN"}
          </span>
          {activeLesson && (
            <span
              style={{
                fontSize: "11px",
                fontWeight: 500,
                padding: "2px 8px",
                borderRadius: "999px",
                backgroundColor: "rgba(79, 140, 255, 0.14)",
                border: "1px solid var(--accent-main)",
                color: "var(--text-primary)",
                maxWidth: "240px",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {activeLesson.title} · {activeLesson.language === "ar-EG" ? "ar-EG" : "EN"}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          {activeView === "whiteboard" && (
            <button
              type="button"
              onClick={handleTestDraw}
              style={{
                height: "28px",
                padding: "0 10px",
                borderRadius: "6px",
                border: "1px solid var(--border-subtle)",
                backgroundColor: "var(--bg-surface)",
                color: "var(--text-primary)",
                fontSize: "12px",
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Test Draw
            </button>
          )}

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

          <span
            style={{
              fontSize: "11px",
              padding: "3px 8px",
              borderRadius: "999px",
              backgroundColor: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
              fontFamily: "var(--font-mono)",
            }}
          >
            llama-server: {llamaReady ? "ready" : "offline"}
          </span>

          <span
            style={{
              fontSize: "11px",
              padding: "3px 8px",
              borderRadius: "999px",
              backgroundColor: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: sttEnReady ? "var(--text-secondary)" : "var(--accent-branch)",
              fontFamily: "var(--font-mono)",
            }}
          >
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
                backgroundColor: isOnline
                  ? "var(--state-listening)"
                  : "var(--state-warn)",
              }}
            />
            {isOnline ? "Backend Online" : "Backend Offline"}
          </div>
        </div>
      </header>

      <main
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          backgroundColor: "var(--bg-canvas)",
        }}
      >
        {activeView === "whiteboard" ? (
          <ExcalidrawBoard onApiReady={handleApiReady} />
        ) : (
          <PrepView />
        )}
      </main>
    </div>
  );
}
