import type { FigureRef } from "../../types/session";
import type { EquationRenderMode } from "../../types/system";
import type { BoardAdapter } from "../../whiteboard/boardAdapter";
import type { LoadFigureImageFn } from "../../whiteboard/layout/engine";
import type { WhiteboardLayoutEngine } from "../../whiteboard/layoutEngine";
import type { PointedElement } from "../../whiteboard/pointerTracker";
import type { LoadedFigurePayload } from "../../whiteboard/scene/types";
import { rehydrateFigureFiles } from "../../whiteboard/sceneSerializer";
import type { StoreCtx } from "./runtime";
import type { TrackItems } from "./trackItems";

export type BoardSync = ReturnType<typeof createBoardSync>;

const DEFAULT_FIGURE_WIDTH = 640;
const DEFAULT_FIGURE_HEIGHT = 420;

async function blobToDataUrl(blob: Blob, mime: string): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

async function measureBlobDimensions(
  blob: Blob,
): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(blob);
      const dims = { width: bmp.width, height: bmp.height };
      bmp.close?.();
      if (dims.width > 0 && dims.height > 0) {
        return dims;
      }
    } catch {
      // Fall through to default dimensions in headless/jsdom environments.
    }
  }
  return { width: DEFAULT_FIGURE_WIDTH, height: DEFAULT_FIGURE_HEIGHT };
}

export function createLectureFigureLoader(
  getFigures: () => readonly FigureRef[],
): LoadFigureImageFn {
  return async (figureId: string): Promise<LoadedFigurePayload | null> => {
    const figures = getFigures() ?? [];
    const match = figures.find(
      (ref) => ref.diagram_id === figureId || ref.filename === figureId,
    );
    if (!match) {
      return null;
    }
    const resp = await fetch(match.asset_url);
    if (!resp.ok) {
      return null;
    }
    const blob = await resp.blob();
    const mime = blob.type || "image/png";
    const dataUrl = await blobToDataUrl(blob, mime);
    const { width, height } = await measureBlobDimensions(blob);
    return {
      fileId: `fig_file_${match.diagram_id}`,
      mime,
      dataUrl,
      assetUrl: match.asset_url,
      naturalWidth: width,
      naturalHeight: height,
      created: Date.now(),
    };
  };
}

function hasMissingFigureFiles(
  elements: readonly unknown[],
  files: Record<string, unknown>,
): boolean {
  for (const raw of elements) {
    if (!raw || typeof raw !== "object") continue;
    const el = raw as Record<string, unknown>;
    if (el.isDeleted || el.type !== "image" || typeof el.fileId !== "string") {
      continue;
    }
    if (files[el.fileId]) continue;
    const cd = el.customData as Record<string, unknown> | undefined;
    if (typeof cd?.figureAssetUrl === "string" && cd.figureAssetUrl.length > 0) {
      return true;
    }
  }
  return false;
}

