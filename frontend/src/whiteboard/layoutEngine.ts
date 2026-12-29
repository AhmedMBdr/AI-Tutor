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
import type {
  AddNodeAction,
  AddTableAction,
  AnnotateAction,
  Beat,
  ConnectAction,
  HighlightAction,
  NodeKind,
  WhiteboardAction,
  ZoneName,
} from "../types/dsl";
import type { EquationRenderMode } from "../types/system";
import type { BoardRenderPayload } from "./boardAdapter";
import { renderEquation } from "./equationRenderer";
import {
  convertSemanticSkeletons,
  type ConvertElementsFn,
  type SemanticElementSkeleton,
} from "./semanticElements";
import {
  DARK_MODE_LOGICAL_PALETTE,
  FONT_FAMILY_SANS,
  getHighlightStyle,
  getNodeStyle,
} from "./themePalette";

export const MIN_ELEMENT_GAP = 32;

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedNode {
  semanticId: string;
  label: string;
  kind: string;
  zone: ZoneName;
  bbox: BoundingBox;
  primaryElementId: string;
  elementIds: string[];
}

export interface LayoutApplyResult {
  elements: ExcalidrawElement[];
  newElements: ExcalidrawElement[];
  filesToAdd: BinaryFileData[];
  replaceScene: boolean;
  branchStack: string[];
  activeBranchTitle: string | null;
  warnings: string[];
}

export interface WhiteboardLayoutEngineOptions {
  equationMode?: EquationRenderMode;
  convertElements?: ConvertElementsFn;
  svgLoader?: () => Promise<typeof import("./equationSvg")>;
}

interface ZoneCursors {
  headerX: number;
  headerY: number;
  leftY: number;
  centerY: number;
  rightY: number;
  bottomX: number;
  bottomY: number;
}

interface BranchSnapshot {
  title: string;
  nodes: Map<string, PlacedNode>;
  elements: ExcalidrawElement[];
  files: Map<string, BinaryFileData>;
  zoneCursors: ZoneCursors;
  seq: number;
}

const ZONE_X: Record<ZoneName, number> = {
  header: 80,
  left: 80,
  center: 460,
  right: 880,
  bottom: 80,
};

const HEADER_START_Y = 40;
const COLUMN_START_Y = 180;
const BOTTOM_MIN_Y = 620;
const HORIZONTAL_MAX_X = 1240;

function createInitialZoneCursors(): ZoneCursors {
  return {
    headerX: ZONE_X.header,
    headerY: HEADER_START_Y,
    leftY: COLUMN_START_Y,
    centerY: COLUMN_START_Y,
    rightY: COLUMN_START_Y,
    bottomX: ZONE_X.bottom,
    bottomY: BOTTOM_MIN_Y,
  };
}

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

export function boxesOverlap(a: BoundingBox, b: BoundingBox, minGap = 0): boolean {
  return (
    a.x < b.x + b.width + minGap &&
    a.x + a.width + minGap > b.x &&
    a.y < b.y + b.height + minGap &&
    a.y + a.height + minGap > b.y
  );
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

  return minX < viewLeft || minY < viewTop || maxX > viewRight || maxY > viewBottom;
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

  if (!shouldScrollToElements(newElements, [viewLeft, viewTop, viewRight, viewBottom])) {
    return false;
  }

  api.scrollToContent(newElements, { fitToContent: false, animate: true });
  return true;
}

function wrapText(text: string, maxCharsPerLine: number): string[] {
  const result: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.length <= maxCharsPerLine) {
      result.push(rawLine);
      continue;
    }
    const words = rawLine.split(/\s+/);
    let current = "";
    for (const word of words) {
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxCharsPerLine) {
        current = `${current} ${word}`;
      } else {
        result.push(current);
        current = word;
      }
    }
    if (current) {
      result.push(current);
    }
  }
  return result.length > 0 ? result : [""];
}

