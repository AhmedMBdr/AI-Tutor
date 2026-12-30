import { useEffect, useRef, useState } from "react";
import { AlertTriangle, BookOpen, Loader2 } from "lucide-react";
import { fetchSettings, saveSettings } from "../api/system";
import { useExamStore } from "../state/examStore";
import { usePrepStore } from "../state/prepStore";
import { useSystemStore } from "../state/systemStore";
import { ObjectiveEditor } from "./ObjectiveEditor";
import { ExamAlignBar } from "./prep/ExamAlignBar";
import { ExamLibraryCard } from "./prep/ExamLibraryCard";
import { LectureUploadCard } from "./prep/LectureUploadCard";

const panelStyle: React.CSSProperties = {
  backgroundColor: "var(--bg-surface)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "10px",
  padding: "12px 16px",
  display: "flex",
  flexDirection: "column",
  gap: "10px",
};

export function PrepView() {
  const health = useSystemStore((s) => s.health);
  const refreshHealth = useSystemStore((s) => s.refreshHealth);

  const lectures = usePrepStore((s) => s.lectures);
  const selectedLecture = usePrepStore((s) => s.selectedLecture);
  const loadingLectures = usePrepStore((s) => s.loadingLectures);
  const aligningExam = usePrepStore((s) => s.aligningExam);
  const loadLectures = usePrepStore((s) => s.loadLectures);
  const selectLecture = usePrepStore((s) => s.selectLecture);
  const alignSelectedLectureWithExam = usePrepStore((s) => s.alignSelectedLectureWithExam);
  const stopPolling = usePrepStore((s) => s.stopPolling);
  const saveObjectiveEdit = usePrepStore((s) => s.saveObjectiveEdit);
  const startLesson = usePrepStore((s) => s.startLesson);

  const exams = useExamStore((s) => s.exams);
  const loadExams = useExamStore((s) => s.loadExams);
  const stopExamPolling = useExamStore((s) => s.stopExamPolling);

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
      void loadExams();
    }
  }, [vaultValid, loadLectures, loadExams]);

  useEffect(() => {
    return () => {
      stopPolling();
      stopExamPolling();
    };
  }, [stopPolling, stopExamPolling]);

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

  return (
    <div style={{ height: "100%", overflowY: "auto", padding: "24px 16px", backgroundColor: "var(--bg-app)", boxSizing: "border-box" }}>
      <div style={{ maxWidth: "880px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "16px" }}>
        {!vaultValid && (
          <section style={{ ...panelStyle, padding: "14px 16px", borderLeft: "4px solid var(--accent-branch)" }}>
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
                  flex: 1, minWidth: "240px", height: "34px", padding: "0 10px", borderRadius: "6px",
                  border: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-app)",
                  color: "var(--text-primary)", fontSize: "13px", fontFamily: "var(--font-mono)",
                }}
              />
              <button
                type="button"
                onClick={() => void handleSaveVault()}
                disabled={savingVault}
                style={{
                  height: "34px", padding: "0 14px", borderRadius: "6px", border: "none",
                  backgroundColor: "var(--accent-branch)", color: "#0F1117",
                  fontSize: "12.5px", fontWeight: 600, cursor: savingVault ? "wait" : "pointer",
                }}
              >
                {savingVault ? "Saving..." : "Save Vault Path"}
              </button>
            </div>
            {vaultError && <div style={{ fontSize: "12px", color: "var(--state-warn)" }}>{vaultError}</div>}
          </section>
        )}

        <LectureUploadCard vaultValid={vaultValid} />
        <ExamLibraryCard vaultValid={vaultValid} />

        <section style={panelStyle}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <BookOpen size={15} color="var(--text-secondary)" />
            <span style={{ fontSize: "13.5px", fontWeight: 600 }}>Prepared Lectures</span>
            {loadingLectures && <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Loading...</span>}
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
                      padding: "6px 12px", borderRadius: "8px", cursor: "pointer",
                      border: isSelected ? "1px solid var(--accent-main)" : "1px solid var(--border-subtle)",
                      backgroundColor: isSelected ? "rgba(79, 140, 255, 0.16)" : "var(--bg-elevated)",
                      color: "var(--text-primary)", fontSize: "12.5px",
                      display: "inline-flex", alignItems: "center", gap: "8px",
                    }}
                  >
                    <span style={{ fontWeight: 500 }}>{lec.title}</span>
                    <span style={{ fontSize: "11px", color: "var(--text-secondary)", fontFamily: "var(--font-mono)" }}>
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
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px", padding: "4px 2px" }}>
              <div>
                <h2 style={{ margin: 0, fontSize: "18px", fontWeight: 600 }}>{selectedLecture.index.title}</h2>
                <div style={{ fontSize: "12.5px", color: "var(--text-secondary)", marginTop: "2px" }}>
                  {selectedLecture.index.source_filename} · {selectedLecture.objectives.length}{" "}
                  objective{selectedLecture.objectives.length === 1 ? "" : "s"}
                </div>
                {(selectedLecture.index.vision_status === "pending" ||
                  selectedLecture.index.vision_status === "running") && (
                  <div
                    role="status"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      marginTop: "6px",
                      padding: "3px 9px",
                      borderRadius: "999px",
                      fontSize: "11.5px",
                      border: "1px solid var(--accent-main)",
                      backgroundColor: "rgba(79, 140, 255, 0.12)",
                      color: "var(--accent-main)",
                    }}
                  >
                    <Loader2 size={12} />
                    <span>Enriching diagrams in background...</span>
                  </div>
                )}
              </div>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => startLesson(selectedLecture.index.slug, selectedLecture.index.title, "en")}
                  style={{ height: "34px", padding: "0 14px", borderRadius: "6px", border: "none", backgroundColor: "var(--accent-main)", color: "#FFFFFF", fontSize: "12.5px", fontWeight: 600, cursor: "pointer" }}
                >
                  Start Lesson (English)
                </button>
                <button
                  type="button"
                  onClick={() => startLesson(selectedLecture.index.slug, selectedLecture.index.title, "ar-EG")}
                  style={{ height: "34px", padding: "0 14px", borderRadius: "6px", border: "1px solid var(--accent-main)", backgroundColor: "var(--bg-elevated)", color: "var(--text-primary)", fontSize: "12.5px", fontWeight: 600, cursor: "pointer" }}
                >
                  Start Lesson (Egyptian Arabic)
                </button>
              </div>
            </div>

            <ExamAlignBar
              lecture={selectedLecture.index}
              exams={exams}
              aligning={aligningExam}
              onAlign={(slugs, mode) => void alignSelectedLectureWithExam(slugs, mode)}
            />

            {selectedLecture.objectives.map((objective) => (
              <ObjectiveEditor
                key={`${selectedLecture.index.slug}-obj-${objective.number}`}
                lectureSlug={selectedLecture.index.slug}
                objective={objective}
                diagrams={selectedLecture.diagrams}
                onSave={(num, payload) => saveObjectiveEdit(selectedLecture.index.slug, num, payload)}
              />
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