export function createBoardSync(
  ctx: Pick<StoreCtx, "set" | "rt" | "engine"> & Partial<Pick<StoreCtx, "get">>,
  track: Pick<TrackItems, "pushTrackItem">,
) {
  const { set, get, rt, engine } = ctx;
  const { pushTrackItem } = track;
  let restoreGen = 0;

  const clearPendingRestore = () => {
    restoreGen += 1;
    rt.pendingRestoreScene = null;
  };

  const syncEngineToBoard = (newIds: readonly string[] = []) => {
    if (!rt.board) {
      return;
    }
    rt.board.render(engine.getRenderPayload(), newIds);
  };

  const serializeCurrentBoard = (): Record<string, unknown> => {
    if (rt.board) {
      return rt.board.serialize({ excludeDeleted: true });
    }
    if (rt.pendingRestoreScene) {
      return structuredClone(rt.pendingRestoreScene);
    }
    return {
      type: "excalidraw",
      version: 2,
      source: "local-ai-tutor",
      elements: engine.getElements().filter((el) => !el.isDeleted),
      appState: {},
      files: engine.getFiles(),
    };
  };

  const applyRestoredScene = (
    rawScene: Record<string, unknown>,
    preserveCurrentEngine: boolean,
  ) => {
    if (!rt.board) {
      rt.pendingRestoreScene = rawScene;
      return;
    }
    let restored: ReturnType<BoardAdapter["restore"]>;
    try {
      restored = rt.board.restore(rawScene);
    } catch (err) {
      if (!preserveCurrentEngine) {
        throw err;
      }
      set({ lastError: err instanceof Error ? err.message : String(err) });
      restored = null;
    }
    const currentElements = preserveCurrentEngine ? engine.getElements() : [];
    const currentFiles = preserveCurrentEngine ? engine.getFiles() : {};
    if (!restored) {
      if (currentElements.length > 0) {
        syncEngineToBoard();
      }
      return;
    }
    const restoredElements = restored.elements as Parameters<
      WhiteboardLayoutEngine["loadSnapshot"]
    >[0]["elements"];
    const restoredFiles = restored.files as Parameters<
      WhiteboardLayoutEngine["loadSnapshot"]
    >[0]["files"];

    const gen = ++restoreGen;

    const scheduleFigureRehydration = (
      elements: typeof restoredElements,
      files: typeof restoredFiles,
    ) => {
      const filesMap = (files ?? {}) as Record<string, unknown>;
      if (!hasMissingFigureFiles(elements, filesMap)) {
        return;
      }
      const existingKeys = new Set(Object.keys(filesMap));
      void rehydrateFigureFiles(elements, files ?? {}).then((hydrated) => {
        if (gen !== restoreGen || !rt.board) return;
        const st = get?.();
        if (rt.startingQuiz || st?.snapshot?.mode === "quiz" || st?.quiz != null) {
          return;
        }
        const addedEntries = Object.entries(hydrated).filter(
          ([id]) => !existingKeys.has(id),
        );
        if (addedEntries.length === 0) return;
        const newFiles = Object.fromEntries(addedEntries) as Parameters<
          WhiteboardLayoutEngine["mergeBaseSnapshotFiles"]
        >[0];
        if (engine.mergeBaseSnapshotFiles(newFiles)) {
          syncEngineToBoard();
        }
      });
    };

    if (currentElements.length === 0) {
      engine.loadSnapshot({
        elements: restoredElements,
        files: restoredFiles,
      });
      syncEngineToBoard();
      scheduleFigureRehydration(restoredElements, restoredFiles);
      return;
    }

    const currentIds = new Set(currentElements.map((el) => el.id));
    const mergedElements = [
      ...restoredElements.filter((el) => !currentIds.has(el.id)),
      ...currentElements,
    ];
    const mergedFiles = { ...restoredFiles, ...currentFiles };
    engine.loadSnapshot({
      elements: mergedElements,
      files: mergedFiles,
    });
    syncEngineToBoard(currentElements.map((el) => el.id));
    scheduleFigureRehydration(mergedElements, mergedFiles);
  };

  const restoreSavedBoard = (rawScene: Record<string, unknown> | null) => {
    restoreGen += 1;
    if (!rawScene) {
      rt.pendingRestoreScene = null;
      return;
    }
    if (!rt.board) {
      rt.pendingRestoreScene = rawScene;
      return;
    }
    rt.pendingRestoreScene = null;
    applyRestoredScene(rawScene, false);
  };

  const syncBranchState = () => {
    const titles = engine.getBranchTitles();
    set({
      branchStack: titles,
      activeBranchTitle: titles.length > 0 ? titles[titles.length - 1]! : null,
    });
  };

  const applyBranchOpenIdempotent = async (title: string) => {
    const titles = engine.getBranchTitles();
    if (titles.length > 0 && titles[titles.length - 1] === title) {
      return;
    }
    const res = await engine.applyActions([{ type: "open_branch", title }]);
    syncEngineToBoard(res.newElements.map((el) => el.id));
    syncBranchState();
    pushTrackItem({
      kind: "branch_open",
      text: `Branch: ${title}`,
      branchTitle: title,
      inBranch: true,
    });
  };

  const applyBranchCloseIdempotent = async (title?: string): Promise<boolean> => {
    const titles = engine.getBranchTitles();
    if (titles.length === 0) {
      return false;
    }
    if (title && titles[titles.length - 1] !== title) {
      return false;
    }
    const closingTitle = title ?? titles[titles.length - 1]!;
    const res = await engine.applyActions([{ type: "close_branch" }]);
    syncEngineToBoard(res.newElements.map((el) => el.id));
    syncBranchState();
    pushTrackItem({
      kind: "branch_close",
      text: `Returned from ${closingTitle}`,
      branchTitle: closingTitle,
      inBranch: false,
    });
    return true;
  };

  const attachBoard = (board: BoardAdapter | null) => {
    rt.board = board;
    set({ board });
    if (!rt.board) {
      restoreGen += 1;
      return;
    }
    if (rt.pendingRestoreScene) {
      const pending = rt.pendingRestoreScene;
      rt.pendingRestoreScene = null;
      applyRestoredScene(pending, true);
    } else if (engine.getElements().length > 0) {
      syncEngineToBoard();
    }
  };

  const setPointedElement = (el: PointedElement | null) =>
    set({ pointedElement: el });

  const setEquationMode = (mode: EquationRenderMode) => {
    engine.setEquationMode(mode);
    set({ equationMode: mode });
  };

  return {
    clearPendingRestore,
    syncEngineToBoard,
    serializeCurrentBoard,
    restoreSavedBoard,
    syncBranchState,
    applyBranchOpenIdempotent,
    applyBranchCloseIdempotent,
    attachBoard,
    setPointedElement,
    setEquationMode,
  };
}
