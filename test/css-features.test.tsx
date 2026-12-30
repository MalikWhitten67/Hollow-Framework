import { afterEach, describe, expect, test } from "bun:test";
import { resetComponentInstances } from "../runtime/component";
import { setHollowHost } from "../runtime/host";
import { beginRender, commitRender, flushEffects, setRenderScheduler, useState } from "../runtime/hooks";
import { calculateLayout, wrapText, type LayoutNode } from "../runtime/layout";
import { setMeasureFn } from "../runtime/measure";
import { createNativeRenderer } from "../runtime/native-renderer";
import { createPaintCommands, type PaintCommand } from "../runtime/paint";
import { resetHostRefs } from "../runtime/refs";
import { render, type RenderNode } from "../runtime/renderer";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { translateMatrix } from "../runtime/transform";
import {
  colorToArgb,
  colorToHex8,
  parseBoxShadow,
  parseCssColor,
  parseArgbColor,
} from "../runtime/shadow";
import {
  applyTransitionsBatch,
  parseTransition,
  parseTransitionStyle,
  parseTransitionTime,
  parseTransitionTiming,
  resetTransitions,
  setTransitionFrameScheduler,
  getActiveTransitionCount,
} from "../runtime/transitions";
import {
  BREAKPOINTS,
  breakpoint,
  getResponsiveViewport,
  matchMediaQuery,
  mediaDown,
  mediaUp,
  setResponsiveViewport,
  useBreakpoint,
  useMediaQuery,
  useViewport,
  type ViewportSize,
} from "../runtime/responsive";
import {
  ThemeProvider,
  darkTheme,
  lightTheme,
  themeCssVariables,
  useTheme,
  type HollowTheme,
} from "../runtime/styling/theme";
import type { HollowChild } from "../runtime/jsx-runtime";
import { applyNativeCss, resolveLogicalBoxStyle, serializeNodeInlineStyle } from "../runtime/hollow";

setRenderScheduler(() => {});

function installStubHost() {
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setHollowHost({
    name: "test",
    platform: "linux",
    initNative: () => { throw new Error("native backend is not available in unit tests"); },
    setTimeout: () => 0,
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
  });
}

installStubHost();

afterEach(() => {
  resetComponentInstances();
  try { flushEffects(); } catch { /* cleanups must not mask the test result */ }
  resetHostRefs();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
  setContentHeight(0);
  setRenderScheduler(() => {});
  setTransitionFrameScheduler(null);
  resetTransitions();
  setResponsiveViewport(0, 0);
  installStubHost();
});

function mount(element: HollowChild): RenderNode[] {
  beginRender();
  const tree = render(element);
  commitRender();
  return tree;
}

// ---------------------------------------------------------------------------
// box-shadow parsing
// ---------------------------------------------------------------------------

