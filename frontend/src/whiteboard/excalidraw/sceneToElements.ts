import type { ValidLinearElement } from "@excalidraw/excalidraw/data/transform";
import type {
  ExcalidrawElement,
  FileId,
  FontFamilyValues,
} from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData, DataURL } from "@excalidraw/excalidraw/types";
import { figureToSkeleton } from "./figureToSkeleton";
import { mermaidToSkeletons } from "./mermaidToSkeletons";
import type {
  SceneAnnotation,
  SceneEdge,
  SceneGraph,
  SceneNode,
  SceneTable,
} from "../scene/types";
import {
  convertSemanticSkeletons,
  type ConvertElementsFn,
  type SemanticElementSkeleton,
} from "../semanticElements";
import {
  DARK_MODE_LOGICAL_PALETTE,
  FONT_FAMILY_SANS,
  getHighlightStyle,
  getNodeStyle,
} from "../themePalette";

function nodeToSkeleton(
  item: SceneNode,
  filesById: Map<string, BinaryFileData>,
): SemanticElementSkeleton {
  if (item.equationSvg) {
    const fileData: BinaryFileData = {
      id: item.equationSvg.fileId as FileId,
      mimeType: item.equationSvg.mime,
      dataURL: item.equationSvg.dataUrl as DataURL,
      created: item.equationSvg.created,
    };
    filesById.set(fileData.id, fileData);

    return {
      type: "image",
      id: item.id,
      x: item.bbox.x,
      y: item.bbox.y,
      width: item.bbox.width,
      height: item.bbox.height,
      fileId: fileData.id,
      customData: {
        semanticId: item.id,
        label: item.label,
        kind: "equation",
      },
    };
  }

  const style = getNodeStyle(item.kind);
  const shapeType: "rectangle" | "ellipse" | "diamond" =
    item.kind === "ellipse"
      ? "ellipse"
      : item.kind === "diamond"
        ? "diamond"
        : "rectangle";

  return {
    type: shapeType,
    id: item.id,
    x: item.bbox.x,
    y: item.bbox.y,
    width: item.bbox.width,
    height: item.bbox.height,
    strokeColor: style.strokeColor,
    backgroundColor: style.backgroundColor,
    fillStyle: "solid",
    strokeWidth: style.strokeWidth,
    roughness: style.roughness,
    roundness: shapeType === "rectangle" ? { type: 3 } : undefined,
    label: {
      text: item.displayText,
      fontSize: style.fontSize,
      fontFamily: style.fontFamily as FontFamilyValues,
      textAlign: style.textAlign,
      strokeColor: style.textColor,
    },
    customData: {
      semanticId: item.id,
      label: item.label,
      kind: item.kind,
    },
  };
}

