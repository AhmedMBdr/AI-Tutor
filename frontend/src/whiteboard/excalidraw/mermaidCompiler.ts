import { parseMermaidToExcalidraw } from "@excalidraw/mermaid-to-excalidraw";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import type { CompiledMermaidPayload } from "../scene/types";

export interface ExcalidrawMermaidOpaque {
  skeletons: Record<string, unknown>[];
  files: BinaryFiles;
  originX: number;
  originY: number;
}

const FALLBACK_WIDTH = 340;
const FALLBACK_HEIGHT = 150;

function computeSkeletonBounds(skeletons: readonly Record<string, unknown>[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const include = (x0: number, y0: number, x1: number, y1: number) => {
    minX = Math.min(minX, x0, x1);
    minY = Math.min(minY, y0, y1);
    maxX = Math.max(maxX, x0, x1);
    maxY = Math.max(maxY, y0, y1);
  };

  for (const el of skeletons) {
    const x = typeof el.x === "number" && Number.isFinite(el.x) ? el.x : 0;
    const y = typeof el.y === "number" && Number.isFinite(el.y) ? el.y : 0;

    if (Array.isArray(el.points) && el.points.length > 0) {
      for (const pt of el.points) {
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const px = x + Number(pt[0]);
        const py = y + Number(pt[1]);
        if (Number.isFinite(px) && Number.isFinite(py)) {
          include(px, py, px, py);
        }
      }
      continue;
    }

    if (typeof el.width === "number" && typeof el.height === "number") {
      include(x, y, x + el.width, y + el.height);
      continue;
    }

    if (el.type === "text" && typeof el.text === "string") {
      const fontSize = typeof el.fontSize === "number" ? el.fontSize : 16;
      const lines = el.text.split("\n");
      const longest = lines.reduce((acc, line) => Math.max(acc, line.length), 1);
      include(x, y, x + longest * fontSize * 0.6, y + lines.length * fontSize * 1.25);
      continue;
    }

    include(x, y, x + 80, y + 40);
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: FALLBACK_WIDTH, maxY: FALLBACK_HEIGHT };
  }
  return { minX, minY, maxX, maxY };
}

function buildFallback(
  label: string,
  code: string,
  reason: string,
): CompiledMermaidPayload {
  const snippet = code.trim().split("\n").slice(0, 6).join("\n");
  const fallbackText = `${label}\n[Mermaid syntax fallback: ${reason}]${snippet ? `\n${snippet}` : ""}`;
  return {
    width: FALLBACK_WIDTH,
    height: FALLBACK_HEIGHT,
    opaque: null,
    fallbackText,
  };
}

export async function compileMermaid(
  code: string,
  label: string,
): Promise<CompiledMermaidPayload> {
  const trimmed = code.trim();
  if (!trimmed) {
    return buildFallback(label, code, "empty Mermaid definition");
  }

  try {
    const result = await parseMermaidToExcalidraw(trimmed, {
      themeVariables: { fontSize: "16px" },
    });
    const skeletons = Array.isArray(result.elements)
      ? (result.elements as unknown as Record<string, unknown>[])
      : [];
    if (skeletons.length === 0) {
      return buildFallback(label, code, "no diagram elements produced");
    }

    const bounds = computeSkeletonBounds(skeletons);
    const width = Math.max(160, Math.ceil(bounds.maxX - bounds.minX));
    const height = Math.max(80, Math.ceil(bounds.maxY - bounds.minY));
    const opaque: ExcalidrawMermaidOpaque = {
      skeletons,
      files: result.files ?? {},
      originX: bounds.minX,
      originY: bounds.minY,
    };
    return { width, height, opaque };
  } catch (err) {
    const reason = err instanceof Error ? err.message : "invalid Mermaid syntax";
    return buildFallback(label, code, reason);
  }
}
