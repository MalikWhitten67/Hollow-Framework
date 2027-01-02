import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { calculateLayout, type LayoutNode, wrapText, type TextWhiteSpace } from "../runtime/layout";
import type { RenderNode } from "../runtime/renderer";
import { setMeasureFn } from "../runtime/measure";
import { parseBoxShadow, parseCssColor } from "../runtime/shadow";
import { parseTransform, parseTransformOrigin } from "../runtime/transform";
import { parseTransition, parseTransitionStyle, parseTransitionTime, parseTransitionTiming } from "../runtime/transitions";
import { matchMediaQuery } from "../runtime/responsive";
import { createRng, type Rng } from "./helpers/random";

// Seeded fuzz tests for the TypeScript-side parsers and the layout engine.
// Every case is deterministic: a failure prints the seed so it can be
// replayed by setting FUZZ_SEED to that number.

const BASE_SEED = Number(process.env.FUZZ_SEED ?? 0x5eed) >>> 0;

beforeAll(() => {
  setMeasureFn((text, size) => text.length * size * 0.6);
});
afterAll(() => {
  setMeasureFn(null);
});

const TOKENS = [
  "0", "1", "12", "-4", "3.5", "50%", "100%", "auto", "none", "px", "em", "rem", "vw", "vh", "deg", "rad", "turn",
  "calc(", "var(--x)", "rgb(", "rgba(", "hsl(", "#", "#fff", "#11223344", "red", "transparent", "currentColor",
  "translate(", "scale(", "rotate(", "skew(", "matrix(", ")", ",", " ", "\t", "\n", ";", ":", "/", "*", "+", "-",
  "all", "ease", "linear", "cubic-bezier(", "steps(", "infinite", "important", "url(", "&", "<", ">", "'", '"',
];

function randomTokenString(rng: Rng, maxTokens: number, extra: string[] = []): string {
  const pool = extra.length ? TOKENS.concat(extra) : TOKENS;
  const count = rng.int(0, maxTokens);
  let out = "";
  for (let i = 0; i < count; i++) out += rng.pick(pool);
  return out;
}

function randomBytes(rng: Rng, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(rng.int(0, 255) === 0 ? 32 : rng.int(1, 126));
  return out;
}

function assertFiniteNumber(value: unknown, label: string): void {
  expect(typeof value, label + " is a number").toBe("number");
  expect(Number.isFinite(value as number), label + " is finite: " + value).toBe(true);
}