function computeNodeDimensions(
  kind: NodeKind | "annotation",
  text: string,
  zone: ZoneName,
): { width: number; height: number; displayText: string } {
  const style =
    kind === "annotation" ? DARK_MODE_LOGICAL_PALETTE.annotation : getNodeStyle(kind);
  const isWideZone = zone === "header" || zone === "bottom";

  if (kind === "code") {
    const lines = text.split(/\r?\n/);
    const longest = Math.max(1, ...lines.map((l) => l.length));
    const width = Math.max(240, Math.min(460, Math.ceil(longest * 8.4) + 28));
    const height = Math.max(76, lines.length * 20 + 28);
    return { width, height, displayText: lines.join("\n") };
  }

  if (kind === "equation") {
    const lines = text.split(/\r?\n/);
    const longest = Math.max(1, ...lines.map((l) => l.length));
    const maxW = isWideZone ? 540 : 340;
    const width = Math.max(220, Math.min(maxW, Math.ceil(longest * 9.2) + 32));
    const height = Math.max(68, lines.length * 24 + 28);
    return { width, height, displayText: lines.join("\n") };
  }

  const maxChars = kind === "annotation" ? 28 : isWideZone ? 44 : 30;
  const lines = wrapText(text, maxChars);
  const longest = Math.max(1, ...lines.map((l) => l.length));
  const charWidth = style.fontSize * 0.58;
  const lineHeight = Math.ceil(style.fontSize * 1.38);
  const padding = kind === "annotation" ? 12 : 14;

  if (kind === "diamond") {
    const width = Math.max(200, Math.min(340, Math.ceil(longest * charWidth * 1.35) + padding * 2));
    const height = Math.max(110, Math.ceil(lines.length * lineHeight * 1.35) + padding * 2);
    return { width, height, displayText: lines.join("\n") };
  }

  if (kind === "ellipse") {
    const width = Math.max(180, Math.min(340, Math.ceil(longest * charWidth * 1.25) + padding * 2));
    const height = Math.max(82, Math.ceil(lines.length * lineHeight * 1.25) + padding * 2);
    return { width, height, displayText: lines.join("\n") };
  }

  const minW = kind === "annotation" ? 170 : 180;
  const maxW = kind === "annotation" ? 280 : isWideZone ? 520 : 340;
  const width = Math.max(minW, Math.min(maxW, Math.ceil(longest * charWidth) + padding * 2));
  const height = Math.max(kind === "annotation" ? 56 : 68, lines.length * lineHeight + padding * 2);
  return { width, height, displayText: lines.join("\n") };
}

function edgeMidpoints(box: BoundingBox): Array<{ x: number; y: number }> {
  return [
    { x: box.x + box.width / 2, y: box.y },
    { x: box.x + box.width / 2, y: box.y + box.height },
    { x: box.x, y: box.y + box.height / 2 },
    { x: box.x + box.width, y: box.y + box.height / 2 },
  ];
}

function closestEdgeMidpoints(
  from: BoundingBox,
  to: BoundingBox,
): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const fromPts = edgeMidpoints(from);
  const toPts = edgeMidpoints(to);
  let bestStart = fromPts[3]!;
  let bestEnd = toPts[2]!;
  let bestDistSq = Infinity;

  for (const s of fromPts) {
    for (const e of toPts) {
      const dx = s.x - e.x;
      const dy = s.y - e.y;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestStart = s;
        bestEnd = e;
      }
    }
  }
  return { start: bestStart, end: bestEnd };
}

function inferZoneFromBbox(bbox: BoundingBox): ZoneName {
  if (bbox.y < COLUMN_START_Y - MIN_ELEMENT_GAP) return "header";
  if (bbox.y >= BOTTOM_MIN_Y) return "bottom";
  if (bbox.x < (ZONE_X.left + ZONE_X.center) / 2) return "left";
  if (bbox.x < (ZONE_X.center + ZONE_X.right) / 2) return "center";
  return "right";
}

export class WhiteboardLayoutEngine {
  private equationMode: EquationRenderMode;
  private readonly convertFn?: ConvertElementsFn;
  private readonly svgLoader?: () => Promise<typeof import("./equationSvg")>;

  private nodes = new Map<string, PlacedNode>();
  private elements: ExcalidrawElement[] = [];
  private files = new Map<string, BinaryFileData>();
  private archivedScenes: ExcalidrawElement[][] = [];
  private branchStack: BranchSnapshot[] = [];
  private zoneCursors: ZoneCursors = createInitialZoneCursors();
  private seq = 0;

  constructor(options: WhiteboardLayoutEngineOptions = {}) {
    this.equationMode = options.equationMode ?? "unicode";
    this.convertFn = options.convertElements;
    this.svgLoader = options.svgLoader;
  }

