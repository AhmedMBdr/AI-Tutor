import type { ValidLinearElement } from "@excalidraw/excalidraw/data/transform";
import type {
  ExcalidrawElement,
  FileId,
  FontFamilyValues,
} from "@excalidraw/excalidraw/element/types";
import type {
  BinaryFileData,
  DataURL,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { BoundingBox } from "../layout/zoneGrid";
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

function applyHighlightsToElements(
  elements: ExcalidrawElement[],
  highlights: SceneGraph["highlights"],
): ExcalidrawElement[] {
  if (Object.keys(highlights).length === 0) {
    return elements;
  }

  return elements.map((el) => {
    if (el.type === "text") {
      return el;
    }
    const cd = el.customData as Record<string, unknown> | undefined;
    const isTableCell =
      cd?.kind === "table_cell" && typeof cd.tableId === "string";
    const targetId = isTableCell
      ? (cd.tableId as string)
      : typeof cd?.semanticId === "string"
        ? cd.semanticId
        : el.id;
    const styleName = highlights[targetId];
    if (!styleName) {
      return el;
    }
    const hl = getHighlightStyle(styleName);
    if (isTableCell || cd?.kind === "table") {
      return {
        ...el,
        strokeColor: hl.strokeColor,
        strokeWidth: hl.strokeWidth,
      } as ExcalidrawElement;
    }
    return {
      ...el,
      strokeColor: hl.strokeColor,
      backgroundColor: hl.backgroundColor,
      strokeWidth: hl.strokeWidth,
    } as ExcalidrawElement;
  });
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
    }
  }

  const converted = convertSemanticSkeletons(skeletons, convert);
  const combined = applyHighlightsToElements(
    [...baseElements, ...converted],
    scene.highlights,
  );
  return {
    elements: combined,
    files: Array.from(filesById.values()),
  };
}

function getElementBounds(el: ExcalidrawElement): BoundingBox {
  if ("points" in el && Array.isArray(el.points) && el.points.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of el.points) {
      const px = el.x + pt[0];
      const py = el.y + pt[1];
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }
  return {
    x: el.x,
    y: el.y,
    width: Math.abs(el.width ?? 0),
    height: Math.abs(el.height ?? 0),
  };
}

export function shouldScrollToElements(
  newElements: readonly ExcalidrawElement[],
  viewportBounds: readonly [number, number, number, number],
): boolean {
  if (newElements.length === 0) {
    return false;
  }
  const [viewLeft, viewTop, viewRight, viewBottom] = viewportBounds;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const el of newElements) {
    const b = getElementBounds(el);
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }

  return (
    minX < viewLeft || minY < viewTop || maxX > viewRight || maxY > viewBottom
  );
}

export function scrollIfOutsideViewport(
  api: Pick<ExcalidrawImperativeAPI, "getAppState" | "scrollToContent">,
  newElements: readonly ExcalidrawElement[],
): boolean {
  if (newElements.length === 0) {
    return false;
  }
  const appState = api.getAppState();
  const zoom = appState.zoom?.value || 1;
  const viewLeft = -appState.scrollX;
  const viewTop = -appState.scrollY;
  const viewRight = viewLeft + appState.width / zoom;
  const viewBottom = viewTop + appState.height / zoom;

  if (
    !shouldScrollToElements(newElements, [
      viewLeft,
      viewTop,
      viewRight,
      viewBottom,
    ])
  ) {
    return false;
  }

  api.scrollToContent(newElements, { fitToContent: false, animate: true });
  return true;
}