describe("fuzz: CSS value parsers", () => {
  test("parseCssColor is total and returns valid RGBA channels", () => {
    const rng = createRng(BASE_SEED + 1);
    for (let i = 0; i < 3000; i++) {
      const input = randomTokenString(rng, 12);
      const parsed = parseCssColor(input);
      if (parsed === null) continue;
      for (const key of ["r", "g", "b", "a"] as const) {
        const channel = parsed[key];
        expect(Number.isFinite(channel), "channel " + key + " of " + JSON.stringify(input)).toBe(true);
        expect(channel).toBeGreaterThanOrEqual(0);
        expect(channel).toBeLessThanOrEqual(255);
      }
    }
  });

  test("parseCssColor accepts every well-formed color form", () => {
    const rng = createRng(BASE_SEED + 2);
    const forms = [
      () => "#" + rng.int(0, 0xffffff).toString(16).padStart(6, "0"),
      () => "rgb(" + rng.int(0, 255) + ", " + rng.int(0, 255) + ", " + rng.int(0, 255) + ")",
      () => "rgba(" + rng.int(0, 255) + "," + rng.int(0, 255) + "," + rng.int(0, 255) + "," + rng.float(0, 1).toFixed(2) + ")",
      () => "hsl(" + rng.int(0, 360) + ", " + rng.int(0, 100) + "%, " + rng.int(0, 100) + "%)",
      () => "#" + rng.int(0, 0xffff).toString(16).padStart(4, "0"),
    ];
    for (let i = 0; i < 500; i++) {
      const input = rng.pick(forms)();
      expect(parseCssColor(input), "color " + input).not.toBeNull();
    }
  });

  test("parseBoxShadow is total and yields finite non-negative layers", () => {
    const rng = createRng(BASE_SEED + 3);
    const extras = ["inset", "px", "red", "rgba(0,0,0,0.5)", "0", "4", "8", "12", "-2", ",", " "];
    for (let i = 0; i < 1500; i++) {
      const input = i % 3 === 0 ? randomBytes(rng, rng.int(0, 40)) : randomTokenString(rng, 16, extras);
      const layers = parseBoxShadow(input);
      expect(Array.isArray(layers)).toBe(true);
      for (const layer of layers) {
        assertFiniteNumber(layer.offsetX, "shadow offsetX");
        assertFiniteNumber(layer.offsetY, "shadow offsetY");
        assertFiniteNumber(layer.blur, "shadow blur");
        assertFiniteNumber(layer.spread, "shadow spread");
        expect(layer.blur).toBeGreaterThanOrEqual(0);
        expect(layer.spread).toBeGreaterThanOrEqual(0);
      }
    }
  });

  test("parseTransform / parseTransformOrigin never throw and stay finite", () => {
    const rng = createRng(BASE_SEED + 4);
    for (let i = 0; i < 2500; i++) {
      const input = randomTokenString(rng, 14);
      const size = { width: rng.int(0, 400), height: rng.int(0, 400) };
      const matrix = parseTransform(input, size);
      if (matrix !== null) {
        for (const key of ["a", "b", "c", "d", "e", "f"] as const) {
          assertFiniteNumber(matrix[key], "transform " + key + " of " + JSON.stringify(input));
        }
      }
      const origin = parseTransformOrigin(input, size.width, size.height);
      assertFiniteNumber(origin.x, "origin x of " + JSON.stringify(input));
      assertFiniteNumber(origin.y, "origin y of " + JSON.stringify(input));
    }
  });

  test("transition parsers are total and produce non-negative finite times", () => {
    const rng = createRng(BASE_SEED + 5);
    for (let i = 0; i < 2000; i++) {
      const input = randomTokenString(rng, 16, ["opacity", "transform", "background-color", "120ms", "0.35s", "ease-in", "ease-out", "400ms"]);
      const specs = parseTransition(input);
      expect(Array.isArray(specs)).toBe(true);
      for (const spec of specs) {
        expect(typeof spec.property).toBe("string");
        assertFiniteNumber(spec.duration, "duration");
        assertFiniteNumber(spec.delay, "delay");
        expect(spec.duration).toBeGreaterThanOrEqual(0);
        expect(spec.delay).toBeGreaterThanOrEqual(0);
      }
      parseTransitionStyle({ transition: input, transitionDuration: input, transitionDelay: input, transitionTimingFunction: input });
      // Times may be negative (negative transition-delay is valid CSS); they must stay finite.
      const time = parseTransitionTime(input);
      if (time !== null) assertFiniteNumber(time, "transition time");
      parseTransitionTiming(input);
    }
  });

  test("matchMediaQuery is total for random queries", () => {
    const rng = createRng(BASE_SEED + 6);
    for (let i = 0; i < 2000; i++) {
      const input = randomTokenString(rng, 18, ["min-width", "max-width", "prefers-color-scheme", "dark", "light", "screen", "print", "and", "not", "only", "800px", "600px", "(min-width: 600px)", "orientation", "landscape"]);
      const result = matchMediaQuery(input, { width: rng.int(0, 1600), height: rng.int(0, 1000) });
      expect(typeof result).toBe("boolean");
    }
  });

  test("wrapText is total for random text, widths and white-space modes", () => {
    const rng = createRng(BASE_SEED + 7);
    const modes: TextWhiteSpace[] = ["normal", "nowrap", "pre", "pre-wrap", "pre-line"];
    const words = ["alpha", "b", "supercalifragilistic", "tab\there", "line\nbreak", "  ", "çà", "日本語", "x-y_z", "0"];
    for (let i = 0; i < 1200; i++) {
      const parts: string[] = [];
      const count = rng.int(0, 8);
      for (let k = 0; k < count; k++) parts.push(rng.pick(words));
      const text = parts.join(rng.pick([" ", "  ", "\n", ""]));
      const width = rng.float(1, 400);
      const fontSize = rng.float(6, 48);
      const mode = rng.pick(modes);
      const result = wrapText(text, width, fontSize, mode);
      expect(typeof result).toBe("string");
      // pre preserves the text; every other mode must not emit NaN/undefined artefacts.
      if (mode === "pre") expect(result).toBe(text);
      expect(result.includes("NaN")).toBe(false);
      expect(result.includes("undefined")).toBe(false);
    }
  });
});

