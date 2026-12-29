import { useState, type CSSProperties } from "react";
import {
  ChevronLeft,
  Mic,
  MicOff,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { VoiceTutorControls } from "../hooks/useVoiceTutor";
import { useSessionStore } from "../state/sessionStore";
import { statusMeta } from "./sidebar/formatting";
import { LessonTrackCard } from "./sidebar/LessonTrackCard";
import { PlaybackCard } from "./sidebar/PlaybackCard";
import { TextFallbackBar } from "./sidebar/TextFallbackBar";

const COLLAPSED_ICON_BTN_STYLE: CSSProperties = {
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
};

export interface LessonSidebarProps {
  voice?: VoiceTutorControls;
}

export function LessonSidebar({ voice }: LessonSidebarProps = {}) {
  const [collapsed, setCollapsed] = useState(false);

  const status = useSessionStore((s) => s.status);
  const isPaused = useSessionStore((s) => s.isPaused);
  const isMuted = useSessionStore((s) => s.isMuted);
  const storeMicMode = useSessionStore((s) => s.micMode);

  const togglePause = useSessionStore((s) => s.togglePause);
  const toggleMute = useSessionStore((s) => s.toggleMute);
  const setMicMode = useSessionStore((s) => s.setMicMode);

  const micMode = voice?.micMode ?? storeMicMode;
  const isVoiceInitializing = voice?.isVoiceInitializing ?? false;
  const isAutoVad = micMode === "auto-vad";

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

  if (collapsed) {
    const meta = statusMeta(status);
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
          style={COLLAPSED_ICON_BTN_STYLE}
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
            ...COLLAPSED_ICON_BTN_STYLE,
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
          style={COLLAPSED_ICON_BTN_STYLE}
        >
          {isPaused ? <Play size={14} /> : <Pause size={14} />}
        </button>

        <button
          type="button"
          onClick={toggleMute}
          aria-label={isMuted ? "Unmute" : "Mute"}
          title={isMuted ? "Unmute" : "Mute"}
          style={COLLAPSED_ICON_BTN_STYLE}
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
      <PlaybackCard
        voice={voice}
        isAutoVad={isAutoVad}
        isVoiceInitializing={isVoiceInitializing}
        onToggleAutoVad={handleToggleAutoVad}
        onCollapse={() => setCollapsed(true)}
      />
      <LessonTrackCard />
      <TextFallbackBar />
    </aside>
  );
}
