// Renderer-agnostic board seam (zero renderer library imports).

export interface BoardRenderPayload {
  readonly opaque: unknown; // B2 replaces internals with SceneGraphPayload
}

export interface RestoredBoard {
  elements: unknown[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

export interface StudentBoardElement {
  id: string;
  type: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ExportedBoardImage {
  pngBase64: string;
  width: number;
  height: number;
}

export interface BoardAdapter {
  render(payload: BoardRenderPayload, newIds: readonly string[]): void;
  serialize(opts?: { excludeDeleted?: boolean }): Record<string, unknown>;
  restore(raw: Record<string, unknown> | string | null): RestoredBoard | null;
  isEditingText(target: EventTarget | null): boolean;
  setDrawingMode(enabled: boolean): void;
  exportImage(opts?: { maxSidePx?: number }): Promise<ExportedBoardImage | null>;
  getStudentElements(): StudentBoardElement[];
  clearForQuiz(starterPayload?: BoardRenderPayload): void;
}
