import { useEffect, useState } from "react";
import { ImageOff, X } from "lucide-react";

export interface QuizFigureStripProps {
  urls?: readonly string[];
  captions?: readonly string[];
}

const thumbBtnStyle: React.CSSProperties = {
  display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", padding: "4px",
  borderRadius: "6px", border: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-app)",
  maxWidth: "140px",
};

const captionStyle: React.CSSProperties = {
  fontSize: "10.5px", color: "var(--text-secondary)", maxWidth: "128px",
  overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
};

const backdropStyle: React.CSSProperties = {
  position: "fixed", inset: 0, zIndex: 60, backgroundColor: "rgba(15, 17, 23, 0.82)",
  display: "flex", alignItems: "center", justifyContent: "center", padding: "24px",
};

const dialogCardStyle: React.CSSProperties = {
  maxWidth: "min(90vw, 880px)", maxHeight: "90vh", backgroundColor: "var(--bg-surface)",
  border: "1px solid var(--border-subtle)", borderRadius: "10px", padding: "12px",
  display: "flex", flexDirection: "column", gap: "8px",
};

export function QuizFigureStrip({ urls, captions }: QuizFigureStripProps) {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({});
  const urlsKey = urls?.join("|") ?? "";

  useEffect(() => { setExpandedIndex(null); }, [urlsKey]);

  useEffect(() => {
    if (expandedIndex === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpandedIndex(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expandedIndex]);

  if (!urls || urls.length === 0) return null;

  const activeUrl = expandedIndex !== null ? urls[expandedIndex] : undefined;
  const activeCaption =
    expandedIndex !== null
      ? captions?.[expandedIndex]?.trim() || `Exam figure ${expandedIndex + 1}`
      : "";

  return (
    <div data-testid="quiz-figure-strip" style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
      {urls.map((url, idx) => {
        const caption = captions?.[idx]?.trim() || `Exam figure ${idx + 1}`;
        const broken = Boolean(brokenUrls[url]);
        return (
          <button
            key={`${url}-${idx}`}
            type="button"
            disabled={broken}
            onClick={() => setExpandedIndex(idx)}
            aria-label={`Expand ${caption}`}
            style={{ ...thumbBtnStyle, cursor: broken ? "default" : "zoom-in" }}
          >
            {broken ? (
              <div style={{ display: "flex", alignItems: "center", gap: "4px", padding: "12px 8px", color: "var(--text-secondary)", fontSize: "11px" }}>
                <ImageOff size={14} />
                <span>Figure unavailable</span>
              </div>
            ) : (
              <img
                src={url}
                alt={caption}
                onError={() => setBrokenUrls((prev) => ({ ...prev, [url]: true }))}
                style={{ maxWidth: "128px", maxHeight: "96px", objectFit: "contain", borderRadius: "4px", display: "block" }}
              />
            )}
            <span style={captionStyle}>{caption}</span>
          </button>
        );
      })}

      {activeUrl && (
        <div role="dialog" aria-modal="true" aria-label={activeCaption} onClick={() => setExpandedIndex(null)} style={backdropStyle}>
          <div onClick={(e) => e.stopPropagation()} style={dialogCardStyle}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
              <span style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>{activeCaption}</span>
              <button
                type="button"
                aria-label="Close figure preview"
                onClick={() => setExpandedIndex(null)}
                style={{
                  display: "inline-flex", alignItems: "center", justifyContent: "center",
                  width: "28px", height: "28px", borderRadius: "6px",
                  border: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-elevated)",
                  color: "var(--text-primary)", cursor: "pointer",
                }}
              >
                <X size={14} />
              </button>
            </div>
            <img src={activeUrl} alt={activeCaption} style={{ maxWidth: "100%", maxHeight: "75vh", objectFit: "contain", borderRadius: "6px", backgroundColor: "#FFFFFF" }} />
          </div>
        </div>
      )}
    </div>
  );
}
