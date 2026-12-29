import { useState } from "react";
import type { ObjectiveChunk, ObjectiveUpdateRequest } from "../../types/prep";

export interface ObjectiveEditFormProps {
  objective: ObjectiveChunk;
  onSave: (payload: ObjectiveUpdateRequest) => Promise<void>;
  onCancel: () => void;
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

export function parseLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function parseCodeBlocks(raw: string): string[] {
  return raw
    .split(/\r?\n\s*---\s*\r?\n/)
    .map((block) => block.trim())
    .filter(Boolean);
}

interface TextareaFieldProps {
  id: string;
  label: string;
  value: string;
  rows: number;
  onChange: (value: string) => void;
  mono?: boolean;
}

function TextareaField({ id, label, value, rows, onChange, mono }: TextareaFieldProps) {
  return (
    <div>
      <label htmlFor={id} style={labelStyle}>
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        dir={mono ? "ltr" : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={mono ? { ...inputStyle, fontFamily: "var(--font-mono)" } : { ...inputStyle, lineHeight: 1.5 }}
      />
    </div>
  );
}

export function ObjectiveEditForm({ objective, onSave, onCancel }: ObjectiveEditFormProps) {
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [title, setTitle] = useState(objective.title);
  const [whyItMatters, setWhyItMatters] = useState(objective.why_it_matters ?? "");
  const [intuition, setIntuition] = useState(objective.intuition ?? "");
  const [prerequisitesText, setPrerequisitesText] = useState(
    (objective.prerequisites ?? []).join("\n"),
  );
  const [conceptsMd, setConceptsMd] = useState(objective.concepts_md);
  const [workedExample, setWorkedExample] = useState(objective.worked_example ?? "");
  const [codeText, setCodeText] = useState(objective.code_and_equations.join("\n\n---\n\n"));
  const [visualText, setVisualText] = useState(objective.visual_sequence.join("\n"));
  const [misconceptionsText, setMisconceptionsText] = useState(
    (objective.misconceptions ?? []).join("\n"),
  );
  const [quizPrompt, setQuizPrompt] = useState(objective.quiz_prompt);
  const [quizRubricText, setQuizRubricText] = useState(objective.quiz_rubric.join("\n"));

  const fieldId = (suffix: string) => `obj-${objective.number}-${suffix}`;
  const teachingSteps = objective.teaching_steps ?? [];

  const handleSave = async () => {
    setSaving(true);
    setEditError(null);
    try {
      await onSave({
        title,
        source_pages: objective.source_pages,
        why_it_matters: whyItMatters,
        intuition,
        prerequisites: parseLines(prerequisitesText),
        concepts_md: conceptsMd,
        worked_example: workedExample,
        code_and_equations: parseCodeBlocks(codeText),
        diagram_refs: objective.diagram_refs,
        visual_sequence: parseLines(visualText),
        misconceptions: parseLines(misconceptionsText),
        quiz_prompt: quizPrompt,
        quiz_rubric: parseLines(quizRubricText),
      });
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Failed to save objective");
    } finally {
      setSaving(false);
    }
  };

  return (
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

      <TextareaField id={fieldId("why")} label="Why It Matters" rows={2} value={whyItMatters} onChange={setWhyItMatters} />
      <TextareaField id={fieldId("intuition")} label="Intuition" rows={2} value={intuition} onChange={setIntuition} />
      <TextareaField id={fieldId("prereqs")} label="Prerequisites (one per line)" rows={2} value={prerequisitesText} onChange={setPrerequisitesText} />
      <TextareaField id={fieldId("concepts")} label="Concept Facts" rows={4} value={conceptsMd} onChange={setConceptsMd} />
      <TextareaField id={fieldId("worked")} label="Worked Example" rows={3} value={workedExample} onChange={setWorkedExample} />
      <TextareaField
        id={fieldId("code")}
        label="Code & Equations (separate blocks with --- on its own line)"
        rows={4}
        value={codeText}
        onChange={setCodeText}
        mono
      />
      <TextareaField id={fieldId("visual")} label="Visual Sequence (one step per line)" rows={3} value={visualText} onChange={setVisualText} />

      {teachingSteps.length > 0 && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: "6px",
            backgroundColor: "var(--bg-app)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div style={labelStyle}>Teaching Steps Preview (synced with Visual Sequence)</div>
          <ol style={{ margin: 0, paddingLeft: "18px", fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.5 }}>
            {teachingSteps.map((step, i) => (
              <li key={`${objective.number}-preview-step-${i}`}>
                {step.goal && <><strong>Goal:</strong> {step.goal} — </>}
                <strong>Draw:</strong> {step.draw}
                {step.say && <> — <strong>Say:</strong> {step.say}</>}
              </li>
            ))}
          </ol>
        </div>
      )}

      <TextareaField id={fieldId("misconceptions")} label="Common Misconceptions (one per line)" rows={2} value={misconceptionsText} onChange={setMisconceptionsText} />
      <TextareaField id={fieldId("quiz-prompt")} label="Quiz Prompt" rows={2} value={quizPrompt} onChange={setQuizPrompt} />
      <TextareaField id={fieldId("quiz-rubric")} label="Quiz Rubric (one point per line)" rows={2} value={quizRubricText} onChange={setQuizRubricText} />

      {editError && (
        <div
          role="alert"
          style={{
            padding: "8px 10px", borderRadius: "6px", fontSize: "12.5px",
            border: "1px solid var(--state-warn)", backgroundColor: "rgba(239, 68, 68, 0.12)", color: "var(--state-warn)",
          }}
        >
          {editError}
        </div>
      )}

      <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          style={{
            height: "32px", padding: "0 12px", borderRadius: "6px", fontSize: "12.5px", cursor: "pointer",
            border: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)",
          }}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          style={{
            height: "32px", padding: "0 14px", borderRadius: "6px", border: "none", fontSize: "12.5px", fontWeight: 600,
            backgroundColor: "var(--accent-main)", color: "#FFFFFF", cursor: saving ? "wait" : "pointer",
          }}
        >
          {saving ? "Saving..." : "Save Changes"}
        </button>
      </div>
    </div>
  );
}
