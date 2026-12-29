import type { AddTableAction, ZoneName } from "../../../types/dsl";
import type { SceneTable } from "../../scene/types";
import type { LayoutState } from "../engine";
import {
  advanceZoneCursor,
  getPreferredOrigin,
  placeNonOverlapping,
} from "../zoneGrid";

const TABLE_HEADER_HEIGHT = 44;
const TABLE_ROW_HEIGHT = 40;

export function applyAddTable(
  state: LayoutState,
  action: AddTableAction,
  warnings: string[],
): SceneTable | null {
  if (state.nodes.has(action.id)) {
    warnings.push(`Duplicate table id "${action.id}" skipped`);
    return null;
  }

  const colCount = Math.max(
    action.headers.length,
    ...action.rows.map((r) => r.length),
    1,
  );
  const colWidths: number[] = [];
  for (let c = 0; c < colCount; c += 1) {
    let maxLen = (action.headers[c] ?? "").length;
    for (const row of action.rows) {
      maxLen = Math.max(maxLen, (row[c] ?? "").length);
    }
    colWidths.push(Math.max(110, Math.min(240, maxLen * 9 + 24)));
  }

  const totalW = colWidths.reduce((sum, w) => sum + w, 0);
  const totalH = TABLE_HEADER_HEIGHT + action.rows.length * TABLE_ROW_HEIGHT;

  const zone: ZoneName = "center";
  const origin = getPreferredOrigin(zone, state.zoneCursors, state.nodes.values());
  const bbox = placeNonOverlapping(
    origin.x,
    origin.y,
    totalW,
    totalH,
    origin.flow,
    state.nodes.values(),
  );

  const highlightCells: Array<[number, number]> = [];
  for (const pair of action.highlight_cells ?? []) {
    if (pair.length >= 2) {
      highlightCells.push([pair[0]!, pair[1]!]);
    }
  }

  const item: SceneTable = {
    type: "table",
    id: action.id,
    headers: [...action.headers],
    rows: action.rows.map((r) => [...r]),
    colWidths,
    headerHeight: TABLE_HEADER_HEIGHT,
    rowHeight: TABLE_ROW_HEIGHT,
    bbox,
    highlightCells,
  };

  const elementIds: string[] = [];
  for (let c = 0; c < colCount; c += 1) {
    elementIds.push(`${action.id}_h${c}`);
  }
  for (let r = 0; r < action.rows.length; r += 1) {
    for (let c = 0; c < colCount; c += 1) {
      elementIds.push(`${action.id}_r${r}_c${c}`);
    }
  }

  state.scene.items.push(item);
  state.nodes.set(action.id, {
    semanticId: action.id,
    label: action.headers.join(" | ") || action.id,
    kind: "table",
    zone,
    bbox,
    primaryElementId: `${action.id}_h0`,
    elementIds,
  });
  advanceZoneCursor(state.zoneCursors, zone, bbox);
  return item;
}
