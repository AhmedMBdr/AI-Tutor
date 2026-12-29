import { useCallback } from "react";
import type { VoiceTutorControls } from "../../hooks/useVoiceTutor";
import { useSessionStore } from "../../state/sessionStore";
import type { SessionLanguage } from "../../types/session";
import type { EquationRenderMode } from "../../types/system";
import { ExcalidrawBoard } from "../../whiteboard/ExcalidrawBoard";
import { createExcalidrawAdapter } from "../../whiteboard/excalidraw/excalidrawAdapter";
import { LessonSidebar } from "../LessonSidebar";
import { QuizModeBanner } from "../quiz/QuizModeBanner";
import { QuizPanel } from "../quiz/QuizPanel";
import { TutorHeaderBar } from "./TutorHeaderBar";
import { TutorModeBanners } from "./TutorModeBanners";

export interface LiveTutorLayoutProps {
  voice: VoiceTutorControls;
  onBackToLauncher: () => Promise<void>;
  onEquationModeChange: (nextMode: EquationRenderMode) => Promise<void>;
  onResume: (handoffFilename: string, overrideLanguage?: SessionLanguage) => Promise<void>;
}

export function LiveTutorLayout({
  voice,
  onBackToLauncher,
  onEquationModeChange,
  onResume,
}: LiveTutorLayoutProps) {
  const snapshotMode = useSessionStore((s) => s.snapshot?.mode);
  const activeBranchTitle = useSessionStore((s) => s.activeBranchTitle);
  const quiz = useSessionStore((s) => s.quiz);
  const attachBoard = useSessionStore((s) => s.attachBoard);
  const setPointedElement = useSessionStore((s) => s.setPointedElement);

  const handleApiReady = useCallback(
    (api: Parameters<typeof createExcalidrawAdapter>[0] | null) => {
      attachBoard(api ? createExcalidrawAdapter(api) : null);
    },
    [attachBoard],
  );

  const inBranch = snapshotMode === "branch" || activeBranchTitle !== null;
  const inQuiz = quiz !== null;
  const drawingMode = quiz?.activeItem?.format === "whiteboard_draw";

  return (
    <div
      data-testid="tutor-workspace"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        overflow: "hidden",
        backgroundColor: "var(--bg-app)",
      }}
    >
      <TutorHeaderBar
        onBackToLauncher={onBackToLauncher}
        onEquationModeChange={onEquationModeChange}
      />

      <TutorModeBanners onBackToLauncher={onBackToLauncher} onResume={onResume} />
      <QuizModeBanner />

      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <div
          style={{
            flex: 1,
            minWidth: 0,
            position: "relative",
            backgroundColor: "var(--bg-canvas)",
            borderTop: inBranch
              ? "2px solid var(--accent-branch)"
              : inQuiz
                ? "2px solid var(--accent-quiz)"
                : "none",
          }}
        >
          <ExcalidrawBoard
            onApiReady={handleApiReady}
            onPointerElementChange={setPointedElement}
            drawingMode={drawingMode}
          />
          <QuizPanel />
        </div>
        <LessonSidebar voice={voice} />
      </div>
    </div>
  );
}