  setEquationMode(mode: EquationRenderMode): void {
    this.equationMode = mode;
  }

  getEquationMode(): EquationRenderMode {
    return this.equationMode;
  }

  getNodes(): PlacedNode[] {
    return Array.from(this.nodes.values());
  }

  getElements(): ExcalidrawElement[] {
    return this.elements;
  }

  getFiles(): Record<string, BinaryFileData> {
    return Object.fromEntries(this.files.entries());
  }

  getRenderPayload(): BoardRenderPayload {
    return {
      opaque: {
        elements: this.getElements(),
        files: this.getFiles(),
      },
    };
  }

  getArchivedScenes(): ExcalidrawElement[][] {
    return this.archivedScenes;
  }

  getBranchTitles(): string[] {
    return this.branchStack.map((b) => b.title);
  }

  reset(): void {
    this.nodes.clear();
    this.elements = [];
    this.files.clear();
    this.archivedScenes = [];
    this.branchStack = [];
    this.zoneCursors = createInitialZoneCursors();
    this.seq = 0;
  }

  loadSnapshot(snapshot: {
    elements: readonly ExcalidrawElement[];
    files?: Record<string, BinaryFileData> | null;
  }): void {
    this.reset();
    this.elements = deepClone(Array.from(snapshot.elements));
    if (snapshot.files) {
      for (const [id, data] of Object.entries(snapshot.files)) {
        this.files.set(id, deepClone(data));
      }
    }

    const tableGroups = new Map<
      string,
      { elementIds: string[]; primaryId: string; minX: number; minY: number; maxX: number; maxY: number }
    >();

    for (const el of this.elements) {
      const cd = el.customData as Record<string, unknown> | undefined;
      if (!cd || typeof cd.semanticId !== "string") continue;
      if (cd.kind === "connector") continue;
      if ("containerId" in el && el.containerId) continue;

      const b = getElementBounds(el);
      if (cd.kind === "table_cell" && typeof cd.tableId === "string") {
        const existing = tableGroups.get(cd.tableId);
        if (!existing) {
          tableGroups.set(cd.tableId, {
            elementIds: [el.id],
            primaryId: el.id,
            minX: b.x,
            minY: b.y,
            maxX: b.x + b.width,
            maxY: b.y + b.height,
          });
        } else {
          existing.elementIds.push(el.id);
          existing.minX = Math.min(existing.minX, b.x);
          existing.minY = Math.min(existing.minY, b.y);
          existing.maxX = Math.max(existing.maxX, b.x + b.width);
          existing.maxY = Math.max(existing.maxY, b.y + b.height);
        }
        continue;
      }

      const zone = inferZoneFromBbox(b);
      this.nodes.set(cd.semanticId, {
        semanticId: cd.semanticId,
        label: typeof cd.label === "string" ? cd.label : cd.semanticId,
        kind: typeof cd.kind === "string" ? cd.kind : "box",
        zone,
        bbox: b,
        primaryElementId: el.id,
        elementIds: [el.id],
      });
      this.advanceZoneCursor(zone, b);
    }

    for (const [tableId, g] of tableGroups.entries()) {
      const bbox: BoundingBox = {
        x: g.minX,
        y: g.minY,
        width: g.maxX - g.minX,
        height: g.maxY - g.minY,
      };
      const zone = inferZoneFromBbox(bbox);
      this.nodes.set(tableId, {
        semanticId: tableId,
        label: tableId,
        kind: "table",
        zone,
        bbox,
        primaryElementId: g.primaryId,
        elementIds: g.elementIds,
      });
      this.advanceZoneCursor(zone, bbox);
    }
  }

  async applyBeat(beat: Beat): Promise<LayoutApplyResult> {
    return this.applyActions(beat.actions);
  }

  async applyActions(actions: readonly WhiteboardAction[]): Promise<LayoutApplyResult> {
    const ctx = {
      newElements: [] as ExcalidrawElement[],
      filesToAdd: [] as BinaryFileData[],
      replaceScene: false,
      warnings: [] as string[],
    };

    for (const action of actions) {
      await this.applySingleAction(action, ctx);
    }

    const branchTitles = this.getBranchTitles();
    return {
      elements: this.elements,
      newElements: ctx.newElements,
      filesToAdd: ctx.filesToAdd,
      replaceScene: ctx.replaceScene,
      branchStack: branchTitles,
      activeBranchTitle: branchTitles.length > 0 ? branchTitles[branchTitles.length - 1]! : null,
      warnings: ctx.warnings,
    };
  }

