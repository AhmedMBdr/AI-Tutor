import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import "mathjax-full/js/input/tex/base/BaseConfiguration.js";
import "mathjax-full/js/input/tex/ams/AmsConfiguration.js";

import { SVG_EQUATION_DIRECT_COLORS } from "./themePalette";

interface MathJaxEngine {
  adaptor: ReturnType<typeof liteAdaptor>;
  doc: ReturnType<typeof mathjax.document>;
}

let engineSingleton: MathJaxEngine | null = null;

function getEngine(): MathJaxEngine {
  if (engineSingleton) {
    return engineSingleton;
  }
  const adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
  const tex = new TeX({ packages: ["base", "ams"] });
  const svg = new SVG({ fontCache: "local" });
  const doc = mathjax.document("", { InputJax: tex, OutputJax: svg });
  engineSingleton = { adaptor, doc };
  return engineSingleton;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function parseExDimension(svgMarkup: string, attr: "width" | "height", fallbackEx: number): number {
  const match = svgMarkup.match(new RegExp(`${attr}="([0-9.]+)ex"`));
  if (!match) {
    return fallbackEx;
  }
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackEx;
}

function utf8ToBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function renderLatexToSvgCard(
  tex: string,
  label?: string,
): { dataURL: string; width: number; height: number } {
  const cleanedTex = tex.trim().replace(/^\$\$?|\$\$?$/g, "").trim();
  if (!cleanedTex) {
    throw new Error("Empty LaTeX input");
  }

  const { adaptor, doc } = getEngine();
  const node = doc.convert(cleanedTex, { display: true });
  const innerHtml = adaptor.innerHTML(node);

  if (innerHtml.includes('data-mml-node="merror"') || !innerHtml.includes("<svg")) {
    throw new Error("MathJax reported a TeX syntax error");
  }

  const PX_PER_EX = 9.5;
  const rawWidthPx = parseExDimension(innerHtml, "width", 14) * PX_PER_EX;
  const rawHeightPx = parseExDimension(innerHtml, "height", 3.5) * PX_PER_EX;

  const eqWidth = Math.max(80, Math.min(700, Math.ceil(rawWidthPx)));
  const eqHeight = Math.max(28, Math.min(300, Math.ceil(rawHeightPx)));

  const hasLabel = Boolean(label && label.trim().length > 0);
  const padX = 22;
  const padTop = hasLabel ? 30 : 16;
  const padBottom = 16;

  const labelMinWidth = hasLabel ? Math.ceil(label!.trim().length * 7.5 + padX * 2) : 0;
  const cardWidth = Math.max(150, Math.min(760, Math.max(eqWidth + padX * 2, labelMinWidth)));
  const cardHeight = Math.max(56, Math.min(380, eqHeight + padTop + padBottom));

  const eqX = Math.round((cardWidth - eqWidth) / 2);
  const eqY = padTop;

  const positionedInnerSvg = innerHtml.replace(
    /<svg\b([^>]*)>/,
    (_full, attrs: string) => {
      const stripped = attrs
        .replace(/\s+(?:width|height|x|y|style)="[^"]*"/g, "");
      return `<svg${stripped} x="${eqX}" y="${eqY}" width="${eqWidth}" height="${eqHeight}">`;
    },
  );

  const labelElement = hasLabel
    ? `<text x="${padX}" y="20" font-family="system-ui, -apple-system, sans-serif" font-size="12" font-weight="600" fill="${SVG_EQUATION_DIRECT_COLORS.label}">${escapeXml(label!.trim())}</text>`
    : "";

  const cardSvg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${cardWidth}" height="${cardHeight}" viewBox="0 0 ${cardWidth} ${cardHeight}">`,
    `<rect x="1" y="1" width="${cardWidth - 2}" height="${cardHeight - 2}" rx="10" fill="${SVG_EQUATION_DIRECT_COLORS.fill}" stroke="${SVG_EQUATION_DIRECT_COLORS.stroke}" stroke-width="2" />`,
    labelElement,
    `<g color="${SVG_EQUATION_DIRECT_COLORS.glyph}" fill="${SVG_EQUATION_DIRECT_COLORS.glyph}">${positionedInnerSvg}</g>`,
    `</svg>`,
  ].join("");

  return {
    dataURL: `data:image/svg+xml;base64,${utf8ToBase64(cardSvg)}`,
    width: cardWidth,
    height: cardHeight,
  };
}
