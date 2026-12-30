import type { CSSProperties } from "react";
import type { ReflectionFeedbackQuestion } from "../../types/reflection";

export interface FeedbackQuestionCardProps {
  question: ReflectionFeedbackQuestion;
  selectedChoice: string;
  freeText: string;
  disabled?: boolean;
  onSelectChoice: (choice: string) => void;
  onChangeFreeText: (text: string) => void;
}

const CARD_STYLE: CSSProperties = {
  padding: "12px",
  borderRadius: "8px",
  backgroundColor: "var(--bg-elevated)",
  border: "1px solid var(--border-subtle)",
  display: "flex",
  flexDirection: "column",
  gap: "8px",
};

const CHIP_BASE: CSSProperties = {
  padding: "5px 10px",
  borderRadius: "999px",
  fontSize: "12px",
  fontWeight: 500,
  cursor: "pointer",
  transition: "background-color 120ms ease, border-color 120ms ease",
};

const INPUT_STYLE: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "7px 10px",
  borderRadius: "6px",
  border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-app)",
  color: "var(--text-primary)",
  fontSize: "12.5px",
  fontFamily: "inherit",
};

export function FeedbackQuestionCard({
  question,
  selectedChoice,
  freeText,
  disabled = false,
  onSelectChoice,
  onChangeFreeText,
}: FeedbackQuestionCardProps) {
  return (
    <div style={CARD_STYLE}>
      <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
        <div
          style={{
            fontSize: "13.5px",
            fontWeight: 500,
            color: "var(--text-primary)",
            lineHeight: 1.4,
          }}
        >
          {question.prompt}
        </div>
        {question.reason ? (
          <div style={{ fontSize: "11.5px", color: "var(--text-secondary)" }}>
            {question.reason}
          </div>
        ) : null}
      </div>

      {question.choices.length > 0 ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
          {question.choices.map((choice) => {
            const isSelected = selectedChoice === choice;
            return (
              <button
                key={choice}
                type="button"
                disabled={disabled}
                aria-pressed={isSelected}
                onClick={() => onSelectChoice(choice)}
                style={{
                  ...CHIP_BASE,
                  border: isSelected
                    ? "1px solid var(--accent-main)"
                    : "1px solid var(--border-subtle)",
                  backgroundColor: isSelected
                    ? "rgba(79, 140, 255, 0.2)"
                    : "var(--bg-surface)",
                  color: isSelected
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                  opacity: disabled ? 0.6 : 1,
                }}
              >
                {choice}
              </button>
            );
          })}
        </div>
      ) : null}

      <input
        type="text"
        value={freeText}
        disabled={disabled}
        aria-label={`Optional note for ${question.prompt}`}
        placeholder="Optional note..."
        onChange={(e) => onChangeFreeText(e.target.value)}
        style={INPUT_STYLE}
      />
    </div>
  );
}
