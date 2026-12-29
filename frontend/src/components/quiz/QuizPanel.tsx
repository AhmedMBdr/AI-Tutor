import { useSessionStore } from "../../state/sessionStore";
import { QuizMcqCard } from "./QuizMcqCard";
import { QuizResultCard } from "./QuizResultCard";
import { QuizVerbalFallbackBar } from "./QuizVerbalFallbackBar";

export function QuizPanel() {
  const quiz = useSessionStore((s) => s.quiz);
  const setQuizSelectedOption = useSessionStore((s) => s.setQuizSelectedOption);
  const setQuizTextAnswer = useSessionStore((s) => s.setQuizTextAnswer);
  const submitQuizAnswer = useSessionStore((s) => s.submitQuizAnswer);
  const submitQuizDrawing = useSessionStore((s) => s.submitQuizDrawing);
  const submitVerbalWalkthrough = useSessionStore((s) => s.submitVerbalWalkthrough);
  const retryQuizItem = useSessionStore((s) => s.retryQuizItem);
  const nextQuizItem = useSessionStore((s) => s.nextQuizItem);
  const exitQuiz = useSessionStore((s) => s.exitQuiz);

  const item = quiz?.activeItem;
  if (!quiz || !item) {
    return null;
  }

  const isDraw = item.format === "whiteboard_draw";

  return (
    <aside
      data-testid="quiz-panel"
      aria-label="Quiz Panel"
      style={{
        position: "absolute",
        top: "12px",
        right: "12px",
        zIndex: 25,
        width: isDraw
          ? "min(360px, calc(100% - 24px))"
          : "min(440px, calc(100% - 24px))",
        maxHeight: "calc(100% - 24px)",
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
        gap: "10px",
        padding: "14px",
        borderRadius: "10px",
        backgroundColor: "var(--bg-surface)",
        border: "1px solid var(--accent-quiz)",
        boxShadow: "0 10px 28px rgba(0, 0, 0, 0.45)",
      }}
    >
      {quiz.verbalFallback ? (
        <QuizVerbalFallbackBar
          fallback={quiz.verbalFallback}
          submitting={quiz.submitting}
          onSubmit={submitVerbalWalkthrough}
        />
      ) : isDraw ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
            <span
              style={{
                fontSize: "11px",
                fontWeight: 600,
                padding: "2px 8px",
                borderRadius: "999px",
                backgroundColor: "rgba(168, 85, 247, 0.16)",
                color: "var(--accent-quiz)",
              }}
            >
              Whiteboard Prompt
            </span>
            {!quiz.visionAvailable && (
              <span style={{ fontSize: "11px", color: "var(--accent-branch)" }}>
                Verbal fallback ready
              </span>
            )}
          </div>

          <p
            style={{
              margin: 0,
              fontSize: "13.5px",
              lineHeight: 1.5,
              color: "var(--text-primary)",
              whiteSpace: "pre-wrap",
            }}
          >
            {item.prompt}
          </p>

          <div style={{ fontSize: "11.5px", color: "var(--text-secondary)" }}>
            Draw on the whiteboard, then click Submit Drawing or say &ldquo;I&apos;m done&rdquo;.
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="button"
              disabled={quiz.submitting}
              onClick={() => void submitQuizDrawing()}
              style={{
                height: "30px",
                padding: "0 14px",
                borderRadius: "6px",
                border: "none",
                backgroundColor: quiz.submitting
                  ? "var(--bg-elevated)"
                  : "var(--accent-quiz)",
                color: quiz.submitting ? "var(--text-secondary)" : "#FFFFFF",
                fontSize: "12px",
                fontWeight: 700,
                cursor: quiz.submitting ? "not-allowed" : "pointer",
              }}
            >
              {quiz.submitting ? "Grading..." : "Submit Drawing"}
            </button>
          </div>
        </div>
      ) : (
        <QuizMcqCard
          item={item}
          selectedOption={quiz.selectedOption}
          textAnswer={quiz.textAnswer}
          submitting={quiz.submitting}
          onSelectOption={setQuizSelectedOption}
          onChangeText={setQuizTextAnswer}
          onSubmit={submitQuizAnswer}
        />
      )}

      {quiz.lastResult && (
        <QuizResultCard
          result={quiz.lastResult}
          onRetry={retryQuizItem}
          onNext={nextQuizItem}
          onExit={exitQuiz}
        />
      )}
    </aside>
  );
}
