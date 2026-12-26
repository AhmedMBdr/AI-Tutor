import type { EquationRenderMode } from "../types/system";

export type RenderedEquation =
  | {
      mode: "unicode";
      text: string;
    }
  | {
      mode: "svg";
      fileId: string;
      mimeType: "image/svg+xml";
      dataURL: string;
      width: number;
      height: number;
      fallbackText: string;
    };

const SUPERSCRIPT_MAP: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "+": "⁺",
  "-": "⁻",
  "=": "⁼",
  "(": "⁽",
  ")": "⁾",
  "n": "ⁿ",
  "i": "ⁱ",
};

const SUBSCRIPT_MAP: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
  "+": "₊",
  "-": "₋",
  "=": "₌",
  "(": "₍",
  ")": "₎",
  "a": "ₐ",
  "e": "ₑ",
  "h": "ₕ",
  "i": "ᵢ",
  "j": "ⱼ",
  "k": "ₖ",
  "l": "ₗ",
  "m": "ₘ",
  "n": "ₙ",
  "o": "ₒ",
  "p": "ₚ",
  "r": "ᵣ",
  "s": "ₛ",
  "t": "ₜ",
  "u": "ᵤ",
  "v": "ᵥ",
  "x": "ₓ",
};

const COMMAND_SYMBOLS: Record<string, string> = {
  sum: "∑",
  prod: "∏",
  int: "∫",
  times: "×",
  cdot: "·",
  div: "÷",
  pm: "±",
  mp: "∓",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  neq: "≠",
  ne: "≠",
  approx: "≈",
  equiv: "≡",
  in: "∈",
  notin: "∉",
  subset: "⊂",
  subseteq: "⊆",
  cup: "∪",
  cap: "∩",
  infty: "∞",
  rightarrow: "→",
  to: "→",
  leftarrow: "←",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  Leftarrow: "⇐",
  Leftrightarrow: "⇔",
  forall: "∀",
  exists: "∃",
  neg: "¬",
  land: "∧",
  lor: "∨",
  oplus: "⊕",
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ε",
  theta: "θ",
  lambda: "λ",
  mu: "μ",
  pi: "π",
  sigma: "σ",
  tau: "τ",
  phi: "φ",
  omega: "ω",
  Delta: "Δ",
  Sigma: "Σ",
  Theta: "Θ",
  Lambda: "Λ",
  Pi: "Π",
  Phi: "Φ",
  Omega: "Ω",
  log: "log",
  ln: "ln",
  sin: "sin",
  cos: "cos",
  tan: "tan",
  min: "min",
  max: "max",
  mod: "mod",
  bmod: "mod",
};

function readBraceGroup(input: string, openIndex: number): { content: string; endIndex: number } | null {
  if (input[openIndex] !== "{") {
    return null;
  }
  let depth = 0;
  for (let i = openIndex; i < input.length; i += 1) {
    if (input[i] === "{") {
      depth += 1;
    } else if (input[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        return { content: input.slice(openIndex + 1, i), endIndex: i + 1 };
      }
    }
  }
  return null;
}

function replaceCommandWithTwoGroups(
  input: string,
  command: string,
  formatter: (a: string, b: string) => string,
): string {
  let result = input;
  const token = `\\${command}`;
  let idx = result.indexOf(token);
  while (idx !== -1) {
    let cursor = idx + token.length;
    while (cursor < result.length && result[cursor] === " ") cursor += 1;
    const g1 = readBraceGroup(result, cursor);
    if (!g1) break;
    cursor = g1.endIndex;
    while (cursor < result.length && result[cursor] === " ") cursor += 1;
    const g2 = readBraceGroup(result, cursor);
    if (!g2) break;
    const replacement = formatter(
      replaceCommandWithTwoGroups(g1.content, command, formatter),
      replaceCommandWithTwoGroups(g2.content, command, formatter),
    );
    result = result.slice(0, idx) + replacement + result.slice(g2.endIndex);
    idx = result.indexOf(token, idx + replacement.length);
  }
  return result;
}

function replaceCommandWithOneGroup(
  input: string,
  command: string,
  formatter: (a: string) => string,
): string {
  let result = input;
  const token = `\\${command}`;
  let idx = result.indexOf(token);
  while (idx !== -1) {
    let cursor = idx + token.length;
    while (cursor < result.length && result[cursor] === " ") cursor += 1;
    const g1 = readBraceGroup(result, cursor);
    if (!g1) break;
    const replacement = formatter(replaceCommandWithOneGroup(g1.content, command, formatter));
    result = result.slice(0, idx) + replacement + result.slice(g1.endIndex);
    idx = result.indexOf(token, idx + replacement.length);
  }
  return result;
}

