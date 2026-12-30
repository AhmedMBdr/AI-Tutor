import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";
import type { Beat, WhiteboardAction } from "../types/dsl";
import type { EquationRenderMode } from "../types/system";
import type { BoardRenderPayload } from "./boardAdapter";
import { compileMermaid } from "./excalidraw/mermaidCompiler";
import { sceneToElements } from "./excalidraw/sceneToElements";
import {
  scrollIfOutsideViewport,
  shouldScrollToElements,
} from "./excalidraw/viewport";
import {
  SceneLayoutEngine,
  type CompileMermaidFn,
  type LoadFigureImageFn,
  type PlacedNode,
} from "./layout/engine";
import {
  boxesOverlap,
  MIN_ELEMENT_GAP,
  type BoundingBox,
} from "./layout/zoneGrid";
import type { SceneGraph, SceneItem } from "./scene/types";
import type { ConvertElementsFn } from "./semanticElements";

export {
  MIN_ELEMENT_GAP,
  boxesOverlap,
  scrollIfOutsideViewport,
  shouldScrollToElements,
  type BoundingBox,
  type PlacedNode,
  type SceneGraph,
};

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
  compileMermaid?: CompileMermaidFn;
  loadFigureImage?: LoadFigureImageFn;
}

function selectElementsForItems(
  elements: readonly ExcalidrawElement[],
  items: readonly SceneItem[],
): ExcalidrawElement[] {
  if (items.length === 0) {
    return [];
  }
  const itemIds = new Set(items.map((item) => item.id));
  return elements.filter((el) => {
    if (itemIds.has(el.id)) {
      return true;
    }
    const cd = el.customData as Record<string, unknown> | undefined;
    if (!cd) {
      return false;
    }
    return (
      (typeof cd.semanticId === "string" && itemIds.has(cd.semanticId)) ||
      (typeof cd.tableId === "string" && itemIds.has(cd.tableId)) ||
      (typeof cd.diagramId === "string" && itemIds.has(cd.diagramId))
    );
  });
}

function selectFilesForItems(
  files: readonly BinaryFileData[],
  items: readonly SceneItem[],
  includeAll: boolean,
): BinaryFileData[] {
  if (includeAll) {
    return Array.from(files);
  }
  const addedFileIds = new Set<string>();
  const mermaidPrefixes: string[] = [];
  for (const item of items) {
    if (item.type === "node" && item.equationSvg) {
      addedFileIds.add(item.equationSvg.fileId);
    } else if (item.type === "figure" && item.image) {
      addedFileIds.add(item.image.fileId);
    } else if (item.type === "mermaid") {
      mermaidPrefixes.push(`${item.id}__`);
    }
  }
  if (addedFileIds.size === 0 && mermaidPrefixes.length === 0) {
    return [];
  }
  return files.filter(
    (file) =>
      addedFileIds.has(file.id) ||
      mermaidPrefixes.some((prefix) => file.id.startsWith(prefix)),
  );
}

export class WhiteboardLayoutEngine {
  private readonly core: SceneLayoutEngine;
  private readonly convertFn?: ConvertElementsFn;

  constructor(options: WhiteboardLayoutEngineOptions = {}) {
    this.convertFn = options.convertElements;
    this.core = new SceneLayoutEngine({
      equationMode: options.equationMode,
      svgLoader: options.svgLoader,
      compileMermaid: options.compileMermaid ?? compileMermaid,
      loadFigureImage: options.loadFigureImage,
    });
  }

  setLoadFigureImage(loader?: LoadFigureImageFn): void {
    this.core.setLoadFigureImage(loader);
  }

  setEquationMode(mode: EquationRenderMode): void {
    this.core.setEquationMode(mode);
  }

  getEquationMode(): EquationRenderMode {
    return this.core.getEquationMode();
  }

  getNodes(): PlacedNode[] {
    return this.core.getNodes();
  }

  getSceneGraph(): SceneGraph {
    return this.core.getSceneGraph();
  }

  getElements(): ExcalidrawElement[] {
    return sceneToElements(this.core.getSceneGraph(), this.convertFn).elements;
  }

  getFiles(): Record<string, BinaryFileData> {
    const { files } = sceneToElements(this.core.getSceneGraph(), this.convertFn);
    return Object.fromEntries(files.map((f) => [f.id, f]));
  }

  getRenderPayload(): BoardRenderPayload {
    return {
      opaque: this.core.getSceneGraph(),
    };
  }

  getArchivedScenes(): ExcalidrawElement[][] {
    return this.core
      .getArchivedScenes()
      .map((scene) => sceneToElements(scene, this.convertFn).elements);
  }

  getBranchTitles(): string[] {
    return this.core.getBranchTitles();
  }

  reset(): void {
    this.core.reset();
  }

  loadSnapshot(snapshot: {
    elements: readonly ExcalidrawElement[];
    files?: Record<string, BinaryFileData> | null;
  }): void {
    this.core.loadSnapshot({
      elements: snapshot.elements,
      files: snapshot.files as Record<string, unknown> | null | undefined,
    });
  }

  mergeBaseSnapshotFiles(files: Record<string, BinaryFileData>): boolean {
    return this.core.mergeBaseSnapshotFiles(files as Record<string, unknown>);
  }

  async applyBeat(beat: Beat): Promise<LayoutApplyResult> {
    return this.applyActions(beat.actions);
  }

  async applyActions(actions: readonly WhiteboardAction[]): Promise<LayoutApplyResult> {
    const res = await this.core.applyActions(actions);
    const rendered = sceneToElements(res.scene, this.convertFn);
    return {
      elements: rendered.elements,
      newElements: selectElementsForItems(rendered.elements, res.addedItems),
      filesToAdd: selectFilesForItems(
        rendered.files,
        res.addedItems,
        res.restoredBranch,
      ),
      replaceScene: res.replaceScene,
      branchStack: res.branchStack,
      activeBranchTitle: res.activeBranchTitle,
      warnings: res.warnings,
    };
  }
}
