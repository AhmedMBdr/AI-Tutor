import { useEffect, useState } from "react";
import { Link2, Unlink } from "lucide-react";
import type { ExamAlignMode, ExamIndex, ExamModeChoice } from "../../types/exam";
import type { LectureIndex } from "../../types/prep";

export interface ExamAlignBarProps {
  lecture: LectureIndex;
  exams: ExamIndex[];
  aligning: boolean;
  onAlign: (examSlug: string | null, mode: ExamAlignMode) => void;
}

function getAlignmentBadge(lecture: LectureIndex): {
  text: string;
  accent: string;
  bg: string;
} {
  const mode = lecture.exam_alignment_mode ?? "none";
  const count = lecture.matched_exam_question_count ?? 0;
  if (lecture.exam_slug && mode === "matched_questions") {
    return {
      text: `Matched ${count} exam question${count === 1 ? "" : "s"}`,
      accent: "var(--state-listening)",
      bg: "rgba(34, 197, 94, 0.14)",
    };
  }
  if (lecture.exam_slug && mode === "style_only") {
    return {
      text: `Style-only (${count} matched)`,
      accent: "var(--accent-quiz)",
      bg: "rgba(168, 85, 247, 0.16)",
    };
  }
  return {
    text: "No exam linked",
    accent: "var(--text-secondary)",
    bg: "var(--bg-elevated)",
  };
}

const selectStyle: React.CSSProperties = {
  height: "32px",
  padding: "0 8px",
  borderRadius: "6px",
  border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-app)",
  color: "var(--text-primary)",
  fontSize: "12.5px",
};

export function ExamAlignBar({ lecture, exams, aligning, onAlign }: ExamAlignBarProps) {
  const [selectedExamSlug, setSelectedExamSlug] = useState<string>(lecture.exam_slug ?? "");
  const [mode, setMode] = useState<ExamModeChoice>(
    lecture.exam_alignment_mode === "style_only" ? "style_only" : "auto",
  );

  useEffect(() => {
    setSelectedExamSlug(lecture.exam_slug ?? "");
    setMode(lecture.exam_alignment_mode === "style_only" ? "style_only" : "auto");
  }, [lecture.slug, lecture.exam_slug, lecture.exam_alignment_mode]);

  const badge = getAlignmentBadge(lecture);
  const isLinked = Boolean(lecture.exam_slug) && lecture.exam_alignment_mode !== "none";
  const effectiveExamSlug = exams.some((e) => e.slug === selectedExamSlug) ? selectedExamSlug : "";

  return (
    <div
      style={{
        backgroundColor: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "10px",
        padding: "12px 14px",
        display: "flex",
        flexDirection: "column",
        gap: "10px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <Link2 size={14} color="var(--accent-quiz)" />
          <span style={{ fontSize: "13px", fontWeight: 600 }}>Exam Alignment</span>
          <span
            style={{
              fontSize: "11.5px",
              fontWeight: 600,
              padding: "2px 8px",
              borderRadius: "999px",
              border: `1px solid ${badge.accent}`,
              backgroundColor: badge.bg,
              color: badge.accent,
            }}
          >
            {badge.text}
          </span>
          {isLinked && lecture.exam_title && (
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
              ({lecture.exam_title})
            </span>
          )}
        </div>

        {isLinked && (
          <button
            type="button"
            disabled={aligning}
            onClick={() => onAlign(null, "ignore")}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              height: "30px",
              padding: "0 10px",
              borderRadius: "6px",
              border: "1px solid var(--border-subtle)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-secondary)",
              fontSize: "12px",
              cursor: aligning ? "not-allowed" : "pointer",
            }}
          >
            <Unlink size={12} />
            Ignore / Detach
          </button>
        )}
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
        <label htmlFor="align-exam-select" style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
          Exam to Align
        </label>
        <select
          id="align-exam-select"
          value={effectiveExamSlug}
          onChange={(e) => setSelectedExamSlug(e.target.value)}
          disabled={aligning}
          style={selectStyle}
        >
          <option value="">Select exam...</option>
          {exams.map((exam) => (
            <option key={exam.slug} value={exam.slug}>
              {exam.title}
            </option>
          ))}
        </select>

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
          disabled={!effectiveExamSlug || aligning}
          onClick={() => onAlign(effectiveExamSlug, mode)}
          style={{
            height: "32px",
            padding: "0 14px",
            borderRadius: "6px",
            border: "none",
            backgroundColor:
              !effectiveExamSlug || aligning ? "var(--bg-elevated)" : "var(--accent-quiz)",
            color: !effectiveExamSlug || aligning ? "var(--text-secondary)" : "#FFFFFF",
            fontSize: "12.5px",
            fontWeight: 600,
            cursor: !effectiveExamSlug || aligning ? "not-allowed" : "pointer",
          }}
        >
          {aligning ? "Aligning..." : "Align Exam"}
        </button>
      </div>
    </div>
  );
}
