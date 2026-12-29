import type { HighlightAction } from "../../../types/dsl";
import type { LayoutState } from "../engine";

export function applyHighlight(
  state: LayoutState,
  action: HighlightAction,
  warnings: string[],
): void {
  for (const targetId of action.ids) {
    if (!state.nodes.has(targetId)) {
      warnings.push(`highlight skipped: node "${targetId}" not found`);
      continue;
    }
    state.scene.highlights[targetId] = action.style;
  }
}
