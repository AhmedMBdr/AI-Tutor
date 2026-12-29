import type { ZoneName } from "../../types/dsl";

export const MIN_ELEMENT_GAP = 32;

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ZoneCursors {
  headerX: number;
  headerY: number;
  leftY: number;
  centerY: number;
  rightY: number;
  bottomX: number;
  bottomY: number;
}

export interface ZonedBox {
  zone: ZoneName;
  bbox: BoundingBox;
}

export const ZONE_X: Record<ZoneName, number> = {
  header: 80,
  left: 80,
  center: 460,
  right: 880,
  bottom: 80,
};

export const HEADER_START_Y = 40;
export const COLUMN_START_Y = 180;
export const BOTTOM_MIN_Y = 620;
export const HORIZONTAL_MAX_X = 1240;

export function createInitialZoneCursors(): ZoneCursors {
  return {
    headerX: ZONE_X.header,
    headerY: HEADER_START_Y,
    leftY: COLUMN_START_Y,
    centerY: COLUMN_START_Y,
    rightY: COLUMN_START_Y,
    bottomX: ZONE_X.bottom,
    bottomY: BOTTOM_MIN_Y,
  };
}

export function boxesOverlap(a: BoundingBox, b: BoundingBox, minGap = 0): boolean {
  return (
    a.x < b.x + b.width + minGap &&
    a.x + a.width + minGap > b.x &&
    a.y < b.y + b.height + minGap &&
    a.y + a.height + minGap > b.y
  );
}

export function edgeMidpoints(box: BoundingBox): Array<{ x: number; y: number }> {
  return [
    { x: box.x + box.width / 2, y: box.y },
    { x: box.x + box.width / 2, y: box.y + box.height },
    { x: box.x, y: box.y + box.height / 2 },
    { x: box.x + box.width, y: box.y + box.height / 2 },
  ];
}

export function closestEdgeMidpoints(
  from: BoundingBox,
  to: BoundingBox,
): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const fromPts = edgeMidpoints(from);
  const toPts = edgeMidpoints(to);
  let bestStart = fromPts[3]!;
  let bestEnd = toPts[2]!;
  let bestDistSq = Infinity;

  for (const s of fromPts) {
    for (const e of toPts) {
      const dx = s.x - e.x;
      const dy = s.y - e.y;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestStart = s;
        bestEnd = e;
      }
    }
  }
  return { start: bestStart, end: bestEnd };
}

export function inferZoneFromBbox(bbox: BoundingBox): ZoneName {
  if (bbox.y < COLUMN_START_Y - MIN_ELEMENT_GAP) return "header";
  if (bbox.y >= BOTTOM_MIN_Y) return "bottom";
  if (bbox.x < (ZONE_X.left + ZONE_X.center) / 2) return "left";
  if (bbox.x < (ZONE_X.center + ZONE_X.right) / 2) return "center";
  return "right";
}

export function pickAutoZone(cursors: ZoneCursors): ZoneName {
  const candidates: Array<{ zone: ZoneName; y: number }> = [
    { zone: "left", y: cursors.leftY },
    { zone: "center", y: cursors.centerY },
    { zone: "right", y: cursors.rightY },
  ];
  candidates.sort((a, b) => a.y - b.y);
  return candidates[0]!.zone;
}

export function getMainColumnsMaxBottom(nodes: Iterable<ZonedBox>): number {
  let maxBottom = COLUMN_START_Y;
  for (const node of nodes) {
    if (node.zone === "left" || node.zone === "center" || node.zone === "right") {
      maxBottom = Math.max(maxBottom, node.bbox.y + node.bbox.height);
    }
  }
  return maxBottom;
}

export function getPreferredOrigin(
  zone: ZoneName,
  cursors: ZoneCursors,
  nodes: Iterable<ZonedBox>,
): { x: number; y: number; flow: "horizontal" | "vertical" } {
  switch (zone) {
    case "header":
      return { x: cursors.headerX, y: cursors.headerY, flow: "horizontal" };
    case "left":
      return { x: ZONE_X.left, y: cursors.leftY, flow: "vertical" };
    case "center":
      return { x: ZONE_X.center, y: cursors.centerY, flow: "vertical" };
    case "right":
      return { x: ZONE_X.right, y: cursors.rightY, flow: "vertical" };
    case "bottom": {
      const minY = Math.max(
        BOTTOM_MIN_Y,
        getMainColumnsMaxBottom(nodes) + MIN_ELEMENT_GAP,
      );
      const y = Math.max(cursors.bottomY, minY);
      const x = y > cursors.bottomY ? ZONE_X.bottom : cursors.bottomX;
      return { x, y, flow: "horizontal" };
    }
  }
}

export function advanceZoneCursor(
  cursors: ZoneCursors,
  zone: ZoneName,
  placed: BoundingBox,
): void {
  switch (zone) {
    case "header":
      cursors.headerX = placed.x + placed.width + MIN_ELEMENT_GAP;
      cursors.headerY = placed.y;
      break;
    case "left":
      cursors.leftY = Math.max(
        cursors.leftY,
        placed.y + placed.height + MIN_ELEMENT_GAP,
      );
      break;
    case "center":
      cursors.centerY = Math.max(
        cursors.centerY,
        placed.y + placed.height + MIN_ELEMENT_GAP,
      );
      break;
    case "right":
      cursors.rightY = Math.max(
        cursors.rightY,
        placed.y + placed.height + MIN_ELEMENT_GAP,
      );
      break;
    case "bottom":
      cursors.bottomX = placed.x + placed.width + MIN_ELEMENT_GAP;
      cursors.bottomY = placed.y;
      break;
  }
}

export function findCollidingNode<T extends { bbox: BoundingBox }>(
  candidate: BoundingBox,
  nodes: Iterable<T>,
): T | null {
  for (const node of nodes) {
    if (boxesOverlap(candidate, node.bbox, MIN_ELEMENT_GAP)) {
      return node;
    }
  }
  return null;
}

export function placeNonOverlapping(
  startX: number,
  startY: number,
  width: number,
  height: number,
  flow: "horizontal" | "vertical",
  nodes: Iterable<{ bbox: BoundingBox }>,
): BoundingBox {
  const candidate: BoundingBox = { x: startX, y: startY, width, height };
  const maxIterations = 500;

  for (let iter = 0; iter < maxIterations; iter += 1) {
    const blocker = findCollidingNode(candidate, nodes);
    if (!blocker) {
      return candidate;
    }

    if (flow === "horizontal") {
      const nextX = blocker.bbox.x + blocker.bbox.width + MIN_ELEMENT_GAP;
      if (nextX + candidate.width <= HORIZONTAL_MAX_X) {
        candidate.x = nextX;
      } else {
        // Wrap to next row safely below every node intersecting the current y-band.
        let rowMaxBottom = blocker.bbox.y + blocker.bbox.height;
        for (const node of nodes) {
          if (
            node.bbox.y < candidate.y + candidate.height + MIN_ELEMENT_GAP &&
            node.bbox.y + node.bbox.height + MIN_ELEMENT_GAP > candidate.y
          ) {
            rowMaxBottom = Math.max(rowMaxBottom, node.bbox.y + node.bbox.height);
          }
        }
        candidate.x = ZONE_X.header;
        candidate.y = rowMaxBottom + MIN_ELEMENT_GAP;
      }
    } else {
      candidate.y = blocker.bbox.y + blocker.bbox.height + MIN_ELEMENT_GAP;
    }
  }

  return candidate;
}
