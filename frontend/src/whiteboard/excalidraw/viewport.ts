import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { BoundingBox } from "../layout/zoneGrid";

function getElementBounds(el: ExcalidrawElement): BoundingBox {
  if ("points" in el && Array.isArray(el.points) && el.points.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of el.points) {
      const px = el.x + pt[0];
      const py = el.y + pt[1];
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }
  return {
    x: el.x,
    y: el.y,
    width: Math.abs(el.width ?? 0),
    height: Math.abs(el.height ?? 0),
  };
}

export function shouldScrollToElements(
  newElements: readonly ExcalidrawElement[],
  viewportBounds: readonly [number, number, number, number],
): boolean {
  if (newElements.length === 0) {
    return false;
  }
  const [viewLeft, viewTop, viewRight, viewBottom] = viewportBounds;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const el of newElements) {
    const b = getElementBounds(el);
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }

  return (
    minX < viewLeft || minY < viewTop || maxX > viewRight || maxY > viewBottom
  );
}

export function scrollIfOutsideViewport(
  api: Pick<ExcalidrawImperativeAPI, "getAppState" | "scrollToContent">,
  newElements: readonly ExcalidrawElement[],
): boolean {
  if (newElements.length === 0) {
    return false;
  }
  const appState = api.getAppState();
  const zoom = appState.zoom?.value || 1;
  const viewLeft = -appState.scrollX;
  const viewTop = -appState.scrollY;
  const viewRight = viewLeft + appState.width / zoom;
  const viewBottom = viewTop + appState.height / zoom;

  if (
    !shouldScrollToElements(newElements, [
      viewLeft,
      viewTop,
      viewRight,
      viewBottom,
    ])
  ) {
    return false;
  }

  api.scrollToContent(newElements, { fitToContent: false, animate: true });
  return true;
}
