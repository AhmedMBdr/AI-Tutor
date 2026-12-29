import type { VoiceTutorControls } from "../../hooks/useVoiceTutor";
import { useSessionStore } from "../../state/sessionStore";
import type { SessionLanguage } from "../../types/session";
import type { EquationRenderMode } from "../../types/system";
import { ExcalidrawBoard } from "../../whiteboard/ExcalidrawBoard";
import { LessonSidebar } from "../LessonSidebar";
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
  const attachBoardApi = useSessionStore((s) => s.attachBoardApi);
  const setPointedElement = useSessionStore((s) => s.setPointedElement);

  const inBranch = snapshotMode === "branch" || activeBranchTitle !== null;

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

      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <div
          style={{
            flex: 1,
            minWidth: 0,
            position: "relative",
            backgroundColor: "var(--bg-canvas)",
            borderTop: inBranch ? "2px solid var(--accent-branch)" : "none",
          }}
        >
          <ExcalidrawBoard
            onApiReady={attachBoardApi}
            onPointerElementChange={setPointedElement}
          />
        </div>
        <LessonSidebar voice={voice} />
      </div>
    </div>
  );
}