  private clearActiveCanvas(): void {
    this.nodes.clear();
    this.elements = [];
    this.files.clear();
    this.zoneCursors = createInitialZoneCursors();
  }

  private convertAndAppend(
    skeletons: SemanticElementSkeleton[],
    ctx: { newElements: ExcalidrawElement[] },
  ): ExcalidrawElement[] {
    const created = convertSemanticSkeletons(skeletons, this.convertFn);
    this.elements.push(...created);
    ctx.newElements.push(...created);
    return created;
  }

  private pickAutoZone(): ZoneName {
    const candidates: Array<{ zone: ZoneName; y: number }> = [
      { zone: "left", y: this.zoneCursors.leftY },
      { zone: "center", y: this.zoneCursors.centerY },
      { zone: "right", y: this.zoneCursors.rightY },
    ];
    candidates.sort((a, b) => a.y - b.y);
    return candidates[0]!.zone;
  }

  private getMainColumnsMaxBottom(): number {
    let maxBottom = COLUMN_START_Y;
    for (const node of this.nodes.values()) {
      if (node.zone === "left" || node.zone === "center" || node.zone === "right") {
        maxBottom = Math.max(maxBottom, node.bbox.y + node.bbox.height);
      }
    }
    return maxBottom;
  }

  private getPreferredOrigin(zone: ZoneName): { x: number; y: number; flow: "horizontal" | "vertical" } {
    switch (zone) {
      case "header":
        return { x: this.zoneCursors.headerX, y: this.zoneCursors.headerY, flow: "horizontal" };
      case "left":
        return { x: ZONE_X.left, y: this.zoneCursors.leftY, flow: "vertical" };
      case "center":
        return { x: ZONE_X.center, y: this.zoneCursors.centerY, flow: "vertical" };
      case "right":
        return { x: ZONE_X.right, y: this.zoneCursors.rightY, flow: "vertical" };
      case "bottom": {
        const minY = Math.max(BOTTOM_MIN_Y, this.getMainColumnsMaxBottom() + MIN_ELEMENT_GAP);
        const y = Math.max(this.zoneCursors.bottomY, minY);
        const x = y > this.zoneCursors.bottomY ? ZONE_X.bottom : this.zoneCursors.bottomX;
        return { x, y, flow: "horizontal" };
      }
    }
  }

  private advanceZoneCursor(zone: ZoneName, placed: BoundingBox): void {
    switch (zone) {
      case "header":
        this.zoneCursors.headerX = placed.x + placed.width + MIN_ELEMENT_GAP;
        this.zoneCursors.headerY = placed.y;
        break;
      case "left":
        this.zoneCursors.leftY = Math.max(this.zoneCursors.leftY, placed.y + placed.height + MIN_ELEMENT_GAP);
        break;
      case "center":
        this.zoneCursors.centerY = Math.max(this.zoneCursors.centerY, placed.y + placed.height + MIN_ELEMENT_GAP);
        break;
      case "right":
        this.zoneCursors.rightY = Math.max(this.zoneCursors.rightY, placed.y + placed.height + MIN_ELEMENT_GAP);
        break;
      case "bottom":
        this.zoneCursors.bottomX = placed.x + placed.width + MIN_ELEMENT_GAP;
        this.zoneCursors.bottomY = placed.y;
        break;
    }
  }

  private findCollidingNode(candidate: BoundingBox): PlacedNode | null {
    for (const node of this.nodes.values()) {
      if (boxesOverlap(candidate, node.bbox, MIN_ELEMENT_GAP)) {
        return node;
      }
    }
    return null;
  }

