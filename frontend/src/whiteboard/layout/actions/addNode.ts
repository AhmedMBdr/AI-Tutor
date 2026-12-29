import type { AddNodeAction, ZoneName } from "../../../types/dsl";
import { renderEquation } from "../../equationRenderer";
import type { SceneNode } from "../../scene/types";
import type { LayoutState } from "../engine";
import { computeNodeDimensions } from "../nodeSizing";
import {
  advanceZoneCursor,
  getPreferredOrigin,
  pickAutoZone,
  placeNonOverlapping,
} from "../zoneGrid";

export async function applyAddNode(
  state: LayoutState,
  action: AddNodeAction,
  warnings: string[],
): Promise<SceneNode | null> {
  if (state.nodes.has(action.id)) {
    warnings.push(`Duplicate node id "${action.id}" skipped`);
    return null;
  }

  const zone: ZoneName = action.zone ?? pickAutoZone(state.zoneCursors);
  const origin = getPreferredOrigin(zone, state.zoneCursors, state.nodes.values());

  if (action.kind === "equation") {
    const rendered = await renderEquation(
      action.label,
      action.content,
      state.equationMode,
      state.svgLoader ? { svgLoader: state.svgLoader } : undefined,
    );

    if (rendered.mode === "svg") {
      const bbox = placeNonOverlapping(
        origin.x,
        origin.y,
        rendered.width,
        rendered.height,
        origin.flow,
        state.nodes.values(),
      );
      const item: SceneNode = {
        type: "node",
        id: action.id,
        kind: "equation",
        label: action.label,
        displayText: rendered.fallbackText,
        ...(action.content != null ? { content: action.content } : {}),
        zone,
        bbox,
        equationSvg: {
          fileId: rendered.fileId,
          mime: rendered.mimeType,
          dataUrl: rendered.dataURL,
          created: Date.now(),
        },
      };
      state.scene.items.push(item);
      state.nodes.set(action.id, {
        semanticId: action.id,
        label: action.label,
        kind: "equation",
        zone,
        bbox,
        primaryElementId: action.id,
        elementIds: [action.id],
      });
      advanceZoneCursor(state.zoneCursors, zone, bbox);
      return item;
    }

    const dims = computeNodeDimensions("equation", rendered.text, zone);
    const bbox = placeNonOverlapping(
      origin.x,
      origin.y,
      dims.width,
      dims.height,
      origin.flow,
      state.nodes.values(),
    );
    const item: SceneNode = {
      type: "node",
      id: action.id,
      kind: "equation",
      label: action.label,
      displayText: dims.displayText,
      ...(action.content != null ? { content: action.content } : {}),
      zone,
      bbox,
    };
    state.scene.items.push(item);
    state.nodes.set(action.id, {
      semanticId: action.id,
      label: action.label,
      kind: "equation",
      zone,
      bbox,
      primaryElementId: action.id,
      elementIds: [action.id],
    });
    advanceZoneCursor(state.zoneCursors, zone, bbox);
    return item;
  }

  const trimmedContent = action.content?.trim() ?? "";
  const combinedText =
    trimmedContent && trimmedContent !== action.label.trim()
      ? `${action.label}\n${trimmedContent}`
      : action.label;
  const dims = computeNodeDimensions(action.kind, combinedText, zone);
  const bbox = placeNonOverlapping(
    origin.x,
    origin.y,
    dims.width,
    dims.height,
    origin.flow,
    state.nodes.values(),
  );

  const item: SceneNode = {
    type: "node",
    id: action.id,
    kind: action.kind,
    label: action.label,
    displayText: dims.displayText,
    ...(action.content != null ? { content: action.content } : {}),
    zone,
    bbox,
  };
  state.scene.items.push(item);
  state.nodes.set(action.id, {
    semanticId: action.id,
    label: action.label,
    kind: action.kind,
    zone,
    bbox,
    primaryElementId: action.id,
    elementIds: [action.id],
  });
  advanceZoneCursor(state.zoneCursors, zone, bbox);
  return item;
}
