import { useEffect, useState } from "react";
import { Link2, Unlink } from "lucide-react";
import type { ExamAlignMode, ExamIndex, ExamModeChoice } from "../../types/exam";
import type { LectureIndex } from "../../types/prep";
import { ExamMultiSelect } from "./ExamMultiSelect";

export interface ExamAlignBarProps {
  lecture: LectureIndex;
  exams: ExamIndex[];
  aligning: boolean;
  onAlign: (examSlugs: string[], mode: ExamAlignMode) => void;
}

const resolveLinkedSlugs = (lecture: LectureIndex): string[] =>
  lecture.exam_slugs && lecture.exam_slugs.length > 0
    ? lecture.exam_slugs
    : lecture.exam_slug
      ? [lecture.exam_slug]
      : [];

const resolveLinkedTitles = (lecture: LectureIndex): string[] =>
  lecture.exam_titles && lecture.exam_titles.length > 0
    ? lecture.exam_titles
    : lecture.exam_title
      ? [lecture.exam_title]
      : [];

function getAlignmentBadge(lecture: LectureIndex): { text: string; accent: string; bg: string } {
  const mode = lecture.exam_alignment_mode ?? "none";
  const count = lecture.matched_exam_question_count ?? 0;
  const hasExam = resolveLinkedSlugs(lecture).length > 0;
  if (hasExam && mode === "matched_questions") {
    return {
      text: `Matched ${count} exam question${count === 1 ? "" : "s"}`,
      accent: "var(--state-listening)",
      bg: "rgba(34, 197, 94, 0.14)",
    };
  }
  if (hasExam && mode === "style_only") {
    return {
      text: `Style-only (${count} matched)`,
      accent: "var(--accent-quiz)",
      bg: "rgba(168, 85, 247, 0.16)",
    };
  }
  return { text: "No exam linked", accent: "var(--text-secondary)", bg: "var(--bg-elevated)" };
}

const selectStyle: React.CSSProperties = {
  height: "32px", padding: "0 8px", borderRadius: "6px",
  border: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-app)",
  color: "var(--text-primary)", fontSize: "12.5px",
};

export function ExamAlignBar({ lecture, exams, aligning, onAlign }: ExamAlignBarProps) {
  const linkedKey = resolveLinkedSlugs(lecture).join(",");
  const [selectedExamSlugs, setSelectedExamSlugs] = useState<string[]>(() =>
    resolveLinkedSlugs(lecture),
  );
  const [mode, setMode] = useState<ExamModeChoice>(
    lecture.exam_alignment_mode === "style_only" ? "style_only" : "auto",
  );

  useEffect(() => {
    setSelectedExamSlugs(resolveLinkedSlugs(lecture));
    setMode(lecture.exam_alignment_mode === "style_only" ? "style_only" : "auto");
  }, [lecture.slug, linkedKey, lecture.exam_alignment_mode]);

  const badge = getAlignmentBadge(lecture);
  const linkedTitles = resolveLinkedTitles(lecture);
  const isLinked =
    resolveLinkedSlugs(lecture).length > 0 && lecture.exam_alignment_mode !== "none";
  const validSlugs = new Set(exams.map((e) => e.slug));
  const effectiveExamSlugs = selectedExamSlugs.filter((slug) => validSlugs.has(slug));
  const alignDisabled = effectiveExamSlugs.length === 0 || aligning;

  return (
    <div
      style={{
        backgroundColor: "var(--bg-surface)", border: "1px solid var(--border-subtle)",
        borderRadius: "10px", padding: "12px 14px", display: "flex", flexDirection: "column", gap: "10px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <Link2 size={14} color="var(--accent-quiz)" />
          <span style={{ fontSize: "13px", fontWeight: 600 }}>Exam Alignment</span>
          <span
            style={{
              fontSize: "11.5px", fontWeight: 600, padding: "2px 8px", borderRadius: "999px",
              border: `1px solid ${badge.accent}`, backgroundColor: badge.bg, color: badge.accent,
            }}
          >
            {badge.text}
          </span>
          {isLinked &&
            linkedTitles.map((title, idx) => (
              <span
                key={`${title}-${idx}`}
                style={{
                  fontSize: "11.5px", padding: "2px 8px", borderRadius: "999px",
                  border: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-elevated)",
                  color: "var(--text-secondary)",
                }}
              >
                {title}
              </span>
            ))}
        </div>

        {isLinked && (
          <button
            type="button"
            disabled={aligning}
            onClick={() => onAlign([], "ignore")}
            style={{
              display: "inline-flex", alignItems: "center", gap: "5px", height: "30px", padding: "0 10px",
              borderRadius: "6px", border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)",
              fontSize: "12px", cursor: aligning ? "not-allowed" : "pointer",
            }}
          >
            <Unlink size={12} />
            Ignore / Detach
          </button>
        )}
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
        <ExamMultiSelect
          exams={exams}
          selectedSlugs={effectiveExamSlugs}
          disabled={aligning}
          label="Exams to Align"
          onChange={setSelectedExamSlugs}
        />

        <label htmlFor="align-mode-select" style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
          Alignment Mode
        </label>
        <select
          id="align-mode-select"
          value={mode}
          onChange={(e) => setMode(e.target.value as ExamModeChoice)}
          disabled={aligning}
          style={selectStyle}
        >
          <option value="auto">Auto match</option>
          <option value="style_only">Style only</option>
        </select>

        <button
          type="button"
          disabled={alignDisabled}
          onClick={() => onAlign(effectiveExamSlugs, mode)}
          style={{
            height: "32px", padding: "0 14px", borderRadius: "6px", border: "none",
            backgroundColor: alignDisabled ? "var(--bg-elevated)" : "var(--accent-quiz)",
            color: alignDisabled ? "var(--text-secondary)" : "#FFFFFF",
            fontSize: "12.5px", fontWeight: 600, cursor: alignDisabled ? "not-allowed" : "pointer",
          }}
        >
          {aligning ? "Aligning..." : "Align Exam"}
        </button>
      </div>
    </div>
  );
}
