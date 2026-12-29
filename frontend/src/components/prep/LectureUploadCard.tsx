import { useRef, useState } from "react";
import { CheckCircle2, FileUp, Loader2 } from "lucide-react";
import { useExamStore } from "../../state/examStore";
import { usePrepStore } from "../../state/prepStore";
import type { ExamModeChoice } from "../../types/exam";
import type { OcrModeChoice, PrepStage, VisionModeChoice } from "../../types/prep";

const ACCEPTED_FILES = ".pdf,.pptx,.docx,.md,.markdown,.png,.jpg,.jpeg,.webp";

const PROGRESS_STEPS: Array<{ stage: PrepStage; label: string }> = [
  { stage: "extracting", label: "Extracting" },
  { stage: "describing_diagrams", label: "Describing Diagrams" },
  { stage: "aligning_exam", label: "Aligning Exam" },
  { stage: "building_objectives", label: "Building Objectives" },
  { stage: "ready", label: "Ready" },
];

const selectStyle: React.CSSProperties = {
  height: "30px",
  padding: "0 8px",
  borderRadius: "6px",
  border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-app)",
  color: "var(--text-primary)",
  fontSize: "12px",
};

function stageIndex(stage: PrepStage): number {
  const idx = PROGRESS_STEPS.findIndex((s) => s.stage === stage);
  return idx === -1 ? 0 : idx;
}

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
  const activeJob = usePrepStore((s) => s.activeJob);
  const selectedLecture = usePrepStore((s) => s.selectedLecture);
  const uploading = usePrepStore((s) => s.uploading);
  const error = usePrepStore((s) => s.error);
  const startUpload = usePrepStore((s) => s.startUpload);
  const exams = useExamStore((s) => s.exams);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [ocrMode, setOcrMode] = useState<OcrModeChoice>("standard");
  const [visionMode, setVisionMode] = useState<VisionModeChoice>("local_llama_vision");
  const [examSlug, setExamSlug] = useState<string>("");
  const [examMode, setExamMode] = useState<ExamModeChoice>("auto");

  const jobRunning =
    uploading ||
    (activeJob !== null && activeJob.stage !== "ready" && activeJob.stage !== "failed");
  const canPrepare = Boolean(selectedFile) && vaultValid && !jobRunning;

  const warnings = Array.from(
    new Set([...(activeJob?.warnings ?? []), ...(selectedLecture?.index.warnings ?? [])]),
  );
  const activeStageIdx = activeJob ? stageIndex(activeJob.stage) : -1;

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
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>OCR:</span>
            <button type="button" onClick={() => setOcrMode("standard")} style={toggleButtonStyle(ocrMode === "standard")}>
              Standard
            </button>
            <button type="button" onClick={() => setOcrMode("scanned_arabic")} style={toggleButtonStyle(ocrMode === "scanned_arabic")}>
              Scanned / Arabic
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Vision:</span>
            <button type="button" onClick={() => setVisionMode("local_llama_vision")} style={toggleButtonStyle(visionMode === "local_llama_vision")}>
              Offline Local (mmproj)
            </button>
            <button type="button" onClick={() => setVisionMode("auto")} style={toggleButtonStyle(visionMode === "auto")}>
              $0 Vision API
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

      {activeJob && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "8px", paddingTop: "4px" }}>
          {PROGRESS_STEPS.map((step, idx) => {
            const isDone = activeJob.stage === "ready" || (activeJob.stage !== "failed" && idx < activeStageIdx);
            const isCurrent = activeJob.stage !== "failed" && activeJob.stage !== "ready" && idx === activeStageIdx;
            return (
              <div
                key={step.stage}
                data-stage={step.stage}
                data-state={isDone ? "done" : isCurrent ? "active" : "pending"}
                style={{
                  display: "flex", alignItems: "center", gap: "6px", padding: "8px 10px",
                  borderRadius: "6px", backgroundColor: "var(--bg-app)", fontSize: "12px",
                  border: `1px solid ${isCurrent ? "var(--accent-main)" : isDone ? "var(--state-listening)" : "var(--border-subtle)"}`,
                  color: isDone || isCurrent ? "var(--text-primary)" : "var(--text-secondary)",
                }}
              >
                {isDone ? <CheckCircle2 size={14} color="var(--state-listening)" /> : isCurrent ? <Loader2 size={14} color="var(--accent-main)" /> : null}
                <span>{step.label}</span>
              </div>
            );
          })}
        </div>
      )}

      {(error || activeJob?.stage === "failed") && (
        <div role="alert" style={{ padding: "10px 12px", borderRadius: "6px", border: "1px solid var(--state-warn)", backgroundColor: "rgba(239, 68, 68, 0.12)", color: "var(--state-warn)", fontSize: "12.5px" }}>
          {error ?? activeJob?.error ?? "Lecture preparation failed."}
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
