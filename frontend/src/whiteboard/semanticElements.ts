import { convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/data/transform";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { SemanticCustomData } from "../types/dsl";

export type { SemanticCustomData };

export type SemanticElementSkeleton = ExcalidrawElementSkeleton & {
  id: string;
  customData: SemanticCustomData;
};

export type ConvertElementsFn = typeof convertToExcalidrawElements;

export function convertSemanticSkeletons(
  skeletons: SemanticElementSkeleton[],
  convertFn: ConvertElementsFn = convertToExcalidrawElements,
): ExcalidrawElement[] {
  if (skeletons.length === 0) {
    return [];
  }

  const converted = convertFn(skeletons as ExcalidrawElementSkeleton[], {
    regenerateIds: false,
  });

  const customDataById = new Map<string, SemanticCustomData>(
    skeletons.map((s) => [s.id, s.customData]),
  );

  // Guarantee semantic customData is attached to both containers and bound text elements.
  return converted.map((el) => {
    const direct = customDataById.get(el.id);
    const fromContainer =
      "containerId" in el && typeof el.containerId === "string"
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
}
