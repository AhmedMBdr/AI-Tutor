import type { RenderMermaidAction, ZoneName } from "../../../types/dsl";
import type { CompiledMermaidPayload, SceneMermaid } from "../../scene/types";
import type { LayoutState } from "../engine";
import { computeNodeDimensions } from "../nodeSizing";
import {
  advanceZoneCursor,
  getPreferredOrigin,
  pickAutoZone,
  placeNonOverlapping,
} from "../zoneGrid";

const MIN_DIAGRAM_WIDTH = 160;
const MIN_DIAGRAM_HEIGHT = 80;

function makeFallbackPayload(
  label: string,
  code: string,
  reason: string,
  zone: ZoneName,
): CompiledMermaidPayload {
  const snippet = code.trim().split("\n").slice(0, 6).join("\n");
  const rawText = `${label}\n[Mermaid fallback: ${reason}]${snippet ? `\n${snippet}` : ""}`;
  const dims = computeNodeDimensions("note", rawText, zone);
  return {
    width: dims.width,
    height: dims.height,
    opaque: null,
    fallbackText: dims.displayText,
  };
}

export async function applyRenderMermaid(
  state: LayoutState,
  action: RenderMermaidAction,
  warnings: string[],
): Promise<SceneMermaid | null> {
  if (state.nodes.has(action.id)) {
    warnings.push(`Duplicate diagram id "${action.id}" skipped`);
    return null;
  }

  const label = action.label?.trim() || action.id;
  const zone: ZoneName = action.zone ?? pickAutoZone(state.zoneCursors);
  const origin = getPreferredOrigin(zone, state.zoneCursors, state.nodes.values());

  let compiled: CompiledMermaidPayload;
  if (!state.compileMermaid) {
    warnings.push(`render_mermaid "${action.id}" fallback: compiler unavailable`);
    compiled = makeFallbackPayload(label, action.code, "compiler unavailable", zone);
  } else {
    try {
      compiled = await state.compileMermaid(action.code, label);
      if (compiled.fallbackText) {
        warnings.push(
          `render_mermaid "${action.id}" fallback: syntax error rendered as note`,
        );
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Mermaid compile failed";
      warnings.push(`render_mermaid "${action.id}" fallback: ${reason}`);
      compiled = makeFallbackPayload(label, action.code, reason, zone);
    }
  }

  const width = Math.max(MIN_DIAGRAM_WIDTH, Math.round(compiled.width));
  const height = Math.max(MIN_DIAGRAM_HEIGHT, Math.round(compiled.height));
  const bbox = placeNonOverlapping(
    origin.x,
    origin.y,
    width,
    height,
    origin.flow,
    state.nodes.values(),
  );

  const item: SceneMermaid = {
    type: "mermaid",
    id: action.id,
    code: action.code,
    label,
    zone,
    bbox,
    compiled,
  };

  state.scene.items.push(item);
  state.nodes.set(action.id, {
    semanticId: action.id,
    label,
    kind: "mermaid",
    zone,
    bbox,
    primaryElementId: action.id,
    elementIds: [action.id],
  });
  advanceZoneCursor(state.zoneCursors, zone, bbox);
  return item;
}
