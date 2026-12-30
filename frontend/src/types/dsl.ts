export type NodeKind = "box" | "ellipse" | "diamond" | "code" | "equation" | "note";
export type ZoneName = "header" | "left" | "center" | "right" | "bottom";
export type HighlightStyle = "focus" | "warn" | "success";

export interface AddNodeAction {
  type: "add_node";
  id: string;
  kind: NodeKind;
  label: string;
  content?: string | null;
  zone?: ZoneName | null;
}

export interface ConnectAction {
  type: "connect";
  from_id: string;
  to_id: string;
  label?: string | null;
}

export interface AddTableAction {
  type: "add_table";
  id: string;
  headers: string[];
  rows: string[][];
  highlight_cells?: [number, number][] | number[][] | null;
}

export interface HighlightAction {
  type: "highlight";
  ids: string[];
  style: HighlightStyle;
}

export interface AnnotateAction {
  type: "annotate";
  target_id: string;
  text: string;
}

export interface RenderMermaidAction {
  type: "render_mermaid";
  id: string;
  code: string;
  label?: string | null;
  zone?: ZoneName | null;
}

export interface ShowFigureAction {
  type: "show_figure";
  id: string;
  figure_id: string;
  label?: string | null;
  zone?: ZoneName | null;
}

export type LeafAction =
  | AddNodeAction
  | ConnectAction
  | AddTableAction
  | HighlightAction
  | AnnotateAction
  | RenderMermaidAction
  | ShowFigureAction;

export interface ReplaceSimplifiedAction {
  type: "replace_simplified";
  actions: LeafAction[];
}

export interface OpenBranchAction {
  type: "open_branch";
  title: string;
}

export interface CloseBranchAction {
  type: "close_branch";
}

export type WhiteboardAction =
  | LeafAction
  | ReplaceSimplifiedAction
  | OpenBranchAction
  | CloseBranchAction;

export interface Beat {
  beat_id: string;
  speech_text: string;
  pause_ms?: number;
  actions: WhiteboardAction[];
}

export interface TutorTurn {
  topic: string;
  beats: Beat[];
}

export interface SemanticCustomData {
  semanticId: string;
  label: string;
  kind: string;
  tableId?: string;
  rowIndex?: number;
  colIndex?: number;
  diagramId?: string;
  figureId?: string;
  figureAssetUrl?: string;
}
