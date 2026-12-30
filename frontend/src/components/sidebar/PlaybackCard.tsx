import { useRef, type CSSProperties, type PointerEvent } from "react";
import {
  ChevronRight, Mic, MicOff, Pause, Play, RotateCcw, Volume2, VolumeX,
} from "lucide-react";
import type { VoiceTutorControls } from "../../hooks/useVoiceTutor";
import { useSessionStore } from "../../state/sessionStore";
import type { PlaybackSpeed } from "../../types/session";
import { statusMeta } from "./formatting";

const SPEED_OPTIONS: PlaybackSpeed[] = [0.75, 1, 1.25, 1.5, 1.75];

const BASE_CTRL_STYLE: CSSProperties = {
  height: "26px",
  padding: "0 8px",
  borderRadius: "5px",
  border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-elevated)",
  color: "var(--text-primary)",
  fontSize: "12px",
};

const BTN_STYLE: CSSProperties = {
  ...BASE_CTRL_STYLE,
  display: "inline-flex",
  alignItems: "center",
  gap: "4px",
  cursor: "pointer",
};

export interface PlaybackCardProps {
  voice?: VoiceTutorControls;
  isAutoVad: boolean;
  isVoiceInitializing: boolean;
  onToggleAutoVad: () => void;
  onCollapse: () => void;
}

