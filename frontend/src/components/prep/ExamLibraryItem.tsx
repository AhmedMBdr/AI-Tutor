import { Image, Trash2 } from "lucide-react";
import type { ExamIndex } from "../../types/exam";

const btnSmall: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: "4px", height: "28px", padding: "0 10px",
  borderRadius: "6px", border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)", fontSize: "12px",
};

const pillBase: React.CSSProperties = {
  fontSize: "11px", fontWeight: 600, padding: "1px 7px",
  borderRadius: "999px", fontFamily: "var(--font-mono)",
};

export interface ExamLibraryItemProps {
  exam: ExamIndex;
  confirmingDelete: boolean;
  deleting: boolean;
  onRequestDelete: (slug: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (slug: string) => void;
}

export function ExamLibraryItem({
  exam,
  confirmingDelete,
  deleting,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: ExamLibraryItemProps) {
  const diagramCount = exam.diagram_count ?? 0;

  return (
    <div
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
            ...pillBase,
            backgroundColor: "rgba(168, 85, 247, 0.16)",
            border: "1px solid rgba(168, 85, 247, 0.45)",
            color: "var(--accent-quiz)",
          }}
        >
          {exam.dominant_format}
        </span>
        {diagramCount > 0 && (
          <span
            style={{
              ...pillBase,
              display: "inline-flex", alignItems: "center", gap: "4px",
              backgroundColor: "rgba(79, 140, 255, 0.14)",
              border: "1px solid rgba(79, 140, 255, 0.4)",
              color: "var(--accent-main)",
            }}
          >
            <Image size={11} />
            {diagramCount} figure{diagramCount === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {confirmingDelete ? (
        <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
          <button
            type="button"
            disabled={deleting}
            onClick={() => onConfirmDelete(exam.slug)}
            style={{
              ...btnSmall, border: "none", backgroundColor: "var(--state-warn)", color: "#FFFFFF",
              fontWeight: 600, cursor: deleting ? "not-allowed" : "pointer",
            }}
          >
            {deleting ? "Deleting..." : "Confirm"}
          </button>
          <button
            type="button"
            disabled={deleting}
            onClick={onCancelDelete}
            style={{ ...btnSmall, padding: "0 8px", cursor: deleting ? "not-allowed" : "pointer" }}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={deleting}
          onClick={() => onRequestDelete(exam.slug)}
          style={{ ...btnSmall, cursor: deleting ? "not-allowed" : "pointer" }}
        >
          <Trash2 size={12} />
          {deleting ? "Deleting..." : "Delete"}
        </button>
      )}
    </div>
  );
}
