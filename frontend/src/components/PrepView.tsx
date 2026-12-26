import { useEffect, useRef, useState } from "react";
import { AlertTriangle, BookOpen, CheckCircle2, FileUp, Loader2 } from "lucide-react";
import { fetchSettings, saveSettings } from "../api/system";
import { usePrepStore } from "../state/prepStore";
import { useSystemStore } from "../state/systemStore";
import type { OcrModeChoice, PrepStage, VisionModeChoice } from "../types/prep";
import { ObjectiveEditor } from "./ObjectiveEditor";

const ACCEPTED_FILES = ".pdf,.pptx,.docx,.md,.markdown,.png,.jpg,.jpeg,.webp";

const PROGRESS_STEPS: Array<{ stage: PrepStage; label: string }> = [
  { stage: "extracting", label: "Extracting" },
  { stage: "describing_diagrams", label: "Describing Diagrams" },
  { stage: "building_objectives", label: "Building Objectives" },
  { stage: "ready", label: "Ready" },
];

function stageIndex(stage: PrepStage): number {
  const idx = PROGRESS_STEPS.findIndex((s) => s.stage === stage);
  return idx === -1 ? 0 : idx;
}

export function PrepView() {
  const health = useSystemStore((s) => s.health);
  const refreshHealth = useSystemStore((s) => s.refreshHealth);

  const lectures = usePrepStore((s) => s.lectures);
  const selectedLecture = usePrepStore((s) => s.selectedLecture);
  const activeJob = usePrepStore((s) => s.activeJob);
  const loadingLectures = usePrepStore((s) => s.loadingLectures);
  const uploading = usePrepStore((s) => s.uploading);
  const error = usePrepStore((s) => s.error);
  const loadLectures = usePrepStore((s) => s.loadLectures);
  const selectLecture = usePrepStore((s) => s.selectLecture);
  const startUpload = usePrepStore((s) => s.startUpload);
  const stopPolling = usePrepStore((s) => s.stopPolling);
  const saveObjectiveEdit = usePrepStore((s) => s.saveObjectiveEdit);
  const startLesson = usePrepStore((s) => s.startLesson);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [ocrMode, setOcrMode] = useState<OcrModeChoice>("standard");
  const [visionMode, setVisionMode] = useState<VisionModeChoice>("local_llama_vision");

  const [vaultPath, setVaultPath] = useState(health?.obsidian_vault.path ?? "");
  const prevHealthVaultPathRef = useRef(health?.obsidian_vault.path ?? "");
  const [savingVault, setSavingVault] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);

  const vaultValid = health?.obsidian_vault.status === "valid";

  useEffect(() => {
    const nextPath = health?.obsidian_vault.path ?? "";
    if (nextPath !== prevHealthVaultPathRef.current) {
      prevHealthVaultPathRef.current = nextPath;
      setVaultPath(nextPath);
    }
  }, [health?.obsidian_vault.path]);

  useEffect(() => {
    if (vaultValid) {
      void loadLectures();
    }
  }, [vaultValid, loadLectures]);

  useEffect(() => {
    return () => {
      stopPolling();
    };
  }, [stopPolling]);

  const handleSaveVault = async () => {
    const trimmed = vaultPath.trim();
    if (!trimmed) {
      setVaultError("Please enter your Obsidian Vault folder path.");
      return;
    }
    setSavingVault(true);
    setVaultError(null);
    try {
      const current = await fetchSettings();
      await saveSettings({ ...current, obsidian_vault_path: trimmed });
      await refreshHealth();
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : "Failed to save vault path");
    } finally {
      setSavingVault(false);
    }
  };

  const handlePrepare = () => {
    if (!selectedFile || !vaultValid) {
      return;
    }
    void startUpload(selectedFile, { ocrMode, visionMode });
  };

  const jobRunning =
    uploading ||
    (activeJob !== null && activeJob.stage !== "ready" && activeJob.stage !== "failed");

  const warnings = Array.from(
    new Set([
      ...(activeJob?.warnings ?? []),
      ...(selectedLecture?.index.warnings ?? []),
    ]),
  );

  const activeStageIdx = activeJob ? stageIndex(activeJob.stage) : -1;

  const toggleButtonStyle = (active: boolean): React.CSSProperties => ({
    height: "30px",
    padding: "0 11px",
    borderRadius: "6px",
    border: active
      ? "1px solid var(--accent-main)"
      : "1px solid var(--border-subtle)",
    backgroundColor: active ? "rgba(79, 140, 255, 0.16)" : "var(--bg-elevated)",
    color: active ? "var(--text-primary)" : "var(--text-secondary)",
    fontSize: "12px",
    fontWeight: active ? 600 : 500,
    cursor: "pointer",
  });

  return (
    <div
      style={{
        height: "100%",
        overflowY: "auto",
        padding: "24px 16px",
        backgroundColor: "var(--bg-app)",
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          maxWidth: "880px",
          margin: "0 auto",
          display: "flex",
          flexDirection: "column",
          gap: "16px",
        }}
      >
        {!vaultValid && (
          <section
            style={{
              backgroundColor: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              borderLeft: "4px solid var(--accent-branch)",
              borderRadius: "10px",
              padding: "14px 16px",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <AlertTriangle size={16} color="var(--accent-branch)" />
              <span style={{ fontSize: "13.5px", fontWeight: 600 }}>
                Configure your Obsidian Vault before preparing lectures
              </span>
            </div>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <input
                type="text"
                aria-label="Obsidian Vault Path"
                placeholder="C:\local-ai\Memory\Memory"
                value={vaultPath}
                onChange={(e) => setVaultPath(e.target.value)}
                style={{
                  flex: 1,
                  minWidth: "240px",
                  height: "34px",
                  padding: "0 10px",
                  borderRadius: "6px",
                  border: "1px solid var(--border-subtle)",
                  backgroundColor: "var(--bg-app)",
                  color: "var(--text-primary)",
                  fontSize: "13px",
                  fontFamily: "var(--font-mono)",
                }}
              />
              <button
                type="button"
                onClick={() => void handleSaveVault()}
                disabled={savingVault}
                style={{
                  height: "34px",
                  padding: "0 14px",
                  borderRadius: "6px",
                  border: "none",
                  backgroundColor: "var(--accent-branch)",
                  color: "#0F1117",
                  fontSize: "12.5px",
                  fontWeight: 600,
                  cursor: savingVault ? "wait" : "pointer",
                }}
              >
                {savingVault ? "Saving..." : "Save Vault Path"}
              </button>
            </div>
            {vaultError && (
              <div style={{ fontSize: "12px", color: "var(--state-warn)" }}>{vaultError}</div>
            )}
          </section>
        )}

        <section
          style={{
            backgroundColor: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "10px",
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
          }}
        >
          <div style={{ fontSize: "15px", fontWeight: 600 }}>Upload & Configure Lecture</div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const dropped = e.dataTransfer.files?.[0];
              if (dropped) {
                setSelectedFile(dropped);
              }
            }}
            onClick={() => fileInputRef.current?.click()}
            style={{
              border: `1.5px dashed ${
                dragOver ? "var(--accent-main)" : "var(--border-subtle)"
              }`,
              borderRadius: "8px",
              padding: "20px",
              backgroundColor: "var(--bg-app)",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: "6px",
              cursor: "pointer",
              textAlign: "center",
            }}
          >
            <FileUp size={22} color="var(--accent-main)" />
            <div style={{ fontSize: "13.5px", fontWeight: 500 }}>
              {selectedFile
                ? selectedFile.name
                : "Drop a PDF, PPTX, DOCX, Markdown, or image here, or click to browse"}
            </div>
            <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
              Extracted offline on CPU; saved to Obsidian AI-Tutor/lectures/
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPTED_FILES}
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setSelectedFile(file);
              }}
            />
          </div>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "16px",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", gap: "14px", alignItems: "center" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>OCR:</span>
                <button
                  type="button"
                  onClick={() => setOcrMode("standard")}
                  style={toggleButtonStyle(ocrMode === "standard")}
                >
                  Standard
                </button>
                <button
                  type="button"
                  onClick={() => setOcrMode("scanned_arabic")}
                  style={toggleButtonStyle(ocrMode === "scanned_arabic")}
                >
                  Scanned / Arabic
                </button>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Vision:</span>
                <button
                  type="button"
                  onClick={() => setVisionMode("local_llama_vision")}
                  style={toggleButtonStyle(visionMode === "local_llama_vision")}
                >
                  Offline Local (mmproj)
                </button>
                <button
                  type="button"
                  onClick={() => setVisionMode("auto")}
                  style={toggleButtonStyle(visionMode === "auto")}
                >
                  $0 Vision API
                </button>
                <button
                  type="button"
                  onClick={() => setVisionMode("skip")}
                  style={toggleButtonStyle(visionMode === "skip")}
                >
                  Skip Vision
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={handlePrepare}
              disabled={!selectedFile || !vaultValid || jobRunning}
              style={{
                height: "34px",
                padding: "0 16px",
                borderRadius: "6px",
                border: "none",
                backgroundColor:
                  !selectedFile || !vaultValid || jobRunning
                    ? "var(--bg-elevated)"
                    : "var(--accent-main)",
                color:
                  !selectedFile || !vaultValid || jobRunning
                    ? "var(--text-secondary)"
                    : "#FFFFFF",
                fontSize: "13px",
                fontWeight: 600,
                cursor:
                  !selectedFile || !vaultValid || jobRunning ? "not-allowed" : "pointer",
              }}
            >
              {jobRunning ? "Preparing..." : "Prepare Lecture"}
            </button>
          </div>

          {activeJob && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                gap: "8px",
                paddingTop: "4px",
              }}
            >
              {PROGRESS_STEPS.map((step, idx) => {
                const isDone =
                  activeJob.stage === "ready" ||
                  (activeJob.stage !== "failed" && idx < activeStageIdx);
                const isCurrent =
                  activeJob.stage !== "failed" &&
                  activeJob.stage !== "ready" &&
                  idx === activeStageIdx;

                return (
                  <div
                    key={step.stage}
                    data-stage={step.stage}
                    data-state={isDone ? "done" : isCurrent ? "active" : "pending"}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "8px 10px",
                      borderRadius: "6px",
                      backgroundColor: "var(--bg-app)",
                      border: `1px solid ${
                        isCurrent
                          ? "var(--accent-main)"
                          : isDone
                            ? "var(--state-listening)"
                            : "var(--border-subtle)"
                      }`,
                      fontSize: "12px",
                      color:
                        isDone || isCurrent
                          ? "var(--text-primary)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {isDone ? (
                      <CheckCircle2 size={14} color="var(--state-listening)" />
                    ) : isCurrent ? (
                      <Loader2 size={14} color="var(--accent-main)" />
                    ) : null}
                    <span>{step.label}</span>
                  </div>
                );
              })}
            </div>
          )}

          {(error || activeJob?.stage === "failed") && (
            <div
              role="alert"
              style={{
                padding: "10px 12px",
                borderRadius: "6px",
                border: "1px solid var(--state-warn)",
                backgroundColor: "rgba(239, 68, 68, 0.12)",
                color: "var(--state-warn)",
                fontSize: "12.5px",
              }}
            >
              {error ?? activeJob?.error ?? "Lecture preparation failed."}
            </div>
          )}

          {warnings.length > 0 && (
            <div
              style={{
                padding: "10px 12px",
                borderRadius: "6px",
                border: "1px solid var(--accent-branch)",
                backgroundColor: "rgba(245, 158, 11, 0.12)",
                color: "var(--accent-branch)",
                fontSize: "12.5px",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              {warnings.map((w, i) => (
                <div key={`warn-${i}`}>{w}</div>
              ))}
            </div>
          )}
        </section>

        <section
          style={{
            backgroundColor: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "10px",
            padding: "12px 16px",
            display: "flex",
            flexDirection: "column",
            gap: "10px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <BookOpen size={15} color="var(--text-secondary)" />
            <span style={{ fontSize: "13.5px", fontWeight: 600 }}>Prepared Lectures</span>
            {loadingLectures && (
              <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                Loading...
              </span>
            )}
          </div>
          {lectures.length === 0 ? (
            <div style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}>
              No prepared lectures yet. Upload a lecture above to generate objectives.
            </div>
          ) : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              {lectures.map((lec) => {
                const isSelected = selectedLecture?.index.slug === lec.slug;
                return (
                  <button
                    key={lec.slug}
                    type="button"
                    onClick={() => void selectLecture(lec.slug)}
                    style={{
                      padding: "6px 12px",
                      borderRadius: "8px",
                      border: isSelected
                        ? "1px solid var(--accent-main)"
                        : "1px solid var(--border-subtle)",
                      backgroundColor: isSelected
                        ? "rgba(79, 140, 255, 0.16)"
                        : "var(--bg-elevated)",
                      color: "var(--text-primary)",
                      fontSize: "12.5px",
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "8px",
                    }}
                  >
                    <span style={{ fontWeight: 500 }}>{lec.title}</span>
                    <span
                      style={{
                        fontSize: "11px",
                        color: "var(--text-secondary)",
                        fontFamily: "var(--font-mono)",
                      }}
                    >
                      {lec.objective_count} obj
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {selectedLecture && (
          <section style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: "12px",
                padding: "4px 2px",
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: "18px", fontWeight: 600 }}>
                  {selectedLecture.index.title}
                </h2>
                <div style={{ fontSize: "12.5px", color: "var(--text-secondary)", marginTop: "2px" }}>
                  {selectedLecture.index.source_filename} · {selectedLecture.objectives.length}{" "}
                  objective{selectedLecture.objectives.length === 1 ? "" : "s"}
                </div>
              </div>

              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() =>
                    startLesson(
                      selectedLecture.index.slug,
                      selectedLecture.index.title,
                      "en",
                    )
                  }
                  style={{
                    height: "34px",
                    padding: "0 14px",
                    borderRadius: "6px",
                    border: "none",
                    backgroundColor: "var(--accent-main)",
                    color: "#FFFFFF",
                    fontSize: "12.5px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Start Lesson (English)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    startLesson(
                      selectedLecture.index.slug,
                      selectedLecture.index.title,
                      "ar-EG",
                    )
                  }
                  style={{
                    height: "34px",
                    padding: "0 14px",
                    borderRadius: "6px",
                    border: "1px solid var(--accent-main)",
                    backgroundColor: "var(--bg-elevated)",
                    color: "var(--text-primary)",
                    fontSize: "12.5px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Start Lesson (Egyptian Arabic)
                </button>
              </div>
            </div>

            {selectedLecture.objectives.map((objective) => (
              <ObjectiveEditor
                key={`${selectedLecture.index.slug}-obj-${objective.number}`}
                lectureSlug={selectedLecture.index.slug}
                objective={objective}
                diagrams={selectedLecture.diagrams}
                onSave={(num, payload) =>
                  saveObjectiveEdit(selectedLecture.index.slug, num, payload)
                }
              />
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
