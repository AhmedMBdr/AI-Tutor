import type { CSSProperties } from "react";

export type BadgeTone = "ok" | "warn" | "err" | "neutral";

export const triggerBtnStyle: CSSProperties = {
  height: "28px", width: "28px", display: "inline-flex", alignItems: "center", justifyContent: "center",
  borderRadius: "6px", border: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-surface)",
  color: "var(--text-secondary)", cursor: "pointer",
};

export const backdropStyle: CSSProperties = {
  position: "fixed", inset: 0, backgroundColor: "rgba(0, 0, 0, 0.45)", zIndex: 55,
};
export const drawerStyle: CSSProperties = {
  position: "fixed", top: 0, right: 0, bottom: 0, width: "420px", maxWidth: "100vw", zIndex: 60,
  backgroundColor: "var(--bg-surface)", borderLeft: "1px solid var(--border-subtle)",
  boxShadow: "-12px 0 32px rgba(0, 0, 0, 0.5)", display: "flex", flexDirection: "column",
};

export const sectionCardStyle: CSSProperties = {
  padding: "12px", borderRadius: "8px", backgroundColor: "var(--bg-app)",
  border: "1px solid var(--border-subtle)", display: "flex", flexDirection: "column", gap: "10px",
};

export const sectionHeaderStyle: CSSProperties = {
  display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px",
  fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)",
};

export const fieldStyle: CSSProperties = {
  display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px", color: "var(--text-secondary)",
};

export const inputStyle: CSSProperties = {
  height: "30px", padding: "0 8px", borderRadius: "6px", border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-elevated)", color: "var(--text-primary)", fontSize: "12px",
  boxSizing: "border-box", width: "100%",
};

export const actionBtnStyle: CSSProperties = {
  height: "28px", padding: "0 10px", borderRadius: "6px", border: "1px solid var(--border-subtle)",
  backgroundColor: "var(--bg-elevated)", color: "var(--text-primary)", fontSize: "12px",
  fontWeight: 500, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "5px",
};

export const primaryBtnStyle: CSSProperties = {
  ...actionBtnStyle, backgroundColor: "var(--accent-main)", borderColor: "var(--accent-main)", color: "#FFFFFF",
};

export const hintTextStyle: CSSProperties = {
  fontSize: "11px", color: "var(--text-secondary)", fontFamily: "var(--font-mono)",
};

export const segmentedTrackStyle: CSSProperties = {
  display: "flex", padding: "2px", borderRadius: "6px",
  backgroundColor: "var(--bg-surface)", border: "1px solid var(--border-subtle)", gap: "2px",
};

export function segmentedBtnStyle(active: boolean): CSSProperties {
  return {
    flex: 1, height: "26px", padding: "0 6px", borderRadius: "4px", border: "none",
    backgroundColor: active ? "var(--accent-main)" : "transparent",
    color: active ? "#FFFFFF" : "var(--text-secondary)", fontSize: "11.5px",
    fontWeight: active ? 600 : 500, cursor: "pointer",
  };
}

export function badgeStyle(tone: BadgeTone): CSSProperties {
  const palette: Record<BadgeTone, [string, string, string]> = {
    ok: ["rgba(34, 197, 94, 0.14)", "var(--state-listening)", "rgba(34, 197, 94, 0.35)"],
    warn: ["rgba(245, 158, 11, 0.14)", "var(--accent-branch)", "rgba(245, 158, 11, 0.35)"],
    err: ["rgba(239, 68, 68, 0.14)", "var(--state-warn)", "rgba(239, 68, 68, 0.35)"],
    neutral: ["var(--bg-elevated)", "var(--text-secondary)", "var(--border-subtle)"],
  };
  const [bg, fg, bd] = palette[tone];
  return {
    fontSize: "11px", fontWeight: 600, padding: "2px 7px", borderRadius: "999px",
    backgroundColor: bg, color: fg, border: `1px solid ${bd}`, whiteSpace: "nowrap",
  };
}
