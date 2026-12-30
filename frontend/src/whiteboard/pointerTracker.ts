import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { SemanticCustomData } from "../types/dsl";

export interface PointedElement {
  semanticId: string;
  label: string;
  kind: string;
}

export interface HitTestOptions {
  arrowThresholdPx?: number;
}

export interface BoardSummaryOptions {
  maxTokens?: number;
  pointed?: PointedElement | null;
}

function getSemanticData(el: ExcalidrawElement): SemanticCustomData | null {
  const cd = el.customData as Partial<SemanticCustomData> | undefined;
  if (!cd || typeof cd.semanticId !== "string" || !cd.semanticId.trim()) {
    return null;
  }
  const kind = typeof cd.kind === "string" && cd.kind.trim() ? cd.kind : "box";
  if (kind === "highlight_frame") {
    return null;
  }
  const diagramId =
    typeof cd.diagramId === "string" && cd.diagramId.trim()
      ? cd.diagramId
      : undefined;
  const semanticId =
    kind === "mermaid_part" && diagramId ? diagramId : cd.semanticId;
  return {
    semanticId,
    label: typeof cd.label === "string" && cd.label.trim() ? cd.label : semanticId,
    kind,
    diagramId,
    tableId: typeof cd.tableId === "string" ? cd.tableId : undefined,
    rowIndex: typeof cd.rowIndex === "number" ? cd.rowIndex : undefined,
    colIndex: typeof cd.colIndex === "number" ? cd.colIndex : undefined,
  };
}

function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

export function estimateBoardTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  return Math.ceil(trimmed.length / 4);
}

export function hitTestPointer(
  sceneX: number,
  sceneY: number,
  elements: readonly ExcalidrawElement[],
  opts: HitTestOptions = {},
): PointedElement | null {
  const arrowThreshold = opts.arrowThresholdPx ?? 10;

  let best: {
    pointed: PointedElement;
    area: number;
    zIndex: number;
  } | null = null;

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el || el.isDeleted) {
      continue;
    }
    const semantic = getSemanticData(el);
    if (!semantic) {
      continue;
    }

    let matchedArea: number | null = null;

    if (
      (el.type === "arrow" || el.type === "line") &&
      "points" in el &&
      Array.isArray(el.points) &&
      el.points.length >= 2
    ) {
      let minDist = Infinity;
      let totalLength = 0;
      for (let p = 0; p < el.points.length - 1; p++) {
        const [x1, y1] = el.points[p];
        const [x2, y2] = el.points[p + 1];
        const ax = el.x + x1;
        const ay = el.y + y1;
        const bx = el.x + x2;
        const by = el.y + y2;
        const dist = pointToSegmentDistance(sceneX, sceneY, ax, ay, bx, by);
        if (dist < minDist) {
          minDist = dist;
        }
        totalLength += Math.hypot(bx - ax, by - ay);
      }
      if (minDist <= arrowThreshold) {
        matchedArea = Math.max(1, totalLength * arrowThreshold);
      }
    } else {
      const minX = Math.min(el.x, el.x + el.width);
      const maxX = Math.max(el.x, el.x + el.width);
      const minY = Math.min(el.y, el.y + el.height);
      const maxY = Math.max(el.y, el.y + el.height);
      if (sceneX >= minX && sceneX <= maxX && sceneY >= minY && sceneY <= maxY) {
        matchedArea = Math.max(1, Math.abs(el.width) * Math.abs(el.height));
      }
    }

    if (matchedArea !== null) {
      if (
        !best ||
        matchedArea < best.area ||
        (matchedArea === best.area && i > best.zIndex)
      ) {
        best = {
          pointed: {
            semanticId: semantic.semanticId,
            label: semantic.label,
            kind: semantic.kind,
          },
          area: matchedArea,
          zIndex: i,
        };
      }
    }
  }

  return best ? best.pointed : null;
}

export function getSelectedSemanticElement(
  elements: readonly ExcalidrawElement[],
  selectedElementIds?: Readonly<Record<string, boolean>> | null,
): PointedElement | null {
  if (!selectedElementIds) {
    return null;
  }

  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i];
    if (!el || el.isDeleted || !selectedElementIds[el.id]) {
      continue;
    }
    const semantic = getSemanticData(el);
    if (semantic) {
      return {
        semanticId: semantic.semanticId,
        label: semantic.label,
        kind: semantic.kind,
      };
    }
  }

  return null;
}

function compactText(text: string, maxLen = 48): string {
  const single = text.replace(/\s+/g, " ").trim();
  if (single.length <= maxLen) {
    return single;
  }
  return `${single.slice(0, maxLen - 1)}…`;
}

