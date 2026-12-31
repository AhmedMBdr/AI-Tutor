import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { useReflectionStore } from "../../state/reflectionStore";
import { FeedbackQuestionCard } from "./FeedbackQuestionCard";

export interface ReflectionModalProps {
  onClose?: () => void;
}

const MAX_PROFILE_TOKENS = 400;

function formatDuration(durationS: number): string {
  const total = Math.max(0, Math.round(durationS));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins === 0) return `${secs}s`;
  return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
}

const BACKDROP_STYLE: CSSProperties = {
  position: "fixed", inset: 0, zIndex: 60,
  backgroundColor: "rgba(15, 17, 23, 0.72)",
  display: "flex", alignItems: "center", justifyContent: "center", padding: "20px",
};

const DIALOG_STYLE: CSSProperties = {
  width: "100%", maxWidth: "560px", maxHeight: "86vh", overflowY: "auto",
  backgroundColor: "var(--bg-surface)", border: "1px solid var(--border-subtle)",
  borderRadius: "10px", padding: "18px 20px", color: "var(--text-primary)",
  display: "flex", flexDirection: "column", gap: "14px",
  boxShadow: "0 18px 44px rgba(0, 0, 0, 0.45)",
};

const PILL_STYLE: CSSProperties = {
  padding: "3px 8px", borderRadius: "999px",
  backgroundColor: "var(--bg-elevated)", border: "1px solid var(--border-subtle)",
};

const BTN_BASE: CSSProperties = {
  height: "32px", padding: "0 12px", borderRadius: "6px",
  fontSize: "12.5px", fontWeight: 500, cursor: "pointer",
};

const BTN_NEUTRAL: CSSProperties = {
  ...BTN_BASE, border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-elevated)", color: "var(--text-primary)",
};

