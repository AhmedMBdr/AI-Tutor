import type { ClientQuizItem } from "../../types/quiz";
import { QuizFigureStrip } from "./QuizFigureStrip";

export interface QuizMcqCardProps {
  item: ClientQuizItem;
  selectedOption: string;
  textAnswer: string;
  submitting: boolean;
  onSelectOption: (label: string) => void;
  onChangeText: (text: string) => void;
  onSubmit: (input: { selectedOption?: string; textAnswer?: string }) => void;
}

const SOURCE_LABELS: Record<ClientQuizItem["source"], string> = {
  exam_matched: "Exam Question",
  exam_style_generated: "Exam-Style",
  default_whiteboard: "Whiteboard",
};

export function QuizMcqCard({
  item,
  selectedOption,
  textAnswer,
  submitting,
  onSelectOption,
  onChangeText,
  onSubmit,
}: QuizMcqCardProps) {
  const isMcq = item.format === "mcq";
  const canSubmit = isMcq
    ? selectedOption.trim().length > 0 && !submitting
    : textAnswer.trim().length > 0 && !submitting;

  const handleSubmit = () => {
    if (!canSubmit) {
      return;
    }
    if (isMcq) {
      onSubmit({ selectedOption });
    } else {
      onSubmit({ textAnswer });
    }
  };

  return (
    <div
      data-testid="quiz-mcq-card"
      style={{ display: "flex", flexDirection: "column", gap: "10px" }}
    >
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
          {SOURCE_LABELS[item.source]}
        </span>
        <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
          {isMcq ? "Multiple Choice" : "Short Answer"}
        </span>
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

      <QuizFigureStrip urls={item.figure_urls} captions={item.figure_captions} />

      {isMcq ? (
        <div
          role="radiogroup"
          aria-label="Answer options"
          style={{ display: "flex", flexDirection: "column", gap: "6px" }}
        >
          {item.options.map((opt) => {
            const selected = selectedOption === opt.label;
            return (
              <button
                key={opt.label}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={submitting}
                onClick={() => onSelectOption(opt.label)}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: "8px",
                  width: "100%",
                  textAlign: "left",
                  padding: "8px 10px",
                  borderRadius: "6px",
                  border: selected
                    ? "1px solid var(--accent-quiz)"
                    : "1px solid var(--border-subtle)",
                  backgroundColor: selected
                    ? "rgba(168, 85, 247, 0.18)"
                    : "var(--bg-elevated)",
                  color: "var(--text-primary)",
                  fontSize: "12.5px",
                  cursor: submitting ? "not-allowed" : "pointer",
                }}
              >
                <span style={{ fontWeight: 700, color: "var(--accent-quiz)" }}>
                  {opt.label}.
                </span>
                <span>{opt.text}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <textarea
          aria-label="Short answer response"
          rows={3}
          value={textAnswer}
          disabled={submitting}
          placeholder="Type your answer..."
          onChange={(e) => onChangeText(e.target.value)}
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
      )}

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button
          type="button"
          disabled={!canSubmit}
          onClick={handleSubmit}
          style={{
            height: "30px",
            padding: "0 14px",
            borderRadius: "6px",
            border: "none",
            backgroundColor: canSubmit ? "var(--accent-quiz)" : "var(--bg-elevated)",
            color: canSubmit ? "#FFFFFF" : "var(--text-secondary)",
            fontSize: "12px",
            fontWeight: 700,
            cursor: canSubmit ? "pointer" : "not-allowed",
          }}
        >
          {submitting ? "Grading..." : "Submit Answer"}
        </button>
      </div>
    </div>
  );
}
