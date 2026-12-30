import type { ExamIndex } from "../../types/exam";

export interface ExamMultiSelectProps {
  exams: ExamIndex[];
  selectedSlugs: string[];
  disabled?: boolean;
  label?: string;
  onChange: (nextSlugs: string[]) => void;
}

export function ExamMultiSelect({
  exams,
  selectedSlugs,
  disabled = false,
  label = "Exams",
  onChange,
}: ExamMultiSelectProps) {
  const selectedSet = new Set(selectedSlugs);

  const handleToggle = (slug: string) => {
    if (disabled) return;
    if (selectedSet.has(slug)) {
      onChange(selectedSlugs.filter((item) => item !== slug));
    } else {
      onChange([...selectedSlugs, slug]);
    }
  };

  return (
    <div
      role="group"
      aria-label={label}
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}
    >
      <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>{label}:</span>
      {exams.length === 0 ? (
        <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>No exams uploaded</span>
      ) : (
        exams.map((exam) => {
          const checked = selectedSet.has(exam.slug);
          return (
            <label
              key={exam.slug}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                height: "30px",
                padding: "0 10px",
                borderRadius: "999px",
                border: checked
                  ? "1px solid var(--accent-quiz)"
                  : "1px solid var(--border-subtle)",
                backgroundColor: checked
                  ? "rgba(168, 85, 247, 0.16)"
                  : "var(--bg-elevated)",
                color: checked ? "var(--text-primary)" : "var(--text-secondary)",
                fontSize: "12px",
                fontWeight: checked ? 600 : 500,
                cursor: disabled ? "not-allowed" : "pointer",
                opacity: disabled ? 0.6 : 1,
                userSelect: "none",
              }}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={disabled}
                onChange={() => handleToggle(exam.slug)}
                style={{ accentColor: "var(--accent-quiz)", margin: 0, cursor: disabled ? "not-allowed" : "pointer" }}
              />
              <span>{exam.title}</span>
            </label>
          );
        })
      )}
    </div>
  );
}
