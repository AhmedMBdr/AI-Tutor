import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { listSessionHandoffs } from "../api/session";
import { fetchSettings, saveSettings } from "../api/system";
import { usePrepStore } from "../state/prepStore";
import { useSessionStore } from "../state/sessionStore";
import { useSystemStore } from "../state/systemStore";
import type { SessionHandoffMeta, SessionLanguage } from "../types/session";
import type { EquationRenderMode } from "../types/system";
import { ExcalidrawBoard } from "../whiteboard/ExcalidrawBoard";
import { useVoiceTutor } from "../hooks/useVoiceTutor";
import { LessonSidebar } from "./LessonSidebar";

function formatLangLabel(lang: SessionLanguage): string {
  return lang === "ar-EG" ? "ar-EG" : "EN";
}

export function TutorView() {
  const health = useSystemStore((s) => s.health);

  const activeLesson = usePrepStore((s) => s.activeLesson);
  const lectures = usePrepStore((s) => s.lectures);
  const loadingLectures = usePrepStore((s) => s.loadingLectures);
  const loadLectures = usePrepStore((s) => s.loadLectures);
  const clearActiveLesson = usePrepStore((s) => s.clearActiveLesson);

  const sessionId = useSessionStore((s) => s.sessionId);
  const snapshot = useSessionStore((s) => s.snapshot);
  const wsConnected = useSessionStore((s) => s.wsConnected);
  const status = useSessionStore((s) => s.status);
  const activeTurnId = useSessionStore((s) => s.activeTurnId);
  const activeBranchTitle = useSessionStore((s) => s.activeBranchTitle);
  const lessonTrack = useSessionStore((s) => s.lessonTrack);
  const equationMode = useSessionStore((s) => s.equationMode);
  const lastHandoff = useSessionStore((s) => s.lastHandoff);
  const lastError = useSessionStore((s) => s.lastError);

  const attachBoardApi = useSessionStore((s) => s.attachBoardApi);
  const setPointedElement = useSessionStore((s) => s.setPointedElement);
  const setEquationMode = useSessionStore((s) => s.setEquationMode);
  const clearLastError = useSessionStore((s) => s.clearLastError);
  const startNewSession = useSessionStore((s) => s.startNewSession);
  const resumeFromHandoff = useSessionStore((s) => s.resumeFromHandoff);
  const startObjective = useSessionStore((s) => s.startObjective);
  const advanceToNextObjective = useSessionStore((s) => s.advanceToNextObjective);
  const returnFromBranch = useSessionStore((s) => s.returnFromBranch);
  const switchLanguageAndResume = useSessionStore((s) => s.switchLanguageAndResume);
  const endSession = useSessionStore((s) => s.endSession);
  const leaveSession = useSessionStore((s) => s.leaveSession);

  const [handoffs, setHandoffs] = useState<SessionHandoffMeta[]>([]);
  const [loadingHandoffs, setLoadingHandoffs] = useState(false);
  const [launcherError, setLauncherError] = useState<string | null>(null);
  const [startingSession, setStartingSession] = useState(false);

  const startedLessonKeyRef = useRef<string | null>(null);
  const autoStartedSessionIdRef = useRef<string | null>(null);
  const voice = useVoiceTutor();

  // Clean up board API & pointer state on unmount.
  useEffect(() => {
    return () => {
      attachBoardApi(null);
      setPointedElement(null);
    };
  }, [attachBoardApi, setPointedElement]);

  // Keep equation mode synced with backend health setting.
  useEffect(() => {
    const mode = health?.equation_render_mode;
    if (mode === "unicode" || mode === "svg") {
      setEquationMode(mode);
    }
  }, [health?.equation_render_mode, setEquationMode]);

  // Auto-start a live session when launched from PrepView's activeLesson.
  useEffect(() => {
    if (!activeLesson) {
      startedLessonKeyRef.current = null;
      return;
    }
    const key = `${activeLesson.slug}:${activeLesson.language}`;
    if (startedLessonKeyRef.current === key) {
      return;
    }
    // Preserve an already-running session for the same lecture even after an in-session language switch.
    if (sessionId && snapshot?.lecture_slug === activeLesson.slug) {
      startedLessonKeyRef.current = key;
      return;
    }
    startedLessonKeyRef.current = key;
    setStartingSession(true);
    void startNewSession(activeLesson.slug, activeLesson.language)
      .catch(() => {
        // Error is surfaced inline via sessionStore.lastError.
      })
      .finally(() => {
        setStartingSession(false);
      });
  }, [activeLesson, sessionId, snapshot?.lecture_slug, startNewSession]);

  // Keep prepStore.activeLesson.language synced after in-session language switches.
  useEffect(() => {
    if (
      activeLesson &&
      snapshot &&
      snapshot.lecture_slug === activeLesson.slug &&
      snapshot.language !== activeLesson.language
    ) {
      usePrepStore.setState({
        activeLesson: { ...activeLesson, language: snapshot.language },
      });
    }
  }, [activeLesson, snapshot]);

  // Fetch saved Obsidian handoffs + prepared lectures ONLY when showing the launcher.
  const showLauncher = !sessionId && !activeLesson && !startingSession;
  useEffect(() => {
    if (!showLauncher) {
      return;
    }
    const controller = new AbortController();
    setLoadingHandoffs(true);
    setLauncherError(null);
    void loadLectures();
    void listSessionHandoffs(controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setHandoffs(items);
          setLoadingHandoffs(false);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setLauncherError(
          err instanceof Error ? err.message : "Failed to load saved sessions",
        );
        setLoadingHandoffs(false);
      });

    return () => {
      controller.abort();
    };
  }, [showLauncher, loadLectures]);

  // Auto-start the active objective once when a fresh main-mode session connects.
  useEffect(() => {
    if (!sessionId) {
      autoStartedSessionIdRef.current = null;
      return;
    }
    if (
      wsConnected &&
      snapshot &&
      snapshot.mode === "main" &&
      !activeTurnId &&
      status === "idle" &&
      lessonTrack.length === 0 &&
      autoStartedSessionIdRef.current !== sessionId
    ) {
      autoStartedSessionIdRef.current = sessionId;
      startObjective();
    }
  }, [
    wsConnected,
    sessionId,
    snapshot,
    activeTurnId,
    status,
    lessonTrack.length,
    startObjective,
  ]);

  const handleEquationModeChange = useCallback(
    async (nextMode: EquationRenderMode) => {
      setEquationMode(nextMode);
      useSystemStore.setState((state) =>
        state.health
          ? { health: { ...state.health, equation_render_mode: nextMode } }
          : state,
      );
      try {
        const currentSettings = await fetchSettings();
        await saveSettings({
          ...currentSettings,
          equation_render_mode: nextMode,
        });
        void useSystemStore.getState().refreshHealth();
      } catch {
        // Local mode change still applies even if settings persistence fails.
      }
    },
    [setEquationMode],
  );

  const handleBackToLauncher = useCallback(async () => {
    if (wsConnected && snapshot?.mode !== "ended") {
      await endSession().catch(() => {});
    }
    leaveSession();
    clearActiveLesson();
  }, [clearActiveLesson, endSession, leaveSession, snapshot?.mode, wsConnected]);

  const handleStartLecture = useCallback(
    async (slug: string, language: SessionLanguage) => {
      setStartingSession(true);
      try {
        await startNewSession(slug, language);
      } catch {
        // Surfaced via sessionStore.lastError.
      } finally {
        setStartingSession(false);
      }
    },
    [startNewSession],
  );

  const handleResume = useCallback(
    async (handoffFilename: string, overrideLanguage?: SessionLanguage) => {
      setStartingSession(true);
      try {
        await resumeFromHandoff(handoffFilename, overrideLanguage);
      } catch {
        // Surfaced via sessionStore.lastError.
      } finally {
        setStartingSession(false);
      }
    },
    [resumeFromHandoff],
  );

  if (showLauncher) {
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

          {/* Saved Obsidian Handoffs */}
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
              Saved Obsidian Handoffs
            </h3>

            {loadingHandoffs ? (
              <p style={{ margin: 0, fontSize: "13px", color: "var(--text-secondary)" }}>
                Loading saved sessions...
              </p>
            ) : handoffs.length === 0 ? (
              <p style={{ margin: 0, fontSize: "13px", color: "var(--text-secondary)" }}>
                No saved handoffs yet. Start a lecture below to create one.
              </p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {handoffs.map((h) => (
                  <div
                    key={h.handoff_filename}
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
                        {h.lecture_title || h.lecture_slug}
                      </div>
                      <div
                        style={{
                          fontSize: "12px",
                          color: "var(--text-secondary)",
                          fontFamily: "var(--font-mono)",
                        }}
                      >
                        {h.lecture_slug} · Obj {h.current_objective_number} ·{" "}
                        {formatLangLabel(h.language)}
                      </div>
                    </div>

                    <div style={{ display: "inline-flex", gap: "6px", flexShrink: 0 }}>
                      <button
                        type="button"
                        onClick={() => void handleResume(h.handoff_filename, "en")}
                        style={{
                          height: "28px",
                          padding: "0 10px",
                          borderRadius: "6px",
                          border:
                            h.language === "en"
                              ? "none"
                              : "1px solid var(--border-subtle)",
                          backgroundColor:
                            h.language === "en"
                              ? "var(--accent-main)"
                              : "var(--bg-surface)",
                          color:
                            h.language === "en" ? "#FFFFFF" : "var(--text-primary)",
                          fontSize: "12px",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        Resume in EN
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResume(h.handoff_filename, "ar-EG")}
                        style={{
                          height: "28px",
                          padding: "0 10px",
                          borderRadius: "6px",
                          border:
                            h.language === "ar-EG"
                              ? "none"
                              : "1px solid var(--border-subtle)",
                          backgroundColor:
                            h.language === "ar-EG"
                              ? "var(--accent-main)"
                              : "var(--bg-surface)",
                          color:
                            h.language === "ar-EG" ? "#FFFFFF" : "var(--text-primary)",
                          fontSize: "12px",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        Resume in ar-EG
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Prepared Lectures */}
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
                        onClick={() => void handleStartLecture(lec.slug, "en")}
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
                        onClick={() => void handleStartLecture(lec.slug, "ar-EG")}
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

  const currentLang: SessionLanguage = snapshot?.language ?? activeLesson?.language ?? "en";
  const targetLang: SessionLanguage = currentLang === "ar-EG" ? "en" : "ar-EG";
  const inBranch = snapshot?.mode === "branch" || activeBranchTitle !== null;
  const branchTitle =
    activeBranchTitle ?? snapshot?.active_branch?.title ?? "Side Topic";
  const objectives =
    snapshot?.objectives && snapshot.objectives.length > 0
      ? snapshot.objectives
      : Array.from({ length: snapshot?.total_objectives ?? 0 }, (_, idx) => ({
          number: idx + 1,
          slug: `obj-${idx + 1}`,
          filename: "",
          title: `Objective ${idx + 1}`,
          token_count: 0,
          source_pages: [],
        }));
  const completedSet = new Set(snapshot?.completed_objective_numbers ?? []);
  const endedHandoffName =
    lastHandoff?.handoff_filename ?? snapshot?.last_handoff_filename ?? null;
  const hasNextObjective =
    snapshot !== null &&
    snapshot.current_objective_index + 1 < snapshot.total_objectives;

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
      {/* Session Control Strip (40px) */}
      <div
        style={{
          height: "40px",
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 12px",
          backgroundColor: "var(--bg-surface)",
          borderBottom: "1px solid var(--border-subtle)",
          gap: "10px",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            minWidth: 0,
            overflowX: "auto",
          }}
        >
          <button
            type="button"
            onClick={() => void handleBackToLauncher()}
            style={{
              height: "26px",
              padding: "0 8px",
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              borderRadius: "5px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
              fontSize: "12px",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <ArrowLeft size={12} />
            Lectures
          </button>

          <div
            data-testid="objective-stepper"
            style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
          >
            {objectives.map((obj) => {
              const isCompleted = completedSet.has(obj.number);
              const isActive = snapshot?.current_objective_number === obj.number;
              const suffix = isCompleted ? " ✓" : isActive ? " ●" : "";
              return (
                <button
                  key={obj.number}
                  type="button"
                  title={`${obj.number}. ${obj.title}`}
                  disabled={!wsConnected}
                  onClick={() => startObjective(obj.number - 1)}
                  style={{
                    height: "24px",
                    padding: "0 9px",
                    borderRadius: "999px",
                    border: isActive
                      ? "1px solid var(--accent-main)"
                      : isCompleted
                        ? "1px solid var(--state-listening)"
                        : "1px solid var(--border-subtle)",
                    backgroundColor: isActive
                      ? "rgba(79, 140, 255, 0.16)"
                      : "var(--bg-elevated)",
                    color: isActive
                      ? "var(--text-primary)"
                      : isCompleted
                        ? "var(--state-listening)"
                        : "var(--text-secondary)",
                    fontSize: "11.5px",
                    fontWeight: isActive ? 600 : 500,
                    cursor: wsConnected ? "pointer" : "default",
                    whiteSpace: "nowrap",
                  }}
                >
                  Obj {obj.number}
                  {suffix}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
          <div
            role="group"
            aria-label="Tutor equation render mode"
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
                padding: "0 7px",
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
                padding: "0 7px",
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

          <span
            data-testid="session-language-badge"
            style={{
              fontSize: "11.5px",
              fontWeight: 600,
              padding: "2px 8px",
              borderRadius: "999px",
              backgroundColor: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {formatLangLabel(currentLang)}
          </span>

          <button
            type="button"
            disabled={!snapshot}
            onClick={() => void switchLanguageAndResume(targetLang).catch(() => {})}
            style={{
              height: "26px",
              padding: "0 9px",
              borderRadius: "5px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)",
              color: snapshot ? "var(--text-primary)" : "var(--text-secondary)",
              fontSize: "11.5px",
              fontWeight: 500,
              cursor: snapshot ? "pointer" : "not-allowed",
            }}
          >
            Switch Lang ({formatLangLabel(currentLang)} → {formatLangLabel(targetLang)})
          </button>

          <button
            type="button"
            disabled={!wsConnected && snapshot?.mode === "ended"}
            onClick={() => void endSession().catch(() => {})}
            style={{
              height: "26px",
              padding: "0 9px",
              borderRadius: "5px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)",
              color:
                !wsConnected && snapshot?.mode === "ended"
                  ? "var(--text-secondary)"
                  : "var(--text-primary)",
              fontSize: "11.5px",
              fontWeight: 500,
              cursor:
                !wsConnected && snapshot?.mode === "ended"
                  ? "not-allowed"
                  : "pointer",
            }}
          >
            End Session
          </button>
        </div>
      </div>

      {/* Conditional Mode Banners (32px, zero modal spam) */}
      {inBranch && (
        <div
          data-testid="branch-mode-banner"
          style={{
            height: "32px",
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 14px",
            backgroundColor: "rgba(245, 158, 11, 0.14)",
            borderBottom: "1px solid var(--accent-branch)",
            fontSize: "12.5px",
            color: "var(--text-primary)",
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

      {!inBranch && snapshot?.mode === "objective_complete" && (
        <div
          data-testid="objective-complete-banner"
          style={{
            height: "32px",
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 14px",
            backgroundColor: "rgba(34, 197, 94, 0.12)",
            borderBottom: "1px solid var(--state-listening)",
            fontSize: "12.5px",
            color: "var(--text-primary)",
          }}
        >
          <span>
            Objective {snapshot.current_objective_number} Complete — Board saved
          </span>
          <div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <span
              style={{
                fontSize: "11px",
                padding: "1px 7px",
                borderRadius: "999px",
                backgroundColor: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              Quiz: Phase 6
            </span>
            <button
              type="button"
              onClick={advanceToNextObjective}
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
            height: "32px",
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 14px",
            backgroundColor: "var(--bg-elevated)",
            borderBottom: "1px solid var(--border-subtle)",
            fontSize: "12px",
            color: "var(--text-primary)",
          }}
        >
          <span>
            Session saved to AI-Tutor/sessions/{endedHandoffName ?? "handoff.md"}
          </span>
          <div style={{ display: "inline-flex", gap: "6px" }}>
            {endedHandoffName && (
              <button
                type="button"
                onClick={() => void handleResume(endedHandoffName)}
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
              onClick={() => void handleBackToLauncher()}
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

      {/* Main Split Row: Center Whiteboard (~78%) + Right LessonSidebar */}
      <div
        style={{
          display: "flex",
          flex: 1,
          minHeight: 0,
        }}
      >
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
