import type { EquationRenderMode } from "../../types/system";
import type { BoardAdapter } from "../../whiteboard/boardAdapter";
import type { WhiteboardLayoutEngine } from "../../whiteboard/layoutEngine";
import type { PointedElement } from "../../whiteboard/pointerTracker";
import type { StoreCtx } from "./runtime";
import type { TrackItems } from "./trackItems";

export type BoardSync = ReturnType<typeof createBoardSync>;

export function createBoardSync(
  ctx: Pick<StoreCtx, "set" | "rt" | "engine">,
  track: Pick<TrackItems, "pushTrackItem">,
) {
  const { set, rt, engine } = ctx;
  const { pushTrackItem } = track;

  const clearPendingRestore = () => {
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

    if (currentElements.length === 0) {
      engine.loadSnapshot({
        elements: restoredElements,
        files: restoredFiles,
      });
      syncEngineToBoard();
      return;
    }

    const currentIds = new Set(currentElements.map((el) => el.id));
    const mergedElements = [
      ...restoredElements.filter((el) => !currentIds.has(el.id)),
      ...currentElements,
    ];
    engine.loadSnapshot({
      elements: mergedElements,
      files: { ...restoredFiles, ...currentFiles },
    });
    syncEngineToBoard(currentElements.map((el) => el.id));
  };

  const restoreSavedBoard = (rawScene: Record<string, unknown> | null) => {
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
