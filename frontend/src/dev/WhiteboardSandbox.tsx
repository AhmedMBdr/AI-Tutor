import { useCallback, useEffect, useRef, useState } from "react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useSystemStore } from "../state/systemStore";
import { fetchSettings, saveSettings } from "../api/system";
import { saveBoard } from "../api/boards";
import type { EquationRenderMode } from "../types/system";
import {
  ExcalidrawBoard,
  applySemanticElements,
  type SemanticElementSkeleton,
} from "../whiteboard/ExcalidrawBoard";
import {
  WhiteboardLayoutEngine,
  scrollIfOutsideViewport,
} from "../whiteboard/layoutEngine";
import { MOCK_LESSONS, type MockLessonId } from "../whiteboard/mockLessons";
import { serializeBoardToExcalidraw } from "../whiteboard/sceneSerializer";
import { SandboxToolbar, type BoardSaveNotice } from "./SandboxToolbar";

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

export function WhiteboardSandbox() {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const engineRef = useRef<WhiteboardLayoutEngine | null>(null);
  const runIdRef = useRef(0);
  if (!engineRef.current) {
    engineRef.current = new WhiteboardLayoutEngine();
  }

  const health = useSystemStore((s) => s.health);

  const [demoId, setDemoId] = useState<MockLessonId>("os_paging");
  const [beatIndex, setBeatIndex] = useState(0);
  const [activeBranchTitle, setActiveBranchTitle] = useState<string | null>(null);
  const [equationMode, setEquationMode] = useState<EquationRenderMode>("unicode");
  const [boardSaveNotice, setBoardSaveNotice] = useState<BoardSaveNotice | null>(null);
  const [stepping, setStepping] = useState(false);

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

  const resetSandboxBoard = useCallback((mode: EquationRenderMode) => {
    runIdRef.current += 1;
    setStepping(false);
    // Replace engine instance so an in-flight applyBeat cannot mutate the new board state.
    engineRef.current = new WhiteboardLayoutEngine({ equationMode: mode });
    apiRef.current?.updateScene({ elements: [] });
    setBeatIndex(0);
    setActiveBranchTitle(null);
    setBoardSaveNotice(null);
  }, []);

  const handleResetSandbox = useCallback(() => {
    resetSandboxBoard(equationMode);
  }, [equationMode, resetSandboxBoard]);

  const handleDemoChange = useCallback(
    (nextId: MockLessonId) => {
      setDemoId(nextId);
      resetSandboxBoard(equationMode);
    },
    [equationMode, resetSandboxBoard],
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

  const handleEquationModeChange = useCallback(async (nextMode: EquationRenderMode) => {
    setEquationMode(nextMode);
    engineRef.current?.setEquationMode(nextMode);
    try {
      const currentSettings = await fetchSettings();
      await saveSettings({ ...currentSettings, equation_render_mode: nextMode });
    } catch {
      setBoardSaveNotice({
        text: `Equation mode set to ${nextMode.toUpperCase()} (local only)`,
      });
    }
  }, []);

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

  const totalBeats = MOCK_LESSONS[demoId].turn.beats.length;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", width: "100%" }}>
      <SandboxToolbar
        demoId={demoId}
        beatIndex={beatIndex}
        totalBeats={totalBeats}
        stepping={stepping}
        equationMode={equationMode}
        activeBranchTitle={activeBranchTitle}
        boardSaveNotice={boardSaveNotice}
        onDemoChange={handleDemoChange}
        onNextBeat={() => void handleNextBeat()}
        onReset={handleResetSandbox}
        onEquationModeChange={(mode) => void handleEquationModeChange(mode)}
        onSaveBoard={() => void handleSaveBoard()}
        onTestDraw={handleTestDraw}
      />
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        <ExcalidrawBoard onApiReady={handleApiReady} />
      </div>
    </div>
  );
}
