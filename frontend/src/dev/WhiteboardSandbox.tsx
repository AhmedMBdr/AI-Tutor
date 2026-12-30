import { useCallback, useEffect, useRef, useState } from "react";
import { saveBoard } from "../api/boards";
import { fetchSettings, saveSettings } from "../api/system";
import { useSystemStore } from "../state/systemStore";
import type { WhiteboardAction } from "../types/dsl";
import type { EquationRenderMode } from "../types/system";
import type { BoardAdapter } from "../whiteboard/boardAdapter";
import { ExcalidrawBoard } from "../whiteboard/ExcalidrawBoard";
import { createExcalidrawAdapter } from "../whiteboard/excalidraw/excalidrawAdapter";
import { WhiteboardLayoutEngine } from "../whiteboard/layoutEngine";
import { MOCK_LESSONS, type MockLessonId } from "../whiteboard/mockLessons";
import {
  buildFigureDemoActions,
  buildProcessStateActions,
  buildTcpSequenceActions,
  loadSandboxFigure,
} from "./sandboxDemos";
import { SandboxToolbar, type BoardSaveNotice } from "./SandboxToolbar";

let testDrawCount = 0;

function createSandboxEngine(mode: EquationRenderMode): WhiteboardLayoutEngine {
  return new WhiteboardLayoutEngine({
    equationMode: mode,
    loadFigureImage: loadSandboxFigure,
  });
}

export function WhiteboardSandbox() {
  const boardRef = useRef<BoardAdapter | null>(null);
  const engineRef = useRef<WhiteboardLayoutEngine | null>(null);
  const runIdRef = useRef(0);
  if (!engineRef.current) {
    engineRef.current = createSandboxEngine("unicode");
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

  const handleApiReady = useCallback(
    (api: Parameters<typeof createExcalidrawAdapter>[0]) => {
      boardRef.current = createExcalidrawAdapter(api);
    },
    [],
  );

  const applySandboxActions = useCallback(
    async (actions: WhiteboardAction[], notice?: string) => {
      const board = boardRef.current;
      const engine = engineRef.current;
      if (!board || !engine || stepping) return;
      const runId = runIdRef.current;
      setStepping(true);
      try {
        const result = await engine.applyActions(actions);
        if (runId !== runIdRef.current) return;
        board.render(engine.getRenderPayload(), result.newElements.map((el) => el.id));
        setActiveBranchTitle(result.activeBranchTitle);
        setBoardSaveNotice(
          result.warnings.length > 0
            ? { text: result.warnings[0]!, isError: true }
            : notice
              ? { text: notice }
              : null,
        );
      } catch (err) {
        if (runId !== runIdRef.current) return;
        setBoardSaveNotice({
          text: err instanceof Error ? err.message : "Failed to apply action",
          isError: true,
        });
      } finally {
        if (runId === runIdRef.current) setStepping(false);
      }
    },
    [stepping],
  );

  const handleTestDraw = useCallback(() => {
    const idx = testDrawCount++;
    void applySandboxActions([
      { type: "add_node", id: `sample_node_${idx}`, kind: "box", label: `Test Node ${idx + 1}` },
    ]);
  }, [applySandboxActions]);

  const resetSandboxBoard = useCallback((mode: EquationRenderMode) => {
    runIdRef.current += 1;
    setStepping(false);
    engineRef.current = createSandboxEngine(mode);
    boardRef.current?.clearForQuiz();
    setBeatIndex(0);
    setActiveBranchTitle(null);
    setBoardSaveNotice(null);
  }, []);

  const handleResetSandbox = useCallback(
    () => resetSandboxBoard(equationMode),
    [equationMode, resetSandboxBoard],
  );

  const handleDemoChange = useCallback(
    (nextId: MockLessonId) => {
      setDemoId(nextId);
      resetSandboxBoard(equationMode);
    },
    [equationMode, resetSandboxBoard],
  );

  const handleNextBeat = useCallback(async () => {
    const board = boardRef.current;
    const engine = engineRef.current;
    if (!board || !engine || stepping) return;
    const beats = MOCK_LESSONS[demoId].turn.beats;
    if (beatIndex >= beats.length) return;
    const runId = runIdRef.current;
    setStepping(true);
    try {
      const result = await engine.applyBeat(beats[beatIndex]);
      if (runId !== runIdRef.current) return;
      board.render(engine.getRenderPayload(), result.newElements.map((el) => el.id));
      setBeatIndex((prev) => prev + 1);
      setActiveBranchTitle(result.activeBranchTitle);
      setBoardSaveNotice(null);
    } catch (err) {
      if (runId !== runIdRef.current) return;
      setBoardSaveNotice({
        text: err instanceof Error ? err.message : "Failed to apply beat",
        isError: true,
      });
    } finally {
      if (runId === runIdRef.current) setStepping(false);
    }
  }, [beatIndex, demoId, stepping]);

  const handleEquationModeChange = useCallback(async (nextMode: EquationRenderMode) => {
    setEquationMode(nextMode);
    engineRef.current?.setEquationMode(nextMode);
    try {
      const currentSettings = await fetchSettings();
      await saveSettings({ ...currentSettings, equation_render_mode: nextMode });
    } catch {
      setBoardSaveNotice({ text: `Equation mode set to ${nextMode.toUpperCase()} (local only)` });
    }
  }, []);

  const handleSaveBoard = useCallback(async () => {
    const board = boardRef.current;
    if (!board) return;
    const payload = board.serialize();
    const filename = MOCK_LESSONS[demoId].filename;

    if (health?.obsidian_vault.status === "valid") {
      try {
        const saved = await saveBoard(
          filename,
          payload as unknown as Parameters<typeof saveBoard>[1],
        );
        setBoardSaveNotice({ text: `Saved ${saved.filename}` });
      } catch (err) {
        setBoardSaveNotice({
          text: err instanceof Error ? err.message : "Failed to save board",
          isError: true,
        });
      }
      return;
    }

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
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

  const handleTcpSeq = useCallback(
    () => void applySandboxActions(buildTcpSequenceActions(++testDrawCount), "Rendered TCP sequenceDiagram"),
    [applySandboxActions],
  );
  const handleProcState = useCallback(
    () => void applySandboxActions(buildProcessStateActions(++testDrawCount), "Rendered Process stateDiagram-v2"),
    [applySandboxActions],
  );
  const handleFigureDemo = useCallback(
    () => void applySandboxActions(buildFigureDemoActions(++testDrawCount), "Rendered show_figure + highlight + annotate"),
    [applySandboxActions],
  );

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
        onTcpSequenceDemo={handleTcpSeq}
        onProcessStateDemo={handleProcState}
        onFigureDemo={handleFigureDemo}
      />
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        <ExcalidrawBoard onApiReady={handleApiReady} />
      </div>
    </div>
  );
}
