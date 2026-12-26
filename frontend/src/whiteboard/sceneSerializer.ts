import * as ExcalidrawLib from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

export const BOARD_SOURCE = "local-ai-tutor";

export interface ExcalidrawScenePayload {
  type: "excalidraw";
  version: number;
  source: string;
  elements: ExcalidrawElement[];
  appState: Record<string, unknown>;
  files: BinaryFiles;
}

export interface RestoredBoardScene {
  elements: ExcalidrawElement[];
  appState: Record<string, unknown>;
  files: BinaryFiles;
}

export interface SerializeBoardOptions {
  excludeDeleted?: boolean;
}

function cloneData<T>(value: T): T {
  return structuredClone(value);
}

function getOptionalExport<K extends keyof typeof ExcalidrawLib>(
  key: K,
): (typeof ExcalidrawLib)[K] | undefined {
  try {
    return ExcalidrawLib[key];
  } catch {
    return undefined;
  }
}

export function serializeBoardToExcalidraw(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState> | Record<string, unknown> = {},
  files: BinaryFiles = {},
  opts: SerializeBoardOptions = {},
): ExcalidrawScenePayload {
  const targetElements = opts.excludeDeleted
    ? elements.filter((el) => !el.isDeleted)
    : Array.from(elements);

  const serializeFn = getOptionalExport("serializeAsJSON");
  if (typeof serializeFn === "function") {
    const rawJson = serializeFn(
      targetElements,
      appState as Partial<AppState>,
      files,
      "local",
    );
    const parsed = JSON.parse(rawJson) as Partial<ExcalidrawScenePayload>;
    return {
      type: "excalidraw",
      version: typeof parsed.version === "number" ? parsed.version : 2,
      source: BOARD_SOURCE,
      elements: Array.isArray(parsed.elements) ? parsed.elements : cloneData(targetElements),
      appState:
        parsed.appState && typeof parsed.appState === "object"
          ? parsed.appState
          : cloneData(appState as Record<string, unknown>),
      files:
        parsed.files && typeof parsed.files === "object"
          ? (parsed.files as BinaryFiles)
          : cloneData(files),
    };
  }

  return {
    type: "excalidraw",
    version: 2,
    source: BOARD_SOURCE,
    elements: cloneData(targetElements),
    appState: cloneData(appState as Record<string, unknown>),
    files: cloneData(files),
  };
}

export function restoreBoardFromExcalidraw(raw: string | unknown): RestoredBoardScene {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("Invalid Excalidraw JSON payload");
    }
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid Excalidraw scene: expected a JSON object");
  }

  const record = parsed as Record<string, unknown>;
  if (record.type !== "excalidraw" || !Array.isArray(record.elements)) {
    throw new Error(
      "Invalid Excalidraw scene: expected type 'excalidraw' and an elements array",
    );
  }

  const rawElements = record.elements as ExcalidrawElement[];
  const rawAppState =
    record.appState && typeof record.appState === "object"
      ? (record.appState as Record<string, unknown>)
      : {};
  const rawFiles =
    record.files && typeof record.files === "object"
      ? (record.files as BinaryFiles)
      : {};

  const restoreFn = getOptionalExport("restore");
  if (typeof restoreFn === "function") {
    const restored = restoreFn(
      {
        elements: rawElements,
        appState: rawAppState as Partial<AppState>,
        files: rawFiles,
      },
      null,
      null,
    );

    const customDataById = new Map<string, Record<string, unknown>>();
    for (const el of rawElements) {
      if (el && typeof el.id === "string" && el.customData) {
        customDataById.set(el.id, cloneData(el.customData));
      }
    }

    const elements = restored.elements.map((el) => {
      const preserved = customDataById.get(el.id);
      if (!preserved) {
        return el;
      }
      return {
        ...el,
        customData: {
          ...(el.customData ?? {}),
          ...preserved,
        },
      } as ExcalidrawElement;
    });

    return {
      elements,
      appState: (restored.appState ?? rawAppState) as Record<string, unknown>,
      files:
        restored.files && Object.keys(restored.files).length > 0
          ? restored.files
          : cloneData(rawFiles),
    };
  }

  return {
    elements: cloneData(rawElements),
    appState: cloneData(rawAppState),
    files: cloneData(rawFiles),
  };
}