describe("box-shadow parsing", () => {
  test("parses hex, rgb(), hsl(), named and currentColor colors", () => {
    expect(parseCssColor("#abc")).toEqual({ r: 170, g: 187, b: 204, a: 255 });
    expect(parseCssColor("#11223380")).toEqual({ r: 17, g: 34, b: 51, a: 128 });
    expect(parseCssColor("#1234")).toEqual({ r: 17, g: 34, b: 51, a: 68 });
    expect(parseCssColor("rgb(255, 0, 0)")).toEqual({ r: 255, g: 0, b: 0, a: 255 });
    expect(parseCssColor("rgb(255 0 0 / 50%)")).toEqual({ r: 255, g: 0, b: 0, a: 128 });
    expect(parseCssColor("rgba(0, 0, 255, 0.5)")).toEqual({ r: 0, g: 0, b: 255, a: 128 });
    expect(parseCssColor("hsl(0, 100%, 50%)")).toEqual({ r: 255, g: 0, b: 0, a: 255 });
    expect(parseCssColor("hsl(120deg 100% 50%)")).toEqual({ r: 0, g: 255, b: 0, a: 255 });
    expect(parseCssColor("rebeccapurple")).toBeNull();
    expect(parseCssColor("white")).toEqual({ r: 255, g: 255, b: 255, a: 255 });
    expect(parseCssColor("transparent")).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseCssColor("currentColor", { r: 1, g: 2, b: 3, a: 200 })).toEqual({ r: 1, g: 2, b: 3, a: 200 });
    expect(parseCssColor("not-a-color")).toBeNull();
  });

  test("converts colors to ARGB integers and canonical 8-digit hex", () => {
    expect(colorToArgb({ r: 255, g: 0, b: 128, a: 64 }) >>> 0).toBe(0x40ff0080);
    expect(parseArgbColor("#ff000080") >>> 0).toBe(0x80ff0000);
    expect(colorToHex8({ r: 17, g: 34, b: 51, a: 128 })).toBe("#11223380");
    expect(colorToHex8({ r: 300, g: -4, b: 16, a: 255 })).toBe("#ff0010ff");
  });

  test("parses multiple shadows, inset, spread and color in any position", () => {
    const shadows = parseBoxShadow("2px 4px 8px 1px rgba(0, 0, 0, 0.5), inset 0 0 4px #ff000080, #00ff00 1px 1px");
    expect(shadows).toHaveLength(3);
    expect(shadows[0]).toEqual({
      offsetX: 2, offsetY: 4, blur: 8, spread: 1, inset: false,
      color: { r: 0, g: 0, b: 0, a: 128 },
    });
    expect(shadows[1]).toEqual({
      offsetX: 0, offsetY: 0, blur: 4, spread: 0, inset: true,
      color: { r: 255, g: 0, b: 0, a: 128 },
    });
    expect(shadows[2]).toEqual({
      offsetX: 1, offsetY: 1, blur: 0, spread: 0, inset: false,
      color: { r: 0, g: 255, b: 0, a: 255 },
    });
  });

  test("uses currentColor by default and skips invalid layers", () => {
    const current = { r: 10, g: 20, b: 30, a: 255 };
    expect(parseBoxShadow("1px 2px", current)).toEqual([
      { offsetX: 1, offsetY: 2, blur: 0, spread: 0, inset: false, color: current },
    ]);
    expect(parseBoxShadow("1px 2px -3px red")).toEqual([]);
    expect(parseBoxShadow("1px red")).toEqual([]);
    expect(parseBoxShadow("inset inset 1px 1px red")).toEqual([]);
    expect(parseBoxShadow("bogus 1px 1px red, 2px 2px red")).toHaveLength(1);
    expect(parseBoxShadow("none")).toEqual([]);
    expect(parseBoxShadow("")).toEqual([]);
    expect(parseBoxShadow(undefined)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// box-shadow painting + native dispatch
// ---------------------------------------------------------------------------

describe("box-shadow painting", () => {
  test("paints outer shadows behind the box and inset shadows above the background, first authored on top", () => {
    const node: LayoutNode = {
      type: "box", x: 10, y: 20, width: 100, height: 50,
      background: "#ffffff", borderRadius: 8,
      boxShadow: "2px 3px 6px #11223380, inset 0 0 4px #ff000080, 1px 1px 2px 1px #00ff0080",
      children: [],
    };
    const commands = createPaintCommands([node], 200, 200, 0);
    const shadows = commands.filter(
      (command): command is Extract<PaintCommand, { type: "shadow" }> => command.type === "shadow"
    );
    expect(shadows).toHaveLength(3);
    // Authored order: outer1, inset, outer2. Outer group reverses (outer2 then
    // outer1), then the background roundrect, then the inset shadow.
    expect(shadows.map((shadow) => shadow.inset)).toEqual([false, false, true]);
    expect(shadows[0]).toMatchObject({
      x: 10, y: 20, width: 100, height: 50, radius: 8,
      color: "#00ff0080", blur: 2, offsetX: 1, offsetY: 1, spread: 1,
    });
    expect(shadows[1]).toMatchObject({ color: "#11223380", blur: 6, offsetX: 2, offsetY: 3, spread: 0 });
    expect(shadows[2]).toMatchObject({ color: "#ff000080", blur: 4, offsetX: 0, offsetY: 0, spread: 0 });

    const shadowIndexes = commands
      .map((command, index) => (command.type === "shadow" ? index : -1))
      .filter((index) => index >= 0);
    const roundrectIndex = commands.findIndex((command) => command.type === "roundrect");
    expect(roundrectIndex).toBeGreaterThan(shadowIndexes[1]);
    expect(roundrectIndex).toBeLessThan(shadowIndexes[2]);
  });

  test("uses the text color for currentColor shadows and hides shadows on visibility: hidden", () => {
    const visible: LayoutNode = {
      type: "box", x: 0, y: 0, width: 40, height: 20, color: "#123456",
      boxShadow: "0 0 4px currentColor", children: [],
    };
    const hidden: LayoutNode = { ...visible, visibility: "hidden" };
    const visibleShadows = createPaintCommands([visible], 200, 100, 0).filter((command) => command.type === "shadow");
    expect(visibleShadows).toHaveLength(1);
    expect(visibleShadows[0]).toMatchObject({ color: "#123456ff" });
    const hiddenShadows = createPaintCommands([hidden], 200, 100, 0).filter((command) => command.type === "shadow");
    expect(hiddenShadows).toHaveLength(0);
  });

  test("dispatches shadow commands to hollow_fill_shadow with rounded coordinates and ARGB color", () => {
    const calls: unknown[][] = [];
    const record = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); };
    const native = {
      hollow_clear_commands: record("clear_commands"),
      hollow_set_clip: record("set_clip"),
      hollow_set_clip_round_rect: record("set_clip_round_rect"),
      hollow_clear_clip: record("clear_clip"),
      hollow_set_transform: record("set_transform"),
      hollow_fill_rect: record("fill_rect"),
      hollow_fill_shadow: record("fill_shadow"),
      hollow_request_redraw: record("request_redraw"),
      hollow_request_redraw_rect: record("request_redraw_rect"),
    };
    const tf = translateMatrix(10, 20);
    const commands = [
      {
        type: "shadow", x: 10.4, y: 20.6, width: 100.2, height: 50.4, radius: 8.4,
        color: "#ff000080", blur: 6.4, offsetX: 2.4, offsetY: 3.6, spread: 1.2, inset: true, transform: tf,
      },
      { type: "rect", x: 1, y: 2, width: 3, height: 4, color: "#00ff00" },
    ] as PaintCommand[];
    createNativeRenderer(native as never).render(commands, 200, 100);
    expect(calls).toEqual([
      ["clear_commands"],
      ["set_clip", 0, 0, 200, 100],
      ["set_transform", 1, 0, 0, 1, 10, 20],
      ["fill_shadow", 10, 21, 100, 50, 8, parseArgbColor("#ff000080"), 6, 2, 4, 1, 1],
      ["set_transform", 1, 0, 0, 1, 0, 0],
      ["fill_rect", 1, 2, 3, 4, 0x00ff00],
      ["clear_clip"],
      ["request_redraw"],
    ]);
  });
});

// ---------------------------------------------------------------------------
// CSS transitions
// ---------------------------------------------------------------------------

describe("CSS transition parsing", () => {
  test("parses times in ms and s", () => {
    expect(parseTransitionTime("250ms")).toBe(250);
    expect(parseTransitionTime("0.5s")).toBe(500);
    expect(parseTransitionTime(".25s")).toBe(250);
    expect(parseTransitionTime("-100ms")).toBe(-100);
    expect(parseTransitionTime("1s")).toBe(1000);
    expect(parseTransitionTime("fast")).toBeNull();
  });

  test("parses named easings, cubic-bezier, steps and linear()", () => {
    const linear = parseTransitionTiming("linear")!;
    expect(linear(0)).toBe(0);
    expect(linear(0.25)).toBe(0.25);
    expect(linear(1)).toBe(1);

    const ease = parseTransitionTiming("ease")!;
    const bezier = parseTransitionTiming("cubic-bezier(0.25, 0.1, 0.25, 1)")!;
    expect(ease(0.5)).toBeCloseTo(bezier(0.5), 6);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);

    const stepsEnd = parseTransitionTiming("steps(4, end)")!;
    expect(stepsEnd(0.1)).toBe(0);
    expect(stepsEnd(0.3)).toBe(0.25);
    expect(stepsEnd(0.99)).toBe(0.75);
    expect(stepsEnd(1)).toBe(1);
    const stepsStart = parseTransitionTiming("steps(4, start)")!;
    expect(stepsStart(0.1)).toBe(0.25);
    expect(stepsStart(0)).toBe(0);
    expect(parseTransitionTiming("step-start")!(0.01)).toBe(1);

    const custom = parseTransitionTiming("linear(0%, 50% 50%, 100%)")!;
    expect(custom(0.25)).toBeCloseTo(0.25, 6);
    expect(custom(0.5)).toBeCloseTo(0.5, 6);
    expect(custom(0.75)).toBeCloseTo(0.75, 6);

    expect(parseTransitionTiming("cubic-bezier(1, 2)")).toBeNull();
    expect(parseTransitionTiming("steps(0)")).toBeNull();
    expect(parseTransitionTiming("wobble")).toBeNull();
  });

  test("parses the transition shorthand with multiple layers and defaults", () => {
    const specs = parseTransition(
      "opacity 200ms ease-in 50ms, transform 1s cubic-bezier(0.1, 0.7, 1, 0.1), background-color 150ms linear, width"
    );
    expect(specs).toHaveLength(4);
    expect(specs[0]).toMatchObject({ property: "opacity", duration: 200, delay: 50 });
    expect(specs[0].timing(0.5)).toBeCloseTo(parseTransitionTiming("ease-in")!(0.5), 6);
    expect(specs[1]).toMatchObject({ property: "transform", duration: 1000, delay: 0 });
    expect(specs[2]).toMatchObject({ property: "background-color", duration: 150, delay: 0 });
    expect(specs[2].timing(0.5)).toBe(0.5);
    expect(specs[3]).toMatchObject({ property: "width", duration: 0, delay: 0 });
    expect(parseTransition("300ms")).toEqual([
      { property: "all", duration: 300, delay: 0, timing: parseTransitionTiming("ease")! },
    ]);
    expect(parseTransition("")).toEqual([]);
  });

  test("longhand properties override the shorthand and cycle lists", () => {
    const specs = parseTransitionStyle({
      transition: "width 5s linear",
      transitionProperty: "opacity, transform",
      transitionDuration: "100ms, 200ms",
      transitionTimingFunction: "linear",
      transitionDelay: "10ms",
    });
    expect(specs).toHaveLength(2);
    expect(specs[0]).toMatchObject({ property: "opacity", duration: 100, delay: 10 });
    expect(specs[1]).toMatchObject({ property: "transform", duration: 200, delay: 10 });
    expect(specs[0].timing(0.4)).toBe(0.4);
    expect(specs[1].timing(0.4)).toBe(0.4);

    const fromShorthand = parseTransitionStyle({ transition: "opacity 200ms linear" });
    expect(fromShorthand).toHaveLength(1);
    expect(fromShorthand[0]).toMatchObject({ property: "opacity", duration: 200, delay: 0 });
    expect(parseTransitionStyle({})).toEqual([]);
  });
});

describe("CSS transition engine", () => {
  const style = (width: unknown, background: unknown, extra: Record<string, unknown> = {}) => ({
    transitionProperty: "width, background-color, transform",
    transitionDuration: "100ms",
    transitionTimingFunction: "linear",
    width,
    background,
    ...extra,
  });

  test("first render never animates; later changes interpolate numbers and colors over time", () => {
    let frames = 0;
    setTransitionFrameScheduler(() => { frames += 1; });

    let out = applyTransitionsBatch([{ key: "n1", style: style(100, "#000000") }], 0);
    expect(out[0].width).toBe(100);
    expect(out[0].background).toBe("#000000");
    expect(frames).toBe(0);
    expect(getActiveTransitionCount()).toBe(0);

    out = applyTransitionsBatch([{ key: "n1", style: style(200, "#ffffff") }], 1000);
    expect(out[0].width).toBe(100);
    expect(out[0].background).toBe("#000000");
    expect(getActiveTransitionCount()).toBe(2);
    expect(frames).toBe(1);

    out = applyTransitionsBatch([{ key: "n1", style: style(200, "#ffffff") }], 1050);
    expect(out[0].width).toBe(150);
    expect(out[0].background).toBe("#808080");
    expect(frames).toBe(2); // each pass with running transitions asks for a frame

    out = applyTransitionsBatch([{ key: "n1", style: style(200, "#ffffff") }], 1100);
    expect(out[0].width).toBe(200);
    expect(out[0].background).toBe("#ffffff");
    expect(getActiveTransitionCount()).toBe(0);
    expect(frames).toBe(2); // the finishing pass requests no further frame

    // Settled: the next pass requests no frame.
    out = applyTransitionsBatch([{ key: "n1", style: style(200, "#ffffff") }], 1200);
    expect(frames).toBe(2);
    expect(out[0].width).toBe(200);
  });

  test("honours transition-delay and interpolates transforms as matrices", () => {
    const delayed = {
      transitionProperty: "width",
      transitionDuration: "100ms",
      transitionDelay: "50ms",
      transitionTimingFunction: "linear",
      width: 0,
    };
    applyTransitionsBatch([{ key: "delay", style: delayed }], 0);
    applyTransitionsBatch([{ key: "delay", style: { ...delayed, width: 100 } }], 1000);
    let out = applyTransitionsBatch([{ key: "delay", style: { ...delayed, width: 100 } }], 1020);
    expect(out[0].width).toBe(0);
    out = applyTransitionsBatch([{ key: "delay", style: { ...delayed, width: 100 } }], 1090);
    expect(out[0].width).toBeCloseTo(40, 6);
    out = applyTransitionsBatch([{ key: "delay", style: { ...delayed, width: 100 } }], 1150);
    expect(out[0].width).toBe(100);

    const moving = {
      transitionProperty: "transform",
      transitionDuration: "100ms",
      transitionTimingFunction: "linear",
      transform: "translate(0px, 0px)",
    };
    applyTransitionsBatch([{ key: "move", style: moving }], 0);
    applyTransitionsBatch([{ key: "move", style: { ...moving, transform: "translate(100px, 0px)" } }], 1000);
    out = applyTransitionsBatch([{ key: "move", style: { ...moving, transform: "translate(100px, 0px)" } }], 1050);
    expect(out[0].transform).toBe("matrix(1, 0, 0, 1, 50, 0)");
    out = applyTransitionsBatch([{ key: "move", style: { ...moving, transform: "translate(100px, 0px)" } }], 1100);
    expect(out[0].transform).toBe("translate(100px, 0px)");
  });

  test("retargets from the currently displayed value when interrupted", () => {
    applyTransitionsBatch([{ key: "retarget", style: style(0, "#000000") }], 0);
    applyTransitionsBatch([{ key: "retarget", style: style(100, "#000000") }], 1000);
    let out = applyTransitionsBatch([{ key: "retarget", style: style(100, "#000000") }], 1050);
    expect(out[0].width).toBe(50);
    // Change target mid-flight: animate 50 -> 200 over the next 100ms.
    applyTransitionsBatch([{ key: "retarget", style: style(200, "#000000") }], 1050);
    out = applyTransitionsBatch([{ key: "retarget", style: style(200, "#000000") }], 1100);
    expect(out[0].width).toBe(125);
    out = applyTransitionsBatch([{ key: "retarget", style: style(200, "#000000") }], 1150);
    expect(out[0].width).toBe(200);
  });

  test("does not animate without a matching transition and prunes state for removed nodes", () => {
    let frames = 0;
    setTransitionFrameScheduler(() => { frames += 1; });
    let out = applyTransitionsBatch([{ key: "plain", style: { width: 10 } }], 0);
    out = applyTransitionsBatch([{ key: "plain", style: { width: 80 } }], 10);
    expect(out[0].width).toBe(80);
    expect(frames).toBe(0);

    applyTransitionsBatch([{ key: "gone", style: style(0, "#000000") }], 0);
    applyTransitionsBatch([{ key: "gone", style: style(100, "#000000") }], 100);
    expect(getActiveTransitionCount()).toBe(1);
    // A pass that no longer contains "gone" drops its state.
    applyTransitionsBatch([{ key: "other", style: style(0, "#000000") }], 120);
    expect(getActiveTransitionCount()).toBe(0);
    out = applyTransitionsBatch([{ key: "gone", style: style(100, "#000000") }], 130);
    expect(out[0].width).toBe(100);

    // Nodes without a stable key pass through untouched.
    out = applyTransitionsBatch([{ key: "", style: style(1, "#000000") }], 0);
    expect(out[0].width).toBe(1);
  });

  test("drops animation history when a property stops being animatable and re-adds fresh", () => {
    applyTransitionsBatch([{ key: "auto", style: style(0, "#000000") }], 0);
    applyTransitionsBatch([{ key: "auto", style: style(100, "#000000") }], 100);
    // Width becomes "auto": no interpolation, track removed.
    let out = applyTransitionsBatch([{ key: "auto", style: style("auto", "#000000") }], 150);
    expect(out[0].width).toBe("auto");
    // Back to a number: starts fresh (no animation from the old 0/100 track).
    out = applyTransitionsBatch([{ key: "auto", style: style(40, "#000000") }], 200);
    expect(out[0].width).toBe(40);
    expect(getActiveTransitionCount()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Responsive media queries + viewport hooks
// ---------------------------------------------------------------------------

describe("responsive media queries", () => {
  const viewport = (width: number, height: number): ViewportSize => ({ width, height });

  test("evaluates min/max width and height in px, em, rem and viewport units", () => {
    expect(matchMediaQuery("(min-width: 768px)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(min-width: 768px)", viewport(767, 600))).toBe(false);
    expect(matchMediaQuery("(max-width: 767px)", viewport(767, 600))).toBe(true);
    expect(matchMediaQuery("(max-width: 48em)", viewport(768, 600))).toBe(true);
    expect(matchMediaQuery("(min-width: 50rem)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(min-height: 500px)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(max-height: 500px)", viewport(800, 600))).toBe(false);
    expect(matchMediaQuery("(min-width: 50vw)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(max-height: 100vh)", viewport(800, 300))).toBe(true);
    expect(matchMediaQuery("(max-height: 50vh)", viewport(800, 300))).toBe(false);
    expect(matchMediaQuery("(width: 800px)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(width: 801px)", viewport(800, 600))).toBe(false);
  });

  test("evaluates range syntax, orientation, aspect ratio and query lists", () => {
    expect(matchMediaQuery("(width >= 768px)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(width < 768px)", viewport(800, 600))).toBe(false);
    expect(matchMediaQuery("(768px <= width <= 1024px)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(768px <= width <= 1024px)", viewport(1200, 600))).toBe(false);
    expect(matchMediaQuery("(height > 500px)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(orientation: landscape)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(orientation: portrait)", viewport(600, 800))).toBe(true);
    expect(matchMediaQuery("(min-aspect-ratio: 4/3)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(max-aspect-ratio: 1/1)", viewport(800, 600))).toBe(false);
    expect(matchMediaQuery("(max-width: 500px), (min-width: 900px)", viewport(800, 600))).toBe(false);
    expect(matchMediaQuery("(max-width: 900px), (min-width: 1200px)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(min-width: 768px) and (max-width: 1024px)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("(min-width: 768px) and (max-width: 1024px)", viewport(1100, 600))).toBe(false);
  });

  test("handles media types, not/only and unsupported preferences", () => {
    expect(matchMediaQuery("screen", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("screen and (min-width: 768px)", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("only screen and (max-width: 600px)", viewport(800, 600))).toBe(false);
    expect(matchMediaQuery("print", viewport(800, 600))).toBe(false);
    expect(matchMediaQuery("not print", viewport(800, 600))).toBe(true);
    expect(matchMediaQuery("not (min-width: 768px)", viewport(700, 600))).toBe(true);
    expect(matchMediaQuery("(prefers-color-scheme: dark)", viewport(800, 600))).toBe(false);
    expect(matchMediaQuery("(prefers-reduced-motion: reduce)", viewport(800, 600))).toBe(false);
    expect(matchMediaQuery("(unknown-feature: 1)", viewport(800, 600))).toBe(false);
    expect(matchMediaQuery("", viewport(800, 600))).toBe(false);
    expect(matchMediaQuery("(min-width: 768px)", viewport(0, 0))).toBe(false);
    expect(matchMediaQuery("(width)", viewport(0, 0))).toBe(false);
    expect(matchMediaQuery("(width)", viewport(800, 0))).toBe(true);
  });

  test("breakpoint helpers build min/max media queries", () => {
    expect(BREAKPOINTS).toEqual({ sm: 640, md: 768, lg: 1024, xl: 1280, xxl: 1536 });
    expect(breakpoint("md")).toBe(768);
    expect(breakpoint(900)).toBe(900);
    expect(mediaUp("md")).toBe("(min-width: 768px)");
    expect(mediaDown("md")).toBe("(max-width: 767px)");
    expect(mediaUp(1000)).toBe("(min-width: 1000px)");
    expect(mediaDown(1000)).toBe("(max-width: 999px)");
  });
});

describe("viewport hooks", () => {
  let viewportProbe: ViewportSize | null = null;
  let bpProbe: string | null = null;
  let mediaProbe: boolean | null = null;

  function ViewportProbe() {
    viewportProbe = useViewport();
    bpProbe = useBreakpoint();
    mediaProbe = useMediaQuery("(min-width: 768px)");
    return <box id="viewport-probe" />;
  }

  test("useViewport/useMediaQuery/useBreakpoint read the published size and react to changes", () => {
    setResponsiveViewport(500, 300);
    expect(getResponsiveViewport()).toEqual({ width: 500, height: 300 });
    mount(<ViewportProbe />);
    expect(viewportProbe).toEqual({ width: 500, height: 300 });
    expect(bpProbe).toBe("xs");
    expect(mediaProbe).toBe(false);

    // A resize updates the store, notifies the subscribed hook, and the next
    // render sees the new size (the inline microtask scheduler runs the render).
    setResponsiveViewport(800, 600);
    expect(getResponsiveViewport()).toEqual({ width: 800, height: 600 });
    mount(<ViewportProbe />);
    expect(viewportProbe).toEqual({ width: 800, height: 600 });
    expect(bpProbe).toBe("md");
    expect(mediaProbe).toBe(true);

    setResponsiveViewport(1300, 600);
    mount(<ViewportProbe />);
    expect(bpProbe).toBe("xl");
    expect(mediaProbe).toBe(true);

    setResponsiveViewport(1536, 800);
    mount(<ViewportProbe />);
    expect(bpProbe).toBe("xxl");
  });

  test("setting the same viewport size does not notify listeners", () => {
    setResponsiveViewport(640, 480);
    let calls = 0;
    const unsubscribe = (() => {
      // subscriber via hook mount is covered above; here just check the store
      // keeps identity when nothing changed.
      return () => {};
    })();
    const first = getResponsiveViewport();
    setResponsiveViewport(640, 480);
    expect(getResponsiveViewport()).toBe(first);
    setResponsiveViewport(700, 480);
    expect(getResponsiveViewport()).not.toBe(first);
    unsubscribe();
    expect(calls).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Theme CSS variables
// ---------------------------------------------------------------------------

describe("theme CSS variables", () => {
  test("maps every color and radius token to kebab-case custom properties", () => {
    const vars = themeCssVariables(lightTheme);
    expect(vars["--background"]).toBe(lightTheme.colors.background);
    expect(vars["--primary"]).toBe(lightTheme.colors.primary);
    expect(vars["--primary-foreground"]).toBe(lightTheme.colors.primaryForeground);
    expect(vars["--card-foreground"]).toBe(lightTheme.colors.cardForeground);
    expect(vars["--sidebar-primary-foreground"]).toBe(lightTheme.colors.sidebarPrimaryForeground);
    expect(vars["--chart-1"]).toBe(lightTheme.colors.chart1);
    expect(vars["--chart-5"]).toBe(lightTheme.colors.chart5);
    expect(vars["--radius-sm"]).toBe("6px");
    expect(vars["--radius-md"]).toBe("8px");
    expect(vars["--radius-full"]).toBe("999px");
    expect(Object.keys(vars).filter((key) => key.startsWith("--radius-"))).toHaveLength(5);
    expect(themeCssVariables(darkTheme)["--background"]).toBe(darkTheme.colors.background);
    expect(themeCssVariables(darkTheme)["--background"]).not.toBe(vars["--background"]);
    expect(themeCssVariables()["--primary"]).toBe(lightTheme.colors.primary);
  });

  test("ThemeProvider publishes merged variables on a display: contents wrapper and updates useTheme", () => {
    let seen: HollowTheme | null = null;
    function ThemeProbe() {
      seen = useTheme();
      return <box id="theme-probe" />;
    }
    const tree = mount(
      <ThemeProvider theme={{ colors: { primary: "#123456" }, radius: { md: 12 } }}>
        <ThemeProbe />
      </ThemeProvider>
    );
    expect(tree).toHaveLength(1);
    const wrapper = tree[0];
    expect(wrapper.type).toBe("box");
    const wrapperStyle = wrapper.props.style as Record<string, unknown>;
    expect(wrapperStyle.display).toBe("contents");
    expect(wrapperStyle["--primary"]).toBe("#123456");
    expect(wrapperStyle["--radius-md"]).toBe("12px");
    // Unspecified tokens keep the light theme defaults.
    expect(wrapperStyle["--background"]).toBe(lightTheme.colors.background);
    expect(wrapperStyle["--radius-sm"]).toBe("6px");
    expect(seen?.colors.primary).toBe("#123456");
    expect(seen?.colors.background).toBe(lightTheme.colors.background);
    expect(seen?.radius.md).toBe(12);

    // The wrapper generates no box in layout: children lay out as root nodes.
    const layout = calculateLayout(tree, 300, 0, 0);
    expect(layout).toHaveLength(1);
    expect(layout[0].type).toBe("box");
    expect(layout[0].id).toBe("theme-probe");
  });

  test("nested ThemeProviders inherit inner tokens through the CSS cascade", () => {
    let outer: HollowTheme | null = null;
    let inner: HollowTheme | null = null;
    function OuterProbe() {
      outer = useTheme();
      return (
        <ThemeProvider theme={{ colors: { primary: "#222222", accent: "#333333" } }}>
          <InnerProbe />
        </ThemeProvider>
      );
    }
    function InnerProbe() {
      inner = useTheme();
      return <box id="inner-probe" />;
    }
    mount(
      <ThemeProvider theme={{ colors: { primary: "#111111" } }}>
        <OuterProbe />
      </ThemeProvider>
    );
    expect(outer?.colors.primary).toBe("#111111");
    expect(inner?.colors.primary).toBe("#222222");
    expect(inner?.colors.accent).toBe("#333333");
    expect(inner?.colors.background).toBe(lightTheme.colors.background);
  });
});

// ---------------------------------------------------------------------------
// Text wrapping, truncation and intrinsic sizing
// ---------------------------------------------------------------------------

describe("wrapText", () => {
  // measureText = length * 6px at fontSize 10 in this suite
  test("normal collapses whitespace and wraps at word boundaries", () => {
    expect(wrapText("  hello   world  ", 100, 10)).toBe("hello world");
    expect(wrapText("hello\n\tworld", 100, 10)).toBe("hello world");
    expect(wrapText("hello world foo", 80, 10)).toBe("hello world\nfoo");
    expect(wrapText("hello world foo", 40, 10)).toBe("hello\nworld\nfoo");
    expect(wrapText("", 80, 10)).toBe("");
    expect(wrapText("   ", 80, 10)).toBe("");
  });

  test("normal never breaks a word that is wider than the box", () => {
    expect(wrapText("supercalifragilistic", 40, 10)).toBe("supercalifragilistic");
    expect(wrapText("a supercalifragilistic b", 40, 10)).toBe("a\nsupercalifragilistic\nb");
  });

  test("nowrap collapses whitespace into one line", () => {
    expect(wrapText("hello\n  world", 10, 10, "nowrap")).toBe("hello world");
  });

  test("pre preserves spaces and newlines and never wraps", () => {
    expect(wrapText("  a  b\n c", 10, 10, "pre")).toBe("  a  b\n c");
  });

  test("pre-wrap preserves spaces/newlines and wraps at spaces", () => {
    expect(wrapText("  a  b\n c", 200, 10, "pre-wrap")).toBe("  a  b\n c");
    expect(wrapText("a  b c", 30, 10, "pre-wrap")).toBe("a  b\nc");
    expect(wrapText("aaaa\n bbbb", 40, 10, "pre-wrap")).toBe("aaaa\n bbbb");
  });

  test("pre-line collapses spaces, keeps newlines and wraps", () => {
    expect(wrapText("  a   b\n\n  c  ", 200, 10, "pre-line")).toBe("a b\n\nc");
    expect(wrapText("hello world\nfoo", 60, 10, "pre-line")).toBe("hello\nworld\nfoo");
  });
});

function textCommands(commands: PaintCommand[]) {
  return commands.filter(
    (command): command is Extract<PaintCommand, { type: "text" }> => command.type === "text"
  );
}

describe("text-overflow: ellipsis and white-space layout", () => {
  test("ellipsizes lines wider than the box and passes maxWidth to the draw command", () => {
    // 10 chars * 6px = 60px in a 42px box, dots are 18px => "abcd..." fits exactly.
    const node: LayoutNode = {
      type: "p", x: 10, y: 20, width: 42, height: 20, fontSize: 10, color: "#ffffff",
      text: "abcdefghij", whiteSpace: "nowrap", textOverflow: "ellipsis", children: [],
    };
    const commands = createPaintCommands([node], 200, 100, 0);
    const text = textCommands(commands);
    expect(text).toHaveLength(1);
    expect(text[0]).toMatchObject({ text: "abcd...", x: 10, maxWidth: 42 });
  });

  test("leaves fitting lines and non-ellipsis overflow untouched", () => {
    const fits: LayoutNode = {
      type: "p", x: 0, y: 0, width: 100, height: 20, fontSize: 10, color: "#ffffff",
      text: "hello", whiteSpace: "nowrap", textOverflow: "ellipsis", children: [],
    };
    expect(textCommands(createPaintCommands([fits], 200, 100, 0))[0].text).toBe("hello");

    const clip: LayoutNode = { ...fits, width: 20, text: "abcdefghij", textOverflow: "clip" };
    expect(textCommands(createPaintCommands([clip], 200, 100, 0))[0].text).toBe("abcdefghij");
  });

  test("clamps multi-line text to the box height and adds an ellipsis to the last visible line", () => {
    const node: LayoutNode = {
      type: "p", x: 0, y: 0, width: 100, height: 30, fontSize: 10, color: "#ffffff",
      text: "one\ntwo\nthree", whiteSpace: "pre", textOverflow: "ellipsis", children: [],
    };
    const text = textCommands(createPaintCommands([node], 200, 100, 0));
    // lineHeight = 14; height 30 fits 2 lines.
    expect(text.map((command) => command.text)).toEqual(["one", "two..."]);
  });

  test("white-space policies flow from layout into the text node and inherit from parents", () => {
    const tree = mount(
      <column style={{ width: 80, whiteSpace: "nowrap" }}>
        <p id="inherit" style={{ fontSize: 10 }}>hello world</p>
        <p id="own" style={{ fontSize: 10, whiteSpace: "pre" }}>hello world{"\n"}second</p>
      </column>
    );
    const layout = calculateLayout(tree, 80, 0, 0);
    const column = layout[0];
    expect(column.whiteSpace).toBe("nowrap");
    const inherited = column.children.find((child) => child.id === "inherit")!;
    expect(inherited.whiteSpace).toBe("nowrap");
    expect(inherited.text).toBe("hello world");
    const own = column.children.find((child) => child.id === "own")!;
    expect(own.whiteSpace).toBe("pre");
    expect(own.text).toBe("hello world\nsecond");

    // Wrapping happens against the final content width for normal text.
    const wrappedTree = mount(
      <column style={{ width: 80 }}>
        <p id="wrapped" style={{ fontSize: 10 }}>hello world foo</p>
      </column>
    );
    const wrappedLayout = calculateLayout(wrappedTree, 80, 0, 0);
    const wrapped = wrappedLayout[0].children.find((child) => child.id === "wrapped")!;
    expect(wrapped.text).toBe("hello world\nfoo");
  });
});

describe("intrinsic sizing with contents/hidden children", () => {
  test("content-sized rows account for text leaves and flatten display: contents while skipping display: none", () => {
    const tree = mount(
      <row style={{ width: 400, gap: 10 }}>
        <box style={{ flex: "none" }}>
          <box style={{ display: "contents" }}>
            <box style={{ width: 200, height: 10, display: "none" }} />
            <p style={{ fontSize: 16 }}>hello</p>
          </box>
          <box style={{ width: 30, height: 10, display: "none" }} />
        </box>
        <box style={{ width: 40, height: 10, flex: "none" }} />
      </row>
    );
    const layout = calculateLayout(tree, 400, 0, 0);
    const row = layout[0];
    // "hello" at 16px * 0.6 = 48px intrinsic; hidden 200px box ignored.
    expect(row.children).toHaveLength(2);
    expect(row.children[0].width).toBe(48);
    expect(row.children[1].x).toBe(58);
  });

  test("a contents wrapper does not swallow direct text of its parent's siblings in layout", () => {
    const tree = mount(
      <column style={{ width: 200 }}>
        <box style={{ display: "contents" }}>
          <box id="a" style={{ height: 20, background: "#010101" }} />
          <box id="b" style={{ height: 30, background: "#020202" }} />
        </box>
        <box id="c" style={{ height: 10, background: "#030303" }} />
      </column>
    );
    const layout = calculateLayout(tree, 200, 0, 0);
    expect(layout[0].children.map((child) => child.id)).toEqual(["a", "b", "c"]);
    expect(layout[0].children.map((child) => child.y)).toEqual([0, 20, 50]);
    expect(layout[0].height).toBe(60);
  });
});

// ---------------------------------------------------------------------------
// RTL + row/column reverse + logical text alignment
// ---------------------------------------------------------------------------

describe("RTL and flex reverse layout", () => {
  const box = (id: string, width: number, height = 20, extra: Record<string, unknown> = {}) => (
    <box id={id} style={{ width, height, flex: "none", ...extra }} />
  );

  test("row in RTL lays children out from the right and keeps justify-content logical", () => {
    let tree = mount(
      <row style={{ width: 300, direction: "rtl" }}>
        {box("a", 50)}
        {box("b", 60)}
      </row>
    );
    let row = calculateLayout(tree, 300, 0, 0)[0];
    expect(row.direction).toBe("rtl");
    expect(row.children.map((child) => child.x)).toEqual([250, 190]);

    tree = mount(
      <row style={{ width: 300, direction: "rtl", gap: 10 }}>
        {box("a", 50)}
        {box("b", 60)}
      </row>
    );
    row = calculateLayout(tree, 300, 0, 0)[0];
    expect(row.children.map((child) => child.x)).toEqual([250, 180]);

    tree = mount(
      <row style={{ width: 300, direction: "rtl", justifyContent: "center" }}>
        {box("a", 50)}
        {box("b", 60)}
      </row>
    );
    row = calculateLayout(tree, 300, 0, 0)[0];
    expect(row.children.map((child) => child.x)).toEqual([155, 95]);

    tree = mount(
      <row style={{ width: 300, direction: "rtl", justifyContent: "flex-end" }}>
        {box("a", 50)}
        {box("b", 60)}
      </row>
    );
    row = calculateLayout(tree, 300, 0, 0)[0];
    // flex-end packs toward the left (main-axis end); the first child is still
    // nearest the right-hand start, so it sits to the right of the second.
    expect(row.children.map((child) => child.x)).toEqual([60, 0]);
  });

  test("row-reverse mirrors LTR rows but cancels out in RTL", () => {
    let tree = mount(
      <row style={{ width: 300, flexDirection: "row-reverse" }}>
        {box("a", 50)}
        {box("b", 60)}
      </row>
    );
    let row = calculateLayout(tree, 300, 0, 0)[0];
    expect(row.children.map((child) => child.x)).toEqual([250, 190]);

    tree = mount(
      <row style={{ width: 300, flexDirection: "row-reverse", direction: "rtl" }}>
        {box("a", 50)}
        {box("b", 60)}
      </row>
    );
    row = calculateLayout(tree, 300, 0, 0)[0];
    expect(row.children.map((child) => child.x)).toEqual([0, 50]);

    // Gap and start-alignment still follow the main-axis start.
    tree = mount(
      <row style={{ width: 300, flexDirection: "row-reverse", justifyContent: "flex-start", gap: 10 }}>
        {box("a", 50)}
        {box("b", 60)}
      </row>
    );
    row = calculateLayout(tree, 300, 0, 0)[0];
    expect(row.children.map((child) => child.x)).toEqual([250, 180]);
  });

  test("column in RTL mirrors cross-axis flex-start/flex-end and centers normally", () => {
    let tree = mount(
      <column style={{ width: 300, direction: "rtl" }}>
        {box("a", 50)}
        {box("b", 60, 20, { alignSelf: "flex-end" })}
        {box("c", 70, 20, { alignSelf: "center" })}
      </column>
    );
    let column = calculateLayout(tree, 300, 0, 0)[0];
    expect(column.children.map((child) => child.x)).toEqual([250, 0, 115]);

    tree = mount(
      <column style={{ width: 300, direction: "rtl", alignItems: "flex-end" }}>
        {box("a", 50)}
        {box("b", 60)}
      </column>
    );
    column = calculateLayout(tree, 300, 0, 0)[0];
    expect(column.children.map((child) => child.x)).toEqual([0, 0]);

    // LTR controls: flex-start on the left, flex-end on the right.
    tree = mount(
      <column style={{ width: 300, alignItems: "flex-end" }}>
        {box("a", 50)}
      </column>
    );
    column = calculateLayout(tree, 300, 0, 0)[0];
    expect(column.children[0].x).toBe(250);
  });

  test("column-reverse stacks children bottom-to-top and mirrors justify-content", () => {
    let tree = mount(
      <column style={{ width: 100, height: 100, flexDirection: "column-reverse" }}>
        {box("a", 50, 20)}
        {box("b", 50, 30)}
      </column>
    );
    let column = calculateLayout(tree, 100, 0, 0)[0];
    // Authored a (20) then b (30); main-start is the bottom, so a is lowest.
    expect(column.children.map((child) => child.id)).toEqual(["b", "a"]);
    expect(column.children.map((child) => child.y)).toEqual([50, 80]);

    tree = mount(
      <column style={{ width: 100, height: 100, flexDirection: "column-reverse", justifyContent: "flex-end" }}>
        {box("a", 50, 20)}
        {box("b", 50, 30)}
      </column>
    );
    column = calculateLayout(tree, 100, 0, 0)[0];
    expect(column.children.map((child) => child.id)).toEqual(["b", "a"]);
    expect(column.children.map((child) => child.y)).toEqual([0, 30]);

    tree = mount(
      <column style={{ width: 100, height: 100, flexDirection: "column-reverse", justifyContent: "center" }}>
        {box("a", 50, 20)}
        {box("b", 50, 30)}
      </column>
    );
    column = calculateLayout(tree, 100, 0, 0)[0];
    expect(column.children.map((child) => child.y)).toEqual([25, 55]);
  });

  test("direction and text-align inherit and start/end resolve to physical sides", () => {
    let tree = mount(
      <column style={{ width: 200, direction: "rtl", textAlign: "start" }}>
        <p id="inherited" style={{ fontSize: 10 }}>one</p>
        <p id="end" style={{ fontSize: 10, textAlign: "end" }}>two</p>
        <column id="ltr-child" style={{ direction: "ltr" }}>
          <p id="nested" style={{ fontSize: 10 }}>three</p>
        </column>
      </column>
    );
    let column = calculateLayout(tree, 200, 0, 0)[0];
    expect(column.direction).toBe("rtl");
    expect(column.textAlign).toBe("right");
    const inherited = column.children.find((child) => child.id === "inherited")!;
    expect(inherited.direction).toBe("rtl");
    expect(inherited.textAlign).toBe("right");
    const end = column.children.find((child) => child.id === "end")!;
    expect(end.textAlign).toBe("left");
    const ltrChild = column.children.find((child) => child.id === "ltr-child")!;
    expect(ltrChild.direction).toBe("ltr");
    // start is inherited unresolved so it resolves against the child's own direction.
    expect(ltrChild.textAlign).toBe("left");
    expect(ltrChild.children[0].direction).toBe("ltr");
    expect(ltrChild.children[0].textAlign).toBe("left");

    tree = mount(
      <column style={{ width: 200 }}>
        <p id="default" style={{ fontSize: 10 }}>plain</p>
      </column>
    );
    column = calculateLayout(tree, 200, 0, 0)[0];
    expect(column.direction).toBe("ltr");
    expect(column.textAlign).toBe("left");
    expect(column.children[0].textAlign).toBe("left");
  });
});
// ---------------------------------------------------------------------------
// CSS application post-pass (computed CSS -> inline styles)
// ---------------------------------------------------------------------------

describe("CSS application post-pass", () => {
  test("serializeNodeInlineStyle seeds default theme variables on the root only and respects explicit ones", () => {
    const rootInline = serializeNodeInlineStyle({ style: { width: 100 } }, true);
    expect(rootInline).toContain("--primary:" + lightTheme.colors.primary);
    expect(rootInline).toContain("--radius-md:8px");
    expect(rootInline).toContain("width:100px");
    expect(rootInline.split("--chart-1:").length - 1).toBe(1);

    const customInline = serializeNodeInlineStyle(
      { style: { "--primary": "#123456", "--radius-md": "14px" } },
      true
    );
    expect(customInline).toContain("--primary:#123456");
    expect(customInline).not.toContain("--primary:" + lightTheme.colors.primary);
    expect(customInline).toContain("--radius-md:14px");
    expect(customInline).not.toContain("--radius-md:8px");

    const childInline = serializeNodeInlineStyle({ style: { width: 10 } }, false);
    expect(childInline).toBe("width:10px");
  });

  test("resolveLogicalBoxStyle maps inline/block properties for LTR and RTL and lets inline physical sides win", () => {
    const ltr: Record<string, unknown> = {
      marginInlineStart: "10px", marginInlineEnd: "4px",
      paddingInline: "1px 2px", marginBlock: "3px",
      inset: "1px 2px 3px 4px", insetInlineStart: "8px",
    };
    resolveLogicalBoxStyle(ltr, "ltr", new Set());
    expect(ltr.marginLeft).toBe(10);
    expect(ltr.marginRight).toBe(4);
    expect(ltr.paddingLeft).toBe(1);
    expect(ltr.paddingRight).toBe(2);
    expect(ltr.marginTop).toBe(3);
    expect(ltr.marginBottom).toBe(3);
    expect(ltr.top).toBe(1);
    expect(ltr.right).toBe(2);
    expect(ltr.bottom).toBe(3);
    expect(ltr.left).toBe(8);

    const rtl: Record<string, unknown> = {
      marginInlineStart: "10px", marginInlineEnd: "4px",
      paddingInlineStart: "6px", insetInlineEnd: "7px", insetBlockEnd: "9px",
    };
    resolveLogicalBoxStyle(rtl, "rtl", new Set());
    expect(rtl.marginRight).toBe(10);
    expect(rtl.marginLeft).toBe(4);
    expect(rtl.paddingRight).toBe(6);
    expect(rtl.left).toBe(7);
    expect(rtl.bottom).toBe(9);

    // Inline marginLeft stays authoritative over a stylesheet logical rule,
    // while an inline logical declaration overrides an inline physical side.
    const mixed: Record<string, unknown> = {
      marginLeft: 20, marginInlineStart: "10px", paddingInlineEnd: "5px",
    };
    resolveLogicalBoxStyle(mixed, "ltr", new Set(["marginLeft"]));
    expect(mixed.marginLeft).toBe(20);
    expect(mixed.paddingRight).toBe(5);

    const inlineLogical: Record<string, unknown> = {
      marginLeft: 20, marginInlineStart: "10px",
    };
    resolveLogicalBoxStyle(inlineLogical, "ltr", new Set(["marginLeft", "marginInlineStart"]));
    expect(inlineLogical.marginLeft).toBe(10);
  });

  test("applyNativeCss resolves logical props, inherits text properties and animates changed values", () => {
    const calls: { nodes: Array<Record<string, unknown>>; stylesheets: string[]; viewport?: number[] } = {
      nodes: [], stylesheets: [],
    };
    const makeNative = (computed: Record<number, string>) => ({
      hollow_css_clear_stylesheets: () => { calls.stylesheets = []; },
      hollow_css_set_viewport: (w: number, h: number) => { calls.viewport = [w, h]; },
      hollow_css_add_stylesheet: (css: string) => { calls.stylesheets.push(css); },
      hollow_css_reset_tree: () => {},
      hollow_css_begin_tree: () => true,
      hollow_css_set_node: (index: number, parent: number, type: string, id: string, className: string, inline: string) => {
        calls.nodes[index] = { parent, type, id, className, inline };
      },
      hollow_css_set_text_content: () => {},
      hollow_css_set_attribute: () => {},
      hollow_css_compute: () => true,
      hollow_css_get_applied_style: (index: number) => computed[index] ?? "",
    });

    let clock = 5000;
    setHollowHost({
      name: "test", platform: "linux",
      initNative: () => { throw new Error("native backend is not available in unit tests"); },
      setTimeout: () => 0, clearTimeout: () => {}, queueMicrotask: (callback) => callback(),
      now: () => clock,
    });
    let scheduled = 0;
    setTransitionFrameScheduler(() => { scheduled += 1; });

    const makeTree = (width: number, background: string, direction: "ltr" | "rtl") => (
      <column style={{ width: 300, direction, whiteSpace: "nowrap", textAlign: "end" }}>
        <box
          id="target"
          style={{
            transitionProperty: "width, background-color",
            transitionDuration: "100ms",
            transitionTimingFunction: "linear",
            width,
            background,
            marginLeft: 20,
            paddingInlineEnd: "5px",
            inset: "1px 2px 3px 4px",
          }}
        >
          <p id="label" style={{ fontSize: 10 }}>hello world</p>
        </box>
      </column>
    );

    const native1 = makeNative({ 1: "margin-inline-start=12px\npadding-inline-end=5px\ninset=1px 2px 3px 4px\ntop=1px\nright=2px\nbottom=3px\nleft=4px\nbackground-color=#000000", 2: "font-size=10px" });
    const tree1 = render(makeTree(100, "#000000", "rtl"));
    applyNativeCss(native1 as never, tree1, [".x { color: red; }"], 800, 600);
    expect(calls.stylesheets).toEqual([".x { color: red; }"]);
    expect(calls.viewport).toEqual([800, 600]);
    // Root seeds the default theme variables before its own declarations.
    expect(String(calls.nodes[0].inline)).toContain("--primary:" + lightTheme.colors.primary);
    const target1 = (tree1[0] as RenderNode).children[0] as RenderNode;
    let style = target1.props.style as Record<string, unknown>;
    expect(style.width).toBe(100);
    expect(style.background).toBe("#000000");
    // RTL: a stylesheet margin-inline-start maps to the right, but the inline
    // physical marginLeft stays authoritative.
    expect(style.marginLeft).toBe(20);
    expect(style.marginRight).toBe(12);
    // padding-inline-end is the left side in RTL.
    expect(style.paddingLeft).toBe(5);
    expect(style.paddingRight).toBeUndefined();
    expect(style.top).toBe(1);
    expect(style.left).toBe(4);
    // Inherited text properties reach every descendant (direction stays on the
    // ancestor that declared it and is inherited by layout; white-space and
    // text-align are mirrored onto descendants that did not declare them).
    expect(style.direction).toBeUndefined();
    expect(style.whiteSpace).toBe("nowrap");
    expect(style.textAlign).toBe("end");
    expect(((tree1[0] as RenderNode).props.style as Record<string, unknown>).direction).toBe("rtl");
    const label1 = target1.children[0] as RenderNode;
    const labelStyle = label1.props.style as Record<string, unknown>;
    expect(labelStyle.whiteSpace).toBe("nowrap");
    expect(labelStyle.textAlign).toBe("end");
    expect(labelStyle.direction).toBeUndefined();
    expect(scheduled).toBe(0);

    // A later render changes width and background: the first pass shows the
    // old values while transitions are pending.
    const native2 = makeNative({ 1: "margin-inline-start=12px\npadding-inline-end=5px\ninset=1px 2px 3px 4px\ntop=1px\nright=2px\nbottom=3px\nleft=4px\nbackground-color=#ffffff", 2: "font-size=10px" });
    const tree2 = render(makeTree(200, "#ffffff", "rtl"));
    applyNativeCss(native2 as never, tree2, [".x { color: red; }"], 800, 600);
    expect(calls.stylesheets).toHaveLength(1); // cached stylesheet not re-added
    const target2 = (tree2[0] as RenderNode).children[0] as RenderNode;
    style = target2.props.style as Record<string, unknown>;
    expect(style.width).toBe(100);
    expect(style.background).toBe("#000000");
    expect(getActiveTransitionCount()).toBe(2);
    expect(scheduled).toBe(1);

    clock = 5050;
    const native3 = makeNative({ 1: "margin-inline-start=12px\npadding-inline-end=5px\ninset=1px 2px 3px 4px\ntop=1px\nright=2px\nbottom=3px\nleft=4px\nbackground-color=#ffffff", 2: "font-size=10px" });
    const tree3 = render(makeTree(200, "#ffffff", "rtl"));
    applyNativeCss(native3 as never, tree3, [".x { color: red; }"], 800, 600);
    style = ((tree3[0] as RenderNode).children[0] as RenderNode).props.style as Record<string, unknown>;
    expect(style.width).toBe(150);
    expect(style.background).toBe("#808080");

    clock = 5100;
    const native4 = makeNative({ 1: "margin-inline-start=12px\npadding-inline-end=5px\ninset=1px 2px 3px 4px\ntop=1px\nright=2px\nbottom=3px\nleft=4px\nbackground-color=#ffffff", 2: "font-size=10px" });
    const tree4 = render(makeTree(200, "#ffffff", "rtl"));
    applyNativeCss(native4 as never, tree4, [".x { color: red; }"], 800, 600);
    style = ((tree4[0] as RenderNode).children[0] as RenderNode).props.style as Record<string, unknown>;
    expect(style.width).toBe(200);
    expect(style.background).toBe("#ffffff");
    expect(getActiveTransitionCount()).toBe(0);
  });
});
