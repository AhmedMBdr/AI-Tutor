import type { AnnotateAction } from "../../../types/dsl";
import type { SceneAnnotation, SceneEdge } from "../../scene/types";
import type { LayoutState } from "../engine";
import { computeNodeDimensions } from "../nodeSizing";
import {
  advanceZoneCursor,
  closestEdgeMidpoints,
  findCollidingNode,
  HEADER_START_Y,
  inferZoneFromBbox,
  MIN_ELEMENT_GAP,
  placeNonOverlapping,
  ZONE_X,
  type BoundingBox,
} from "../zoneGrid";

export function applyAnnotate(
  state: LayoutState,
  action: AnnotateAction,
  warnings: string[],
): [SceneAnnotation, SceneEdge] | null {
  const targetNode = state.nodes.get(action.target_id);
  if (!targetNode) {
    warnings.push(`annotate skipped: target "${action.target_id}" not found`);
    return null;
  }

  const dims = computeNodeDimensions("annotation", action.text, targetNode.zone);
  const t = targetNode.bbox;
  const preferredCandidates: BoundingBox[] = [
    { x: t.x + t.width + MIN_ELEMENT_GAP, y: t.y, width: dims.width, height: dims.height },
    { x: t.x, y: t.y + t.height + MIN_ELEMENT_GAP, width: dims.width, height: dims.height },
    {
      x: t.x,
      y: Math.max(HEADER_START_Y, t.y - dims.height - MIN_ELEMENT_GAP),
      width: dims.width,
      height: dims.height,
    },
    {
      x: Math.max(ZONE_X.left, t.x - dims.width - MIN_ELEMENT_GAP),
      y: t.y,
      width: dims.width,
      height: dims.height,
    },
  ];

  let placedBbox: BoundingBox | null = null;
  for (const candidate of preferredCandidates) {
    if (!findCollidingNode(candidate, state.nodes.values())) {
      placedBbox = candidate;
      break;
    }
  }
  if (!placedBbox) {
    placedBbox = placeNonOverlapping(
      t.x,
      t.y + t.height + MIN_ELEMENT_GAP,
      dims.width,
      dims.height,
      "vertical",
      state.nodes.values(),
    );
  }

  const annId = `ann_${action.target_id}_${++state.seq}`;
  const arrowId = `edge_${annId}_${action.target_id}`;
  const { start, end } = closestEdgeMidpoints(placedBbox, targetNode.bbox);

  const annotation: SceneAnnotation = {
    type: "annotation",
    id: annId,
    targetId: action.target_id,
    text: action.text,
    displayText: dims.displayText,
    bbox: placedBbox,
  };

  const edge: SceneEdge = {
    type: "edge",
    id: arrowId,
    fromId: annId,
    toId: action.target_id,
    semanticLabel: action.text,
    variant: "annotation",
    origin: [start.x, start.y],
    points: [
      [0, 0],
      [end.x - start.x, end.y - start.y],
    ],
  };

  state.scene.items.push(annotation, edge);
  const zone = inferZoneFromBbox(placedBbox);
  state.nodes.set(annId, {
    semanticId: annId,
    label: action.text,
    kind: "annotation",
    zone,
    bbox: placedBbox,
    primaryElementId: annId,
    elementIds: [annId],
  });
  advanceZoneCursor(state.zoneCursors, zone, placedBbox);
  return [annotation, edge];
}
