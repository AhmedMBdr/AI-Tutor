import type { HighlightStyle, NodeKind, ZoneName } from "../../types/dsl";
import type { BoundingBox } from "../layout/zoneGrid";

export type { BoundingBox };

export interface SceneEquationSvg {
  fileId: string;
  mime: "image/svg+xml";
  dataUrl: string;
  created: number;
}

export interface SceneNode {
  type: "node";
  id: string;
  kind: NodeKind;
  label: string;
  displayText: string; // pre-wrapped by layout/nodeSizing.ts
  content?: string;
  zone: ZoneName;
  bbox: BoundingBox;
  equationSvg?: SceneEquationSvg;
}

export interface SceneEdge {
  type: "edge";
  id: string;
  fromId: string;
  toId: string;
  semanticLabel: string; // always populated for customData.label (e.g. "A -> B" fallback)
  label?: string; // rendered visibly on arrow ONLY when truthy
  variant: "connector" | "annotation"; // "annotation" renders dashed strokeWidth=1.5
  points: ReadonlyArray<readonly [number, number]>; // relative to origin
  origin: readonly [number, number];
}

export interface SceneTable {
  type: "table";
  id: string;
  headers: string[];
  rows: string[][];
  colWidths: number[]; // computed ONLY in layout/actions/addTable.ts
  headerHeight: number;
  rowHeight: number;
  bbox: BoundingBox;
  highlightCells: Array<[number, number]>;
}

export interface SceneAnnotation {
  type: "annotation";
  id: string;
  targetId: string;
  text: string;
  displayText: string; // pre-wrapped by layout/nodeSizing.ts
  bbox: BoundingBox;
}

export interface CompiledMermaidPayload {
  readonly width: number;
  readonly height: number;
  readonly opaque: unknown; // Excalidraw skeletons + files, never inspected by layout/
  readonly fallbackText?: string;
}

export interface LoadedFigurePayload {
  readonly fileId: string;
  readonly mime: string;
  readonly dataUrl: string;
  readonly assetUrl: string;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly created: number;
}

export interface SceneMermaid {
  type: "mermaid";
  id: string;
  code: string;
  label: string;
  zone: ZoneName;
  bbox: BoundingBox;
  compiled: CompiledMermaidPayload;
}

export interface SceneFigure {
  type: "figure";
  id: string;
  figureId: string;
  label: string;
  zone: ZoneName;
  bbox: BoundingBox;
  image?: LoadedFigurePayload;
  fallbackText?: string;
}

export type SceneItem =
  | SceneNode
  | SceneEdge
  | SceneTable
  | SceneAnnotation
  | SceneMermaid
  | SceneFigure;

export interface OpaqueBaseSnapshot {
  elements: readonly unknown[]; // preserves restored .excalidraw / student freehand elements
  files: Record<string, unknown>;
}

export interface SceneGraph {
  items: SceneItem[];
  highlights: Record<string, HighlightStyle>;
  baseSnapshot?: OpaqueBaseSnapshot;
}

export function createEmptySceneGraph(): SceneGraph {
  return {
    items: [],
    highlights: {},
  };
}
