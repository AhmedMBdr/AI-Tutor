import type { CSSProperties } from "react";
import { ArrowLeft } from "lucide-react";
import { usePrepStore } from "../../state/prepStore";
import { useReflectionStore } from "../../state/reflectionStore";
import { useSessionStore } from "../../state/sessionStore";
import type { SessionLanguage } from "../../types/session";
import type { EquationRenderMode } from "../../types/system";

const formatLangLabel = (lang: SessionLanguage): string =>
  lang === "ar-EG" ? "ar-EG" : "EN";

const HEADER_BTN_STYLE: CSSProperties = {
  height: "26px",
  padding: "0 9px",
  borderRadius: "5px",
  border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-elevated)",
  color: "var(--text-primary)",
  fontSize: "11.5px",
  fontWeight: 500,
  cursor: "pointer",
};

const EQ_SEG_BASE: CSSProperties = {
  height: "20px",
  padding: "0 7px",
  borderRadius: "4px",
  border: "none",
  fontSize: "11px",
  cursor: "pointer",
};

export interface TutorHeaderBarProps {
  onBackToLauncher: () => Promise<void>;
  onEquationModeChange: (nextMode: EquationRenderMode) => Promise<void>;
}

export function TutorHeaderBar({
  onBackToLauncher,
  onEquationModeChange,
}: TutorHeaderBarProps) {
  const activeLesson = usePrepStore((s) => s.activeLesson);
  const snapshot = useSessionStore((s) => s.snapshot);
  const wsConnected = useSessionStore((s) => s.wsConnected);
  const equationMode = useSessionStore((s) => s.equationMode);
  const startObjective = useSessionStore((s) => s.startObjective);
  const switchLanguageAndResume = useSessionStore((s) => s.switchLanguageAndResume);
  const endSession = useSessionStore((s) => s.endSession);

  const currentLang: SessionLanguage = snapshot?.language ?? activeLesson?.language ?? "en";
  const targetLang: SessionLanguage = currentLang === "ar-EG" ? "en" : "ar-EG";
  const objectives =
    snapshot?.objectives && snapshot.objectives.length > 0
      ? snapshot.objectives
      : Array.from({ length: snapshot?.total_objectives ?? 0 }, (_, idx) => ({
          number: idx + 1,
          slug: `obj-${idx + 1}`,
          filename: "",
          title: `Objective ${idx + 1}`,
          token_count: 0,
          source_pages: [],
        }));
  const completedSet = new Set(snapshot?.completed_objective_numbers ?? []);
  const endDisabled = !wsConnected && snapshot?.mode === "ended";

  return (
    <div
      style={{
        height: "40px",
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 12px",
        backgroundColor: "var(--bg-surface)",
        borderBottom: "1px solid var(--border-subtle)",
        gap: "10px",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          minWidth: 0,
          overflowX: "auto",
        }}
      >
        <button
          type="button"
          onClick={() => void onBackToLauncher()}
          style={{
            ...HEADER_BTN_STYLE,
            padding: "0 8px",
            display: "inline-flex",
            alignItems: "center",
            gap: "4px",
            fontSize: "12px",
            fontWeight: 400,
            flexShrink: 0,
          }}
        >
          <ArrowLeft size={12} />
          Lectures
        </button>

        <div
          data-testid="objective-stepper"
          style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
        >
          {objectives.map((obj) => {
            const isCompleted = completedSet.has(obj.number);
            const isActive = snapshot?.current_objective_number === obj.number;
            const suffix = isCompleted ? " ✓" : isActive ? " ●" : "";
            return (
              <button
                key={obj.number}
                type="button"
                title={`${obj.number}. ${obj.title}`}
                disabled={!wsConnected}
                onClick={() => startObjective(obj.number - 1)}
                style={{
                  height: "24px",
                  padding: "0 9px",
                  borderRadius: "999px",
                  border: isActive
                    ? "1px solid var(--accent-main)"
                    : isCompleted
                      ? "1px solid var(--state-listening)"
                      : "1px solid var(--border-subtle)",
                  backgroundColor: isActive ? "rgba(79, 140, 255, 0.16)" : "var(--bg-elevated)",
                  color: isActive
                    ? "var(--text-primary)"
                    : isCompleted
                      ? "var(--state-listening)"
                      : "var(--text-secondary)",
                  fontSize: "11.5px",
                  fontWeight: isActive ? 600 : 500,
                  cursor: wsConnected ? "pointer" : "default",
                  whiteSpace: "nowrap",
                }}
              >
                Obj {obj.number}
                {suffix}
              </button>
            );
          })}
        </div>
      </div>

      <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
        <div
          role="group"
          aria-label="Tutor equation render mode"
          style={{
            display: "inline-flex",
            alignItems: "center",
            padding: "2px",
            borderRadius: "6px",
            backgroundColor: "var(--bg-app)",
            border: "1px solid var(--border-subtle)",
            gap: "2px",
          }}
        >
          <button
            type="button"
            aria-pressed={equationMode === "unicode"}
            onClick={() => void onEquationModeChange("unicode")}
            style={{
              ...EQ_SEG_BASE,
              backgroundColor: equationMode === "unicode" ? "var(--bg-elevated)" : "transparent",
              color: equationMode === "unicode" ? "var(--text-primary)" : "var(--text-secondary)",
              fontWeight: equationMode === "unicode" ? 600 : 500,
            }}
          >
            Eq: Unicode
          </button>
          <button
            type="button"
            aria-pressed={equationMode === "svg"}
            onClick={() => void onEquationModeChange("svg")}
            style={{
              ...EQ_SEG_BASE,
              backgroundColor: equationMode === "svg" ? "var(--bg-elevated)" : "transparent",
              color: equationMode === "svg" ? "var(--text-primary)" : "var(--text-secondary)",
              fontWeight: equationMode === "svg" ? 600 : 500,
            }}
          >
            SVG
          </button>
        </div>

        <span
          data-testid="session-language-badge"
          style={{
            fontSize: "11.5px",
            fontWeight: 600,
            padding: "2px 8px",
            borderRadius: "999px",
            backgroundColor: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          {formatLangLabel(currentLang)}
        </span>

        <button
          type="button"
          disabled={!snapshot}
          onClick={() => void switchLanguageAndResume(targetLang).catch(() => {})}
          style={{
            ...HEADER_BTN_STYLE,
            color: snapshot ? "var(--text-primary)" : "var(--text-secondary)",
            cursor: snapshot ? "pointer" : "not-allowed",
          }}
        >
          Switch Lang ({formatLangLabel(currentLang)} → {formatLangLabel(targetLang)})
        </button>

        <button
          type="button"
          disabled={endDisabled}
          onClick={() =>
            void endSession()
              .then((info) => {
                if (info) void useReflectionStore.getState().startReflection(info);
              })
              .catch(() => {})
          }
          style={{
            ...HEADER_BTN_STYLE,
            color: endDisabled ? "var(--text-secondary)" : "var(--text-primary)",
            cursor: endDisabled ? "not-allowed" : "pointer",
          }}
        >
          End Session
        </button>
      </div>
    </div>
  );
}
