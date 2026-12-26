import type { HighlightStyle, NodeKind } from "../types/dsl";

// Numeric Excalidraw FONT_FAMILY constants so unit tests do not depend on @excalidraw/excalidraw mocks.
export const FONT_FAMILY_SANS = 2; // Helvetica / Nunito fallback
export const FONT_FAMILY_CODE = 3; // Cascadia

export interface ShapeStyleTokens {
  strokeColor: string;
  backgroundColor: string;
  textColor: string;
  fontFamily: number;
  fontSize: number;
  textAlign: "left" | "center";
  strokeWidth: number;
  roughness: number;
}

const TEXT_LOGICAL_HEX = "#050B1C";

const STANDARD_SHAPE: ShapeStyleTokens = {
  strokeColor: "#0C3F83",
  backgroundColor: "#D6E4F3",
  textColor: TEXT_LOGICAL_HEX,
  fontFamily: FONT_FAMILY_SANS,
  fontSize: 16,
  textAlign: "center",
  strokeWidth: 2,
  roughness: 1,
};

const NOTE_SHAPE: ShapeStyleTokens = {
  strokeColor: "#924E00",
  backgroundColor: "#EFE8CF",
  textColor: TEXT_LOGICAL_HEX,
  fontFamily: FONT_FAMILY_SANS,
  fontSize: 14,
  textAlign: "left",
  strokeWidth: 2,
  roughness: 1,
};

/**
 * Pre-inverted logical hexes for Excalidraw vector shapes under theme="dark"
 * (Excalidraw applies filter: invert(93%) hue-rotate(180deg) to canvas vectors).
 */
export const DARK_MODE_LOGICAL_PALETTE: Record<
  NodeKind | "annotation" | "tableHeader" | HighlightStyle,
  ShapeStyleTokens
> = {
  box: STANDARD_SHAPE,
  ellipse: STANDARD_SHAPE,
  diamond: STANDARD_SHAPE,
  code: {
    strokeColor: "#7F90AC",
    backgroundColor: "#F1F9F8",
    textColor: TEXT_LOGICAL_HEX,
    fontFamily: FONT_FAMILY_CODE,
    fontSize: 14,
    textAlign: "left",
    strokeWidth: 2,
    roughness: 0,
  },
  equation: {
    strokeColor: "#8E47D2",
    backgroundColor: "#EDEAFB",
    textColor: TEXT_LOGICAL_HEX,
    fontFamily: FONT_FAMILY_CODE,
    fontSize: 15,
    textAlign: "center",
    strokeWidth: 2,
    roughness: 0,
  },
  note: NOTE_SHAPE,
  annotation: NOTE_SHAPE,
  tableHeader: {
    strokeColor: "#0C3F83",
    backgroundColor: "#C8DBEE",
    textColor: TEXT_LOGICAL_HEX,
    fontFamily: FONT_FAMILY_SANS,
    fontSize: 15,
    textAlign: "center",
    strokeWidth: 2,
    roughness: 0,
  },
  focus: {
    strokeColor: "#0074BF",
    backgroundColor: "#BFE7FE",
    textColor: TEXT_LOGICAL_HEX,
    fontFamily: FONT_FAMILY_SANS,
    fontSize: 16,
    textAlign: "center",
    strokeWidth: 3,
    roughness: 1,
  },
  warn: {
    strokeColor: "#E74B4B",
    backgroundColor: "#FFE5DF",
    textColor: TEXT_LOGICAL_HEX,
    fontFamily: FONT_FAMILY_SANS,
    fontSize: 16,
    textAlign: "center",
    strokeWidth: 3,
    roughness: 1,
  },
  success: {
    strokeColor: "#00742B",
    backgroundColor: "#C2E8D2",
    textColor: TEXT_LOGICAL_HEX,
    fontFamily: FONT_FAMILY_SANS,
    fontSize: 16,
    textAlign: "center",
    strokeWidth: 3,
    roughness: 1,
  },
};

/**
 * Pre-inverted logical hexes for embedded MathJax SVG image cards.
 * Excalidraw 0.18.1 applies its dark-mode `invert(93%) hue-rotate(180deg)`
 * filter to `image/svg+xml` elements identically to vector shapes,
 * matching Reference A's `equation` palette.
 */
export const SVG_EQUATION_DIRECT_COLORS = {
  fill: "#EDEAFB",
  stroke: "#8E47D2",
  glyph: "#050B1C",
  label: "#4B2B82",
} as const;

export function getNodeStyle(kind: NodeKind): ShapeStyleTokens {
  return DARK_MODE_LOGICAL_PALETTE[kind];
}

export function getHighlightStyle(style: HighlightStyle): ShapeStyleTokens {
  return DARK_MODE_LOGICAL_PALETTE[style];
}
