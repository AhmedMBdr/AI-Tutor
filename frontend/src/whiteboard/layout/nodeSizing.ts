import type { NodeKind, ZoneName } from "../../types/dsl";
import { DARK_MODE_LOGICAL_PALETTE, getNodeStyle } from "../themePalette";

export function wrapText(text: string, maxCharsPerLine: number): string[] {
  const result: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.length <= maxCharsPerLine) {
      result.push(rawLine);
      continue;
    }
    const words = rawLine.split(/\s+/);
    let current = "";
    for (const word of words) {
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxCharsPerLine) {
        current = `${current} ${word}`;
      } else {
        result.push(current);
        current = word;
      }
    }
    if (current) {
      result.push(current);
    }
  }
  return result.length > 0 ? result : [""];
}

export function computeNodeDimensions(
  kind: NodeKind | "annotation",
  text: string,
  zone: ZoneName,
): { width: number; height: number; displayText: string } {
  const style =
    kind === "annotation" ? DARK_MODE_LOGICAL_PALETTE.annotation : getNodeStyle(kind);
  const isWideZone = zone === "header" || zone === "bottom";

  if (kind === "code") {
    const lines = text.split(/\r?\n/);
    const longest = Math.max(1, ...lines.map((l) => l.length));
    const width = Math.max(240, Math.min(460, Math.ceil(longest * 8.4) + 28));
    const height = Math.max(76, lines.length * 20 + 28);
    return { width, height, displayText: lines.join("\n") };
  }

  if (kind === "equation") {
    const lines = text.split(/\r?\n/);
    const longest = Math.max(1, ...lines.map((l) => l.length));
    const maxW = isWideZone ? 540 : 340;
    const width = Math.max(220, Math.min(maxW, Math.ceil(longest * 9.2) + 32));
    const height = Math.max(68, lines.length * 24 + 28);
    return { width, height, displayText: lines.join("\n") };
  }

  const maxChars = kind === "annotation" ? 28 : isWideZone ? 44 : 30;
  const lines = wrapText(text, maxChars);
  const longest = Math.max(1, ...lines.map((l) => l.length));
  const charWidth = style.fontSize * 0.58;
  const lineHeight = Math.ceil(style.fontSize * 1.38);
  const padding = kind === "annotation" ? 12 : 14;

  if (kind === "diamond") {
    const width = Math.max(
      200,
      Math.min(340, Math.ceil(longest * charWidth * 1.35) + padding * 2),
    );
    const height = Math.max(
      110,
      Math.ceil(lines.length * lineHeight * 1.35) + padding * 2,
    );
    return { width, height, displayText: lines.join("\n") };
  }

  if (kind === "ellipse") {
    const width = Math.max(
      180,
      Math.min(340, Math.ceil(longest * charWidth * 1.25) + padding * 2),
    );
    const height = Math.max(
      82,
      Math.ceil(lines.length * lineHeight * 1.25) + padding * 2,
    );
    return { width, height, displayText: lines.join("\n") };
  }

  const minW = kind === "annotation" ? 170 : 180;
  const maxW = kind === "annotation" ? 280 : isWideZone ? 520 : 340;
  const width = Math.max(
    minW,
    Math.min(maxW, Math.ceil(longest * charWidth) + padding * 2),
  );
  const height = Math.max(
    kind === "annotation" ? 56 : 68,
    lines.length * lineHeight + padding * 2,
  );
  return { width, height, displayText: lines.join("\n") };
}