export function PlaybackCard({
  voice, isAutoVad, isVoiceInitializing, onToggleAutoVad, onCollapse,
}: PlaybackCardProps) {
  const pointerHoldingPttRef = useRef(false);

  const wsConnected = useSessionStore((s) => s.wsConnected);
  const quizSubmitting = useSessionStore((s) => Boolean(s.quiz?.submitting));
  const status = useSessionStore((s) => s.status);
  const isPaused = useSessionStore((s) => s.isPaused);
  const playbackSpeed = useSessionStore((s) => s.playbackSpeed);
  const isMuted = useSessionStore((s) => s.isMuted);
  const storeActiveVoiceCapture = useSessionStore((s) => s.activeVoiceCapture);
  const activeTurnId = useSessionStore((s) => s.activeTurnId);
  const hasReplayableBeat = useSessionStore((s) => s.hasReplayableBeat);

  const togglePause = useSessionStore((s) => s.togglePause);
  const setPlaybackSpeed = useSessionStore((s) => s.setPlaybackSpeed);
  const toggleMute = useSessionStore((s) => s.toggleMute);
  const replayLastBeat = useSessionStore((s) => s.replayLastBeat);
  const requestRedrawSimpler = useSessionStore((s) => s.requestRedrawSimpler);

  const activeVoiceCapture = voice?.activeVoiceCapture ?? storeActiveVoiceCapture;
  const isPttActive = activeVoiceCapture === "ptt";
  const interactionDisabled = !wsConnected || quizSubmitting;
  const replayDisabled = !hasReplayableBeat || activeTurnId !== null;
  const meta = statusMeta(status);

  const handlePttPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (interactionDisabled) return;
    e.preventDefault();
    pointerHoldingPttRef.current = true;
    voice?.startPttPress();
  };

  const handlePttPointerEnd = () => {
    if (!pointerHoldingPttRef.current) return;
    pointerHoldingPttRef.current = false;
    voice?.endPttPress();
  };

  return (
    <section
      style={{
        padding: "12px",
        borderBottom: "1px solid var(--border-subtle)",
        display: "flex",
        flexDirection: "column",
        gap: "10px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
        <div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
          <span
            aria-hidden="true"
            style={{
              width: "8px",
              height: "8px",
              borderRadius: "999px",
              backgroundColor: meta.color,
              flexShrink: 0,
            }}
          />
          <span
            data-testid="tutor-status-label"
            style={{ fontSize: "13px", fontWeight: 600, color: "var(--text-primary)" }}
          >
            {meta.label}
          </span>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
          <button
            type="button"
            data-testid="mic-auto-vad-toggle"
            aria-pressed={isAutoVad}
            disabled={isVoiceInitializing}
            onClick={onToggleAutoVad}
            style={{
              height: "24px",
              padding: "0 8px",
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              borderRadius: "999px",
              backgroundColor: isAutoVad ? "rgba(34, 197, 94, 0.14)" : "var(--bg-elevated)",
              border: isAutoVad ? "1px solid var(--state-listening)" : "1px solid var(--border-subtle)",
              color: isAutoVad ? "var(--text-primary)" : "var(--text-secondary)",
              fontFamily: "var(--font-sans)",
              fontSize: "11.5px",
              fontWeight: 500,
              cursor: isVoiceInitializing ? "wait" : "pointer",
            }}
          >
            {isAutoVad ? <Mic size={12} /> : <MicOff size={12} />}
            {isVoiceInitializing ? "Mic: Loading..." : isAutoVad ? "Mic: Auto-VAD" : "Mic: Off"}
          </button>
          <button
            type="button"
            onClick={onCollapse}
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
            style={{
              width: "24px",
              height: "24px",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              borderRadius: "5px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-secondary)",
              cursor: "pointer",
            }}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
        <button
          type="button"
          data-testid="ptt-space-button"
          disabled={interactionDisabled}
          aria-pressed={isPttActive}
          onPointerDown={handlePttPointerDown}
          onPointerUp={handlePttPointerEnd}
          onPointerCancel={handlePttPointerEnd}
          onPointerLeave={handlePttPointerEnd}
          style={{
            ...BTN_STYLE,
            padding: "0 9px",
            border: isPttActive ? "1px solid var(--state-listening)" : "1px solid var(--border-subtle)",
            backgroundColor: isPttActive ? "rgba(34, 197, 94, 0.18)" : "var(--bg-elevated)",
            color: isPttActive
              ? "var(--state-listening)"
              : !interactionDisabled
                ? "var(--text-primary)"
                : "var(--text-secondary)",
            fontFamily: "var(--font-sans)",
            fontSize: "11.5px",
            fontWeight: 600,
            cursor: !interactionDisabled ? "pointer" : "not-allowed",
            userSelect: "none",
          }}
        >
          {isPttActive ? "Listening (Space)..." : "Hold Space"}
        </button>

        <button type="button" onClick={togglePause} style={BTN_STYLE}>
          {isPaused ? <Play size={12} /> : <Pause size={12} />}
          {isPaused ? "Resume" : "Pause"}
        </button>

        <select
          aria-label="Playback speed"
          value={playbackSpeed}
          onChange={(e) => setPlaybackSpeed(Number(e.target.value) as PlaybackSpeed)}
          style={{ ...BASE_CTRL_STYLE, padding: "0 6px" }}
        >
          {SPEED_OPTIONS.map((sp) => (
            <option key={sp} value={sp}>
              {sp.toFixed(sp === 1 ? 1 : 2).replace(/0$/, "")}x
            </option>
          ))}
        </select>

        <button type="button" onClick={toggleMute} style={BTN_STYLE}>
          {isMuted ? <VolumeX size={12} /> : <Volume2 size={12} />}
          {isMuted ? "Unmute" : "Mute"}
        </button>

        <button
          type="button"
          onClick={() => void replayLastBeat()}
          disabled={replayDisabled}
          style={{
            ...BTN_STYLE,
            color: replayDisabled ? "var(--text-secondary)" : "var(--text-primary)",
            cursor: replayDisabled ? "not-allowed" : "pointer",
          }}
        >
          <RotateCcw size={12} />
          Replay
        </button>

        <button
          type="button"
          onClick={requestRedrawSimpler}
          disabled={interactionDisabled}
          style={{
            ...BASE_CTRL_STYLE,
            color: !interactionDisabled ? "var(--text-primary)" : "var(--text-secondary)",
            cursor: !interactionDisabled ? "pointer" : "not-allowed",
          }}
        >
          Redraw Simpler
        </button>
      </div>
    </section>
  );
}
