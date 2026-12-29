import { useState } from "react";
import { ChevronDown, ChevronRight, Pencil } from "lucide-react";
import type {
  DiagramDescription,
  ObjectiveChunk,
  ObjectiveUpdateRequest,
} from "../types/prep";
import { ObjectiveEditForm } from "./prep/ObjectiveEditForm";
import { ObjectiveReadView } from "./prep/ObjectiveReadView";

interface ObjectiveEditorProps {
  lectureSlug: string;
  objective: ObjectiveChunk;
  diagrams: DiagramDescription[];
  onSave: (
    objectiveNumber: number,
    payload: ObjectiveUpdateRequest,
  ) => Promise<ObjectiveChunk>;
}

export function ObjectiveEditor({
  lectureSlug,
  objective,
  diagrams,
  onSave,
}: ObjectiveEditorProps) {
  const [expanded, setExpanded] = useState(true);
  const [editing, setEditing] = useState(false);

  const openEdit = () => {
    setExpanded(true);
    setEditing(true);
  };

  const handleSave = async (payload: ObjectiveUpdateRequest) => {
    await onSave(objective.number, payload);
    setEditing(false);
  };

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
            <ObjectiveEditForm
              objective={objective}
              onSave={handleSave}
              onCancel={() => setEditing(false)}
            />
          ) : (
            <ObjectiveReadView
              lectureSlug={lectureSlug}
              objective={objective}
              diagrams={diagrams}
            />
          )}
        </div>
      )}
    </article>
  );
}