function tableToSkeletons(item: SceneTable): SemanticElementSkeleton[] {
  const colCount = item.colWidths.length;
  const highlightSet = new Set<string>(
    item.highlightCells.map(([r, c]) => `${r}:${c}`),
  );
  const headerStyle = DARK_MODE_LOGICAL_PALETTE.tableHeader;
  const cellStyle = DARK_MODE_LOGICAL_PALETTE.box;
  const focusStyle = getHighlightStyle("focus");
  const skeletons: SemanticElementSkeleton[] = [];

  let xOffset = 0;
  for (let c = 0; c < colCount; c += 1) {
    const colW = item.colWidths[c]!;
    const headerText = item.headers[c] ?? `Col ${c + 1}`;
    const cellId = `${item.id}_h${c}`;
    skeletons.push({
      type: "rectangle",
      id: cellId,
      x: item.bbox.x + xOffset,
      y: item.bbox.y,
      width: colW,
      height: item.headerHeight,
      strokeColor: headerStyle.strokeColor,
      backgroundColor: headerStyle.backgroundColor,
      fillStyle: "solid",
      strokeWidth: headerStyle.strokeWidth,
      roughness: 0,
      label: {
        text: headerText,
        fontSize: headerStyle.fontSize,
        fontFamily: headerStyle.fontFamily as FontFamilyValues,
        textAlign: "center",
        strokeColor: headerStyle.textColor,
      },
      customData: {
        semanticId: cellId,
        label: `${item.id} Header ${headerText}`,
        kind: "table_cell",
        tableId: item.id,
        rowIndex: -1,
        colIndex: c,
      },
    });
    xOffset += colW;
  }

  for (let r = 0; r < item.rows.length; r += 1) {
    const row = item.rows[r] ?? [];
    xOffset = 0;
    for (let c = 0; c < colCount; c += 1) {
      const colW = item.colWidths[c]!;
      const headerName = item.headers[c] ?? `Col ${c + 1}`;
      const cellText = row[c] ?? "";
      const cellId = `${item.id}_r${r}_c${c}`;
      const isHighlighted = highlightSet.has(`${r}:${c}`);
      const activeStyle = isHighlighted ? focusStyle : cellStyle;

      skeletons.push({
        type: "rectangle",
        id: cellId,
        x: item.bbox.x + xOffset,
        y: item.bbox.y + item.headerHeight + r * item.rowHeight,
        width: colW,
        height: item.rowHeight,
        strokeColor: activeStyle.strokeColor,
        backgroundColor: activeStyle.backgroundColor,
        fillStyle: "solid",
        strokeWidth: isHighlighted ? focusStyle.strokeWidth : cellStyle.strokeWidth,
        roughness: 0,
        label: {
          text: cellText,
          fontSize: 14,
          fontFamily: FONT_FAMILY_SANS as FontFamilyValues,
          textAlign: "center",
          strokeColor: activeStyle.textColor,
        },
        customData: {
          semanticId: cellId,
          label: `${item.id} Row ${r + 1} ${headerName}`,
          kind: "table_cell",
          tableId: item.id,
          rowIndex: r,
          colIndex: c,
        },
      });
      xOffset += colW;
    }
  }

  return skeletons;
}

function edgeToSkeleton(item: SceneEdge): SemanticElementSkeleton {
  const startPt = item.points[0] ?? [0, 0];
  const endPt = item.points[item.points.length - 1] ?? [0, 0];
  const width = Math.abs(endPt[0] - startPt[0]);
  const height = Math.abs(endPt[1] - startPt[1]);
  const points = item.points.map(([px, py]) => [px, py]) as unknown as ValidLinearElement["points"];

  if (item.variant === "annotation") {
    const noteStyle = DARK_MODE_LOGICAL_PALETTE.annotation;
    return {
      type: "arrow",
      id: item.id,
      x: item.origin[0],
      y: item.origin[1],
      width,
      height,
      points,
      strokeColor: noteStyle.strokeColor,
      strokeStyle: "dashed",
      strokeWidth: 1.5,
      roughness: 1,
      customData: {
        semanticId: item.id,
        label: item.semanticLabel,
        kind: "connector",
      },
    };
  }

  const style = DARK_MODE_LOGICAL_PALETTE.box;
  return {
    type: "arrow",
    id: item.id,
    x: item.origin[0],
    y: item.origin[1],
    width,
    height,
    points,
    strokeColor: style.strokeColor,
    strokeWidth: 2,
    roughness: 1,
    ...(item.label
      ? {
          label: {
            text: item.label,
            fontSize: 13,
            fontFamily: FONT_FAMILY_SANS as FontFamilyValues,
            strokeColor: style.textColor,
          },
        }
      : {}),
    customData: {
      semanticId: item.id,
      label: item.semanticLabel,
      kind: "connector",
    },
  };
}

function annotationToSkeleton(item: SceneAnnotation): SemanticElementSkeleton {
  const noteStyle = DARK_MODE_LOGICAL_PALETTE.annotation;
  return {
    type: "rectangle",
    id: item.id,
    x: item.bbox.x,
    y: item.bbox.y,
    width: item.bbox.width,
    height: item.bbox.height,
    strokeColor: noteStyle.strokeColor,
    backgroundColor: noteStyle.backgroundColor,
    fillStyle: "solid",
    strokeWidth: noteStyle.strokeWidth,
    roughness: noteStyle.roughness,
    roundness: { type: 3 },
    label: {
      text: item.displayText,
      fontSize: noteStyle.fontSize,
      fontFamily: noteStyle.fontFamily as FontFamilyValues,
      textAlign: noteStyle.textAlign,
      strokeColor: noteStyle.textColor,
    },
    customData: {
      semanticId: item.id,
      label: item.text,
      kind: "annotation",
    },
  };
}

