import type { CSSProperties } from "react";
import { endSessionWithReflection } from "../../state/reflectionStore";
import { useSessionStore } from "../../state/sessionStore";
import type { SessionLanguage } from "../../types/session";

const BANNER_BASE_STYLE: CSSProperties = {
  height: "32px",
  flexShrink: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "0 14px",
  fontSize: "12.5px",
  color: "var(--text-primary)",
};

export interface TutorModeBannersProps {
  onBackToLauncher: () => Promise<void>;
  onResume: (handoffFilename: string, overrideLanguage?: SessionLanguage) => Promise<void>;
}

export function TutorModeBanners({ onBackToLauncher, onResume }: TutorModeBannersProps) {
  const snapshot = useSessionStore((s) => s.snapshot);
  const quiz = useSessionStore((s) => s.quiz);
  const activeBranchTitle = useSessionStore((s) => s.activeBranchTitle);
  const lastHandoff = useSessionStore((s) => s.lastHandoff);
  const lastError = useSessionStore((s) => s.lastError);

  const clearLastError = useSessionStore((s) => s.clearLastError);
  const advanceToNextObjective = useSessionStore((s) => s.advanceToNextObjective);
  const endSession = useSessionStore((s) => s.endSession);
  const returnFromBranch = useSessionStore((s) => s.returnFromBranch);
  const startQuiz = useSessionStore((s) => s.startQuiz);

  const inBranch = snapshot?.mode === "branch" || activeBranchTitle !== null;
  const branchTitle = activeBranchTitle ?? snapshot?.active_branch?.title ?? "Side Topic";
  const endedHandoffName =
    lastHandoff?.handoff_filename ?? snapshot?.last_handoff_filename ?? null;
  const hasNextObjective =
    snapshot !== null && snapshot.current_objective_index + 1 < snapshot.total_objectives;

  return (
    <>
      {inBranch && (
        <div
          data-testid="branch-mode-banner"
          style={{
            ...BANNER_BASE_STYLE,
            backgroundColor: "rgba(245, 158, 11, 0.14)",
            borderBottom: "1px solid var(--accent-branch)",
          }}
        >
          <span>
            Main: {snapshot?.current_objective_title ?? "Lesson"} › Branch: {branchTitle}
          </span>
          <button
            type="button"
            onClick={returnFromBranch}
            style={{
              height: "22px",
              padding: "0 10px",
              borderRadius: "5px",
              border: "none",
              backgroundColor: "var(--accent-branch)",
              color: "#0F1117",
              fontSize: "11.5px",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            Return to Main
          </button>
        </div>
      )}

      {!inBranch && quiz === null && snapshot?.mode === "objective_complete" && (
        <div
          data-testid="objective-complete-banner"
          style={{
            ...BANNER_BASE_STYLE,
            backgroundColor: "rgba(34, 197, 94, 0.12)",
            borderBottom: "1px solid var(--state-listening)",
          }}
        >
          <span>
            Objective {snapshot.current_objective_number} Complete — Board saved
          </span>
          <div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <button
              type="button"
              onClick={() => startQuiz()}
              style={{
                height: "22px",
                padding: "0 10px",
                borderRadius: "5px",
                border: "none",
                backgroundColor: "var(--accent-quiz)",
                color: "#FFFFFF",
                fontSize: "11.5px",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Start Quiz
            </button>
            <button
              type="button"
              onClick={() =>
                hasNextObjective
                  ? advanceToNextObjective()
                  : endSessionWithReflection(endSession)
              }
              style={{
                height: "22px",
                padding: "0 10px",
                borderRadius: "5px",
                border: "none",
                backgroundColor: "var(--state-listening)",
                color: "#0F1117",
                fontSize: "11.5px",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              {hasNextObjective
                ? `Continue to Objective ${snapshot.current_objective_number + 1}`
                : "Finish Session"}
            </button>
          </div>
        </div>
      )}

      {snapshot?.mode === "ended" && (
        <div
          data-testid="session-ended-banner"
          style={{
            ...BANNER_BASE_STYLE,
            backgroundColor: "var(--bg-elevated)",
            borderBottom: "1px solid var(--border-subtle)",
            fontSize: "12px",
          }}
        >
          <span>
            Session saved to AI-Tutor/sessions/{endedHandoffName ?? "handoff.md"}
          </span>
          <div style={{ display: "inline-flex", gap: "6px" }}>
            {endedHandoffName && (
              <button
                type="button"
                onClick={() => void onResume(endedHandoffName)}
                style={{
                  height: "22px",
                  padding: "0 9px",
                  borderRadius: "5px",
                  border: "none",
                  backgroundColor: "var(--accent-main)",
                  color: "#FFFFFF",
                  fontSize: "11.5px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Resume Session
              </button>
            )}
            <button
              type="button"
              onClick={() => void onBackToLauncher()}
              style={{
                height: "22px",
                padding: "0 9px",
                borderRadius: "5px",
                border: "1px solid var(--border-subtle)",
                backgroundColor: "var(--bg-surface)",
                color: "var(--text-primary)",
                fontSize: "11.5px",
                cursor: "pointer",
              }}
            >
              Back to Lectures
            </button>
          </div>
        </div>
      )}

      {lastError && (
        <div
          data-testid="tutor-error-banner"
          style={{
            minHeight: "30px",
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "4px 14px",
            backgroundColor: "rgba(239, 68, 68, 0.14)",
            borderBottom: "1px solid var(--state-warn)",
            fontSize: "12px",
            color: "var(--text-primary)",
          }}
        >
          <span>{lastError}</span>
          <button
            type="button"
            onClick={clearLastError}
            style={{
              border: "none",
              background: "transparent",
              color: "var(--text-primary)",
              fontSize: "11.5px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}
