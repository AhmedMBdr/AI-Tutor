import { useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { useExamStore } from "../../state/examStore";
import { usePrepStore } from "../../state/prepStore";
import type { ExamModeChoice } from "../../types/exam";
import type { OcrModeChoice, VisionModeChoice } from "../../types/prep";
import { PrepProgressSteps } from "./PrepProgressSteps";

const ACCEPTED_FILES = ".pdf,.pptx,.docx,.md,.markdown,.png,.jpg,.jpeg,.webp";

const selectStyle: React.CSSProperties = {
  height: "30px",
  padding: "0 8px",
  borderRadius: "6px",
  border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-app)",
  color: "var(--text-primary)",
  fontSize: "12px",
};

function toggleButtonStyle(active: boolean): React.CSSProperties {
  return {
    height: "30px",
    padding: "0 11px",
    borderRadius: "6px",
    border: active ? "1px solid var(--accent-main)" : "1px solid var(--border-subtle)",
    backgroundColor: active ? "rgba(79, 140, 255, 0.16)" : "var(--bg-elevated)",
    color: active ? "var(--text-primary)" : "var(--text-secondary)",
    fontSize: "12px",
    fontWeight: active ? 600 : 500,
    cursor: "pointer",
  };
}

export interface LectureUploadCardProps {
  vaultValid: boolean;
}

export function LectureUploadCard({ vaultValid }: LectureUploadCardProps) {
  const activeUploadJob = usePrepStore((s) => s.activeUploadJob);
  const selectedLecture = usePrepStore((s) => s.selectedLecture);
  const uploading = usePrepStore((s) => s.uploading);
  const error = usePrepStore((s) => s.error);
  const startUpload = usePrepStore((s) => s.startUpload);
  const exams = useExamStore((s) => s.exams);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [ocrMode, setOcrMode] = useState<OcrModeChoice>("standard");
  const [visionMode, setVisionMode] = useState<VisionModeChoice>("auto");
  const [examSlug, setExamSlug] = useState<string>("");
  const [examMode, setExamMode] = useState<ExamModeChoice>("auto");

  const jobRunning =
    uploading ||
    (activeUploadJob !== null &&
      activeUploadJob.stage !== "ready" &&
      activeUploadJob.stage !== "failed");
  const canPrepare = Boolean(selectedFile) && vaultValid && !jobRunning;

  const warnings = Array.from(
    new Set([...(activeUploadJob?.warnings ?? []), ...(selectedLecture?.index.warnings ?? [])]),
  );

  const activeExamSlug = exams.some((e) => e.slug === examSlug) ? examSlug : "";

  const handlePrepare = () => {
    if (!selectedFile || !vaultValid) return;
    void startUpload(selectedFile, {
      ocrMode,
      visionMode,
      examSlug: activeExamSlug || null,
      examMode: activeExamSlug ? examMode : undefined,
    });
  };

  return (
    <section
      style={{
        backgroundColor: "var(--bg-surface)", border: "1px solid var(--border-subtle)",
        borderRadius: "10px", padding: "16px", display: "flex", flexDirection: "column", gap: "14px",
      }}
    >
      <div style={{ fontSize: "15px", fontWeight: 600 }}>Upload & Configure Lecture</div>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) setSelectedFile(dropped);
        }}
        onClick={() => fileInputRef.current?.click()}
        style={{
          border: `1.5px dashed ${dragOver ? "var(--accent-main)" : "var(--border-subtle)"}`,
          borderRadius: "8px", padding: "20px", backgroundColor: "var(--bg-app)",
          display: "flex", flexDirection: "column", alignItems: "center", gap: "6px",
          cursor: "pointer", textAlign: "center",
        }}
      >
        <FileUp size={22} color="var(--accent-main)" />
        <div style={{ fontSize: "13.5px", fontWeight: 500 }}>
          {selectedFile ? selectedFile.name : "Drop a PDF, PPTX, DOCX, Markdown, or image here, or click to browse"}
        </div>
        <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
          Extracted offline on CPU; saved to Obsidian AI-Tutor/lectures/
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_FILES}
          style={{ display: "none" }}
          onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
        />
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "14px", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "14px", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>OCR:</span>
            <button type="button" onClick={() => setOcrMode("standard")} style={toggleButtonStyle(ocrMode === "standard")}>
              Standard
            </button>
            <button type="button" onClick={() => setOcrMode("force_ocr")} style={toggleButtonStyle(ocrMode === "force_ocr")}>
              Force OCR
            </button>
            <button type="button" onClick={() => setOcrMode("scanned_arabic")} style={toggleButtonStyle(ocrMode === "scanned_arabic")}>
              Scanned / Arabic
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Vision:</span>
            <button type="button" onClick={() => setVisionMode("auto")} style={toggleButtonStyle(visionMode === "auto")}>
              Auto (Settings)
            </button>
            <button type="button" onClick={() => setVisionMode("local_llama_vision")} style={toggleButtonStyle(visionMode === "local_llama_vision")}>
              Offline Local (mmproj)
            </button>
            <button type="button" onClick={() => setVisionMode("skip")} style={toggleButtonStyle(visionMode === "skip")}>
              Skip Vision
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
            <label htmlFor="upload-exam-select" style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
              Attach Exam:
            </label>
            <select id="upload-exam-select" value={activeExamSlug} onChange={(e) => setExamSlug(e.target.value)} style={selectStyle}>
              <option value="">None</option>
              {exams.map((exam) => (
                <option key={exam.slug} value={exam.slug}>{exam.title}</option>
              ))}
            </select>
            {activeExamSlug && (
              <select aria-label="Upload Exam Mode" value={examMode} onChange={(e) => setExamMode(e.target.value as ExamModeChoice)} style={selectStyle}>
                <option value="auto">Auto match</option>
                <option value="style_only">Style only</option>
              </select>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={handlePrepare}
          disabled={!canPrepare}
          style={{
            height: "34px", padding: "0 16px", borderRadius: "6px", border: "none",
            backgroundColor: canPrepare ? "var(--accent-main)" : "var(--bg-elevated)",
            color: canPrepare ? "#FFFFFF" : "var(--text-secondary)",
            fontSize: "13px", fontWeight: 600, cursor: canPrepare ? "pointer" : "not-allowed",
          }}
        >
          {jobRunning ? "Preparing..." : "Prepare Lecture"}
        </button>
      </div>

      {activeUploadJob && <PrepProgressSteps job={activeUploadJob} />}

      {(error || activeUploadJob?.stage === "failed") && (
        <div role="alert" style={{ padding: "10px 12px", borderRadius: "6px", border: "1px solid var(--state-warn)", backgroundColor: "rgba(239, 68, 68, 0.12)", color: "var(--state-warn)", fontSize: "12.5px" }}>
          {error ?? activeUploadJob?.error ?? "Lecture preparation failed."}
        </div>
      )}

      {warnings.length > 0 && (
        <div style={{ padding: "10px 12px", borderRadius: "6px", border: "1px solid var(--accent-branch)", backgroundColor: "rgba(245, 158, 11, 0.12)", color: "var(--accent-branch)", fontSize: "12.5px", display: "flex", flexDirection: "column", gap: "4px" }}>
          {warnings.map((w, i) => <div key={`warn-${i}`}>{w}</div>)}
        </div>
      )}
    </section>
  );
}
