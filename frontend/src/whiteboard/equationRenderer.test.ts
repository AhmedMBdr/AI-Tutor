import { describe, expect, it, vi } from "vitest";
import { formatLatexToUnicode, renderEquation, renderEquationSync } from "./equationRenderer";
import {
  DARK_MODE_LOGICAL_PALETTE,
  FONT_FAMILY_CODE,
  FONT_FAMILY_SANS,
  SVG_EQUATION_DIRECT_COLORS,
  getHighlightStyle,
  getNodeStyle,
} from "./themePalette";

function decodeSvgDataUrl(dataURL: string): string {
  const prefix = "data:image/svg+xml;base64,";
  expect(dataURL.startsWith(prefix)).toBe(true);
  const b64 = dataURL.slice(prefix.length);
  const binary = atob(b64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

describe("formatLatexToUnicode", () => {
  it("converts common CS LaTeX expressions without stray raw commands", () => {
    const frac = formatLatexToUnicode("\\frac{n(n+1)}{2}");
    expect(frac).toContain("(n(n+1))");
    expect(frac).toContain("/2");
    expect(frac).not.toMatch(/\\frac/);

    const sum = formatLatexToUnicode("\\sum_{i=1}^{n} i");
    expect(sum).toContain("∑");
    expect(sum).not.toMatch(/\\sum/);

    const bigO = formatLatexToUnicode("O(n \\log n)");
    expect(bigO).toContain("log");
    expect(bigO).not.toMatch(/\\log/);

    const paging = formatLatexToUnicode("PA = Frame \\times 2^{12} + Offset");
    expect(paging).toContain("×");
    expect(paging).toContain("2¹²");
    expect(paging).not.toMatch(/\\times/);

    const arrow = formatLatexToUnicode("\\alpha \\rightarrow \\beta");
    expect(arrow).toContain("α");
    expect(arrow).toContain("→");
    expect(arrow).toContain("β");
    expect(arrow).not.toMatch(/\\rightarrow|\\alpha|\\beta/);

    const misc = formatLatexToUnicode("\\sqrt{x} \\le y \\ge z \\neq 0");
    expect(misc).toContain("√(x)");
    expect(misc).toContain("≤");
    expect(misc).toContain("≥");
    expect(misc).toContain("≠");
    expect(misc).not.toMatch(/\\sqrt|\\le|\\ge|\\neq/);
  });
});

describe("renderEquation", () => {
  it("returns unicode mode without invoking svgLoader in default mode", async () => {
    const svgLoader = vi.fn();
    const res = await renderEquation(
      "Paging",
      "PA = Frame \\times 2^{12} + Offset",
      "unicode",
      { svgLoader },
    );

    expect(res.mode).toBe("unicode");
    if (res.mode === "unicode") {
      expect(res.text).toContain("Paging");
      expect(res.text).toContain("×");
      expect(res.text).toContain("2¹²");
    }
    expect(svgLoader).not.toHaveBeenCalled();

    const syncRes = renderEquationSync("Paging", "PA = Frame \\times 2^{12} + Offset");
    expect(syncRes).toEqual(res);
  });

  it("renders real MathJax SVG card in svg mode without mocks", async () => {
    const res = await renderEquation(
      "Sum",
      "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}",
      "svg",
    );

    expect(res.mode).toBe("svg");
    if (res.mode === "svg") {
      expect(res.mimeType).toBe("image/svg+xml");
      expect(res.dataURL.startsWith("data:image/svg+xml;base64,")).toBe(true);
      expect(res.width).toBeGreaterThan(40);
      expect(res.width).toBeLessThan(1200);
      expect(res.height).toBeGreaterThan(30);
      expect(res.height).toBeLessThan(600);
      expect(res.fileId.length).toBeGreaterThan(0);

      const svg = decodeSvgDataUrl(res.dataURL);
      expect(svg).toContain("<svg");
      expect(svg).toContain("<path");
      expect(svg).toContain(SVG_EQUATION_DIRECT_COLORS.fill);
      expect(svg).toContain(SVG_EQUATION_DIRECT_COLORS.stroke);
      expect(svg).toContain(SVG_EQUATION_DIRECT_COLORS.glyph);
      expect(svg).toContain(SVG_EQUATION_DIRECT_COLORS.label);
    }
  });

  it("falls back cleanly to unicode on malformed LaTeX or svgLoader rejection", async () => {
    const malformed = await renderEquation("Broken", "\\frac{a", "svg");
    expect(malformed.mode).toBe("unicode");
    if (malformed.mode === "unicode") {
      expect(malformed.text).toContain("Broken");
    }

    const failingLoader = vi.fn().mockRejectedValue(new Error("chunk load failed"));
    const loaderFail = await renderEquation("Sum", "x + y = z", "svg", {
      svgLoader: failingLoader,
    });
    expect(failingLoader).toHaveBeenCalledTimes(1);
    expect(loaderFail.mode).toBe("unicode");
    if (loaderFail.mode === "unicode") {
      expect(loaderFail.text).toContain("x + y = z");
    }
  });
});

describe("themePalette", () => {
  it("exposes verified Reference A pre-inverted logical hexes and direct SVG dark hexes", () => {
    expect(FONT_FAMILY_CODE).toBe(3);
    expect(FONT_FAMILY_SANS).toBe(2);

    expect(getNodeStyle("box")).toMatchObject({
      strokeColor: "#0C3F83",
      backgroundColor: "#D6E4F3",
      textColor: "#050B1C",
    });
    expect(getNodeStyle("code")).toMatchObject({
      strokeColor: "#7F90AC",
      backgroundColor: "#F1F9F8",
      textColor: "#050B1C",
      fontFamily: FONT_FAMILY_CODE,
      fontSize: 14,
      textAlign: "left",
    });
    expect(getNodeStyle("equation")).toMatchObject({
      strokeColor: "#8E47D2",
      backgroundColor: "#EDEAFB",
      textColor: "#050B1C",
      fontFamily: FONT_FAMILY_CODE,
      fontSize: 15,
    });
    expect(getNodeStyle("note")).toMatchObject({
      strokeColor: "#924E00",
      backgroundColor: "#EFE8CF",
      textColor: "#050B1C",
    });
    expect(DARK_MODE_LOGICAL_PALETTE.tableHeader).toMatchObject({
      strokeColor: "#0C3F83",
      backgroundColor: "#C8DBEE",
      textColor: "#050B1C",
    });

    expect(getHighlightStyle("focus")).toMatchObject({
      strokeColor: "#0074BF",
      backgroundColor: "#BFE7FE",
      textColor: "#050B1C",
    });
    expect(getHighlightStyle("warn")).toMatchObject({
      strokeColor: "#E74B4B",
      backgroundColor: "#FFE5DF",
      textColor: "#050B1C",
    });
    expect(getHighlightStyle("success")).toMatchObject({
      strokeColor: "#00742B",
      backgroundColor: "#C2E8D2",
      textColor: "#050B1C",
    });

    expect(SVG_EQUATION_DIRECT_COLORS).toMatchObject({
      fill: "#EDEAFB",
      stroke: "#8E47D2",
      glyph: "#050B1C",
      label: "#4B2B82",
    });
  });
});