function mapScript(value: string, table: Record<string, string>, fallbackPrefix: "^" | "_"): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  let mapped = "";
  for (const ch of trimmed) {
    const sub = table[ch];
    if (!sub) {
      return `${fallbackPrefix}(${trimmed})`;
    }
    mapped += sub;
  }
  return mapped;
}

function wrapFracOperand(part: string): string {
  const trimmed = part.trim();
  if (/^[A-Za-z0-9]+$/.test(trimmed)) {
    return trimmed;
  }
  return `(${trimmed})`;
}

export function formatLatexToUnicode(tex: string): string {
  let out = tex.trim().replace(/^\$\$?|\$\$?$/g, "").trim();

  out = out.replace(/\\(?:left|right)\b/g, "");
  out = out.replace(/\\(?:,|;|:|!|quad|qquad| )/g, " ");

  for (const textCmd of ["text", "mathrm", "mathbf", "mathit", "operatorname"]) {
    out = replaceCommandWithOneGroup(out, textCmd, (inner) => inner);
  }

  out = replaceCommandWithTwoGroups(
    out,
    "frac",
    (num, den) => `${wrapFracOperand(num)}/${wrapFracOperand(den)}`,
  );
  out = replaceCommandWithOneGroup(out, "sqrt", (inner) => `√(${inner})`);

  out = out.replace(/\\([A-Za-z]+)/g, (_match, name: string) => {
    return COMMAND_SYMBOLS[name] ?? name;
  });

  // Handle ^{...} and _{...}
  let cursor = 0;
  let scriptOut = "";
  while (cursor < out.length) {
    const ch = out[cursor];
    if ((ch === "^" || ch === "_") && cursor + 1 < out.length) {
      const table = ch === "^" ? SUPERSCRIPT_MAP : SUBSCRIPT_MAP;
      if (out[cursor + 1] === "{") {
        const grp = readBraceGroup(out, cursor + 1);
        if (grp) {
          scriptOut += mapScript(grp.content, table, ch);
          cursor = grp.endIndex;
          continue;
        }
      } else {
        const nextChar = out[cursor + 1];
        scriptOut += table[nextChar] ?? `${ch}${nextChar}`;
        cursor += 2;
        continue;
      }
    }
    scriptOut += ch;
    cursor += 1;
  }

  return scriptOut.replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

export function renderEquationSync(
  label: string,
  content?: string | null,
): Extract<RenderedEquation, { mode: "unicode" }> {
  const trimmedLabel = label.trim();
  const trimmedContent = content?.trim() ?? "";
  if (!trimmedContent) {
    return { mode: "unicode", text: formatLatexToUnicode(trimmedLabel) };
  }
  const formatted = formatLatexToUnicode(trimmedContent);
  if (!trimmedLabel || trimmedLabel === trimmedContent) {
    return { mode: "unicode", text: formatted };
  }
  return { mode: "unicode", text: `${trimmedLabel}\n${formatted}` };
}

function hashEquationId(seed: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `eq-${(h >>> 0).toString(16).padStart(8, "0")}`;
}

export async function renderEquation(
  label: string,
  content: string | null | undefined,
  mode: EquationRenderMode,
  opts?: { svgLoader?: () => Promise<typeof import("./equationSvg")> },
): Promise<RenderedEquation> {
  const unicodeResult = renderEquationSync(label, content);
  if (mode !== "svg") {
    return unicodeResult;
  }

  const trimmedLabel = label.trim();
  const trimmedContent = content?.trim() ?? "";
  const tex = trimmedContent || trimmedLabel;
  const headerLabel = trimmedContent && trimmedLabel && trimmedLabel !== trimmedContent
    ? trimmedLabel
    : undefined;

  try {
    const svgMod = await (opts?.svgLoader ? opts.svgLoader() : import("./equationSvg"));
    const { dataURL, width, height } = svgMod.renderLatexToSvgCard(tex, headerLabel);
    return {
      mode: "svg",
      fileId: hashEquationId(`${trimmedLabel}\0${tex}`),
      mimeType: "image/svg+xml",
      dataURL,
      width,
      height,
      fallbackText: unicodeResult.text,
    };
  } catch {
    return unicodeResult;
  }
}