function resolveHighlightTargetId(
  el: ExcalidrawElement,
): { targetId: string; isTable: boolean } {
  const cd = el.customData as Record<string, unknown> | undefined;
  if (cd?.kind === "table_cell" && typeof cd.tableId === "string") {
    return { targetId: cd.tableId, isTable: true };
  }
  if (cd?.kind === "mermaid_part" && typeof cd.diagramId === "string") {
    return { targetId: cd.diagramId, isTable: false };
  }
  const targetId = typeof cd?.semanticId === "string" ? cd.semanticId : el.id;
  return { targetId, isTable: cd?.kind === "table" };
}

function applyHighlightsToElements(
  elements: ExcalidrawElement[],
  highlights: SceneGraph["highlights"],
  convert?: ConvertElementsFn,
): ExcalidrawElement[] {
  if (Object.keys(highlights).length === 0) {
    return elements;
  }

  const out: ExcalidrawElement[] = [];
  for (const el of elements) {
    if (el.type === "text") {
      out.push(el);
      continue;
    }
    const cd = el.customData as Record<string, unknown> | undefined;
    if (cd?.kind === "highlight_frame") {
      if (typeof cd.semanticId !== "string" || !highlights[cd.semanticId]) out.push(el);
      continue;
    }
    const { targetId, isTable } = resolveHighlightTargetId(el);
    const styleName = highlights[targetId];
    if (!styleName) {
      out.push(el);
      continue;
    }
    const hl = getHighlightStyle(styleName);
    if (el.type === "image") {
      const frame: SemanticElementSkeleton = {
        type: "rectangle", id: `${el.id}__hl_frame`,
        x: el.x - 6, y: el.y - 6, width: el.width + 12, height: el.height + 12,
        strokeColor: hl.strokeColor, backgroundColor: "transparent", fillStyle: "solid",
        strokeWidth: 3, roughness: 1, roundness: { type: 3 },
        customData: {
          semanticId: targetId,
          label: typeof cd?.label === "string" ? cd.label : targetId,
          kind: "highlight_frame",
        },
      };
      out.push(...convertSemanticSkeletons([frame], convert), el);
      continue;
    }
    if (isTable) {
      out.push({ ...el, strokeColor: hl.strokeColor, strokeWidth: hl.strokeWidth } as ExcalidrawElement);
      continue;
    }
    out.push({
      ...el,
      strokeColor: hl.strokeColor,
      backgroundColor: hl.backgroundColor,
      strokeWidth: hl.strokeWidth,
    } as ExcalidrawElement);
  }
  return out;
}

export function sceneToElements(
  scene: SceneGraph,
  convert?: ConvertElementsFn,
): { elements: ExcalidrawElement[]; files: BinaryFileData[] } {
  const filesById = new Map<string, BinaryFileData>();
  const baseElements: ExcalidrawElement[] = [];

  if (scene.baseSnapshot) {
    for (const raw of scene.baseSnapshot.elements) {
      baseElements.push(structuredClone(raw) as ExcalidrawElement);
    }
    for (const [id, data] of Object.entries(scene.baseSnapshot.files)) {
      filesById.set(id, structuredClone(data) as BinaryFileData);
    }
  }

  const skeletons: SemanticElementSkeleton[] = [];
  for (const item of scene.items) {
    switch (item.type) {
      case "node":
        skeletons.push(nodeToSkeleton(item, filesById));
        break;
      case "table":
        skeletons.push(...tableToSkeletons(item));
        break;
      case "edge":
        skeletons.push(edgeToSkeleton(item));
        break;
      case "annotation":
        skeletons.push(annotationToSkeleton(item));
        break;
      case "mermaid":
        skeletons.push(...mermaidToSkeletons(item, filesById));
        break;
      case "figure":
        skeletons.push(figureToSkeleton(item, filesById));
        break;
    }
  }

  const converted = convertSemanticSkeletons(skeletons, convert);
  const combined = applyHighlightsToElements(
    [...baseElements, ...converted],
    scene.highlights,
    convert,
  );
  return {
    elements: combined,
    files: Array.from(filesById.values()),
  };
}
