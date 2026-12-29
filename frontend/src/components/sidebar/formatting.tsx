import type { ReactNode } from "react";
import type { LessonTrackItem, TutorPlaybackStatus } from "../../types/session";

export const ARABIC_RE = /[\u0600-\u06FF]/;

export function isRtlText(text: string, language?: string): boolean {
  return language === "ar-EG" || ARABIC_RE.test(text);
}

export function renderFormattedText(text: string): ReactNode {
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

export function statusMeta(status: TutorPlaybackStatus): { label: string; color: string } {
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

export function renderTrackItem(item: LessonTrackItem) {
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
