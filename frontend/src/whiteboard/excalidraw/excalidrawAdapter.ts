import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type {
  BoardAdapter,
  BoardRenderPayload,
  ExportedBoardImage,
  RestoredBoard,
  StudentBoardElement,
} from "../boardAdapter";
import type { SceneGraph } from "../scene/types";
import {
  restoreBoardFromExcalidraw,
  serializeBoardToExcalidraw,
} from "../sceneSerializer";
import { exportBoardImage, type ImageExportDeps } from "./imageExport";
import { sceneToElements } from "./sceneToElements";
import { scrollIfOutsideViewport } from "./viewport";

export interface ExcalidrawAdapterOptions {
  imageExport?: ImageExportDeps;
}

interface ExcalidrawOpaquePayload {
  elements?: readonly ExcalidrawElement[];
  files?: BinaryFiles | readonly BinaryFileData[];
}

function isSceneGraph(value: unknown): value is SceneGraph {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    Array.isArray(candidate.items) &&
    typeof candidate.highlights === "object" &&
    candidate.highlights !== null
  );
}

function extractOpaquePayload(payload: BoardRenderPayload): {
  elements: ExcalidrawElement[];
  files: BinaryFileData[];
} {
  if (isSceneGraph(payload.opaque)) {
    return sceneToElements(payload.opaque);
  }
  const opaque = (payload.opaque ?? {}) as ExcalidrawOpaquePayload;
  const elements = Array.isArray(opaque.elements)
    ? Array.from(opaque.elements)
    : [];
  const files = Array.isArray(opaque.files)
    ? Array.from(opaque.files)
    : opaque.files && typeof opaque.files === "object"
      ? Object.values(opaque.files)
      : [];
  return { elements, files };
}

function resolveTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") {
    return null;
  }
  if (target instanceof Element) {
    return target;
  }
  if (
    "nodeType" in target &&
    (target as Node).nodeType === 3 &&
    (target as Node).parentElement
  ) {
    return (target as Node).parentElement;
  }
  return null;
}

function hasSemanticId(el: ExcalidrawElement): boolean {
  const cd = el.customData as { semanticId?: unknown } | undefined;
  return typeof cd?.semanticId === "string" && cd.semanticId.length > 0;
}

export function extractStudentElements(
  elements: readonly ExcalidrawElement[],
): StudentBoardElement[] {
  const studentRaw = elements.filter((el) => !el.isDeleted && !hasSemanticId(el));
  const studentIds = new Set(studentRaw.map((el) => el.id));
  const boundTextByContainer = new Map<string, string[]>();

  for (const el of studentRaw) {
    if (el.type !== "text") {
      continue;
    }
    const containerId = (el as { containerId?: string | null }).containerId;
    if (typeof containerId === "string" && studentIds.has(containerId)) {
      const text = (el as { text?: string }).text ?? "";
      const existing = boundTextByContainer.get(containerId);
      if (existing) {
        existing.push(text);
      } else {
        boundTextByContainer.set(containerId, [text]);
      }
    }
  }

  const result: StudentBoardElement[] = [];
  for (const el of studentRaw) {
    if (el.type === "text") {
      const containerId = (el as { containerId?: string | null }).containerId;
      if (typeof containerId === "string" && containerId.length > 0) {
        continue;
      }
    }
    const text =
      el.type === "text"
        ? ((el as { text?: string }).text ?? "")
        : (boundTextByContainer.get(el.id)?.join("\n") ?? "");
    result.push({
      id: el.id,
      type: el.type,
      text,
      x: el.x,
      y: el.y,
      width: el.width,
      height: el.height,
    });
  }
  return result;
}

export function createExcalidrawAdapter(
  api: ExcalidrawImperativeAPI,
  options?: ExcalidrawAdapterOptions,
): BoardAdapter {
  const adapter: BoardAdapter = {
    render(payload: BoardRenderPayload, newIds: readonly string[]): void {
      const { elements, files } = extractOpaquePayload(payload);
      if (files.length > 0 && typeof api.addFiles === "function") {
        api.addFiles(files);
      }
      api.updateScene({ elements });

      if (
        newIds.length > 0 &&
        typeof api.getAppState === "function" &&
        typeof api.scrollToContent === "function"
      ) {
        const idSet = new Set(newIds);
        const matching = elements.filter((el) => {
          if (idSet.has(el.id)) {
            return true;
          }
          const cd = el.customData as Record<string, unknown> | undefined;
          if (!cd) {
            return false;
          }
          return (
            (typeof cd.semanticId === "string" && idSet.has(cd.semanticId)) ||
            (typeof cd.tableId === "string" && idSet.has(cd.tableId)) ||
            (typeof cd.diagramId === "string" && idSet.has(cd.diagramId))
          );
        });
        if (matching.length > 0) {
          scrollIfOutsideViewport(api, matching);
        }
      }
    },

    serialize(opts?: { excludeDeleted?: boolean }): Record<string, unknown> {
      const elements = api.getSceneElements?.() ?? [];
      const appState = api.getAppState?.() ?? {};
      const files = api.getFiles?.() ?? {};
      return serializeBoardToExcalidraw(
        elements,
        appState,
        files,
        opts,
      ) as unknown as Record<string, unknown>;
    },

    restore(raw: Record<string, unknown> | string | null): RestoredBoard | null {
      if (raw === null || raw === "") {
        return null;
      }
      const restored = restoreBoardFromExcalidraw(raw);
      return {
        elements: restored.elements,
        appState: restored.appState,
        files: restored.files as unknown as Record<string, unknown>,
      };
    },

    isEditingText(target: EventTarget | null): boolean {
      const el = resolveTargetElement(target);
      if (!el || typeof el.closest !== "function") {
        return false;
      }
      return Boolean(el.closest(".excalidraw-textEditorContainer"));
    },

    setDrawingMode(enabled: boolean): void {
      if (enabled) {
        api.updateScene({ appState: { viewModeEnabled: false } });
      }
      api.setActiveTool?.({ type: enabled ? "freedraw" : "selection" });
    },

    exportImage(opts?: { maxSidePx?: number }): Promise<ExportedBoardImage | null> {
      return exportBoardImage(api, opts, options?.imageExport);
    },

    getStudentElements(): StudentBoardElement[] {
      return extractStudentElements(api.getSceneElements?.() ?? []);
    },

    clearForQuiz(starterPayload?: BoardRenderPayload): void {
      const existingFiles = api.getFiles?.();
      if (existingFiles && typeof existingFiles === "object") {
        for (const fileKey of Object.keys(existingFiles)) {
          delete existingFiles[fileKey];
        }
      }
      if (starterPayload) {
        adapter.render(starterPayload, []);
        return;
      }
      api.updateScene({ elements: [] });
    },
  };
  return adapter;
}