  private placeNonOverlapping(
    startX: number,
    startY: number,
    width: number,
    height: number,
    flow: "horizontal" | "vertical",
  ): BoundingBox {
    const candidate: BoundingBox = { x: startX, y: startY, width, height };
    const maxIterations = 500;

    for (let iter = 0; iter < maxIterations; iter += 1) {
      const blocker = this.findCollidingNode(candidate);
      if (!blocker) {
        return candidate;
      }

      if (flow === "horizontal") {
        const nextX = blocker.bbox.x + blocker.bbox.width + MIN_ELEMENT_GAP;
        if (nextX + candidate.width <= HORIZONTAL_MAX_X) {
          candidate.x = nextX;
        } else {
          // Wrap to next row safely below every node intersecting the current y-band.
          let rowMaxBottom = blocker.bbox.y + blocker.bbox.height;
          for (const node of this.nodes.values()) {
            if (
              node.bbox.y < candidate.y + candidate.height + MIN_ELEMENT_GAP &&
              node.bbox.y + node.bbox.height + MIN_ELEMENT_GAP > candidate.y
            ) {
              rowMaxBottom = Math.max(rowMaxBottom, node.bbox.y + node.bbox.height);
            }
          }
          candidate.x = ZONE_X.header;
          candidate.y = rowMaxBottom + MIN_ELEMENT_GAP;
        }
      } else {
        candidate.y = blocker.bbox.y + blocker.bbox.height + MIN_ELEMENT_GAP;
      }
    }

    return candidate;
  }

  private async applySingleAction(
    action: WhiteboardAction,
    ctx: {
      newElements: ExcalidrawElement[];
      filesToAdd: BinaryFileData[];
      replaceScene: boolean;
      warnings: string[];
    },
  ): Promise<void> {
    switch (action.type) {
      case "add_node":
        await this.handleAddNode(action, ctx);
        return;
      case "add_table":
        this.handleAddTable(action, ctx);
        return;
      case "connect":
        this.handleConnect(action, ctx);
        return;
      case "highlight":
        this.handleHighlight(action, ctx);
        return;
      case "annotate":
        this.handleAnnotate(action, ctx);
        return;
      case "replace_simplified": {
        this.archivedScenes.push(deepClone(this.elements));
        this.clearActiveCanvas();
        ctx.newElements = [];
        ctx.replaceScene = true;
        for (const inner of action.actions) {
          await this.applySingleAction(inner, ctx);
        }
        return;
      }
      case "open_branch": {
        this.branchStack.push({
          title: action.title,
          nodes: deepClone(this.nodes),
          elements: deepClone(this.elements),
          files: deepClone(this.files),
          zoneCursors: deepClone(this.zoneCursors),
          seq: this.seq,
        });
        this.clearActiveCanvas();
        ctx.newElements = [];
        ctx.replaceScene = true;
        return;
      }
      case "close_branch": {
        const snapshot = this.branchStack.pop();
        if (!snapshot) {
          ctx.warnings.push("close_branch ignored: no active branch");
          return;
        }
        this.nodes = snapshot.nodes;
        this.elements = snapshot.elements;
        this.files = snapshot.files;
        this.zoneCursors = snapshot.zoneCursors;
        this.seq = snapshot.seq;
        ctx.newElements = [];
        ctx.filesToAdd.push(...this.files.values());
        ctx.replaceScene = true;
        return;
      }
    }
  }

