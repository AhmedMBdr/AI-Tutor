import { useEffect, useState } from "react";
import type { QuizVerbalFallbackState } from "../../types/quiz";

export interface QuizVerbalFallbackBarProps {
  fallback: QuizVerbalFallbackState;
  submitting: boolean;
  onSubmit: (walkthroughText: string) => void;
}

export function QuizVerbalFallbackBar({
  fallback,
  submitting,
  onSubmit,
}: QuizVerbalFallbackBarProps) {
  const [text, setText] = useState("");
  useEffect(() => {
    setText("");
  }, [fallback.itemId]);
  const canSubmit = text.trim().length > 0 && !submitting;

  const handleSubmit = () => {
    if (!canSubmit) {
      return;
    }
    onSubmit(text.trim());
    setText("");
  };

  return (
    <div
      data-testid="quiz-verbal-fallback-bar"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        padding: "10px",
        borderRadius: "8px",
        backgroundColor: "rgba(245, 158, 11, 0.12)",
        border: "1px solid var(--accent-branch)",
      }}
    >
      <div style={{ fontSize: "11.5px", fontWeight: 700, color: "var(--accent-branch)" }}>
        {/snapshot|empty/i.test(fallback.reason)
          ? "Verbal Walkthrough Mode (Missing Whiteboard Snapshot)"
          : "Verbal Walkthrough Mode (No Vision Model Active)"}
      </div>
      <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
        {fallback.reason}
      </div>
      <div style={{ fontSize: "12.5px", color: "var(--text-primary)", lineHeight: 1.45 }}>
        {fallback.prompt}
      </div>

      <textarea
        aria-label="Verbal walkthrough explanation"
        rows={3}
        value={text}
        disabled={submitting}
        placeholder="Explain your drawing step by step (or speak using your mic)..."
        onChange={(e) => setText(e.target.value)}
        style={{
          width: "100%",
          boxSizing: "border-box",
          padding: "8px 10px",
          borderRadius: "6px",
          border: "1px solid var(--border-subtle)",
          backgroundColor: "var(--bg-app)",
          color: "var(--text-primary)",
          fontSize: "12.5px",
          fontFamily: "var(--font-sans)",
          resize: "vertical",
        }}
      />

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button
          type="button"
          disabled={!canSubmit}
          onClick={handleSubmit}
          style={{
            height: "28px",
            padding: "0 12px",
            borderRadius: "6px",
            border: "none",
            backgroundColor: canSubmit ? "var(--accent-branch)" : "var(--bg-elevated)",
            color: canSubmit ? "#0F1117" : "var(--text-secondary)",
            fontSize: "12px",
            fontWeight: 700,
            cursor: canSubmit ? "pointer" : "not-allowed",
          }}
        >
          {submitting ? "Grading..." : "Submit Explanation"}
        </button>
      </div>
    </div>
  );
}
