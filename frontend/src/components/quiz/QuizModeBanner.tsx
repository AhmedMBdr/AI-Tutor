import { useSessionStore } from "../../state/sessionStore";

export function QuizModeBanner() {
  const quiz = useSessionStore((s) => s.quiz);
  const exitQuiz = useSessionStore((s) => s.exitQuiz);

  if (!quiz) {
    return null;
  }

  const total = quiz.items.length;
  const current = total > 0 ? quiz.currentIndex + 1 : 0;
  const modeLabel = quiz.examTitle
    ? `Exam: ${quiz.examTitle}`
    : quiz.activeItem?.format === "whiteboard_draw"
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

      <button
        type="button"
        onClick={exitQuiz}
        style={{
          height: "22px",
          padding: "0 10px",
          borderRadius: "5px",
          border: "1px solid var(--accent-quiz)",
          backgroundColor: "transparent",
          color: "var(--text-primary)",
          fontSize: "11.5px",
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        Exit Quiz
      </button>
    </div>
  );
}