  private async handleAddNode(
    action: AddNodeAction,
    ctx: { newElements: ExcalidrawElement[]; filesToAdd: BinaryFileData[]; warnings: string[] },
  ): Promise<void> {
    if (this.nodes.has(action.id)) {
      ctx.warnings.push(`Duplicate node id "${action.id}" skipped`);
      return;
    }

    const zone: ZoneName = action.zone ?? this.pickAutoZone();
    const origin = this.getPreferredOrigin(zone);

    if (action.kind === "equation") {
      const rendered = await renderEquation(
        action.label,
        action.content,
        this.equationMode,
        this.svgLoader ? { svgLoader: this.svgLoader } : undefined,
      );

      if (rendered.mode === "svg") {
        const bbox = this.placeNonOverlapping(
          origin.x,
          origin.y,
          rendered.width,
          rendered.height,
          origin.flow,
        );
        const fileData: BinaryFileData = {
          id: rendered.fileId as FileId,
          mimeType: rendered.mimeType,
          dataURL: rendered.dataURL as DataURL,
          created: Date.now(),
        };
        this.files.set(fileData.id, fileData);
        ctx.filesToAdd.push(fileData);

        const skeleton: SemanticElementSkeleton = {
          type: "image",
          id: action.id,
          x: bbox.x,
          y: bbox.y,
          width: bbox.width,
          height: bbox.height,
          fileId: fileData.id,
          customData: {
            semanticId: action.id,
            label: action.label,
            kind: "equation",
          },
        };
        const created = this.convertAndAppend([skeleton], ctx);
        this.registerNode(action.id, action.label, "equation", zone, bbox, action.id, created);
        return;
      }

      const eqStyle = getNodeStyle("equation");
      const dims = computeNodeDimensions("equation", rendered.text, zone);
      const bbox = this.placeNonOverlapping(origin.x, origin.y, dims.width, dims.height, origin.flow);
      const skeleton: SemanticElementSkeleton = {
        type: "rectangle",
        id: action.id,
        x: bbox.x,
        y: bbox.y,
        width: bbox.width,
        height: bbox.height,
        strokeColor: eqStyle.strokeColor,
        backgroundColor: eqStyle.backgroundColor,
        fillStyle: "solid",
        strokeWidth: eqStyle.strokeWidth,
        roughness: eqStyle.roughness,
        roundness: { type: 3 },
        label: {
          text: dims.displayText,
          fontSize: eqStyle.fontSize,
          fontFamily: eqStyle.fontFamily as FontFamilyValues,
          textAlign: eqStyle.textAlign,
          strokeColor: eqStyle.textColor,
        },
        customData: {
          semanticId: action.id,
          label: action.label,
          kind: "equation",
        },
      };
      const created = this.convertAndAppend([skeleton], ctx);
      this.registerNode(action.id, action.label, "equation", zone, bbox, action.id, created);
      return;
    }

    const style = getNodeStyle(action.kind);
    const trimmedContent = action.content?.trim() ?? "";
    const combinedText =
      trimmedContent && trimmedContent !== action.label.trim()
        ? `${action.label}\n${trimmedContent}`
        : action.label;
    const dims = computeNodeDimensions(action.kind, combinedText, zone);
    const bbox = this.placeNonOverlapping(origin.x, origin.y, dims.width, dims.height, origin.flow);

    const shapeType: "rectangle" | "ellipse" | "diamond" =
      action.kind === "ellipse"
        ? "ellipse"
        : action.kind === "diamond"
          ? "diamond"
          : "rectangle";

    const skeleton: SemanticElementSkeleton = {
      type: shapeType,
      id: action.id,
      x: bbox.x,
      y: bbox.y,
      width: bbox.width,
      height: bbox.height,
      strokeColor: style.strokeColor,
      backgroundColor: style.backgroundColor,
      fillStyle: "solid",
      strokeWidth: style.strokeWidth,
      roughness: style.roughness,
      roundness: shapeType === "rectangle" ? { type: 3 } : undefined,
      label: {
        text: dims.displayText,
        fontSize: style.fontSize,
        fontFamily: style.fontFamily as FontFamilyValues,
        textAlign: style.textAlign,
        strokeColor: style.textColor,
      },
      customData: {
        semanticId: action.id,
        label: action.label,
        kind: action.kind,
      },
    };

    const created = this.convertAndAppend([skeleton], ctx);
    this.registerNode(action.id, action.label, action.kind, zone, bbox, action.id, created);
  }

  private handleAddTable(
    action: AddTableAction,
    ctx: { newElements: ExcalidrawElement[]; warnings: string[] },
  ): void {
    if (this.nodes.has(action.id)) {
      ctx.warnings.push(`Duplicate table id "${action.id}" skipped`);
      return;
    }

    const colCount = Math.max(
      action.headers.length,
      ...action.rows.map((r) => r.length),
      1,
    );
    const colWidths: number[] = [];
    for (let c = 0; c < colCount; c += 1) {
      let maxLen = (action.headers[c] ?? "").length;
      for (const row of action.rows) {
        maxLen = Math.max(maxLen, (row[c] ?? "").length);
      }
      colWidths.push(Math.max(110, Math.min(240, maxLen * 9 + 24)));
    }

    const headerH = 44;
    const rowH = 40;
    const totalW = colWidths.reduce((sum, w) => sum + w, 0);
    const totalH = headerH + action.rows.length * rowH;

    const zone: ZoneName = "center";
    const origin = this.getPreferredOrigin(zone);
    const tableBbox = this.placeNonOverlapping(origin.x, origin.y, totalW, totalH, origin.flow);

    const highlightSet = new Set<string>();
    for (const pair of action.highlight_cells ?? []) {
      if (pair.length >= 2) {
        highlightSet.add(`${pair[0]}:${pair[1]}`);
      }
    }

    const headerStyle = DARK_MODE_LOGICAL_PALETTE.tableHeader;
    const cellStyle = DARK_MODE_LOGICAL_PALETTE.box;
    const focusStyle = getHighlightStyle("focus");
    const skeletons: SemanticElementSkeleton[] = [];

    let xOffset = 0;
    for (let c = 0; c < colCount; c += 1) {
      const colW = colWidths[c]!;
      const headerText = action.headers[c] ?? `Col ${c + 1}`;
      const cellId = `${action.id}_h${c}`;
      skeletons.push({
        type: "rectangle",
        id: cellId,
        x: tableBbox.x + xOffset,
        y: tableBbox.y,
        width: colW,
        height: headerH,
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
          label: `${action.id} Header ${headerText}`,
          kind: "table_cell",
          tableId: action.id,
          rowIndex: -1,
          colIndex: c,
        },
      });
      xOffset += colW;
    }

