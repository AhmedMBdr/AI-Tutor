import type { CSSProperties } from "react";
import { useSessionStore } from "../../state/sessionStore";

const ACTION_BTN_STYLE: CSSProperties = {
  height: "22px",
  padding: "0 10px",
  borderRadius: "5px",
  border: "1px solid var(--accent-quiz)",
  backgroundColor: "transparent",
  color: "var(--text-primary)",
  fontSize: "11.5px",
  fontWeight: 600,
};

export function QuizModeBanner() {
  const quiz = useSessionStore((s) => s.quiz);
  const status = useSessionStore((s) => s.status);
  const interruptAndSendText = useSessionStore((s) => s.interruptAndSendText);
  const startQuiz = useSessionStore((s) => s.startQuiz);
  const exitQuiz = useSessionStore((s) => s.exitQuiz);

  if (!quiz) {
    return null;
  }

  const total = quiz.items.length;
  const current = total > 0 ? quiz.currentIndex + 1 : 0;
  const isWhiteboard = quiz.activeItem?.format === "whiteboard_draw";
  const hintDisabled = status === "thinking" || quiz.submitting;
  const modeLabel = quiz.examTitle
    ? `Exam: ${quiz.examTitle}`
    : isWhiteboard
      ? "Whiteboard Draw"
      : "Practice Quiz";

  return (
    <div
      data-testid="quiz-mode-banner"
      style={{
        height: "34px",
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 14px",
        backgroundColor: "rgba(168, 85, 247, 0.14)",
        borderBottom: "1px solid var(--accent-quiz)",
        fontSize: "12.5px",
        color: "var(--text-primary)",
      }}
    >
      <div style={{ display: "inline-flex", alignItems: "center", gap: "10px" }}>
        <span style={{ fontWeight: 700, color: "var(--accent-quiz)" }}>
          Objective {quiz.objectiveNumber} Quiz
        </span>
        {total > 0 && (
          <span
            style={{
              fontSize: "11px",
              padding: "1px 8px",
              borderRadius: "999px",
              backgroundColor: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            Question {current} / {total}
          </span>
        )}
        <span style={{ fontSize: "11.5px", color: "var(--text-secondary)" }}>
          {modeLabel}
        </span>
      </div>

      <div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
        <button
          type="button"
          disabled={hintDisabled}
          onClick={() =>
            interruptAndSendText("Give me a Socratic hint for this quiz question.")
          }
          style={{
            ...ACTION_BTN_STYLE,
            cursor: hintDisabled ? "not-allowed" : "pointer",
            opacity: hintDisabled ? 0.55 : 1,
          }}
        >
          Ask Hint
        </button>

        {!isWhiteboard && (
          <button
            type="button"
            disabled={quiz.submitting}
            onClick={() => startQuiz("whiteboard_draw")}
            style={{
              ...ACTION_BTN_STYLE,
              cursor: quiz.submitting ? "not-allowed" : "pointer",
              opacity: quiz.submitting ? 0.55 : 1,
            }}
          >
            Practice on Whiteboard
          </button>
        )}

        <button
          type="button"
          onClick={exitQuiz}
          style={{ ...ACTION_BTN_STYLE, cursor: "pointer" }}
        >
          Exit Quiz
        </button>
      </div>
    </div>
  );
}
