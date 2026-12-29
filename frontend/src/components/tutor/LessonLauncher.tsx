import { usePrepStore } from "../../state/prepStore";
import { useSessionStore } from "../../state/sessionStore";
import type { SessionHandoffMeta, SessionLanguage } from "../../types/session";
import { HandoffCardList } from "./HandoffCardList";

export interface LessonLauncherProps {
  handoffs: SessionHandoffMeta[];
  loadingHandoffs: boolean;
  launcherError: string | null;
  onStartLecture: (slug: string, language: SessionLanguage) => Promise<void>;
  onResume: (handoffFilename: string, overrideLanguage?: SessionLanguage) => Promise<void>;
}

export function LessonLauncher({
  handoffs,
  loadingHandoffs,
  launcherError,
  onStartLecture,
  onResume,
}: LessonLauncherProps) {
  const lectures = usePrepStore((s) => s.lectures);
  const loadingLectures = usePrepStore((s) => s.loadingLectures);
  const lastError = useSessionStore((s) => s.lastError);
  const clearLastError = useSessionStore((s) => s.clearLastError);

  return (
    <div
      data-testid="tutor-launcher"
      style={{
        height: "100%",
        overflowY: "auto",
        padding: "24px 16px",
        backgroundColor: "var(--bg-app)",
      }}
    >
      <div
        style={{
          maxWidth: "760px",
          margin: "0 auto",
          display: "flex",
          flexDirection: "column",
          gap: "20px",
        }}
      >
        <div>
          <h2
            style={{
              margin: "0 0 4px 0",
              fontSize: "18px",
              fontWeight: 600,
              color: "var(--text-primary)",
            }}
          >
            Start or Resume Live Session
          </h2>
          <p style={{ margin: 0, fontSize: "13px", color: "var(--text-secondary)" }}>
            Resume a saved Obsidian handoff in one click or start a prepared lecture.
          </p>
        </div>

        {(launcherError || lastError) && (
          <div
            data-testid="tutor-error-banner"
            style={{
              padding: "8px 12px",
              borderRadius: "6px",
              backgroundColor: "rgba(239, 68, 68, 0.14)",
              border: "1px solid var(--state-warn)",
              color: "var(--text-primary)",
              fontSize: "12.5px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "8px",
            }}
          >
            <span>{lastError ?? launcherError}</span>
            {lastError && (
              <button
                type="button"
                onClick={clearLastError}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--text-primary)",
                  cursor: "pointer",
                  fontSize: "12px",
                }}
              >
                Dismiss
              </button>
            )}
          </div>
        )}

        <HandoffCardList
          handoffs={handoffs}
          loading={loadingHandoffs}
          onResume={onResume}
        />

        <section
          style={{
            backgroundColor: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "10px",
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
          }}
        >
          <h3
            style={{
              margin: 0,
              fontSize: "14px",
              fontWeight: 600,
              color: "var(--text-primary)",
            }}
          >
            Prepared Lectures
          </h3>

          {loadingLectures ? (
            <p style={{ margin: 0, fontSize: "13px", color: "var(--text-secondary)" }}>
              Loading lectures...
            </p>
          ) : lectures.length === 0 ? (
            <p style={{ margin: 0, fontSize: "13px", color: "var(--text-secondary)" }}>
              No prepared lectures found. Upload a PDF in Prep Lecture first.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {lectures.map((lec) => (
                <div
                  key={lec.slug}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                    padding: "10px 12px",
                    borderRadius: "8px",
                    backgroundColor: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: "13.5px",
                        fontWeight: 600,
                        color: "var(--text-primary)",
                      }}
                    >
                      {lec.title}
                    </div>
                    <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                      {lec.objective_count} objectives · {lec.diagram_count} diagrams
                    </div>
                  </div>

                  <div style={{ display: "inline-flex", gap: "6px", flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={() => void onStartLecture(lec.slug, "en")}
                      style={{
                        height: "28px",
                        padding: "0 10px",
                        borderRadius: "6px",
                        border: "none",
                        backgroundColor: "var(--accent-main)",
                        color: "#FFFFFF",
                        fontSize: "12px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      Start EN
                    </button>
                    <button
                      type="button"
                      onClick={() => void onStartLecture(lec.slug, "ar-EG")}
                      style={{
                        height: "28px",
                        padding: "0 10px",
                        borderRadius: "6px",
                        border: "1px solid var(--border-subtle)",
                        backgroundColor: "var(--bg-surface)",
                        color: "var(--text-primary)",
                        fontSize: "12px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      Start ar-EG
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
