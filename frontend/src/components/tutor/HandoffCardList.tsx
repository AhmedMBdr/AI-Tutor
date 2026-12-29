import type { CSSProperties } from "react";
import type { SessionHandoffMeta, SessionLanguage } from "../../types/session";

const formatLangLabel = (lang: SessionLanguage): string =>
  lang === "ar-EG" ? "ar-EG" : "EN";

const RESUME_BTN_BASE: CSSProperties = {
  height: "28px",
  padding: "0 10px",
  borderRadius: "6px",
  fontSize: "12px",
  fontWeight: 600,
  cursor: "pointer",
};

export interface HandoffCardListProps {
  handoffs: SessionHandoffMeta[];
  loading: boolean;
  onResume: (handoffFilename: string, overrideLanguage?: SessionLanguage) => Promise<void>;
}

export function HandoffCardList({ handoffs, loading, onResume }: HandoffCardListProps) {
  return (
    <section
      style={{
        backgroundColor: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "10px",
        padding: "16px",
        display: "flex",
        flexDirection: "column",
        gap: "12px",
      }}
    >
      <h3
        style={{
          margin: 0,
          fontSize: "14px",
          fontWeight: 600,
          color: "var(--text-primary)",
        }}
      >
        Saved Obsidian Handoffs
      </h3>

      {loading ? (
        <p style={{ margin: 0, fontSize: "13px", color: "var(--text-secondary)" }}>
          Loading saved sessions...
        </p>
      ) : handoffs.length === 0 ? (
        <p style={{ margin: 0, fontSize: "13px", color: "var(--text-secondary)" }}>
          No saved handoffs yet. Start a lecture below to create one.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {handoffs.map((h) => (
            <div
              key={h.handoff_filename}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "12px",
                padding: "10px 12px",
                borderRadius: "8px",
                backgroundColor: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: "13.5px",
                    fontWeight: 600,
                    color: "var(--text-primary)",
                  }}
                >
                  {h.lecture_title || h.lecture_slug}
                </div>
                <div
                  style={{
                    fontSize: "12px",
                    color: "var(--text-secondary)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  {h.lecture_slug} · Obj {h.current_objective_number} ·{" "}
                  {formatLangLabel(h.language)}
                </div>
              </div>

              <div style={{ display: "inline-flex", gap: "6px", flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => void onResume(h.handoff_filename, "en")}
                  style={{
                    ...RESUME_BTN_BASE,
                    border: h.language === "en" ? "none" : "1px solid var(--border-subtle)",
                    backgroundColor: h.language === "en" ? "var(--accent-main)" : "var(--bg-surface)",
                    color: h.language === "en" ? "#FFFFFF" : "var(--text-primary)",
                  }}
                >
                  Resume in EN
                </button>
                <button
                  type="button"
                  onClick={() => void onResume(h.handoff_filename, "ar-EG")}
                  style={{
                    ...RESUME_BTN_BASE,
                    border: h.language === "ar-EG" ? "none" : "1px solid var(--border-subtle)",
                    backgroundColor:
                      h.language === "ar-EG" ? "var(--accent-main)" : "var(--bg-surface)",
                    color: h.language === "ar-EG" ? "#FFFFFF" : "var(--text-primary)",
                  }}
                >
                  Resume in ar-EG
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
