import { lectureAssetUrl } from "../../api/prep";
import type { DiagramDescription, ObjectiveChunk } from "../../types/prep";

export interface ObjectiveReadViewProps {
  lectureSlug: string;
  objective: ObjectiveChunk;
  diagrams: DiagramDescription[];
}

const labelStyle: React.CSSProperties = {
  display: "block",
  fontSize: "11px",
  fontWeight: 600,
  color: "var(--text-secondary)",
  marginBottom: "4px",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
};

const bodyTextStyle: React.CSSProperties = {
  fontSize: "13.5px",
  lineHeight: 1.5,
  color: "var(--text-primary)",
  whiteSpace: "pre-wrap",
};

const listStyle: React.CSSProperties = {
  margin: 0,
  paddingLeft: "18px",
  fontSize: "13px",
  lineHeight: 1.5,
  color: "var(--text-primary)",
};

function TextSection({ label, text }: { label: string; text?: string }) {
  if (!text?.trim()) return null;
  return (
    <div>
      <div style={labelStyle}>{label}</div>
      <div style={bodyTextStyle}>{text}</div>
    </div>
  );
}

function BulletSection({ label, items, prefix }: { label: string; items?: string[]; prefix: string }) {
  if (!items || items.length === 0) return null;
  return (
    <div>
      <div style={labelStyle}>{label}</div>
      <ul style={listStyle}>
        {items.map((item, i) => (
          <li key={`${prefix}-${i}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export function ObjectiveReadView({ lectureSlug, objective, diagrams }: ObjectiveReadViewProps) {
  const matchedDiagrams = diagrams.filter((d) =>
    objective.diagram_refs.includes(d.diagram_id),
  );
  const teachingSteps = objective.teaching_steps ?? [];

  return (
    <>
      <TextSection label="Why It Matters" text={objective.why_it_matters} />
      <TextSection label="Intuition" text={objective.intuition} />
      <BulletSection
        label="Prerequisites"
        items={objective.prerequisites}
        prefix={`${objective.number}-prereq`}
      />

      <div>
        <div style={labelStyle}>Concept Facts</div>
        <div style={bodyTextStyle}>{objective.concepts_md}</div>
      </div>

      <TextSection label="Worked Example" text={objective.worked_example} />

      {objective.code_and_equations.length > 0 && (
        <div>
          <div style={labelStyle}>Code & Equations</div>
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {objective.code_and_equations.map((snippet, i) => (
              <pre
                key={`${objective.number}-code-${i}`}
                dir="ltr"
                style={{
                  margin: 0, padding: "10px 12px", borderRadius: "6px", overflowX: "auto",
                  backgroundColor: "var(--bg-app)", border: "1px solid var(--border-subtle)",
                  fontFamily: "var(--font-mono)", fontSize: "12.5px", color: "var(--text-primary)",
                }}
              >
                {snippet}
              </pre>
            ))}
          </div>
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
                  display: "flex", gap: "12px", padding: "10px", borderRadius: "8px", alignItems: "flex-start",
                  backgroundColor: "var(--bg-app)", border: "1px solid var(--border-subtle)",
                }}
              >
                {diagram.filename.trim() && (
                  <img
                    src={lectureAssetUrl(lectureSlug, diagram.filename)}
                    alt={diagram.caption || diagram.diagram_id}
                    style={{
                      width: "96px", height: "72px", objectFit: "cover", borderRadius: "6px",
                      border: "1px solid var(--border-subtle)", flexShrink: 0,
                    }}
                  />
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px", flexWrap: "wrap" }}>
                    <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                      {diagram.caption || diagram.diagram_id}
                    </span>
                    {diagram.status === "vision_skipped" && (
                      <span
                        style={{
                          fontSize: "11px", fontWeight: 600, padding: "1px 7px", borderRadius: "999px",
                          backgroundColor: "rgba(245, 158, 11, 0.16)", border: "1px solid var(--accent-branch)",
                          color: "var(--accent-branch)", fontFamily: "var(--font-mono)",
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

      {teachingSteps.length > 0 ? (
        <div>
          <div style={labelStyle}>Teaching Steps</div>
          <ol style={listStyle}>
            {teachingSteps.map((step, i) => (
              <li key={`${objective.number}-tstep-${i}`}>
                {step.goal && <><strong>Goal:</strong> {step.goal} — </>}
                <strong>Draw:</strong> {step.draw}
                {step.say && <> — <strong>Say:</strong> {step.say}</>}
              </li>
            ))}
          </ol>
        </div>
      ) : (
        objective.visual_sequence.length > 0 && (
          <div>
            <div style={labelStyle}>Visual Sequence</div>
            <ol style={listStyle}>
              {objective.visual_sequence.map((step, i) => (
                <li key={`${objective.number}-step-${i}`}>{step}</li>
              ))}
            </ol>
          </div>
        )
      )}

      <BulletSection
        label="Common Misconceptions"
        items={objective.misconceptions}
        prefix={`${objective.number}-misc`}
      />

      <BulletSection
        label="Exam Focus"
        items={objective.exam_focus}
        prefix={`${objective.number}-exam-focus`}
      />

      <div
        style={{
          padding: "10px 12px",
          borderRadius: "8px",
          backgroundColor: "var(--bg-app)",
          border: "1px solid rgba(168, 85, 247, 0.45)",
        }}
      >
        <div style={{ ...labelStyle, color: "var(--accent-quiz)" }}>Quiz Prompt & Rubric</div>
        <div style={{ fontSize: "13px", fontWeight: 500, marginBottom: "6px" }}>
          {objective.quiz_prompt}
        </div>
        {objective.quiz_rubric.length > 0 && (
          <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "12.5px", color: "var(--text-secondary)" }}>
            {objective.quiz_rubric.map((item, i) => (
              <li key={`${objective.number}-rubric-${i}`}>{item}</li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
