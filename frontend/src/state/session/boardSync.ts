import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { EquationRenderMode } from "../../types/system";
import {
  scrollIfOutsideViewport,
  type WhiteboardLayoutEngine,
} from "../../whiteboard/layoutEngine";
import type { PointedElement } from "../../whiteboard/pointerTracker";
import {
  restoreBoardFromExcalidraw,
  serializeBoardToExcalidraw,
} from "../../whiteboard/sceneSerializer";
import type { StoreCtx } from "./runtime";
import type { TrackItems } from "./trackItems";

export type BoardSync = ReturnType<typeof createBoardSync>;

export function createBoardSync(
  ctx: Pick<StoreCtx, "set" | "rt" | "engine">,
  track: Pick<TrackItems, "pushTrackItem">,
) {
  const { set, rt, engine } = ctx;
  const { pushTrackItem } = track;

  const syncEngineToBoard = (
    filesToAdd: ReturnType<WhiteboardLayoutEngine["getFiles"]>[string][] = [],
    newElements: ReturnType<WhiteboardLayoutEngine["getElements"]> = [],
  ) => {
    if (!rt.boardApi) {
      return;
    }
    if (filesToAdd.length > 0 && typeof rt.boardApi.addFiles === "function") {
      rt.boardApi.addFiles(filesToAdd);
    }
    rt.boardApi.updateScene({ elements: engine.getElements() });
    if (
      newElements.length > 0 &&
      typeof rt.boardApi.getAppState === "function" &&
      typeof rt.boardApi.scrollToContent === "function"
    ) {
      scrollIfOutsideViewport(rt.boardApi, newElements);
    }
  };

  const serializeCurrentBoard = (): Record<string, unknown> => {
    const elements = rt.boardApi?.getSceneElements?.() ?? engine.getElements();
    const appState = rt.boardApi?.getAppState?.() ?? {};
    const files = rt.boardApi?.getFiles?.() ?? engine.getFiles();
    return serializeBoardToExcalidraw(elements, appState, files, {
      excludeDeleted: true,
    }) as unknown as Record<string, unknown>;
  };

  const restoreSavedBoard = (rawScene: Record<string, unknown> | null) => {
    if (!rawScene) {
      return;
    }
    const restored = restoreBoardFromExcalidraw(rawScene);
    engine.loadSnapshot({
      elements: restored.elements,
      files: restored.files,
    });
    syncEngineToBoard(Object.values(restored.files));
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
    syncEngineToBoard(res.filesToAdd, res.newElements);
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
    syncEngineToBoard(res.filesToAdd, res.newElements);
    syncBranchState();
    pushTrackItem({
      kind: "branch_close",
      text: `Returned from ${closingTitle}`,
      branchTitle: closingTitle,
      inBranch: false,
    });
    return true;
  };

  const attachBoardApi = (apiRef: ExcalidrawImperativeAPI | null) => {
    rt.boardApi = apiRef;
    if (rt.boardApi && engine.getElements().length > 0) {
      syncEngineToBoard(Object.values(engine.getFiles()));
    }
  };

  const setPointedElement = (el: PointedElement | null) =>
    set({ pointedElement: el });

  const setEquationMode = (mode: EquationRenderMode) => {
    engine.setEquationMode(mode);
    set({ equationMode: mode });
  };

  return {
    syncEngineToBoard,
    serializeCurrentBoard,
    restoreSavedBoard,
    syncBranchState,
    applyBranchOpenIdempotent,
    applyBranchCloseIdempotent,
    attachBoardApi,
    setPointedElement,
    setEquationMode,
  };
}
