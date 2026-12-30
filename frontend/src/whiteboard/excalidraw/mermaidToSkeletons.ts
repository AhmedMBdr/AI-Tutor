import type { FileId, FontFamilyValues } from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";
import type { SceneMermaid } from "../scene/types";
import type { SemanticElementSkeleton } from "../semanticElements";
import { DARK_MODE_LOGICAL_PALETTE } from "../themePalette";
import type { ExcalidrawMermaidOpaque } from "./mermaidCompiler";

function isMermaidOpaque(value: unknown): value is ExcalidrawMermaidOpaque {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    Array.isArray(rec.skeletons) &&
    typeof rec.originX === "number" &&
    typeof rec.originY === "number"
  );
}

function remapRef(
  value: unknown,
  key: "id" | "elementId",
  diagramId: string,
  idMap: ReadonlyMap<string, string>,
): unknown {
  if (!value || typeof value !== "object") return value;
  const rec = value as Record<string, unknown>;
  const raw = rec[key];
  if (typeof raw !== "string" || raw.length === 0) return rec;
  return { ...rec, [key]: idMap.get(raw) ?? `${diagramId}__${raw}` };
}

function buildFallbackSkeleton(item: SceneMermaid): SemanticElementSkeleton {
  const noteStyle = DARK_MODE_LOGICAL_PALETTE.note;
  const fallbackId = `${item.id}__fallback`;
  return {
    type: "rectangle",
    id: fallbackId,
    x: item.bbox.x,
    y: item.bbox.y,
    width: item.bbox.width,
    height: item.bbox.height,
    strokeColor: noteStyle.strokeColor,
    backgroundColor: noteStyle.backgroundColor,
    fillStyle: "solid",
    strokeWidth: noteStyle.strokeWidth,
    roughness: noteStyle.roughness,
    roundness: { type: 3 },
    label: {
      text: item.compiled.fallbackText ?? item.label,
      fontSize: noteStyle.fontSize,
      fontFamily: noteStyle.fontFamily as FontFamilyValues,
      textAlign: noteStyle.textAlign,
      strokeColor: noteStyle.textColor,
    },
    customData: {
      semanticId: fallbackId,
      diagramId: item.id,
      label: item.label,
      kind: "mermaid_part",
    },
  };
}

export function mermaidToSkeletons(
  item: SceneMermaid,
  filesById: Map<string, BinaryFileData>,
): SemanticElementSkeleton[] {
  if (!isMermaidOpaque(item.compiled.opaque) || item.compiled.opaque.skeletons.length === 0) {
    return [buildFallbackSkeleton(item)];
  }

  const opaque = item.compiled.opaque;
  const dx = item.bbox.x - opaque.originX;
  const dy = item.bbox.y - opaque.originY;
  const idMap = new Map<string, string>();
  const usedIds = new Set<string>();
  const assignedIds = opaque.skeletons.map((raw, idx) => {
    const rawId = typeof raw.id === "string" && raw.id.length > 0 ? raw.id : `part_${idx}`;
    const base = `${item.id}__${rawId}`;
    const prefixed = usedIds.has(base) ? `${base}_${idx}` : base;
    usedIds.add(prefixed);
    if (!idMap.has(rawId)) idMap.set(rawId, prefixed);
    return prefixed;
  });

  return opaque.skeletons.map((raw, idx) => {
    const prefixedId = assignedIds[idx]!;
    const copy: Record<string, unknown> = structuredClone(raw);
    copy.id = prefixedId;
    copy.x = (typeof copy.x === "number" ? copy.x : 0) + dx;
    copy.y = (typeof copy.y === "number" ? copy.y : 0) + dy;

    if (Array.isArray(copy.groupIds)) {
      copy.groupIds = copy.groupIds.map((gid) => `${item.id}__grp_${String(gid)}`);
    }
    if ("start" in copy) copy.start = remapRef(copy.start, "id", item.id, idMap);
    if ("end" in copy) copy.end = remapRef(copy.end, "id", item.id, idMap);
    if ("startBinding" in copy) {
      copy.startBinding = remapRef(copy.startBinding, "elementId", item.id, idMap);
    }
    if ("endBinding" in copy) {
      copy.endBinding = remapRef(copy.endBinding, "elementId", item.id, idMap);
    }
    if (typeof copy.containerId === "string" && copy.containerId.length > 0) {
      copy.containerId = idMap.get(copy.containerId) ?? `${item.id}__${copy.containerId}`;
    }
    if (typeof copy.frameId === "string" && copy.frameId.length > 0) {
      copy.frameId = idMap.get(copy.frameId) ?? `${item.id}__${copy.frameId}`;
    }
    if (typeof copy.fileId === "string" && copy.fileId.length > 0) {
      const origFileId = copy.fileId;
      const prefixedFileId = `${item.id}__${origFileId}` as FileId;
      copy.fileId = prefixedFileId;
      const origFile = opaque.files?.[origFileId];
      if (origFile) {
        filesById.set(prefixedFileId, { ...structuredClone(origFile), id: prefixedFileId });
      }
    }

    copy.customData = {
      semanticId: prefixedId,
      diagramId: item.id,
      label: item.label,
      kind: "mermaid_part",
    };
    return copy as unknown as SemanticElementSkeleton;
  });
}