export function getVisibleBoardSummary(
  elements: readonly ExcalidrawElement[],
  opts: BoardSummaryOptions = {},
): string {
  const maxTokens = opts.maxTokens ?? 290;
  const pointed = opts.pointed ?? null;

  // Deduplicate bound text elements sharing a semanticId with their container.
  const active = elements.filter((el) => el && !el.isDeleted);
  const boundTextByContainer = new Map<string, string>();
  for (const el of active) {
    if (
      el.type === "text" &&
      "containerId" in el &&
      typeof el.containerId === "string" &&
      "text" in el &&
      typeof el.text === "string"
    ) {
      const trimmed = el.text.trim();
      if (trimmed) {
        boundTextByContainer.set(el.containerId, trimmed);
      }
    }
  }

  const bySemanticId = new Map<
    string,
    { semantic: SemanticCustomData; elementId: string }
  >();

  for (const el of active) {
    if ("containerId" in el && el.containerId) {
      continue;
    }
    const semantic = getSemanticData(el);
    if (semantic && !bySemanticId.has(semantic.semanticId)) {
      bySemanticId.set(semantic.semanticId, { semantic, elementId: el.id });
    }
  }
  for (const el of active) {
    const semantic = getSemanticData(el);
    if (semantic && !bySemanticId.has(semantic.semanticId)) {
      bySemanticId.set(semantic.semanticId, { semantic, elementId: el.id });
    }
  }

  const nodes: string[] = [];
  const edges: string[] = [];
  const notes: string[] = [];
  const tables = new Map<string, Map<number, Map<number, string>>>();

  for (const { semantic, elementId } of bySemanticId.values()) {
    if (semantic.kind === "table_cell" && semantic.tableId) {
      let rowMap = tables.get(semantic.tableId);
      if (!rowMap) {
        rowMap = new Map<number, Map<number, string>>();
        tables.set(semantic.tableId, rowMap);
      }
      const rIdx = semantic.rowIndex ?? 0;
      const cIdx = semantic.colIndex ?? 0;
      let colMap = rowMap.get(rIdx);
      if (!colMap) {
        colMap = new Map<number, string>();
        rowMap.set(rIdx, colMap);
      }
      const cellText = boundTextByContainer.get(elementId) ?? semantic.label;
      colMap.set(cIdx, compactText(cellText, 24));
    } else if (semantic.kind === "connector") {
      edges.push(compactText(semantic.label, 32));
    } else if (semantic.kind === "annotation" || semantic.kind === "note") {
      notes.push(compactText(semantic.label, 40));
    } else {
      nodes.push(`${compactText(semantic.label, 36)} (${semantic.semanticId})`);
    }
  }

  const sectionLines: string[] = [];

  if (nodes.length > 0) {
    sectionLines.push(`Nodes: ${nodes.join("; ")}`);
  }

  if (tables.size > 0) {
    const tableSummaries: string[] = [];
    for (const [tableId, rowMap] of tables.entries()) {
      const headerCols = rowMap.get(-1);
      const dataRows = Array.from(rowMap.entries())
        .filter(([rIdx]) => rIdx >= 0)
        .sort((a, b) => a[0] - b[0]);

      const parts: string[] = [];
      if (headerCols) {
        const headers = Array.from(headerCols.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([, val]) => val);
        parts.push(`Headers [${headers.join("|")}]`);
      }

      const rowTexts = dataRows.slice(0, 4).map(([rIdx, colMap]) => {
        const cols = Array.from(colMap.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([, val]) => val);
        return `Row ${rIdx + 1} [${cols.join("|")}]`;
      });
      parts.push(...rowTexts);

      tableSummaries.push(
        `Table ${tableId} (${dataRows.length} rows): ${parts.join(", ")}`,
      );
    }
    sectionLines.push(`Tables: ${tableSummaries.join("; ")}`);
  }

  if (edges.length > 0) {
    sectionLines.push(`Edges: ${edges.join("; ")}`);
  }

  if (notes.length > 0) {
    sectionLines.push(`Notes: ${notes.join("; ")}`);
  }

  const pointingLine = pointed
    ? `[Pointing at: "${compactText(pointed.label, 48)}" (${pointed.semanticId})]`
    : null;

  const pointingTokens = pointingLine ? estimateBoardTokens(pointingLine) + 1 : 0;
  const bodyTokenBudget = Math.max(0, maxTokens - pointingTokens);
  const bodyCharBudget = Math.max(0, bodyTokenBudget * 4 - 4);

  const keptLines: string[] = [];
  let usedChars = 0;

  for (const line of sectionLines) {
    const separator = keptLines.length > 0 ? 1 : 0;
    if (usedChars + separator + line.length <= bodyCharBudget) {
      keptLines.push(line);
      usedChars += separator + line.length;
    } else {
      const remaining = bodyCharBudget - usedChars - separator;
      if (remaining > 16) {
        keptLines.push(`${line.slice(0, remaining - 3).trimEnd()}...`);
      }
      break;
    }
  }

  if (pointingLine) {
    keptLines.push(pointingLine);
  }

  return keptLines.join("\n");
}
