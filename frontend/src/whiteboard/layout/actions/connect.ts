import type { ConnectAction } from "../../../types/dsl";
import type { SceneEdge } from "../../scene/types";
import type { LayoutState } from "../engine";
import { closestEdgeMidpoints } from "../zoneGrid";

export function applyConnect(
  state: LayoutState,
  action: ConnectAction,
  warnings: string[],
): SceneEdge | null {
  const fromNode = state.nodes.get(action.from_id);
  const toNode = state.nodes.get(action.to_id);
  if (!fromNode || !toNode) {
    warnings.push(
      `connect skipped: missing node (${action.from_id} -> ${action.to_id})`,
    );
    return null;
  }

  const { start, end } = closestEdgeMidpoints(fromNode.bbox, toNode.bbox);
  const edgeId = `edge_${action.from_id}_${action.to_id}_${++state.seq}`;
  const trimmedLabel = action.label?.trim() || undefined;
  const semanticLabel = trimmedLabel || `${fromNode.label} -> ${toNode.label}`;

  const item: SceneEdge = {
    type: "edge",
    id: edgeId,
    fromId: action.from_id,
    toId: action.to_id,
    semanticLabel,
    ...(trimmedLabel ? { label: trimmedLabel } : {}),
    variant: "connector",
    origin: [start.x, start.y],
    points: [
      [0, 0],
      [end.x - start.x, end.y - start.y],
    ],
  };

  state.scene.items.push(item);
  return item;
}
