import type { CSSProperties } from "react";
import type { EquationRenderMode } from "../types/system";
import { MOCK_LESSON_LIST, type MockLessonId } from "../whiteboard/mockLessons";

export interface BoardSaveNotice {
  text: string;
  isError?: boolean;
}

export interface SandboxToolbarProps {
  demoId: MockLessonId;
  beatIndex: number;
  totalBeats: number;
  stepping: boolean;
  equationMode: EquationRenderMode;
  activeBranchTitle: string | null;
  boardSaveNotice: BoardSaveNotice | null;
  onDemoChange: (nextId: MockLessonId) => void;
  onNextBeat: () => void;
  onReset: () => void;
  onEquationModeChange: (mode: EquationRenderMode) => void;
  onSaveBoard: () => void;
  onTestDraw: () => void;
  onTcpSequenceDemo?: () => void;
  onProcessStateDemo?: () => void;
  onFigureDemo?: () => void;
}

const toolbarControlStyle: CSSProperties = {
  height: "24px",
  padding: "0 10px",
  borderRadius: "5px",
  border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-elevated)",
  color: "var(--text-primary)",
  fontSize: "12px",
  cursor: "pointer",
};

function modeButtonStyle(active: boolean): CSSProperties {
  return {
    height: "20px",
    padding: "0 8px",
    borderRadius: "4px",
    border: "none",
    backgroundColor: active ? "var(--bg-elevated)" : "transparent",
    color: active ? "var(--text-primary)" : "var(--text-secondary)",
    fontSize: "11px",
    fontWeight: active ? 600 : 500,
    cursor: "pointer",
  };
}

export function SandboxToolbar({
  demoId,
  beatIndex,
  totalBeats,
  stepping,
  equationMode,
  activeBranchTitle,
  boardSaveNotice,
  onDemoChange,
  onNextBeat,
  onReset,
  onEquationModeChange,
  onSaveBoard,
  onTestDraw,
  onTcpSequenceDemo,
  onProcessStateDemo,
  onFigureDemo,
}: SandboxToolbarProps) {
  const isComplete = beatIndex >= totalBeats;

  return (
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
        onChange={(e) => onDemoChange(e.target.value as MockLessonId)}
        style={{
          ...toolbarControlStyle,
          padding: "0 8px",
          cursor: "default",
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
        onClick={onNextBeat}
        disabled={stepping || isComplete}
        style={{
          height: "24px",
          padding: "0 10px",
          borderRadius: "5px",
          border: "none",
          backgroundColor: isComplete ? "var(--bg-elevated)" : "var(--accent-main)",
          color: isComplete ? "var(--text-secondary)" : "#FFFFFF",
          fontSize: "12px",
          fontWeight: 600,
          cursor: stepping || isComplete ? "not-allowed" : "pointer",
        }}
      >
        Next Beat ({beatIndex}/{totalBeats})
      </button>

      <button
        type="button"
        onClick={onReset}
        style={{ ...toolbarControlStyle, padding: "0 8px" }}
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
          onClick={() => onEquationModeChange("unicode")}
          style={modeButtonStyle(equationMode === "unicode")}
        >
          Eq: Unicode
        </button>
        <button
          type="button"
          aria-pressed={equationMode === "svg"}
          onClick={() => onEquationModeChange("svg")}
          style={modeButtonStyle(equationMode === "svg")}
        >
          SVG
        </button>
      </div>

      <button
        type="button"
        onClick={onSaveBoard}
        style={{ ...toolbarControlStyle, fontWeight: 500 }}
      >
        Save Board
      </button>

      <button
        type="button"
        onClick={onTestDraw}
        style={{ ...toolbarControlStyle, fontWeight: 500 }}
      >
        Test Draw
      </button>

      {onTcpSequenceDemo && (
        <button type="button" onClick={onTcpSequenceDemo} disabled={stepping} style={toolbarControlStyle}>
          TCP Seq
        </button>
      )}
      {onProcessStateDemo && (
        <button type="button" onClick={onProcessStateDemo} disabled={stepping} style={toolbarControlStyle}>
          Proc State
        </button>
      )}
      {onFigureDemo && (
        <button type="button" onClick={onFigureDemo} disabled={stepping} style={toolbarControlStyle}>
          Figure Demo
        </button>
      )}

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
  );
}
