import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useSystemStore } from "./state/systemStore";
import { usePrepStore } from "./state/prepStore";
import { useSessionStore } from "./state/sessionStore";
import { PrepView } from "./components/PrepView";
import { TutorView } from "./components/TutorView";
import { fetchSettings, saveSettings } from "./api/system";
import { saveBoard } from "./api/boards";
import type { EquationRenderMode } from "./types/system";
import {
  ExcalidrawBoard,
  applySemanticElements,
  type SemanticElementSkeleton,
} from "./whiteboard/ExcalidrawBoard";
import {
  WhiteboardLayoutEngine,
  scrollIfOutsideViewport,
} from "./whiteboard/layoutEngine";
import {
  MOCK_LESSONS,
  MOCK_LESSON_LIST,
  type MockLessonId,
} from "./whiteboard/mockLessons";
import { serializeBoardToExcalidraw } from "./whiteboard/sceneSerializer";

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
  const engineRef = useRef<WhiteboardLayoutEngine | null>(null);
  const runIdRef = useRef(0);
  if (!engineRef.current) {
    engineRef.current = new WhiteboardLayoutEngine();
  }

  const health = useSystemStore((s) => s.health);
  const loading = useSystemStore((s) => s.loading);
  const refreshHealth = useSystemStore((s) => s.refreshHealth);
  const activeView = usePrepStore((s) => s.activeView);
  const activeLesson = usePrepStore((s) => s.activeLesson);
  const setActiveView = usePrepStore((s) => s.setActiveView);
  const clearActiveLesson = usePrepStore((s) => s.clearActiveLesson);
  const sessionSnapshot = useSessionStore((s) => s.snapshot);
  const leaveSession = useSessionStore((s) => s.leaveSession);

  const [demoId, setDemoId] = useState<MockLessonId>("os_paging");
  const [beatIndex, setBeatIndex] = useState(0);
  const [activeBranchTitle, setActiveBranchTitle] = useState<string | null>(null);
  const [equationMode, setEquationMode] = useState<EquationRenderMode>("unicode");
  const [boardSaveNotice, setBoardSaveNotice] = useState<{
    text: string;
    isError?: boolean;
  } | null>(null);
  const [stepping, setStepping] = useState(false);

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  useEffect(() => {
    const mode = health?.equation_render_mode;
    if (mode === "unicode" || mode === "svg") {
      setEquationMode(mode);
      engineRef.current?.setEquationMode(mode);
    }
  }, [health?.equation_render_mode]);

  const handleApiReady = useCallback((api: ExcalidrawImperativeAPI) => {
    apiRef.current = api;
  }, []);

  const handleTestDraw = useCallback(() => {
    if (!apiRef.current) {
      return;
    }
    applySemanticElements(apiRef.current, [createSampleBox()]);
  }, []);

  const currentLesson = MOCK_LESSONS[demoId];
  const totalBeats = currentLesson.turn.beats.length;

  const handleResetSandbox = useCallback(() => {
    runIdRef.current += 1;
    setStepping(false);
    // Replace engine instance so an in-flight applyBeat cannot mutate the new board state.
    engineRef.current = new WhiteboardLayoutEngine({ equationMode });
    apiRef.current?.updateScene({ elements: [] });
    setBeatIndex(0);
    setActiveBranchTitle(null);
    setBoardSaveNotice(null);
  }, [equationMode]);

  const handleDemoChange = useCallback(
    (nextId: MockLessonId) => {
      runIdRef.current += 1;
      setStepping(false);
      setDemoId(nextId);
      engineRef.current = new WhiteboardLayoutEngine({ equationMode });
      apiRef.current?.updateScene({ elements: [] });
      setBeatIndex(0);
      setActiveBranchTitle(null);
      setBoardSaveNotice(null);
    },
    [equationMode],
  );

  const handleNextBeat = useCallback(async () => {
    const api = apiRef.current;
    const engine = engineRef.current;
    if (!api || !engine || stepping) {
      return;
    }
    const beats = MOCK_LESSONS[demoId].turn.beats;
    if (beatIndex >= beats.length) {
      return;
    }
    const runId = runIdRef.current;
    setStepping(true);
    try {
      const result = await engine.applyBeat(beats[beatIndex]);
      if (runId !== runIdRef.current) {
        return;
      }
      if (result.filesToAdd.length > 0 && typeof api.addFiles === "function") {
        api.addFiles(result.filesToAdd);
      }
      api.updateScene({ elements: result.elements });
      if (
        typeof api.getAppState === "function" &&
        typeof api.scrollToContent === "function"
      ) {
        scrollIfOutsideViewport(api, result.newElements);
      }
      setBeatIndex((prev) => prev + 1);
      setActiveBranchTitle(result.activeBranchTitle);
      setBoardSaveNotice(null);
    } catch (err) {
      if (runId !== runIdRef.current) {
        return;
      }
      setBoardSaveNotice({
        text: err instanceof Error ? err.message : "Failed to apply beat",
        isError: true,
      });
    } finally {
      if (runId === runIdRef.current) {
        setStepping(false);
      }
    }
  }, [beatIndex, demoId, stepping]);

  const handleEquationModeChange = useCallback(
    async (nextMode: EquationRenderMode) => {
      setEquationMode(nextMode);
      engineRef.current?.setEquationMode(nextMode);
      try {
        const currentSettings = await fetchSettings();
        await saveSettings({
          ...currentSettings,
          equation_render_mode: nextMode,
        });
      } catch {
        setBoardSaveNotice({
          text: `Equation mode set to ${nextMode.toUpperCase()} (local only)`,
        });
      }
    },
    [],
  );

  const handleSaveBoard = useCallback(async () => {
    const api = apiRef.current;
    if (!api) {
      return;
    }
    const elements = api.getSceneElements();
    const appState = typeof api.getAppState === "function" ? api.getAppState() : {};
    const files = typeof api.getFiles === "function" ? api.getFiles() : {};
    const payload = serializeBoardToExcalidraw(elements, appState, files);
    const filename = MOCK_LESSONS[demoId].filename;

    if (health?.obsidian_vault.status === "valid") {
      try {
        const saved = await saveBoard(filename, payload);
        setBoardSaveNotice({ text: `Saved ${saved.filename}` });
      } catch (err) {
        setBoardSaveNotice({
          text: err instanceof Error ? err.message : "Failed to save board",
          isError: true,
        });
      }
      return;
    }

    // Fallback when Obsidian vault is unconfigured: trigger browser JSON download.
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setBoardSaveNotice({ text: `Downloaded ${filename}` });
  }, [demoId, health?.obsidian_vault.status]);

  const isOnline = health?.backend_status === "ok";
  const llamaReady = health?.llama_server.status === "ok";
  const sttEnReady = health?.stt?.en?.status === "ready";
  const isTutorVisible =
    activeView === "tutor" || (activeView === "whiteboard" && activeLesson !== null);
  const isSandboxVisible = activeView === "whiteboard" && activeLesson === null;
  const displayLang = sessionSnapshot?.language ?? activeLesson?.language ?? "en";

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
              aria-selected={isSandboxVisible}
              onClick={() => {
                leaveSession();
                clearActiveLesson();
                setActiveView("whiteboard");
              }}
              style={{
                height: "24px",
                padding: "0 10px",
                borderRadius: "5px",
                border: "none",
                backgroundColor: isSandboxVisible
                  ? "var(--bg-elevated)"
                  : "transparent",
                color: isSandboxVisible
                  ? "var(--text-primary)"
                  : "var(--text-secondary)",
                fontSize: "12px",
                fontWeight: isSandboxVisible ? 600 : 500,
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
            <button
              type="button"
              role="tab"
              aria-selected={isTutorVisible}
              onClick={() => setActiveView("tutor")}
              style={{
                height: "24px",
                padding: "0 10px",
                borderRadius: "5px",
                border: "none",
                backgroundColor: isTutorVisible
                  ? "var(--bg-elevated)"
                  : "transparent",
                color: isTutorVisible
                  ? "var(--text-primary)"
                  : "var(--text-secondary)",
                fontSize: "12px",
                fontWeight: isTutorVisible ? 600 : 500,
                cursor: "pointer",
              }}
            >
              Live Tutor
            </button>
          </div>
          <span
            data-testid="top-bar-lang-pill"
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
            {displayLang === "ar-EG" ? "ar-EG" : "EN"}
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
              {activeLesson.title} · {displayLang === "ar-EG" ? "ar-EG" : "EN"}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          {isSandboxVisible && (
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

      {isSandboxVisible && (
        <div
          data-testid="sandbox-toolbar"
          style={{
            height: "36px",
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            gap: "8px",
            padding: "0 16px",
            backgroundColor: "var(--bg-surface)",
            borderBottom: "1px solid var(--border-subtle)",
            fontSize: "12px",
          }}
        >
          <select
            aria-label="Demo lesson"
            value={demoId}
            onChange={(e) => handleDemoChange(e.target.value as MockLessonId)}
            style={{
              height: "24px",
              padding: "0 8px",
              borderRadius: "5px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
              fontSize: "12px",
            }}
          >
            {MOCK_LESSON_LIST.map((lesson) => (
              <option key={lesson.id} value={lesson.id}>
                {lesson.title}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => void handleNextBeat()}
            disabled={stepping || beatIndex >= totalBeats}
            style={{
              height: "24px",
              padding: "0 10px",
              borderRadius: "5px",
              border: "none",
              backgroundColor:
                beatIndex >= totalBeats ? "var(--bg-elevated)" : "var(--accent-main)",
              color:
                beatIndex >= totalBeats ? "var(--text-secondary)" : "#FFFFFF",
              fontSize: "12px",
              fontWeight: 600,
              cursor:
                stepping || beatIndex >= totalBeats ? "not-allowed" : "pointer",
            }}
          >
            Next Beat ({beatIndex}/{totalBeats})
          </button>

          <button
            type="button"
            onClick={handleResetSandbox}
            style={{
              height: "24px",
              padding: "0 8px",
              borderRadius: "5px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
              fontSize: "12px",
              cursor: "pointer",
            }}
          >
            Reset
          </button>

          <div
            role="group"
            aria-label="Equation render mode"
            style={{
              display: "inline-flex",
              alignItems: "center",
              padding: "2px",
              borderRadius: "6px",
              backgroundColor: "var(--bg-app)",
              border: "1px solid var(--border-subtle)",
              gap: "2px",
            }}
          >
            <button
              type="button"
              aria-pressed={equationMode === "unicode"}
              onClick={() => void handleEquationModeChange("unicode")}
              style={{
                height: "20px",
                padding: "0 8px",
                borderRadius: "4px",
                border: "none",
                backgroundColor:
                  equationMode === "unicode" ? "var(--bg-elevated)" : "transparent",
                color:
                  equationMode === "unicode"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                fontSize: "11px",
                fontWeight: equationMode === "unicode" ? 600 : 500,
                cursor: "pointer",
              }}
            >
              Eq: Unicode
            </button>
            <button
              type="button"
              aria-pressed={equationMode === "svg"}
              onClick={() => void handleEquationModeChange("svg")}
              style={{
                height: "20px",
                padding: "0 8px",
                borderRadius: "4px",
                border: "none",
                backgroundColor:
                  equationMode === "svg" ? "var(--bg-elevated)" : "transparent",
                color:
                  equationMode === "svg"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                fontSize: "11px",
                fontWeight: equationMode === "svg" ? 600 : 500,
                cursor: "pointer",
              }}
            >
              SVG
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleSaveBoard()}
            style={{
              height: "24px",
              padding: "0 10px",
              borderRadius: "5px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
              fontSize: "12px",
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            Save Board
          </button>

          {activeBranchTitle && (
            <span
              data-testid="branch-badge"
              style={{
                display: "inline-flex",
                alignItems: "center",
                height: "22px",
                padding: "0 8px",
                borderRadius: "999px",
                backgroundColor: "rgba(245, 158, 11, 0.16)",
                border: "1px solid var(--accent-branch)",
                color: "var(--accent-branch)",
                fontSize: "11px",
                fontWeight: 600,
              }}
            >
              Branch: {activeBranchTitle}
            </span>
          )}

          {boardSaveNotice && (
            <span
              data-testid="board-save-notice"
              style={{
                marginLeft: "auto",
                fontSize: "11px",
                color: boardSaveNotice.isError
                  ? "var(--state-warn)"
                  : "var(--text-secondary)",
              }}
            >
              {boardSaveNotice.text}
            </span>
          )}
        </div>
      )}

      <main
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          backgroundColor: "var(--bg-canvas)",
        }}
      >
        {isTutorVisible ? (
          <TutorView />
        ) : activeView === "whiteboard" ? (
          <ExcalidrawBoard onApiReady={handleApiReady} />
        ) : (
          <PrepView />
        )}
      </main>
    </div>
  );
}
