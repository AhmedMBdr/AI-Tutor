import { useSessionStore } from "../../state/sessionStore";
import { isRtlText, renderFormattedText, renderTrackItem } from "./formatting";

const TOKEN_BUDGET_CAP = 4500;

export function LessonTrackCard() {
  const snapshot = useSessionStore((s) => s.snapshot);
  const currentCaption = useSessionStore((s) => s.currentCaption);
  const lessonTrack = useSessionStore((s) => s.lessonTrack);
  const lastHandoff = useSessionStore((s) => s.lastHandoff);

  const captionRtl = isRtlText(currentCaption, snapshot?.language);
  const promptTokens = snapshot?.last_prompt_tokens ?? 0;
  const handoffName =
    lastHandoff?.handoff_filename ?? snapshot?.last_handoff_filename ?? null;

  return (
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
  );
}