export function ReflectionModal({ onClose }: ReflectionModalProps = {}) {
  const open = useReflectionStore((s) => s.open);
  const loading = useReflectionStore((s) => s.loading);
  const submittingFeedback = useReflectionStore((s) => s.submittingFeedback);
  const error = useReflectionStore((s) => s.error);
  const result = useReflectionStore((s) => s.result);
  const answers = useReflectionStore((s) => s.answers);
  const setAnswerChoice = useReflectionStore((s) => s.setAnswerChoice);
  const setAnswerFreeText = useReflectionStore((s) => s.setAnswerFreeText);
  const submitFeedback = useReflectionStore((s) => s.submitFeedback);
  const dismiss = useReflectionStore((s) => s.dismiss);
  const [profileExpanded, setProfileExpanded] = useState(false);

  const handleClose = useCallback(() => {
    dismiss();
    onClose?.();
  }, [dismiss, onClose]);

  const handleSubmitFeedback = useCallback(async () => {
    const closed = await submitFeedback();
    if (closed) onClose?.();
  }, [submitFeedback, onClose]);

  useEffect(() => {
    setProfileExpanded(false);
  }, [result?.session_id, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, handleClose]);

  if (!open) return null;

  const questions = result?.feedback_questions.slice(0, 2) ?? [];
  const hasAnyAnswer = questions.some((q) => {
    const draft = answers[q.question_id];
    return Boolean(draft?.selectedChoice.trim() || draft?.freeText.trim());
  });
  const objectivesLabel = result
    ? result.summary.total_objectives > 0
      ? `${result.summary.completed_objectives.length} / ${result.summary.total_objectives} objectives`
      : `${result.summary.completed_objectives.length} objectives`
    : "";

  return (
    <div style={BACKDROP_STYLE}>
      <div role="dialog" aria-modal="true" aria-labelledby="reflection-modal-title" style={DIALOG_STYLE}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
          <h2 id="reflection-modal-title" style={{ margin: 0, fontSize: "16px", fontWeight: 600 }}>
            {result ? "Session Reflection" : "Wrapping Up Session"}
          </h2>
          <button
            type="button"
            aria-label="Close reflection modal"
            onClick={handleClose}
            style={{ background: "transparent", border: "none", color: "var(--text-secondary)", cursor: "pointer", padding: "4px", display: "inline-flex" }}
          >
            <X size={16} />
          </button>
        </div>

        {loading ? (
          <div style={{ fontSize: "13.5px", color: "var(--text-secondary)", lineHeight: 1.5 }}>
            Analyzing session telemetry and quietly updating your learning profile...
          </div>
        ) : null}

        {error ? (
          <div role="alert" style={{ padding: "10px 12px", borderRadius: "6px", border: "1px solid var(--state-warn)", backgroundColor: "rgba(239, 68, 68, 0.12)", fontSize: "13px" }}>
            {error}
          </div>
        ) : null}

        {result ? (
          <>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", fontSize: "12px" }}>
              <span style={PILL_STYLE}>{formatDuration(result.summary.duration_s)}</span>
              <span style={PILL_STYLE}>{objectivesLabel}</span>
              {result.handoff_filename ? (
                <span style={{ ...PILL_STYLE, backgroundColor: "rgba(34, 197, 94, 0.12)", border: "1px solid var(--state-listening)", color: "var(--state-listening)" }}>
                  Saved to AI-Tutor/sessions/{result.handoff_filename}
                </span>
              ) : null}
            </div>

            {result.degraded || result.warning ? (
              <div style={{ padding: "9px 12px", borderRadius: "6px", border: "1px solid var(--accent-branch)", backgroundColor: "rgba(245, 158, 11, 0.12)", fontSize: "12.5px" }}>
                {result.warning ?? "Reflection ran in degraded mode; telemetry summary was saved."}
              </div>
            ) : null}

            {result.study_summary_md ? (
              <div style={{ padding: "10px 12px", borderRadius: "8px", backgroundColor: "var(--bg-app)", border: "1px solid var(--border-subtle)", fontSize: "13px", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
                {result.study_summary_md}
              </div>
            ) : null}

            <div style={{ borderRadius: "8px", border: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-app)" }}>
              <button
                type="button"
                aria-expanded={profileExpanded}
                onClick={() => setProfileExpanded((prev) => !prev)}
                style={{ width: "100%", padding: "9px 12px", background: "transparent", border: "none", color: "var(--text-primary)", display: "flex", alignItems: "center", justifyContent: "space-between", cursor: "pointer", fontSize: "12.5px", fontWeight: 500 }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                  {profileExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  Learning Profile ({result.profile_updated ? "Updated" : "Unchanged"})
                </span>
                <span style={{ color: "var(--text-secondary)", fontSize: "11.5px" }}>
                  {result.profile_token_count} / {MAX_PROFILE_TOKENS} tok
                </span>
              </button>
              {profileExpanded ? (
                <div style={{ padding: "0 12px 10px 28px", fontSize: "12.5px", color: "var(--text-secondary)" }}>
                  {result.profile_changes.length > 0 ? (
                    <ul style={{ margin: 0, paddingLeft: "16px", lineHeight: 1.5 }}>
                      {result.profile_changes.map((change, idx) => (
                        <li key={idx}>{change}</li>
                      ))}
                    </ul>
                  ) : (
                    <div>No profile updates were needed this session.</div>
                  )}
                </div>
              ) : null}
            </div>

            {questions.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-secondary)" }}>
                  Quick Preference Check (Optional)
                </div>
                {questions.map((q) => (
                  <FeedbackQuestionCard
                    key={q.question_id}
                    question={q}
                    selectedChoice={answers[q.question_id]?.selectedChoice ?? ""}
                    freeText={answers[q.question_id]?.freeText ?? ""}
                    disabled={submittingFeedback}
                    onSelectChoice={(choice) => setAnswerChoice(q.question_id, choice)}
                    onChangeFreeText={(text) => setAnswerFreeText(q.question_id, text)}
                  />
                ))}
              </div>
            ) : null}
          </>
        ) : null}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
          {loading ? (
            <button type="button" onClick={handleClose} style={BTN_NEUTRAL}>
              Close Without Waiting
            </button>
          ) : result && questions.length > 0 ? (
            <>
              <button type="button" disabled={submittingFeedback} onClick={handleClose} style={{ ...BTN_NEUTRAL, color: "var(--text-secondary)" }}>
                Skip & Close
              </button>
              <button
                type="button"
                disabled={submittingFeedback || !hasAnyAnswer}
                onClick={() => void handleSubmitFeedback()}
                style={{ ...BTN_BASE, border: "none", backgroundColor: "var(--accent-main)", color: "#FFFFFF", opacity: submittingFeedback || !hasAnyAnswer ? 0.55 : 1 }}
              >
                {submittingFeedback ? "Saving..." : "Save Feedback & Close"}
              </button>
            </>
          ) : (
            <button type="button" onClick={handleClose} style={BTN_NEUTRAL}>
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
