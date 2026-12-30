import type { Beat, WhiteboardAction, ZoneName } from "../../types/dsl";
import type { EquationRenderMode } from "../../types/system";
import {
  createEmptySceneGraph,
  type CompiledMermaidPayload,
  type LoadedFigurePayload,
  type SceneGraph,
  type SceneItem,
} from "../scene/types";
import { applyAddNode } from "./actions/addNode";
import { applyAddTable } from "./actions/addTable";
import { applyAnnotate } from "./actions/annotate";
import { applyConnect } from "./actions/connect";
import { applyHighlight } from "./actions/highlight";
import { applyRenderMermaid } from "./actions/renderMermaid";
import { applyShowFigure } from "./actions/showFigure";
import { BranchStack } from "./branchStack";
import {
  advanceZoneCursor,
  createInitialZoneCursors,
  inferZoneFromBbox,
  type BoundingBox,
  type ZoneCursors,
} from "./zoneGrid";

export interface PlacedNode {
  semanticId: string;
  label: string;
  kind: string;
  zone: ZoneName;
  bbox: BoundingBox;
  primaryElementId: string;
  elementIds: string[];
}

export type CompileMermaidFn = (
  code: string,
  label: string,
) => Promise<CompiledMermaidPayload>;

export type LoadFigureImageFn = (
  figureId: string,
) => Promise<LoadedFigurePayload | null>;

export interface LayoutState {
  scene: SceneGraph;
  nodes: Map<string, PlacedNode>;
  zoneCursors: ZoneCursors;
  seq: number;
  equationMode: EquationRenderMode;
  svgLoader?: () => Promise<typeof import("../equationSvg")>;
  compileMermaid?: CompileMermaidFn;
  loadFigureImage?: LoadFigureImageFn;
}

export interface SceneLayoutEngineOptions {
  equationMode?: EquationRenderMode;
  svgLoader?: () => Promise<typeof import("../equationSvg")>;
  compileMermaid?: CompileMermaidFn;
  loadFigureImage?: LoadFigureImageFn;
}

export interface SceneApplyResult {
  scene: SceneGraph;
  addedItems: SceneItem[];
  replaceScene: boolean;
  restoredBranch: boolean;
  branchStack: string[];
  activeBranchTitle: string | null;
  warnings: string[];
}

function getRawElementBounds(el: Record<string, unknown>): BoundingBox {
  const x = typeof el.x === "number" ? el.x : 0;
  const y = typeof el.y === "number" ? el.y : 0;
  if (Array.isArray(el.points) && el.points.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of el.points) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const px = x + Number(pt[0]);
      const py = y + Number(pt[1]);
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    if (Number.isFinite(minX)) {
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }
  }
  return {
    x,
    y,
    width: Math.abs(typeof el.width === "number" ? el.width : 0),
    height: Math.abs(typeof el.height === "number" ? el.height : 0),
  };
}

export class SceneLayoutEngine {
  private readonly state: LayoutState;
  private archivedScenes: SceneGraph[] = [];
  private readonly branchStack = new BranchStack();

  constructor(options: SceneLayoutEngineOptions = {}) {
    this.state = {
      scene: createEmptySceneGraph(),
      nodes: new Map<string, PlacedNode>(),
      zoneCursors: createInitialZoneCursors(),
      seq: 0,
      equationMode: options.equationMode ?? "unicode",
      svgLoader: options.svgLoader,
      compileMermaid: options.compileMermaid,
      loadFigureImage: options.loadFigureImage,
    };
  }

  setLoadFigureImage(loader?: LoadFigureImageFn): void {
    this.state.loadFigureImage = loader;
  }

  setEquationMode(mode: EquationRenderMode): void { this.state.equationMode = mode; }
  getEquationMode(): EquationRenderMode { return this.state.equationMode; }
  getNodes(): PlacedNode[] { return Array.from(this.state.nodes.values()); }
  getSceneGraph(): SceneGraph { return this.state.scene; }
  getArchivedScenes(): SceneGraph[] { return this.archivedScenes; }
  getBranchTitles(): string[] { return this.branchStack.getTitles(); }

