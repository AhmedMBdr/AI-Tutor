import { useCallback, useRef } from "react";
import { Excalidraw, convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/data/transform";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";

export interface SemanticCustomData {
  semanticId: string;
  label: string;
  kind: string;
}

export type SemanticElementSkeleton = ExcalidrawElementSkeleton & {
  id: string;
  customData: SemanticCustomData;
};

type BoardApi = Pick<ExcalidrawImperativeAPI, "getSceneElements" | "updateScene">;

export function applySemanticElements(
  api: BoardApi,
  skeletons: SemanticElementSkeleton[],
  opts: { replace?: boolean } = {},
): readonly ExcalidrawElement[] {
  const converted = convertToExcalidrawElements(
    skeletons as ExcalidrawElementSkeleton[],
    { regenerateIds: false },
  );

  const customDataById = new Map<string, SemanticCustomData>(
    skeletons.map((s) => [s.id, s.customData]),
  );

  // Guarantee semantic customData is present on both containers and bound text elements.
  const enriched = converted.map((el) => {
    const direct = customDataById.get(el.id);
    const fromContainer =
      "containerId" in el && el.containerId
        ? customDataById.get(el.containerId)
        : undefined;
    const semantic = direct ?? fromContainer;
    if (!semantic) {
      return el;
    }
    return {
      ...el,
      customData: {
        ...(el.customData ?? {}),
        ...semantic,
      },
    } as ExcalidrawElement;
  });

  const nextElements = opts.replace
    ? enriched
    : [...api.getSceneElements(), ...enriched];

  api.updateScene({ elements: nextElements });
  return enriched;
}

interface ExcalidrawBoardProps {
  onApiReady?: (api: ExcalidrawImperativeAPI) => void;
}

export function ExcalidrawBoard({ onApiReady }: ExcalidrawBoardProps) {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);

  const handleApi = useCallback(
    (api: ExcalidrawImperativeAPI) => {
      apiRef.current = api;
      onApiReady?.(api);
    },
    [onApiReady],
  );

  return (
    <div style={{ width: "100%", height: "100%" }}>
      <Excalidraw
        theme="dark"
        excalidrawAPI={handleApi}
        initialData={{
          appState: {
            // Excalidraw's dark theme applies invert(93%) hue-rotate(180deg) to logical light colors.
            viewBackgroundColor: "#F8FCFF",
          },
        }}
      />
    </div>
  );
}