// LayoutStyle is the typed layout contract (numeric lengths and enum strings);
// CSS strings/percentages are normalized by the native CSS engine before they
// reach the layout engine, so the fuzz generator only emits typed values.
const SIZES = [0, 1, 4, 8, 12, 16, 24, 32, 48, 64, 100, 160, 240];
const OFFSETS = [-40, -8, -1, 0, 1, 4, 8, 12, 16, 24, 32];
const FLEX_DIRECTIONS = ["row", "column", "row-reverse", "column-reverse"];
const ALIGNMENTS = ["flex-start", "center", "flex-end", "stretch"];
const JUSTIFY = ["flex-start", "center", "flex-end", "space-between", "space-around"];
const OVERFLOWS = ["visible", "hidden", "auto", "scroll"];
const POSITIONS = ["relative", "absolute", "fixed"];
const TEXTS = ["", "hello", "a very long sentence that should wrap across several lines", "日本語テキスト", "word ".repeat(12)];

function randomStyle(rng: Rng): Record<string, unknown> {
  const style: Record<string, unknown> = {};
  if (rng.chance(0.7)) style.width = rng.pick(SIZES);
  if (rng.chance(0.7)) style.height = rng.pick(SIZES);
  if (rng.chance(0.3)) style.minWidth = rng.pick(SIZES);
  if (rng.chance(0.3)) style.maxWidth = rng.pick([...SIZES, 320]);
  if (rng.chance(0.3)) style.minHeight = rng.pick(SIZES);
  if (rng.chance(0.3)) style.maxHeight = rng.pick([...SIZES, 320]);
  if (rng.chance(0.4)) style.flexDirection = rng.pick(FLEX_DIRECTIONS);
  if (rng.chance(0.3)) style.alignItems = rng.pick(ALIGNMENTS);
  if (rng.chance(0.3)) style.justifyContent = rng.pick(JUSTIFY);
  if (rng.chance(0.3)) style.gap = rng.int(0, 16);
  if (rng.chance(0.3)) style.padding = rng.int(0, 16);
  if (rng.chance(0.25)) style.margin = rng.int(0, 12);
  if (rng.chance(0.25)) style.flex = rng.pick(["none", "1", 1, 2, 3]);
  if (rng.chance(0.25)) style.flexShrink = rng.int(0, 3);
  if (rng.chance(0.2)) style.flexBasis = rng.pick(["auto", "content", rng.int(0, 80)]);
  if (rng.chance(0.25)) style.display = rng.pick(["flex", "none", "contents"]);
  if (rng.chance(0.25)) style.overflow = rng.pick(OVERFLOWS);
  if (rng.chance(0.25)) {
    style.position = rng.pick(POSITIONS);
    if (rng.chance(0.6)) style.top = rng.pick(OFFSETS);
    if (rng.chance(0.6)) style.left = rng.pick(OFFSETS);
    if (rng.chance(0.2)) style.right = rng.pick(OFFSETS);
    if (rng.chance(0.2)) style.bottom = rng.pick(OFFSETS);
    if (rng.chance(0.4)) style.zIndex = rng.int(-2, 10);
  }
  if (rng.chance(0.2)) style.borderRadius = rng.int(0, 24);
  if (rng.chance(0.2)) style.borderWidth = rng.int(0, 6);
  if (rng.chance(0.2)) style.aspectRatio = rng.pick([1, 1.5, 16 / 9, 0.5]);
  if (rng.chance(0.2)) style.fontSize = rng.int(8, 36);
  if (rng.chance(0.15)) style.whiteSpace = rng.pick(["normal", "nowrap", "pre", "pre-wrap", "pre-line"]);
  if (rng.chance(0.15)) style.textOverflow = rng.pick(["clip", "ellipsis"]);
  if (rng.chance(0.15)) style.transform = rng.pick(["translate(4px, 2px)", "rotate(15deg)", "scale(1.2)", "matrix(1, 0, 0, 1, 3, 4)", "none"]);
  if (rng.chance(0.15)) style.visibility = rng.pick(["visible", "hidden"]);
  return style;
}

