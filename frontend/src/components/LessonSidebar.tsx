import { useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Mic,
  MicOff,
  Pause,
  Play,
  RotateCcw,
  Send,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { VoiceTutorControls } from "../hooks/useVoiceTutor";
import { useSessionStore } from "../state/sessionStore";
import type {
  LessonTrackItem,
  PlaybackSpeed,
  TutorPlaybackStatus,
} from "../types/session";

const ARABIC_RE = /[\u0600-\u06FF]/;
const TOKEN_BUDGET_CAP = 4500;
const SPEED_OPTIONS: PlaybackSpeed[] = [0.75, 1, 1.25, 1.5, 1.75];

function isRtlText(text: string, language?: string): boolean {
  return language === "ar-EG" || ARABIC_RE.test(text);
}

function renderFormattedText(text: string): ReactNode {
  const parts = text.split(/`([^`]+)`/g);
  if (parts.length === 1) {
    return text;
  }
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <code
        key={idx}
        dir="ltr"
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: "12px",
          padding: "1px 4px",
          borderRadius: "4px",
          backgroundColor: "var(--bg-elevated)",
          color: "var(--text-primary)",
          unicodeBidi: "isolate",
        }}
      >
        {part}
      </code>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

function statusMeta(status: TutorPlaybackStatus): { label: string; color: string } {
  switch (status) {
    case "speaking":
      return { label: "Speaking", color: "var(--state-speaking)" };
    case "thinking":
      return { label: "Thinking", color: "var(--accent-main)" };
    case "paused":
      return { label: "Paused", color: "var(--accent-branch)" };
    case "listening":
      return { label: "Listening", color: "var(--state-listening)" };
    case "error":
      return { label: "Error", color: "var(--state-warn)" };
    case "idle":
    default:
      return { label: "Idle", color: "var(--text-secondary)" };
  }
}

function renderTrackItem(item: LessonTrackItem) {
  const rtl = isRtlText(item.text, item.language);
  const indent = item.inBranch ? "14px" : "0px";

  if (item.kind === "branch_open") {
    return (
      <div
        key={item.id}
        style={{
          paddingLeft: "8px",
          fontSize: "12px",
          fontWeight: 600,
          color: "var(--accent-branch)",
        }}
      >
        └─► {item.text}
      </div>
    );
  }

  if (item.kind === "branch_close") {
    return (
      <div
        key={item.id}
        style={{
          paddingLeft: "8px",
          fontSize: "11.5px",
          color: "var(--text-secondary)",
        }}
      >
        ↩ {item.text}
      </div>
    );
  }

  if (item.kind === "objective") {
    return (
      <div
        key={item.id}
        style={{
          fontSize: "12px",
          fontWeight: 600,
          color: "var(--accent-main)",
          paddingTop: "4px",
        }}
      >
        {item.text}
      </div>
    );
  }

  if (item.kind === "handoff") {
    return (
      <div
        key={item.id}
        style={{
          fontSize: "11px",
          fontFamily: "var(--font-mono)",
          color: "var(--text-secondary)",
          padding: "3px 6px",
          borderRadius: "4px",
          backgroundColor: "var(--bg-app)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        {item.text}
      </div>
    );
  }

  if (item.kind === "user") {
    return (
      <div
        key={item.id}
        dir={rtl ? "rtl" : "ltr"}
        className={rtl ? "rtl-text" : undefined}
        style={{
          marginLeft: indent,
          fontSize: "12.5px",
          padding: "5px 8px",
          borderRadius: "6px",
          backgroundColor: "rgba(79, 140, 255, 0.12)",
          border: "1px solid rgba(79, 140, 255, 0.3)",
          color: "var(--text-primary)",
        }}
      >
        <strong style={{ fontSize: "11px", color: "var(--accent-main)" }}>You: </strong>
        {renderFormattedText(item.text)}
      </div>
    );
  }

  return (
    <div
      key={item.id}
      dir={rtl ? "rtl" : "ltr"}
      className={rtl ? "rtl-text" : undefined}
      style={{
        marginLeft: indent,
        fontSize: "12.5px",
        lineHeight: 1.45,
        color: "var(--text-secondary)",
        padding: "4px 6px",
        borderLeft: item.inBranch
          ? "2px solid var(--accent-branch)"
          : "2px solid var(--border-subtle)",
      }}
    >
      {renderFormattedText(item.text)}
    </div>
  );
}

export interface LessonSidebarProps {
  voice?: VoiceTutorControls;
}

export function LessonSidebar({ voice }: LessonSidebarProps = {}) {
  const [collapsed, setCollapsed] = useState(false);
  const [inputText, setInputText] = useState("");
  const pointerHoldingPttRef = useRef(false);

  const snapshot = useSessionStore((s) => s.snapshot);
  const wsConnected = useSessionStore((s) => s.wsConnected);
  const status = useSessionStore((s) => s.status);
  const isPaused = useSessionStore((s) => s.isPaused);
  const playbackSpeed = useSessionStore((s) => s.playbackSpeed);
  const isMuted = useSessionStore((s) => s.isMuted);
  const storeMicMode = useSessionStore((s) => s.micMode);
  const storeActiveVoiceCapture = useSessionStore((s) => s.activeVoiceCapture);
  const currentCaption = useSessionStore((s) => s.currentCaption);
  const activeTurnId = useSessionStore((s) => s.activeTurnId);
  const lessonTrack = useSessionStore((s) => s.lessonTrack);
  const lastHandoff = useSessionStore((s) => s.lastHandoff);
  const hasReplayableBeat = useSessionStore((s) => s.hasReplayableBeat);

  const togglePause = useSessionStore((s) => s.togglePause);
  const setPlaybackSpeed = useSessionStore((s) => s.setPlaybackSpeed);
  const toggleMute = useSessionStore((s) => s.toggleMute);
  const setMicMode = useSessionStore((s) => s.setMicMode);
  const replayLastBeat = useSessionStore((s) => s.replayLastBeat);
  const requestRedrawSimpler = useSessionStore((s) => s.requestRedrawSimpler);
  const interruptAndSendText = useSessionStore((s) => s.interruptAndSendText);

  const micMode = voice?.micMode ?? storeMicMode;
  const isVoiceInitializing = voice?.isVoiceInitializing ?? false;
  const activeVoiceCapture = voice?.activeVoiceCapture ?? storeActiveVoiceCapture;
  const isAutoVad = micMode === "auto-vad";
  const isPttActive = activeVoiceCapture === "ptt";

  const handleToggleAutoVad = () => {
    if (isVoiceInitializing) {
      return;
    }
    if (voice) {
      voice.toggleAutoVad();
    } else {
      setMicMode(isAutoVad ? "off" : "auto-vad");
    }
  };

  const handlePttPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!wsConnected) {
      return;
    }
    e.preventDefault();
    pointerHoldingPttRef.current = true;
    voice?.startPttPress();
  };

  const handlePttPointerEnd = () => {
    if (!pointerHoldingPttRef.current) {
      return;
    }
    pointerHoldingPttRef.current = false;
    voice?.endPttPress();
  };

  const meta = statusMeta(status);
  const captionRtl = isRtlText(currentCaption, snapshot?.language);
  const promptTokens = snapshot?.last_prompt_tokens ?? 0;
  const handoffName =
    lastHandoff?.handoff_filename ?? snapshot?.last_handoff_filename ?? null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || !wsConnected) {
      return;
    }
    interruptAndSendText(trimmed);
    setInputText("");
  };

  if (collapsed) {
    return (
      <aside
        data-testid="lesson-sidebar"
        data-collapsed="true"
        style={{
          width: "48px",
          flexShrink: 0,
          backgroundColor: "var(--bg-surface)",
          borderLeft: "1px solid var(--border-subtle)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          padding: "10px 0",
          gap: "12px",
        }}
      >
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label="Expand sidebar"
          title="Expand sidebar"
          style={{
            width: "30px",
            height: "30px",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: "6px",
            border: "1px solid var(--border-subtle)",
            backgroundColor: "var(--bg-elevated)",
            color: "var(--text-primary)",
            cursor: "pointer",
          }}
        >
          <ChevronLeft size={16} />
        </button>

        <span
          title={meta.label}
          style={{
            width: "10px",
            height: "10px",
            borderRadius: "999px",
            backgroundColor: meta.color,
          }}
        />

        <button
          type="button"
          onClick={handleToggleAutoVad}
          disabled={isVoiceInitializing}
          aria-label={isAutoVad ? "Disable Auto-VAD" : "Enable Auto-VAD"}
          title={isAutoVad ? "Disable Auto-VAD" : "Enable Auto-VAD"}
          aria-pressed={isAutoVad}
          style={{
            width: "30px",
            height: "30px",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: "6px",
            border: isAutoVad
              ? "1px solid var(--state-listening)"
              : "1px solid var(--border-subtle)",
            backgroundColor: isAutoVad
              ? "rgba(34, 197, 94, 0.14)"
              : "var(--bg-elevated)",
            color: isAutoVad ? "var(--state-listening)" : "var(--text-secondary)",
            cursor: isVoiceInitializing ? "wait" : "pointer",
          }}
        >
          {isAutoVad ? <Mic size={14} /> : <MicOff size={14} />}
        </button>

        <button
          type="button"
          onClick={togglePause}
          aria-label={isPaused ? "Resume" : "Pause"}
          title={isPaused ? "Resume" : "Pause"}
          style={{
            width: "30px",
            height: "30px",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: "6px",
            border: "1px solid var(--border-subtle)",
            backgroundColor: "var(--bg-elevated)",
            color: "var(--text-primary)",
            cursor: "pointer",
          }}
        >
          {isPaused ? <Play size={14} /> : <Pause size={14} />}
        </button>

        <button
          type="button"
          onClick={toggleMute}
          aria-label={isMuted ? "Unmute" : "Mute"}
          title={isMuted ? "Unmute" : "Mute"}
          style={{
            width: "30px",
            height: "30px",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: "6px",
            border: "1px solid var(--border-subtle)",
            backgroundColor: "var(--bg-elevated)",
            color: "var(--text-primary)",
            cursor: "pointer",
          }}
        >
          {isMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
        </button>
      </aside>
    );
  }

  return (
    <aside
      data-testid="lesson-sidebar"
      data-collapsed="false"
      style={{
        width: "320px",
        flexShrink: 0,
        backgroundColor: "var(--bg-surface)",
        borderLeft: "1px solid var(--border-subtle)",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
      }}
    >
      {/* Card 1: Playback & Status */}
      <section
        style={{
          padding: "12px",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          flexDirection: "column",
          gap: "10px",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
          }}
        >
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
              onClick={handleToggleAutoVad}
              style={{
                height: "24px",
                padding: "0 8px",
                display: "inline-flex",
                alignItems: "center",
                gap: "5px",
                borderRadius: "999px",
                backgroundColor: isAutoVad
                  ? "rgba(34, 197, 94, 0.14)"
                  : "var(--bg-elevated)",
                border: isAutoVad
                  ? "1px solid var(--state-listening)"
                  : "1px solid var(--border-subtle)",
                color: isAutoVad ? "var(--text-primary)" : "var(--text-secondary)",
                fontFamily: "var(--font-sans)",
                fontSize: "11.5px",
                fontWeight: 500,
                cursor: isVoiceInitializing ? "wait" : "pointer",
              }}
            >
              {isAutoVad ? <Mic size={12} /> : <MicOff size={12} />}
              {isVoiceInitializing
                ? "Mic: Loading..."
                : isAutoVad
                  ? "Mic: Auto-VAD"
                  : "Mic: Off"}
            </button>
            <button
              type="button"
              onClick={() => setCollapsed(true)}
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
            disabled={!wsConnected}
            aria-pressed={isPttActive}
            onPointerDown={handlePttPointerDown}
            onPointerUp={handlePttPointerEnd}
            onPointerCancel={handlePttPointerEnd}
            onPointerLeave={handlePttPointerEnd}
            style={{
              height: "26px",
              padding: "0 9px",
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              borderRadius: "5px",
              border: isPttActive
                ? "1px solid var(--state-listening)"
                : "1px solid var(--border-subtle)",
              backgroundColor: isPttActive
                ? "rgba(34, 197, 94, 0.18)"
                : "var(--bg-elevated)",
              color: isPttActive
                ? "var(--state-listening)"
                : wsConnected
                  ? "var(--text-primary)"
                  : "var(--text-secondary)",
              fontFamily: "var(--font-sans)",
              fontSize: "11.5px",
              fontWeight: 600,
              cursor: wsConnected ? "pointer" : "not-allowed",
              userSelect: "none",
            }}
          >
            {isPttActive ? "Listening (Space)..." : "Hold Space"}
          </button>

          <button
            type="button"
            onClick={togglePause}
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
            }}
          >
            {isPaused ? <Play size={12} /> : <Pause size={12} />}
            {isPaused ? "Resume" : "Pause"}
          </button>

          <select
            aria-label="Playback speed"
            value={playbackSpeed}
            onChange={(e) => setPlaybackSpeed(Number(e.target.value) as PlaybackSpeed)}
            style={{
              height: "26px",
              padding: "0 6px",
              borderRadius: "5px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
              fontSize: "12px",
            }}
          >
            {SPEED_OPTIONS.map((sp) => (
              <option key={sp} value={sp}>
                {sp.toFixed(sp === 1 ? 1 : 2).replace(/0$/, "")}x
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={toggleMute}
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
            }}
          >
            {isMuted ? <VolumeX size={12} /> : <Volume2 size={12} />}
            {isMuted ? "Unmute" : "Mute"}
          </button>

          <button
            type="button"
            onClick={() => void replayLastBeat()}
            disabled={!hasReplayableBeat || activeTurnId !== null}
            style={{
              height: "26px",
              padding: "0 8px",
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              borderRadius: "5px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)",
              color:
                !hasReplayableBeat || activeTurnId !== null
                  ? "var(--text-secondary)"
                  : "var(--text-primary)",
              fontSize: "12px",
              cursor:
                !hasReplayableBeat || activeTurnId !== null
                  ? "not-allowed"
                  : "pointer",
            }}
          >
            <RotateCcw size={12} />
            Replay
          </button>

          <button
            type="button"
            onClick={requestRedrawSimpler}
            disabled={!wsConnected}
            style={{
              height: "26px",
              padding: "0 8px",
              borderRadius: "5px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)",
              color: wsConnected ? "var(--text-primary)" : "var(--text-secondary)",
              fontSize: "12px",
              cursor: wsConnected ? "pointer" : "not-allowed",
            }}
          >
            Redraw Simpler
          </button>
        </div>
      </section>

      {/* Card 2: Live Caption & Lesson Track */}
      <section
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "12px",
          display: "flex",
          flexDirection: "column",
          gap: "10px",
        }}
      >
        <div
          data-testid="live-caption"
          dir={captionRtl ? "rtl" : "ltr"}
          className={captionRtl ? "rtl-text" : undefined}
          style={{
            padding: "10px 12px",
            borderRadius: "8px",
            backgroundColor: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            fontSize: "13.5px",
            lineHeight: 1.5,
            color: currentCaption ? "var(--text-primary)" : "var(--text-secondary)",
            minHeight: "54px",
          }}
        >
          {currentCaption
            ? renderFormattedText(currentCaption)
            : "Waiting for the next beat..."}
        </div>

        <div
          data-testid="lesson-track"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            flex: 1,
          }}
        >
          {lessonTrack.map(renderTrackItem)}
        </div>

        <div
          style={{
            paddingTop: "8px",
            borderTop: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: "4px",
            fontSize: "11px",
            fontFamily: "var(--font-mono)",
            color: "var(--text-secondary)",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <span>Context</span>
            <span data-testid="token-meter">
              {promptTokens} / {TOKEN_BUDGET_CAP} tok
            </span>
          </div>
          {handoffName && (
            <div
              data-testid="handoff-badge"
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                color: "var(--state-listening)",
              }}
              title={handoffName}
            >
              Handoff: {handoffName}
            </div>
          )}
        </div>
      </section>

      {/* Card 3: Silent Text Fallback Bar */}
      <form
        onSubmit={handleSubmit}
        style={{
          padding: "10px 12px",
          borderTop: "1px solid var(--border-subtle)",
          display: "flex",
          gap: "6px",
          alignItems: "center",
        }}
      >
        <input
          type="text"
          aria-label="Ask the tutor"
          placeholder='Ask a question or say "I get it"...'
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          disabled={!wsConnected}
          style={{
            flex: 1,
            minWidth: 0,
            height: "32px",
            padding: "0 10px",
            borderRadius: "6px",
            border: "1px solid var(--border-subtle)",
            backgroundColor: "var(--bg-app)",
            color: "var(--text-primary)",
            fontSize: "12.5px",
          }}
        />
        <button
          type="submit"
          disabled={!wsConnected || !inputText.trim()}
          aria-label="Send message"
          style={{
            height: "32px",
            padding: "0 10px",
            display: "inline-flex",
            alignItems: "center",
            gap: "4px",
            borderRadius: "6px",
            border: "none",
            backgroundColor:
              wsConnected && inputText.trim()
                ? "var(--accent-main)"
                : "var(--bg-elevated)",
            color:
              wsConnected && inputText.trim() ? "#FFFFFF" : "var(--text-secondary)",
            fontSize: "12px",
            fontWeight: 600,
            cursor:
              wsConnected && inputText.trim() ? "pointer" : "not-allowed",
          }}
        >
          <Send size={13} />
          Send
        </button>
      </form>
    </aside>
  );
}
