import { exportToBlob } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, NonDeleted } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { ExportedBoardImage } from "../boardAdapter";

const DEFAULT_MAX_SIDE_PX = 1024;

export interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  close?: () => void;
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext(type: "2d"): {
    drawImage(image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void;
  } | null;
  toDataURL(type?: string): string;
}

export interface ImageExportDeps {
  exportToBlob?: typeof exportToBlob;
  decodeImage?: (blob: Blob) => Promise<DecodedImage>;
  createCanvas?: (width: number, height: number) => CanvasLike;
}

export function fitWithinMaxSide(
  width: number,
  height: number,
  maxSidePx: number,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const longest = Math.max(width, height);
  if (longest <= maxSidePx) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scale = maxSidePx / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

async function defaultDecodeImage(blob: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close?.() };
  }
  const url = URL.createObjectURL(blob);
  return new Promise<DecodedImage>((resolve, reject) => {
    const img = new Image();
    img.onload = () =>
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        close: () => URL.revokeObjectURL(url),
      });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to decode exported board PNG"));
    };
    img.src = url;
  });
}

function defaultCreateCanvas(width: number, height: number): CanvasLike {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export async function exportBoardImage(
  api: ExcalidrawImperativeAPI,
  opts?: { maxSidePx?: number },
  deps?: ImageExportDeps,
): Promise<ExportedBoardImage | null> {
  const elements = (api.getSceneElements?.() ?? []).filter(
    (el): el is NonDeleted<ExcalidrawElement> => !el.isDeleted,
  );
  if (elements.length === 0) return null;

  const maxSidePx = Math.max(1, Math.floor(opts?.maxSidePx ?? DEFAULT_MAX_SIDE_PX));
  const blob = await (deps?.exportToBlob ?? exportToBlob)({
    elements,
    appState: { ...(api.getAppState?.() ?? {}), exportBackground: true },
    files: api.getFiles?.() ?? {},
    mimeType: "image/png",
  });

  const decoded = await (deps?.decodeImage ?? defaultDecodeImage)(blob);
  try {
    const target = fitWithinMaxSide(decoded.width, decoded.height, maxSidePx);
    if (target.width <= 0 || target.height <= 0) return null;

    const canvas = (deps?.createCanvas ?? defaultCreateCanvas)(target.width, target.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas context unavailable for board image export");
    ctx.drawImage(decoded.source, 0, 0, target.width, target.height);

    const pngBase64 = canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
    return { pngBase64, width: target.width, height: target.height };
  } finally {
    decoded.close?.();
  }
}
