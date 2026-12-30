import type { QuizGradedVia, QuizGradeResultPayload } from "../../types/quiz";

export interface QuizResultCardProps {
  result: QuizGradeResultPayload;
  onRetry: () => void;
  onNext: () => void;
  onExit: () => void;
}

const GRADED_VIA_LABELS: Record<QuizGradedVia, string> = {
  answer_key: "Answer Key",
  text_rubric: "Text Rubric",
  vision: "Vision",
  verbal_fallback: "Verbal Walkthrough",
};

const BTN_BASE = {
  height: "28px",
  padding: "0 12px",
  borderRadius: "6px",
  fontSize: "12px",
  cursor: "pointer",
} as const;

export function QuizResultCard({ result, onRetry, onNext, onExit }: QuizResultCardProps) {
  const accent = result.passed ? "var(--state-listening)" : "var(--accent-branch)";
  const bg = result.passed ? "rgba(34, 197, 94, 0.12)" : "rgba(245, 158, 11, 0.12)";

  return (
    <div
      data-testid="quiz-result-card"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        padding: "10px",
        borderRadius: "8px",
        backgroundColor: bg,
        border: `1px solid ${accent}`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
        <span style={{ fontSize: "12.5px", fontWeight: 700, color: accent }}>
          {result.passed ? "Passed" : "Needs Review"}
        </span>
        <span
          data-testid="quiz-graded-via-badge"
          style={{
            fontSize: "11px",
            padding: "1px 8px",
            borderRadius: "999px",
            backgroundColor: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          {GRADED_VIA_LABELS[result.graded_via]}
        </span>
      </div>

      <p
        style={{
          margin: 0,
          fontSize: "12.5px",
          lineHeight: 1.45,
          color: "var(--text-primary)",
          whiteSpace: "pre-wrap",
        }}
      >
        {result.feedback}
      </p>

      {result.correct_answer && (
        <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
          <strong style={{ color: "var(--text-primary)" }}>Correct Answer:</strong>{" "}
          {result.correct_answer}
        </div>
      )}

      {result.mistake_notes.length > 0 && (
        <ul
          style={{
            margin: 0,
            paddingLeft: "18px",
            fontSize: "12px",
            color: "var(--text-secondary)",
            display: "flex",
            flexDirection: "column",
            gap: "3px",
          }}
        >
          {result.mistake_notes.map((note, idx) => (
            <li key={idx}>{note}</li>
          ))}
        </ul>
      )}

      {result.answering_style_notes && result.answering_style_notes.trim().length > 0 && (
        <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
          <strong style={{ color: "var(--text-primary)" }}>Answering Style:</strong>{" "}
          {result.answering_style_notes}
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "2px" }}>
        {result.can_retry && (
          <button
            type="button"
            onClick={onRetry}
            style={{
              ...BTN_BASE,
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-surface)",
              color: "var(--text-primary)",
              fontWeight: 600,
            }}
          >
            Retry
          </button>
        )}
        {result.has_next_item ? (
          <button
            type="button"
            onClick={onNext}
            style={{
              ...BTN_BASE,
              border: "none",
              backgroundColor: "var(--accent-quiz)",
              color: "#FFFFFF",
              fontWeight: 700,
            }}
          >
            Next Question
          </button>
        ) : (
          <button
            type="button"
            onClick={onExit}
            style={{
              ...BTN_BASE,
              border: "none",
              backgroundColor: "var(--state-listening)",
              color: "#0F1117",
              fontWeight: 700,
            }}
          >
            Finish Quiz
          </button>
        )}
      </div>
    </div>
  );
}
