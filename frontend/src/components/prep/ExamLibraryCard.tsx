import { useState } from "react";
import { FileText, Loader2, Trash2 } from "lucide-react";
import { useExamStore } from "../../state/examStore";
import type { ExamJobStage } from "../../types/exam";
import type { OcrModeChoice } from "../../types/prep";

const ACCEPTED_EXAM_FILES = ".pdf,.pptx,.docx,.md,.markdown,.png,.jpg,.jpeg,.webp";

const STAGE_LABELS: Record<ExamJobStage, string> = {
  extracting: "Extracting",
  parsing_questions: "Parsing Questions",
  profiling_style: "Profiling Style",
  ready: "Ready",
  failed: "Failed",
};

const cardStyle: React.CSSProperties = {
  backgroundColor: "var(--bg-surface)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "10px",
  padding: "14px 16px",
  display: "flex",
  flexDirection: "column",
  gap: "12px",
};

const selectStyle: React.CSSProperties = {
  height: "32px",
  padding: "0 8px",
  borderRadius: "6px",
  border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-app)",
  color: "var(--text-primary)",
  fontSize: "12px",
};

const btnSmall: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: "4px", height: "28px", padding: "0 10px",
  borderRadius: "6px", border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)", fontSize: "12px",
};

export interface ExamLibraryCardProps {
  vaultValid: boolean;
}

export function ExamLibraryCard({ vaultValid }: ExamLibraryCardProps) {
  const exams = useExamStore((s) => s.exams);
  const activeExamJob = useExamStore((s) => s.activeExamJob);
  const uploadingExam = useExamStore((s) => s.uploadingExam);
  const error = useExamStore((s) => s.error);
  const uploadExamFile = useExamStore((s) => s.uploadExamFile);
  const removeExam = useExamStore((s) => s.removeExam);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [ocrMode, setOcrMode] = useState<OcrModeChoice>("standard");
  const [confirmDeleteSlug, setConfirmDeleteSlug] = useState<string | null>(null);
  const [deletingSlugs, setDeletingSlugs] = useState<Record<string, boolean>>({});

  const handleConfirmDelete = async (slug: string) => {
    if (deletingSlugs[slug]) return;
    setDeletingSlugs((prev) => ({ ...prev, [slug]: true }));
    try {
      await removeExam(slug);
    } finally {
      setDeletingSlugs((prev) => {
        const next = { ...prev };
        delete next[slug];
        return next;
      });
      setConfirmDeleteSlug((cur) => (cur === slug ? null : cur));
    }
  };

  const jobRunning =
    uploadingExam ||
    (activeExamJob !== null &&
      activeExamJob.stage !== "ready" &&
      activeExamJob.stage !== "failed");
  const canUpload = Boolean(selectedFile) && vaultValid && !jobRunning;

  const handleUpload = () => {
    if (!selectedFile || !vaultValid || jobRunning) return;
    void uploadExamFile(selectedFile, ocrMode);
  };

  return (
    <section style={cardStyle}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <FileText size={15} color="var(--accent-quiz)" />
          <span style={{ fontSize: "14px", fontWeight: 600 }}>Exam Library</span>
        </div>
        <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
          Upload past exams to align lecture quizzes
        </span>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
        <label htmlFor="exam-file-input" style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
          Exam File
        </label>
        <input
          id="exam-file-input"
          type="file"
          accept={ACCEPTED_EXAM_FILES}
          onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
          style={{ fontSize: "12.5px", color: "var(--text-primary)", maxWidth: "240px" }}
        />

        <select
          aria-label="Exam OCR Mode"
          value={ocrMode}
          onChange={(e) => setOcrMode(e.target.value as OcrModeChoice)}
          style={selectStyle}
        >
          <option value="standard">Standard OCR</option>
          <option value="scanned_arabic">Scanned / Arabic OCR</option>
        </select>

        <button
          type="button"
          onClick={handleUpload}
          disabled={!canUpload}
          style={{
            height: "32px",
            padding: "0 14px",
            borderRadius: "6px",
            border: "none",
            backgroundColor: canUpload ? "var(--accent-quiz)" : "var(--bg-elevated)",
            color: canUpload ? "#FFFFFF" : "var(--text-secondary)",
            fontSize: "12.5px",
            fontWeight: 600,
            cursor: canUpload ? "pointer" : "not-allowed",
          }}
        >
          {jobRunning ? "Analyzing..." : "Upload Exam"}
        </button>
      </div>

      {activeExamJob && activeExamJob.stage !== "ready" && activeExamJob.stage !== "failed" && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            padding: "8px 10px",
            borderRadius: "6px",
            backgroundColor: "var(--bg-app)",
            border: "1px solid var(--accent-quiz)",
            fontSize: "12px",
          }}
        >
          <Loader2 size={14} color="var(--accent-quiz)" />
          <span>{STAGE_LABELS[activeExamJob.stage]}</span>
          <span style={{ color: "var(--text-secondary)", fontFamily: "var(--font-mono)" }}>
            {Math.round(activeExamJob.progress * 100)}%
          </span>
        </div>
      )}

      {(error || activeExamJob?.stage === "failed") && (
        <div
          role="alert"
          style={{
            padding: "8px 10px",
            borderRadius: "6px",
            border: "1px solid var(--state-warn)",
            backgroundColor: "rgba(239, 68, 68, 0.12)",
            color: "var(--state-warn)",
            fontSize: "12px",
          }}
        >
          {error ?? activeExamJob?.error ?? "Exam analysis failed."}
        </div>
      )}

      {exams.length === 0 ? (
        <div style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}>
          No past exams uploaded yet.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {exams.map((exam) => {
            const isDeleting = Boolean(deletingSlugs[exam.slug]);
            return (
              <div
                key={exam.slug}
                style={{
                  display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px",
                  padding: "8px 10px", borderRadius: "8px", backgroundColor: "var(--bg-app)",
                  border: "1px solid var(--border-subtle)", flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span style={{ fontSize: "13px", fontWeight: 500 }}>{exam.title}</span>
                  <span style={{ fontSize: "11.5px", color: "var(--text-secondary)", fontFamily: "var(--font-mono)" }}>
                    {exam.question_count} question{exam.question_count === 1 ? "" : "s"}
                  </span>
                  <span
                    style={{
                      fontSize: "11px", fontWeight: 600, padding: "1px 7px", borderRadius: "999px",
                      backgroundColor: "rgba(168, 85, 247, 0.16)", border: "1px solid rgba(168, 85, 247, 0.45)",
                      color: "var(--accent-quiz)", fontFamily: "var(--font-mono)",
                    }}
                  >
                    {exam.dominant_format}
                  </span>
                </div>
                {confirmDeleteSlug === exam.slug ? (
                  <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => void handleConfirmDelete(exam.slug)}
                      style={{
                        ...btnSmall, border: "none", backgroundColor: "var(--state-warn)", color: "#FFFFFF",
                        fontWeight: 600, cursor: isDeleting ? "not-allowed" : "pointer",
                      }}
                    >
                      {isDeleting ? "Deleting..." : "Confirm"}
                    </button>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => setConfirmDeleteSlug(null)}
                      style={{ ...btnSmall, padding: "0 8px", cursor: isDeleting ? "not-allowed" : "pointer" }}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={isDeleting}
                    onClick={() => setConfirmDeleteSlug(exam.slug)}
                    style={{ ...btnSmall, cursor: isDeleting ? "not-allowed" : "pointer" }}
                  >
                    <Trash2 size={12} />
                    {isDeleting ? "Deleting..." : "Delete"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
