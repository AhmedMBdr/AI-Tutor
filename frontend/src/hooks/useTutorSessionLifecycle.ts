import { useCallback, useEffect, useRef, useState } from "react";
import { listSessionHandoffs } from "../api/session";
import { fetchSettings, saveSettings } from "../api/system";
import { usePrepStore } from "../state/prepStore";
import { useSessionStore } from "../state/sessionStore";
import { useSystemStore } from "../state/systemStore";
import type { SessionHandoffMeta, SessionLanguage } from "../types/session";
import type { EquationRenderMode } from "../types/system";

export function useTutorSessionLifecycle() {
  const health = useSystemStore((s) => s.health);

  const activeLesson = usePrepStore((s) => s.activeLesson);
  const loadLectures = usePrepStore((s) => s.loadLectures);
  const clearActiveLesson = usePrepStore((s) => s.clearActiveLesson);

  const sessionId = useSessionStore((s) => s.sessionId);
  const snapshot = useSessionStore((s) => s.snapshot);
  const wsConnected = useSessionStore((s) => s.wsConnected);
  const status = useSessionStore((s) => s.status);
  const activeTurnId = useSessionStore((s) => s.activeTurnId);
  const lessonTrackLength = useSessionStore((s) => s.lessonTrack.length);

  const attachBoardApi = useSessionStore((s) => s.attachBoardApi);
  const setPointedElement = useSessionStore((s) => s.setPointedElement);
  const setEquationMode = useSessionStore((s) => s.setEquationMode);
  const startNewSession = useSessionStore((s) => s.startNewSession);
  const resumeFromHandoff = useSessionStore((s) => s.resumeFromHandoff);
  const startObjective = useSessionStore((s) => s.startObjective);
  const endSession = useSessionStore((s) => s.endSession);
  const leaveSession = useSessionStore((s) => s.leaveSession);

  const [handoffs, setHandoffs] = useState<SessionHandoffMeta[]>([]);
  const [loadingHandoffs, setLoadingHandoffs] = useState(false);
  const [launcherError, setLauncherError] = useState<string | null>(null);
  const [startingSession, setStartingSession] = useState(false);

  const startedLessonKeyRef = useRef<string | null>(null);
  const autoStartedSessionIdRef = useRef<string | null>(null);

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
    if (startedLessonKeyRef.current === key) return;
    // Preserve an already-running session for the same lecture even after an in-session language switch.
    if (sessionId && snapshot?.lecture_slug === activeLesson.slug) {
      startedLessonKeyRef.current = key;
      return;
    }
    startedLessonKeyRef.current = key;
    setStartingSession(true);
    void startNewSession(activeLesson.slug, activeLesson.language)
      .catch(() => {})
      .finally(() => setStartingSession(false));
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
    if (!showLauncher) return;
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
        if (controller.signal.aborted) return;
        setLauncherError(err instanceof Error ? err.message : "Failed to load saved sessions");
        setLoadingHandoffs(false);
      });
    return () => controller.abort();
  }, [showLauncher, loadLectures]);

  // Auto-start the active objective once when a fresh main-mode session connects.
  useEffect(() => {
    if (!sessionId) {
      autoStartedSessionIdRef.current = null;
      return;
    }
    if (
      wsConnected &&
      snapshot?.mode === "main" &&
      !activeTurnId &&
      status === "idle" &&
      lessonTrackLength === 0 &&
      autoStartedSessionIdRef.current !== sessionId
    ) {
      autoStartedSessionIdRef.current = sessionId;
      startObjective();
    }
  }, [wsConnected, sessionId, snapshot, activeTurnId, status, lessonTrackLength, startObjective]);

  const handleEquationModeChange = useCallback(
    async (nextMode: EquationRenderMode) => {
      setEquationMode(nextMode);
      useSystemStore.setState((state) =>
        state.health ? { health: { ...state.health, equation_render_mode: nextMode } } : state,
      );
      try {
        const currentSettings = await fetchSettings();
        await saveSettings({ ...currentSettings, equation_render_mode: nextMode });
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

  const runSessionStart = useCallback(async (action: () => Promise<void>) => {
    setStartingSession(true);
    try {
      await action();
    } catch {
      // Surfaced via sessionStore.lastError.
    } finally {
      setStartingSession(false);
    }
  }, []);

  const handleStartLecture = useCallback(
    (slug: string, language: SessionLanguage) =>
      runSessionStart(() => startNewSession(slug, language)),
    [runSessionStart, startNewSession],
  );

  const handleResume = useCallback(
    (handoffFilename: string, overrideLanguage?: SessionLanguage) =>
      runSessionStart(() => resumeFromHandoff(handoffFilename, overrideLanguage)),
    [resumeFromHandoff, runSessionStart],
  );

  return {
    handoffs,
    loadingHandoffs,
    launcherError,
    startingSession,
    showLauncher,
    handleEquationModeChange,
    handleBackToLauncher,
    handleStartLecture,
    handleResume,
  };
}

export type TutorSessionLifecycle = ReturnType<typeof useTutorSessionLifecycle>;