  reset(): void {
    this.state.nodes.clear();
    this.state.scene = createEmptySceneGraph();
    this.state.zoneCursors = createInitialZoneCursors();
    this.state.seq = 0;
    this.archivedScenes = [];
    this.branchStack.clear();
  }

  mergeBaseSnapshotFiles(files: Record<string, unknown>): boolean {
    const base = this.state.scene.baseSnapshot;
    if (!base) return false;
    let added = false;
    for (const [id, data] of Object.entries(files)) {
      if (id in base.files) continue;
      base.files[id] = structuredClone(data);
      added = true;
    }
    return added;
  }

  loadSnapshot(snapshot: {
    elements: readonly unknown[];
    files?: Record<string, unknown> | null;
  }): void {
    this.reset();
    const clonedElements = structuredClone(Array.from(snapshot.elements));
    const clonedFiles = snapshot.files ? structuredClone(snapshot.files) : {};
    this.state.scene = {
      items: [],
      highlights: {},
      baseSnapshot: {
        elements: clonedElements,
        files: clonedFiles,
      },
    };

    interface GroupedBounds {
      elementIds: string[];
      primaryId: string;
      label: string;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }

    const addToGroup = (
      map: Map<string, GroupedBounds>,
      key: string,
      elId: string,
      label: string,
      b: BoundingBox,
      preferPrimary = false,
    ) => {
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          elementIds: [elId],
          primaryId: elId,
          label,
          minX: b.x,
          minY: b.y,
          maxX: b.x + b.width,
          maxY: b.y + b.height,
        });
        return;
      }
      existing.elementIds.push(elId);
      if (preferPrimary) {
        existing.primaryId = elId;
      }
      existing.minX = Math.min(existing.minX, b.x);
      existing.minY = Math.min(existing.minY, b.y);
      existing.maxX = Math.max(existing.maxX, b.x + b.width);
      existing.maxY = Math.max(existing.maxY, b.y + b.height);
    };

    const tableGroups = new Map<string, GroupedBounds>();
    const mermaidGroups = new Map<string, GroupedBounds>();
    const figureGroups = new Map<string, GroupedBounds>();

    for (const raw of clonedElements) {
      if (!raw || typeof raw !== "object") continue;
      const el = raw as Record<string, unknown>;
      const cd = el.customData as Record<string, unknown> | undefined;
      if (!cd || typeof cd.semanticId !== "string") continue;
      if (cd.kind === "connector" || cd.kind === "highlight_frame") continue;
      if ("containerId" in el && el.containerId) continue;

      const elId = typeof el.id === "string" ? el.id : cd.semanticId;
      const b = getRawElementBounds(el);
      if (cd.kind === "table_cell" && typeof cd.tableId === "string") {
        addToGroup(tableGroups, cd.tableId, elId, cd.tableId, b);
        continue;
      }
      if (cd.kind === "mermaid_part" && typeof cd.diagramId === "string") {
        const label = typeof cd.label === "string" ? cd.label : cd.diagramId;
        addToGroup(mermaidGroups, cd.diagramId, elId, label, b);
        continue;
      }
      if (cd.kind === "figure") {
        const label = typeof cd.label === "string" ? cd.label : cd.semanticId;
        addToGroup(figureGroups, cd.semanticId, elId, label, b, el.type === "image");
        continue;
      }

      const zone = inferZoneFromBbox(b);
      this.state.nodes.set(cd.semanticId, {
        semanticId: cd.semanticId,
        label: typeof cd.label === "string" ? cd.label : cd.semanticId,
        kind: typeof cd.kind === "string" ? cd.kind : "box",
        zone,
        bbox: b,
        primaryElementId: elId,
        elementIds: [elId],
      });
      advanceZoneCursor(this.state.zoneCursors, zone, b);
    }

    const registerGrouped = (groups: Map<string, GroupedBounds>, kind: string) => {
      for (const [id, g] of groups.entries()) {
        const bbox: BoundingBox = {
          x: g.minX,
          y: g.minY,
          width: g.maxX - g.minX,
          height: g.maxY - g.minY,
        };
        const zone = inferZoneFromBbox(bbox);
        this.state.nodes.set(id, {
          semanticId: id,
          label: g.label,
          kind,
          zone,
          bbox,
          primaryElementId: g.primaryId,
          elementIds: g.elementIds,
        });
        advanceZoneCursor(this.state.zoneCursors, zone, bbox);
      }
    };

    registerGrouped(tableGroups, "table");
    registerGrouped(mermaidGroups, "mermaid");
    registerGrouped(figureGroups, "figure");
  }

  async applyBeat(beat: Beat): Promise<SceneApplyResult> {
    return this.applyActions(beat.actions);
  }

  async applyActions(actions: readonly WhiteboardAction[]): Promise<SceneApplyResult> {
    const ctx = {
      addedItems: [] as SceneItem[],
      replaceScene: false,
      restoredBranch: false,
      warnings: [] as string[],
    };

    for (const action of actions) {
      await this.applySingleAction(action, ctx);
    }

    const branchTitles = this.getBranchTitles();
    return {
      scene: this.state.scene,
      addedItems: ctx.addedItems,
      replaceScene: ctx.replaceScene,
      restoredBranch: ctx.restoredBranch,
      branchStack: branchTitles,
      activeBranchTitle:
        branchTitles.length > 0 ? branchTitles[branchTitles.length - 1]! : null,
      warnings: ctx.warnings,
    };
  }

  private clearActiveCanvas(): void {
    this.state.nodes.clear();
    this.state.scene = createEmptySceneGraph();
    this.state.zoneCursors = createInitialZoneCursors();
  }

  private async applySingleAction(
    action: WhiteboardAction,
    ctx: {
      addedItems: SceneItem[];
      replaceScene: boolean;
      restoredBranch: boolean;
      warnings: string[];
    },
  ): Promise<void> {
    switch (action.type) {
      case "add_node": {
        const added = await applyAddNode(this.state, action, ctx.warnings);
        if (added) ctx.addedItems.push(added);
        return;
      }
      case "add_table": {
        const added = applyAddTable(this.state, action, ctx.warnings);
        if (added) ctx.addedItems.push(added);
        return;
      }
      case "connect": {
        const added = applyConnect(this.state, action, ctx.warnings);
        if (added) ctx.addedItems.push(added);
        return;
      }
      case "highlight":
        applyHighlight(this.state, action, ctx.warnings);
        return;
      case "annotate": {
        const added = applyAnnotate(this.state, action, ctx.warnings);
        if (added) ctx.addedItems.push(...added);
        return;
      }
      case "render_mermaid": {
        const added = await applyRenderMermaid(this.state, action, ctx.warnings);
        if (added) ctx.addedItems.push(added);
        return;
      }
      case "show_figure": {
        const added = await applyShowFigure(this.state, action, ctx.warnings);
        if (added) ctx.addedItems.push(added);
        return;
      }
      case "replace_simplified": {
        this.archivedScenes.push(structuredClone(this.state.scene));
        this.clearActiveCanvas();
        ctx.addedItems = [];
        ctx.replaceScene = true;
        for (const inner of action.actions) {
          await this.applySingleAction(inner, ctx);
        }
        return;
      }
      case "open_branch": {
        this.branchStack.push({
          title: action.title,
          scene: this.state.scene,
          nodes: this.state.nodes,
          zoneCursors: this.state.zoneCursors,
          seq: this.state.seq,
        });
        this.clearActiveCanvas();
        ctx.addedItems = [];
        ctx.replaceScene = true;
        return;
      }
      case "close_branch": {
        const snapshot = this.branchStack.pop();
        if (!snapshot) {
          ctx.warnings.push("close_branch ignored: no active branch");
          return;
        }
        this.state.scene = snapshot.scene;
        this.state.nodes = snapshot.nodes;
        this.state.zoneCursors = snapshot.zoneCursors;
        this.state.seq = snapshot.seq;
        ctx.addedItems = [];
        ctx.replaceScene = true;
        ctx.restoredBranch = true;
        return;
      }
    }
  }
}