function randomTree(rng: Rng, depth: number, labels: { n: number }): RenderNode {
  const style = randomStyle(rng);
  const children: RenderNode[] = [];
  if (depth > 0) {
    const count = rng.int(0, 5);
    for (let i = 0; i < count; i++) {
      if (rng.chance(0.25)) children.push({ type: "text", props: { style: { color: "#111111", fontSize: rng.int(8, 24) } }, children: [rng.pick(TEXTS)] });
      else children.push(randomTree(rng, depth - 1, labels));
    }
  }
  const props: Record<string, unknown> = { id: "f" + labels.n++, style };
  if (rng.chance(0.1)) props.onClick = () => {};
  return { type: rng.pick(["box", "row", "column", "div", "span"]), props, children };
}

function collect(nodes: LayoutNode[], out: LayoutNode[] = []): LayoutNode[] {
  for (const node of nodes) {
    out.push(node);
    collect(node.children, out);
  }
  return out;
}

describe("fuzz: layout engine", () => {
  test("random trees with random styles never throw and always produce finite, non-negative geometry", () => {
    const rng = createRng(BASE_SEED + 100);
    for (let caseIndex = 0; caseIndex < 160; caseIndex++) {
      const seed = (BASE_SEED + 100 + caseIndex) >>> 0;
      const caseRng = createRng(seed);
      const context = "seed " + seed;
      const tree = randomTree(caseRng, 4, { n: 0 });
      const width = caseRng.int(40, 900);
      const height = caseRng.int(40, 700);
      let layout: LayoutNode[];
      try {
        layout = calculateLayout([tree], width);
      } catch (error) {
        throw new Error(context + " threw: " + (error instanceof Error ? error.message : String(error)));
      }
      for (const node of collect(layout)) {
        for (const key of ["x", "y", "width", "height"] as const) {
          if (!Number.isFinite(node[key])) throw new Error(context + " non-finite " + key + " on " + node.type);
          if (node[key] < -1e-6 && (key === "width" || key === "height")) {
            throw new Error(context + " negative " + key + " (" + node[key] + ") on " + node.type);
          }
        }
        if (node.height < 0 || node.width < 0) throw new Error(context + " negative size on " + node.type);
      }
      // Same tree laid out twice gives identical geometry.
      const again = collect(calculateLayout([tree], width));
      const first = collect(layout);
      if (again.length !== first.length) throw new Error(context + " unstable node count");
      for (let i = 0; i < first.length; i++) {
        if (again[i].x !== first[i].x || again[i].y !== first[i].y || again[i].width !== first[i].width || again[i].height !== first[i].height) {
          throw new Error(context + " non-deterministic layout at node " + i);
        }
      }
      void height;
    }
  });

  test("min/max constraints clamp child widths inside their row", () => {
    for (let caseIndex = 0; caseIndex < 120; caseIndex++) {
      const seed = (BASE_SEED + 200 + caseIndex) >>> 0;
      const rng = createRng(seed);
      const parentWidth = rng.int(120, 800);
      const minWidth = rng.int(0, 120);
      const maxWidth = minWidth + rng.int(0, 200);
      const requested = rng.int(0, 300);
      const tree: RenderNode = {
        type: "box",
        props: { style: { width: parentWidth, flexDirection: "row" } },
        children: [
          { type: "box", props: { style: { width: requested, minWidth, maxWidth, height: 20 } }, children: [] },
        ],
      };
      const [parent] = calculateLayout([tree], parentWidth + 100);
      const child = parent.children[0];
      // Clamped to [minWidth, maxWidth], then shrunk to fit the row when it overflows.
      const expected = Math.min(Math.max(requested, minWidth), maxWidth, parentWidth);
      expect(child.width, "seed " + seed + " clamped width").toBeCloseTo(expected, 4);
      expect(Number.isFinite(child.x), "seed " + seed + " finite x").toBe(true);
      expect(child.height, "seed " + seed + " height").toBeGreaterThanOrEqual(0);
    }
  });
});
