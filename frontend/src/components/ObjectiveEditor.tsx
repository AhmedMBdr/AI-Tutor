import { useState } from "react";
import { ChevronDown, ChevronRight, Pencil } from "lucide-react";
import { lectureAssetUrl } from "../api/prep";
import type {
  DiagramDescription,
  ObjectiveChunk,
  ObjectiveUpdateRequest,
} from "../types/prep";

interface ObjectiveEditorProps {
  lectureSlug: string;
  objective: ObjectiveChunk;
  diagrams: DiagramDescription[];
  onSave: (
    objectiveNumber: number,
    payload: ObjectiveUpdateRequest,
  ) => Promise<ObjectiveChunk>;
}

const inputStyle: React.CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "8px 10px",
  borderRadius: "6px",
  border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-app)",
  color: "var(--text-primary)",
  fontSize: "13px",
  fontFamily: "var(--font-sans)",
};

const labelStyle: React.CSSProperties = {
  display: "block",
  fontSize: "11px",
  fontWeight: 600,
  color: "var(--text-secondary)",
  marginBottom: "4px",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
};

function parseLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function ObjectiveEditor({
  lectureSlug,
  objective,
  diagrams,
  onSave,
}: ObjectiveEditorProps) {
  const [expanded, setExpanded] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [title, setTitle] = useState(objective.title);
  const [conceptsMd, setConceptsMd] = useState(objective.concepts_md);
  const [codeText, setCodeText] = useState(objective.code_and_equations.join("\n"));
  const [visualText, setVisualText] = useState(objective.visual_sequence.join("\n"));
  const [quizPrompt, setQuizPrompt] = useState(objective.quiz_prompt);
  const [quizRubricText, setQuizRubricText] = useState(objective.quiz_rubric.join("\n"));

  const matchedDiagrams = diagrams.filter((d) =>
    objective.diagram_refs.includes(d.diagram_id),
  );

  const openEdit = () => {
    setTitle(objective.title);
    setConceptsMd(objective.concepts_md);
    setCodeText(objective.code_and_equations.join("\n"));
    setVisualText(objective.visual_sequence.join("\n"));
    setQuizPrompt(objective.quiz_prompt);
    setQuizRubricText(objective.quiz_rubric.join("\n"));
    setEditError(null);
    setExpanded(true);
    setEditing(true);
  };

  const handleSave = async () => {
    setSaving(true);
    setEditError(null);
    try {
      await onSave(objective.number, {
        title,
        source_pages: objective.source_pages,
        concepts_md: conceptsMd,
        code_and_equations: parseLines(codeText),
        diagram_refs: objective.diagram_refs,
        visual_sequence: parseLines(visualText),
        quiz_prompt: quizPrompt,
        quiz_rubric: parseLines(quizRubricText),
      });
      setEditing(false);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Failed to save objective");
    } finally {
      setSaving(false);
    }
  };

  const fieldId = (suffix: string) => `obj-${objective.number}-${suffix}`;

  return (
    <article
      style={{
        backgroundColor: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "10px",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          padding: "12px 14px",
          borderBottom: expanded ? "1px solid var(--border-subtle)" : "none",
        }}
      >
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            background: "none",
            border: "none",
            padding: 0,
            color: "var(--text-primary)",
            cursor: "pointer",
            textAlign: "left",
            flex: 1,
            minWidth: 0,
          }}
        >
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <span
            style={{
              fontSize: "11px",
              fontWeight: 600,
              padding: "2px 7px",
              borderRadius: "999px",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--accent-main)",
              flexShrink: 0,
            }}
          >
            Obj {objective.number}
          </span>
          <span
            style={{
              fontSize: "14px",
              fontWeight: 600,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {objective.title}
          </span>
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
          {objective.source_pages.length > 0 && (
            <span
              style={{
                fontSize: "11px",
                padding: "2px 7px",
                borderRadius: "999px",
                backgroundColor: "var(--bg-elevated)",
                color: "var(--text-secondary)",
                fontFamily: "var(--font-mono)",
              }}
            >
              p. {objective.source_pages.join(", ")}
            </span>
          )}
          <span
            style={{
              fontSize: "11px",
              padding: "2px 8px",
              borderRadius: "999px",
              backgroundColor: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              color:
                objective.token_count > 1200
                  ? "var(--state-warn)"
                  : "var(--text-secondary)",
              fontFamily: "var(--font-mono)",
            }}
          >
            {objective.token_count} / 1200 tok
          </span>
          {!editing && (
            <button
              type="button"
              onClick={openEdit}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                height: "28px",
                padding: "0 10px",
                borderRadius: "6px",
                border: "1px solid var(--border-subtle)",
                backgroundColor: "var(--bg-elevated)",
                color: "var(--text-primary)",
                fontSize: "12px",
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              <Pencil size={12} />
              Edit
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div style={{ padding: "14px", display: "flex", flexDirection: "column", gap: "14px" }}>
          {editing ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <div>
                <label htmlFor={fieldId("title")} style={labelStyle}>
                  Objective Title
                </label>
                <input
                  id={fieldId("title")}
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label htmlFor={fieldId("concepts")} style={labelStyle}>
                  Concept Facts
                </label>
                <textarea
                  id={fieldId("concepts")}
                  rows={4}
                  value={conceptsMd}
                  onChange={(e) => setConceptsMd(e.target.value)}
                  style={{ ...inputStyle, lineHeight: 1.5 }}
                />
              </div>

              <div>
                <label htmlFor={fieldId("code")} style={labelStyle}>
                  Code & Equations (one per line)
                </label>
                <textarea
                  id={fieldId("code")}
                  rows={3}
                  dir="ltr"
                  value={codeText}
                  onChange={(e) => setCodeText(e.target.value)}
                  style={{ ...inputStyle, fontFamily: "var(--font-mono)" }}
                />
              </div>

              <div>
                <label htmlFor={fieldId("visual")} style={labelStyle}>
                  Visual Sequence (one step per line)
                </label>
                <textarea
                  id={fieldId("visual")}
                  rows={3}
                  value={visualText}
                  onChange={(e) => setVisualText(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label htmlFor={fieldId("quiz-prompt")} style={labelStyle}>
                  Quiz Prompt
                </label>
                <textarea
                  id={fieldId("quiz-prompt")}
                  rows={2}
                  value={quizPrompt}
                  onChange={(e) => setQuizPrompt(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div>
                <label htmlFor={fieldId("quiz-rubric")} style={labelStyle}>
                  Quiz Rubric (one point per line)
                </label>
                <textarea
                  id={fieldId("quiz-rubric")}
                  rows={2}
                  value={quizRubricText}
                  onChange={(e) => setQuizRubricText(e.target.value)}
                  style={inputStyle}
                />
              </div>

              {editError && (
                <div
                  role="alert"
                  style={{
                    padding: "8px 10px",
                    borderRadius: "6px",
                    border: "1px solid var(--state-warn)",
                    backgroundColor: "rgba(239, 68, 68, 0.12)",
                    color: "var(--state-warn)",
                    fontSize: "12.5px",
                  }}
                >
                  {editError}
                </div>
              )}

              <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setEditError(null);
                  }}
                  disabled={saving}
                  style={{
                    height: "32px",
                    padding: "0 12px",
                    borderRadius: "6px",
                    border: "1px solid var(--border-subtle)",
                    backgroundColor: "var(--bg-elevated)",
                    color: "var(--text-secondary)",
                    fontSize: "12.5px",
                    cursor: "pointer",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={saving}
                  style={{
                    height: "32px",
                    padding: "0 14px",
                    borderRadius: "6px",
                    border: "none",
                    backgroundColor: "var(--accent-main)",
                    color: "#FFFFFF",
                    fontSize: "12.5px",
                    fontWeight: 600,
                    cursor: saving ? "wait" : "pointer",
                  }}
                >
                  {saving ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div>
                <div style={labelStyle}>Concept Facts</div>
                <div
                  style={{
                    fontSize: "13.5px",
                    lineHeight: 1.5,
                    color: "var(--text-primary)",
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {objective.concepts_md}
                </div>
              </div>

              {objective.code_and_equations.length > 0 && (
                <div>
                  <div style={labelStyle}>Code & Equations</div>
                  <pre
                    dir="ltr"
                    style={{
                      margin: 0,
                      padding: "10px 12px",
                      borderRadius: "6px",
                      backgroundColor: "var(--bg-app)",
                      border: "1px solid var(--border-subtle)",
                      fontFamily: "var(--font-mono)",
                      fontSize: "12.5px",
                      color: "var(--text-primary)",
                      overflowX: "auto",
                    }}
                  >
                    {objective.code_and_equations.join("\n")}
                  </pre>
                </div>
              )}

              {matchedDiagrams.length > 0 && (
                <div>
                  <div style={labelStyle}>Diagram Notes</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                    {matchedDiagrams.map((diagram) => (
                      <div
                        key={diagram.diagram_id}
                        style={{
                          display: "flex",
                          gap: "12px",
                          padding: "10px",
                          borderRadius: "8px",
                          backgroundColor: "var(--bg-app)",
                          border: "1px solid var(--border-subtle)",
                          alignItems: "flex-start",
                        }}
                      >
                        {diagram.filename.trim() && (
                          <img
                            src={lectureAssetUrl(lectureSlug, diagram.filename)}
                            alt={diagram.caption || diagram.diagram_id}
                            style={{
                              width: "96px",
                              height: "72px",
                              objectFit: "cover",
                              borderRadius: "6px",
                              border: "1px solid var(--border-subtle)",
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "8px",
                              marginBottom: "4px",
                              flexWrap: "wrap",
                            }}
                          >
                            <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                              {diagram.caption || diagram.diagram_id}
                            </span>
                            {diagram.status === "vision_skipped" && (
                              <span
                                style={{
                                  fontSize: "11px",
                                  fontWeight: 600,
                                  padding: "1px 7px",
                                  borderRadius: "999px",
                                  backgroundColor: "rgba(245, 158, 11, 0.16)",
                                  border: "1px solid var(--accent-branch)",
                                  color: "var(--accent-branch)",
                                  fontFamily: "var(--font-mono)",
                                }}
                              >
                                vision_skipped
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}>
                            {diagram.summary || diagram.skip_reason || "No diagram summary."}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {objective.visual_sequence.length > 0 && (
                <div>
                  <div style={labelStyle}>Visual Sequence</div>
                  <ol
                    style={{
                      margin: 0,
                      paddingLeft: "18px",
                      fontSize: "13px",
                      lineHeight: 1.5,
                      color: "var(--text-primary)",
                    }}
                  >
                    {objective.visual_sequence.map((step, i) => (
                      <li key={`${objective.number}-step-${i}`}>{step}</li>
                    ))}
                  </ol>
                </div>
              )}

              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: "8px",
                  backgroundColor: "var(--bg-app)",
                  border: "1px solid rgba(168, 85, 247, 0.45)",
                }}
              >
                <div style={{ ...labelStyle, color: "var(--accent-quiz)" }}>
                  Quiz Prompt & Rubric
                </div>
                <div style={{ fontSize: "13px", fontWeight: 500, marginBottom: "6px" }}>
                  {objective.quiz_prompt}
                </div>
                {objective.quiz_rubric.length > 0 && (
                  <ul
                    style={{
                      margin: 0,
                      paddingLeft: "18px",
                      fontSize: "12.5px",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {objective.quiz_rubric.map((item, i) => (
                      <li key={`${objective.number}-rubric-${i}`}>{item}</li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </article>
  );
}
