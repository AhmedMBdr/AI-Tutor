import { CheckCircle2, Loader2 } from "lucide-react";
import type { PrepJobStatus, PrepStage } from "../../types/prep";

const FAST_PATH_STEPS: Array<{ stage: PrepStage; label: string }> = [
  { stage: "extracting", label: "Extracting" },
  { stage: "aligning_exam", label: "Aligning Exam" },
  { stage: "building_objectives", label: "Building Objectives" },
  { stage: "ready", label: "Ready" },
];

function stageIndex(stage: PrepStage): number {
  if (stage === "describing_diagrams") {
    return 0;
  }
  const idx = FAST_PATH_STEPS.findIndex((s) => s.stage === stage);
  return idx === -1 ? 0 : idx;
}

export interface PrepProgressStepsProps {
  job: PrepJobStatus;
}

export function PrepProgressSteps({ job }: PrepProgressStepsProps) {
  const activeStageIdx = stageIndex(job.stage);
  const bgVisionActive =
    job.stage === "ready" &&
    (job.vision_status === "pending" || job.vision_status === "running");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "8px", paddingTop: "4px" }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
          gap: "8px",
        }}
      >
        {FAST_PATH_STEPS.map((step, idx) => {
          const isDone =
            job.stage === "ready" || (job.stage !== "failed" && idx < activeStageIdx);
          const isCurrent =
            job.stage !== "failed" && job.stage !== "ready" && idx === activeStageIdx;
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
                fontSize: "12px",
                border: `1px solid ${
                  isCurrent
                    ? "var(--accent-main)"
                    : isDone
                      ? "var(--state-listening)"
                      : "var(--border-subtle)"
                }`,
                color: isDone || isCurrent ? "var(--text-primary)" : "var(--text-secondary)",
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

      {bgVisionActive && (
        <div
          role="status"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            fontSize: "12px",
            color: "var(--text-secondary)",
          }}
        >
          <Loader2 size={13} color="var(--accent-main)" />
          <span>Lecture ready — enriching diagrams in background...</span>
        </div>
      )}
    </div>
  );
}
