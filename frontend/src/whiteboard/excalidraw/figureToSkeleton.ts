import type { FileId, FontFamilyValues } from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData, DataURL } from "@excalidraw/excalidraw/types";
import type { SceneFigure } from "../scene/types";
import type { SemanticElementSkeleton } from "../semanticElements";
import { DARK_MODE_LOGICAL_PALETTE } from "../themePalette";

export function figureToSkeleton(
  item: SceneFigure,
  filesById: Map<string, BinaryFileData>,
): SemanticElementSkeleton {
  if (item.image) {
    const fileData: BinaryFileData = {
      id: item.image.fileId as FileId,
      mimeType: item.image.mime as BinaryFileData["mimeType"],
      dataURL: item.image.dataUrl as DataURL,
      created: item.image.created,
    };
    filesById.set(fileData.id, fileData);

    return {
      type: "image",
      id: item.id,
      x: item.bbox.x,
      y: item.bbox.y,
      width: item.bbox.width,
      height: item.bbox.height,
      fileId: fileData.id,
      customData: {
        semanticId: item.id,
        label: item.label,
        kind: "figure",
        figureId: item.figureId,
        figureAssetUrl: item.image.assetUrl,
      },
    };
  }

  const noteStyle = DARK_MODE_LOGICAL_PALETTE.note;
  return {
    type: "rectangle",
    id: item.id,
    x: item.bbox.x,
    y: item.bbox.y,
    width: item.bbox.width,
    height: item.bbox.height,
    strokeColor: noteStyle.strokeColor,
    backgroundColor: noteStyle.backgroundColor,
    fillStyle: "solid",
    strokeWidth: noteStyle.strokeWidth,
    roughness: noteStyle.roughness,
    roundness: { type: 3 },
    label: {
      text: item.fallbackText ?? item.label,
      fontSize: noteStyle.fontSize,
      fontFamily: noteStyle.fontFamily as FontFamilyValues,
      textAlign: noteStyle.textAlign,
      strokeColor: noteStyle.textColor,
    },
    customData: {
      semanticId: item.id,
      label: item.label,
      kind: "figure",
      figureId: item.figureId,
    },
  };
}
