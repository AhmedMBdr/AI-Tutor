import type { ShowFigureAction, ZoneName } from "../../../types/dsl";
import type { LoadedFigurePayload, SceneFigure } from "../../scene/types";
import type { LayoutState } from "../engine";
import { computeNodeDimensions } from "../nodeSizing";
import {
  advanceZoneCursor,
  getPreferredOrigin,
  pickAutoZone,
  placeNonOverlapping,
} from "../zoneGrid";

const MAX_FIGURE_WIDTH = 520;
const MAX_FIGURE_HEIGHT = 380;

function fitFigureDimensions(
  naturalWidth: number,
  naturalHeight: number,
): { width: number; height: number } {
  const natW = Math.max(1, naturalWidth);
  const natH = Math.max(1, naturalHeight);
  const scale = Math.min(1, MAX_FIGURE_WIDTH / natW, MAX_FIGURE_HEIGHT / natH);
  return {
    width: Math.max(1, Math.round(natW * scale)),
    height: Math.max(1, Math.round(natH * scale)),
  };
}

export async function applyShowFigure(
  state: LayoutState,
  action: ShowFigureAction,
  warnings: string[],
): Promise<SceneFigure | null> {
  if (state.nodes.has(action.id)) {
    warnings.push(`Duplicate figure id "${action.id}" skipped`);
    return null;
  }

  const label = action.label?.trim() || action.figure_id;
  const zone: ZoneName = action.zone ?? pickAutoZone(state.zoneCursors);
  const origin = getPreferredOrigin(zone, state.zoneCursors, state.nodes.values());

  let loaded: LoadedFigurePayload | null = null;
  if (state.loadFigureImage) {
    try {
      loaded = await state.loadFigureImage(action.figure_id);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "figure load failed";
      warnings.push(`show_figure "${action.id}" failed: ${reason}`);
    }
  }

  let item: SceneFigure;
  if (loaded) {
    const dims = fitFigureDimensions(loaded.naturalWidth, loaded.naturalHeight);
    const bbox = placeNonOverlapping(
      origin.x,
      origin.y,
      dims.width,
      dims.height,
      origin.flow,
      state.nodes.values(),
    );
    item = {
      type: "figure",
      id: action.id,
      figureId: action.figure_id,
      label,
      zone,
      bbox,
      image: loaded,
    };
  } else {
    warnings.push(
      `show_figure "${action.id}" (${action.figure_id}) unavailable; rendered fallback note`,
    );
    const fallbackRaw = `${label}\n[Figure unavailable: ${action.figure_id}]`;
    const dims = computeNodeDimensions("note", fallbackRaw, zone);
    const bbox = placeNonOverlapping(
      origin.x,
      origin.y,
      dims.width,
      dims.height,
      origin.flow,
      state.nodes.values(),
    );
    item = {
      type: "figure",
      id: action.id,
      figureId: action.figure_id,
      label,
      zone,
      bbox,
      fallbackText: dims.displayText,
    };
  }

  state.scene.items.push(item);
  state.nodes.set(action.id, {
    semanticId: action.id,
    label,
    kind: "figure",
    zone,
    bbox: item.bbox,
    primaryElementId: action.id,
    elementIds: [action.id],
  });
  advanceZoneCursor(state.zoneCursors, zone, item.bbox);
  return item;
}