    for (let r = 0; r < action.rows.length; r += 1) {
      const row = action.rows[r] ?? [];
      xOffset = 0;
      for (let c = 0; c < colCount; c += 1) {
        const colW = colWidths[c]!;
        const headerName = action.headers[c] ?? `Col ${c + 1}`;
        const cellText = row[c] ?? "";
        const cellId = `${action.id}_r${r}_c${c}`;
        const isHighlighted = highlightSet.has(`${r}:${c}`);
        const activeStyle = isHighlighted ? focusStyle : cellStyle;

        skeletons.push({
          type: "rectangle",
          id: cellId,
          x: tableBbox.x + xOffset,
          y: tableBbox.y + headerH + r * rowH,
          width: colW,
          height: rowH,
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
            label: `${action.id} Row ${r + 1} ${headerName}`,
            kind: "table_cell",
            tableId: action.id,
            rowIndex: r,
            colIndex: c,
          },
        });
        xOffset += colW;
      }
    }

    const created = this.convertAndAppend(skeletons, ctx);
    const primaryId = `${action.id}_h0`;
    this.registerNode(
      action.id,
      action.headers.join(" | ") || action.id,
      "table",
      zone,
      tableBbox,
      primaryId,
      created,
    );
  }

  private handleConnect(
    action: ConnectAction,
    ctx: { newElements: ExcalidrawElement[]; warnings: string[] },
  ): void {
    const fromNode = this.nodes.get(action.from_id);
    const toNode = this.nodes.get(action.to_id);
    if (!fromNode || !toNode) {
      ctx.warnings.push(`connect skipped: missing node (${action.from_id} -> ${action.to_id})`);
      return;
    }

    const { start, end } = closestEdgeMidpoints(fromNode.bbox, toNode.bbox);
    const edgeId = `edge_${action.from_id}_${action.to_id}_${++this.seq}`;
    const edgeLabel = action.label?.trim() || `${fromNode.label} -> ${toNode.label}`;
    const style = DARK_MODE_LOGICAL_PALETTE.box;

    const skeleton: SemanticElementSkeleton = {
      type: "arrow",
      id: edgeId,
      x: start.x,
      y: start.y,
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
      points: [
        [0, 0],
        [end.x - start.x, end.y - start.y],
      ] as unknown as ValidLinearElement["points"],
      strokeColor: style.strokeColor,
      strokeWidth: 2,
      roughness: 1,
      ...(action.label?.trim()
        ? {
            label: {
              text: action.label.trim(),
              fontSize: 13,
              fontFamily: FONT_FAMILY_SANS as FontFamilyValues,
              strokeColor: style.textColor,
            },
          }
        : {}),
      customData: {
        semanticId: edgeId,
        label: edgeLabel,
        kind: "connector",
      },
    };

    this.convertAndAppend([skeleton], ctx);
  }

  private handleHighlight(
    action: HighlightAction,
    ctx: { warnings: string[] },
  ): void {
    const hl = getHighlightStyle(action.style);

    for (const targetId of action.ids) {
      const node = this.nodes.get(targetId);
      if (!node) {
        ctx.warnings.push(`highlight skipped: node "${targetId}" not found`);
        continue;
      }

      const idSet = new Set(node.elementIds);
      this.elements = this.elements.map((el) => {
        if (!idSet.has(el.id) || el.type === "text") {
          return el;
        }
        if (node.kind === "table") {
          // Preserve distinct header/cell fills while emphasizing the table outline.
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
  }

  private handleAnnotate(
    action: AnnotateAction,
    ctx: { newElements: ExcalidrawElement[]; warnings: string[] },
  ): void {
    const targetNode = this.nodes.get(action.target_id);
    if (!targetNode) {
      ctx.warnings.push(`annotate skipped: target "${action.target_id}" not found`);
      return;
    }

    const dims = computeNodeDimensions("annotation", action.text, targetNode.zone);
    const t = targetNode.bbox;
    const preferredCandidates: BoundingBox[] = [
      { x: t.x + t.width + MIN_ELEMENT_GAP, y: t.y, width: dims.width, height: dims.height },
      { x: t.x, y: t.y + t.height + MIN_ELEMENT_GAP, width: dims.width, height: dims.height },
      {
        x: t.x,
        y: Math.max(HEADER_START_Y, t.y - dims.height - MIN_ELEMENT_GAP),
        width: dims.width,
        height: dims.height,
      },
      {
        x: Math.max(ZONE_X.left, t.x - dims.width - MIN_ELEMENT_GAP),
        y: t.y,
        width: dims.width,
        height: dims.height,
      },
    ];

    let placedBbox: BoundingBox | null = null;
    for (const candidate of preferredCandidates) {
      if (!this.findCollidingNode(candidate)) {
        placedBbox = candidate;
        break;
      }
    }
    if (!placedBbox) {
      placedBbox = this.placeNonOverlapping(
        t.x,
        t.y + t.height + MIN_ELEMENT_GAP,
        dims.width,
        dims.height,
        "vertical",
      );
    }

    const annId = `ann_${action.target_id}_${++this.seq}`;
    const noteStyle = DARK_MODE_LOGICAL_PALETTE.annotation;
    const { start, end } = closestEdgeMidpoints(placedBbox, targetNode.bbox);
    const arrowId = `edge_${annId}_${action.target_id}`;

    const calloutSkeleton: SemanticElementSkeleton = {
      type: "rectangle",
      id: annId,
      x: placedBbox.x,
      y: placedBbox.y,
      width: placedBbox.width,
      height: placedBbox.height,
      strokeColor: noteStyle.strokeColor,
      backgroundColor: noteStyle.backgroundColor,
      fillStyle: "solid",
      strokeWidth: noteStyle.strokeWidth,
      roughness: noteStyle.roughness,
      roundness: { type: 3 },
      label: {
        text: dims.displayText,
        fontSize: noteStyle.fontSize,
        fontFamily: noteStyle.fontFamily as FontFamilyValues,
        textAlign: noteStyle.textAlign,
        strokeColor: noteStyle.textColor,
      },
      customData: {
        semanticId: annId,
        label: action.text,
        kind: "annotation",
      },
    };

    const arrowSkeleton: SemanticElementSkeleton = {
      type: "arrow",
      id: arrowId,
      x: start.x,
      y: start.y,
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
      points: [
        [0, 0],
        [end.x - start.x, end.y - start.y],
      ] as unknown as ValidLinearElement["points"],
      strokeColor: noteStyle.strokeColor,
      strokeStyle: "dashed",
      strokeWidth: 1.5,
      roughness: 1,
      customData: {
        semanticId: arrowId,
        label: action.text,
        kind: "connector",
      },
    };

    const createdCallout = this.convertAndAppend([calloutSkeleton], ctx);
    this.convertAndAppend([arrowSkeleton], ctx);
    this.registerNode(
      annId,
      action.text,
      "annotation",
      inferZoneFromBbox(placedBbox),
      placedBbox,
      annId,
      createdCallout,
    );
  }

  private registerNode(
    semanticId: string,
    label: string,
    kind: string,
    zone: ZoneName,
    bbox: BoundingBox,
    primaryElementId: string,
    createdElements: readonly ExcalidrawElement[],
  ): void {
    this.nodes.set(semanticId, {
      semanticId,
      label,
      kind,
      zone,
      bbox,
      primaryElementId,
      elementIds: createdElements.map((el) => el.id),
    });
    this.advanceZoneCursor(zone, bbox);
  }
}
