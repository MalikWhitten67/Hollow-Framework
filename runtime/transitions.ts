/**
 * Declarative CSS transitions.
 *
 * A node opts in with the CSS `transition` shorthand (or the
 * `transition-property`, `transition-duration`,
 * `transition-timing-function` and `transition-delay` longhands) either
 * inline or through a stylesheet class. The runtime keeps the previous target
 * value for every animated property on each node (keyed by the node's stable
 * `__hollowPath`), and when a new render changes the target it interpolates
 * from the currently displayed value to the new target over time. Numbers,
 * colors (including alpha) and `transform` matrices are interpolated; other
 * properties snap immediately. The first render of a node never animates.
 *
 * Durations and delays are multiplied by `getMotionTimeScale()` (the animation
 * scale, or 0 when reduced motion is active, which snaps transitions).
 *
 * `applyTransitionsBatch` is pure with respect to the clock: callers pass
 * `now` in milliseconds. While any transition is running the engine calls the
 * frame scheduler (installed by the window loop, which schedules a render on
 * the host timer) until every transition has settled.
 */
import { getMotionTimeScale } from "./motion";
import { parseCssColor, type RgbaColor } from "./shadow";
import { parseTransform, type TransformMatrix } from "./transform";

export type TransitionTiming = (t: number) => number;

export interface TransitionSpec {
  /** Kebab-case CSS property name, `all`, or `none`. */
  property: string;
  /** Duration in milliseconds. */
  duration: number;
  /** Delay in milliseconds. */
  delay: number;
  timing: TransitionTiming;
}

export interface TransitionInput {
  /** Stable node key (the renderer assigns `props.__hollowPath`). */
  key: string;
  /** Normalized (camelCase) target style for this render. */
  style: Record<string, unknown>;
}

const TRANSITION_LONGHANDS = new Set([
  "transition", "transitionProperty", "transitionDuration", "transitionTimingFunction", "transitionDelay",
]);

function cubicBezier(x1: number, y1: number, x2: number, y2: number): TransitionTiming {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const sampleDX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (u: number) => {
    if (u <= 0) return 0;
    if (u >= 1) return 1;
    let t = u;
    for (let i = 0; i < 8; i++) {
      const x = sampleX(t) - u;
      if (Math.abs(x) < 1e-5) return sampleY(t);
      const d = sampleDX(t);
      if (Math.abs(d) < 1e-6) break;
      t -= x / d;
      if (t < 0 || t > 1) break;
    }
    let lo = 0, hi = 1;
    t = u;
    for (let i = 0; i < 24; i++) {
      const x = sampleX(t);
      if (Math.abs(x - u) < 1e-5) break;
      if (x < u) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return sampleY(t);
  };
}

function stepsEasing(count: number, position: string): TransitionTiming {
  const n = Math.max(1, Math.floor(count));
  const pos = position.trim().toLowerCase() || "end";
  return (t: number) => {
    const p = Math.max(0, Math.min(1, t));
    if (pos === "start" || pos === "jump-start") return Math.min(1, Math.ceil(p * n) / n);
    if (pos === "jump-both") return Math.min(1, Math.floor(p * (n + 1)) / (n + 1));
    if (pos === "jump-none") {
      if (n <= 1) return 0;
      return Math.min(1, Math.floor(p * (n - 1)) / (n - 1));
    }
    // jump-end (default): value holds during each step interval.
    if (p >= 1) return 1;
    return Math.floor(p * n) / n;
  };
}

const NAMED_EASINGS: Record<string, TransitionTiming> = {
  linear: (t) => t,
  ease: cubicBezier(0.25, 0.1, 0.25, 1),
  "ease-in": cubicBezier(0.42, 0, 1, 1),
  "ease-out": cubicBezier(0, 0, 0.58, 1),
  "ease-in-out": cubicBezier(0.42, 0, 0.58, 1),
  "step-start": stepsEasing(1, "start"),
  "step-end": stepsEasing(1, "end"),
};

/** Parses a CSS timing function. Returns null when unrecognized. */
export function parseTransitionTiming(input: string): TransitionTiming | null {
  const value = String(input ?? "").trim().toLowerCase();
  if (!value) return null;
  if (NAMED_EASINGS[value]) return NAMED_EASINGS[value];
  const bezier = /^cubic-bezier\(([^)]+)\)$/.exec(value);
  if (bezier) {
    const parts = bezier[1].split(",").map(part => parseFloat(part.trim()));
    if (parts.length === 4 && parts.every(Number.isFinite)) return cubicBezier(parts[0], parts[1], parts[2], parts[3]);
    return null;
  }
  const linearFn = /^linear\(([^)]+)\)$/.exec(value);
  if (linearFn) {
    // linear(...) with stops: interpolate piecewise by percentage stops.
    const stops: Array<[number, number]> = [];
    for (const token of linearFn[1].split(",").map(part => part.trim()).filter(Boolean)) {
      const parts = token.split(/\s+/);
      let value0 = parseFloat(parts[0]);
      if (!Number.isFinite(value0)) continue;
      // Output values may be percentages (linear(0%, 50%, 100%)).
      if (parts[0].endsWith("%")) value0 /= 100;
      for (let i = 1; i < parts.length; i++) {
        const stop = parts[i].endsWith("%") ? parseFloat(parts[i]) / 100 : NaN;
        if (Number.isFinite(stop)) stops.push([stop, value0]);
      }
      if (parts.length === 1) stops.push([NaN, value0]);
    }
    if (stops.length < 2) return (t) => t;
    if (Number.isNaN(stops[0][0])) stops[0][0] = 0;
    if (Number.isNaN(stops[stops.length - 1][0])) stops[stops.length - 1][0] = 1;
    return (t: number) => {
      if (t <= stops[0][0]) return stops[0][1];
      for (let i = 1; i < stops.length; i++) {
        if (t <= stops[i][0]) {
          const [x0, y0] = stops[i - 1];
          const [x1, y1] = stops[i];
          if (x1 <= x0) return y1;
          return y0 + (y1 - y0) * ((t - x0) / (x1 - x0));
        }
      }
      return stops[stops.length - 1][1];
    };
  }
  const steps = /^steps\(([^)]+)\)$/.exec(value);
  if (steps) {
    const parts = steps[1].split(",").map(part => part.trim());
    const count = parseInt(parts[0], 10);
    if (!Number.isFinite(count) || count < 1) return null;
    return stepsEasing(count, parts[1] ?? "end");
  }
  return null;
}

/** Parses a CSS time (ms or s) to milliseconds. Bare numbers are milliseconds. */
export function parseTransitionTime(input: string): number | null {
  const value = String(input ?? "").trim().toLowerCase();
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(ms|s)?$/.exec(value);
  if (!match) return null;
  const amount = parseFloat(match[1]);
  if (!Number.isFinite(amount)) return null;
  return match[2] === "s" ? amount * 1000 : amount;
}

/** Splits on separators that are not inside parentheses. */
function splitTopLevel(input: string, separator: "," | " "): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (depth === 0 && (separator === "," ? ch === "," : /\s/.test(ch))) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  const trimmed = parts.map(part => part.trim());
  if (separator === " ") return trimmed.filter(Boolean);
  return trimmed;
}

function isTimeToken(token: string): boolean {
  return parseTransitionTime(token) !== null;
}

function isTimingToken(token: string): boolean {
  const lower = token.trim().toLowerCase();
  return NAMED_EASINGS[lower] !== undefined ||
    lower.startsWith("cubic-bezier(") || lower.startsWith("steps(") || lower.startsWith("linear(");
}

/** Parses the `transition` shorthand into one spec per comma-separated layer. */
export function parseTransition(value: string): TransitionSpec[] {
  const specs: TransitionSpec[] = [];
  if (typeof value !== "string" || !value.trim()) return specs;
  for (const layer of splitTopLevel(value, ",")) {
    if (!layer) continue;
    let property = "all";
    let duration = 0;
    let delay = 0;
    let timing: TransitionTiming = NAMED_EASINGS.ease;
    let sawProperty = false;
    let sawDuration = false;
    let sawTiming = false;
    for (const token of splitTopLevel(layer, " ")) {
      const time = parseTransitionTime(token);
      if (time !== null) {
        if (!sawDuration) { duration = Math.max(0, time); sawDuration = true; }
        else delay = time;
        continue;
      }
      if (!sawTiming && isTimingToken(token)) {
        const parsed = parseTransitionTiming(token);
        if (parsed) { timing = parsed; sawTiming = true; continue; }
      }
      if (!sawProperty) { property = token.toLowerCase(); sawProperty = true; }
    }
    specs.push({ property, duration, delay, timing });
  }
  return specs;
}

function styleFlag(style: Record<string, unknown>, key: string): string | undefined {
  const value = style[key];
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").join(",");
  if (typeof value === "number") return String(value);
  return undefined;
}

/**
 * Reads the transition declarations from a normalized style object. Longhand
 * properties (`transitionProperty` etc.) take precedence over the shorthand
 * when present; otherwise the shorthand layers are used.
 */
export function parseTransitionStyle(style: Record<string, unknown>): TransitionSpec[] {
  const propertyList = styleFlag(style, "transitionProperty");
  const durationList = styleFlag(style, "transitionDuration");
  const timingList = styleFlag(style, "transitionTimingFunction");
  const delayList = styleFlag(style, "transitionDelay");
  if (propertyList === undefined && durationList === undefined && timingList === undefined && delayList === undefined) {
    const shorthand = styleFlag(style, "transition");
    return shorthand ? parseTransition(shorthand) : [];
  }
  const properties = propertyList !== undefined ? splitTopLevel(propertyList, ",") : ["all"];
  const durations = durationList !== undefined ? splitTopLevel(durationList, ",") : ["0s"];
  const timings = timingList !== undefined ? splitTopLevel(timingList, ",") : ["ease"];
  const delays = delayList !== undefined ? splitTopLevel(delayList, ",") : ["0s"];
  const count = Math.max(properties.length, durations.length, timings.length, delays.length);
  const specs: TransitionSpec[] = [];
  for (let i = 0; i < count; i++) {
    const property = (properties[i % properties.length] || "all").toLowerCase();
    const duration = Math.max(0, parseTransitionTime(durations[i % durations.length] ?? "0s") ?? 0);
    const delay = parseTransitionTime(delays[i % delays.length] ?? "0s") ?? 0;
    const timing = parseTransitionTiming(timings[i % timings.length] ?? "ease") ?? NAMED_EASINGS.ease;
    specs.push({ property, duration, delay, timing });
  }
  return specs;
}

/** Maps a camelCase style key to its canonical kebab-case CSS property name. */
export function styleKeyToCssProperty(key: string): string {
  return key.replace(/[A-Z]/g, ch => "-" + ch.toLowerCase());
}

function candidatesForStyleKey(key: string): string[] {
  const property = styleKeyToCssProperty(key);
  // In Hollow's normalized style, `background` carries both the
  // background-color and background shorthand declarations.
  if (property === "background") return ["background", "background-color"];
  return [property];
}

function findTransitionConfig(specs: TransitionSpec[], candidates: string[]): TransitionSpec | undefined {
  for (const spec of specs) {
    if (spec.property === "none") continue;
    if (spec.property === "all" || candidates.includes(spec.property)) return spec;
  }
  return undefined;
}

type Interpolation =
  | { kind: "number"; from: number; to: number }
  | { kind: "color"; from: RgbaColor; to: RgbaColor }
  | { kind: "transform"; from: TransformMatrix; to: TransformMatrix };

function valuesEqual(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 1e-6;
  return a === b;
}

function buildInterpolation(styleKey: string, fromValue: unknown, toValue: unknown): Interpolation | null {
  if (typeof fromValue === "number" && typeof toValue === "number" &&
      Number.isFinite(fromValue) && Number.isFinite(toValue)) {
    return { kind: "number", from: fromValue, to: toValue };
  }
  if (typeof fromValue === "string" && typeof toValue === "string") {
    if (styleKey === "transform") {
      const from = parseTransform(fromValue);
      const to = parseTransform(toValue);
      if (from && to) return { kind: "transform", from, to };
      return null;
    }
    const fromColor = parseCssColor(fromValue);
    const toColor = parseCssColor(toValue);
    if (fromColor && toColor) return { kind: "color", from: fromColor, to: toColor };
  }
  return null;
}

function roundColor(color: RgbaColor): RgbaColor {
  return {
    r: Math.round(Math.max(0, Math.min(255, color.r))),
    g: Math.round(Math.max(0, Math.min(255, color.g))),
    b: Math.round(Math.max(0, Math.min(255, color.b))),
    a: Math.round(Math.max(0, Math.min(255, color.a))),
  };
}

function colorToCss(color: RgbaColor): string {
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  return color.a >= 255
    ? "#" + hex(color.r) + hex(color.g) + hex(color.b)
    : "#" + hex(color.r) + hex(color.g) + hex(color.b) + hex(color.a);
}

function formatNumber(value: number): string {
  const rounded = Math.round(value * 100000) / 100000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function interpolate(interpolation: Interpolation, t: number): unknown {
  if (interpolation.kind === "number") {
    return interpolation.from + (interpolation.to - interpolation.from) * t;
  }
  if (interpolation.kind === "color") {
    const { from, to } = interpolation;
    return colorToCss(roundColor({
      r: from.r + (to.r - from.r) * t,
      g: from.g + (to.g - from.g) * t,
      b: from.b + (to.b - from.b) * t,
      a: from.a + (to.a - from.a) * t,
    }));
  }
  const { from, to } = interpolation;
  const mix = (a: number, b: number) => formatNumber(a + (b - a) * t);
  return "matrix(" + mix(from.a, to.a) + ", " + mix(from.b, to.b) + ", " +
    mix(from.c, to.c) + ", " + mix(from.d, to.d) + ", " +
    mix(from.e, to.e) + ", " + mix(from.f, to.f) + ")";
}

interface ActiveTransition {
  interpolation: Interpolation;
  start: number;
  duration: number;
  delay: number;
  timing: TransitionTiming;
}

interface PropTrack {
  target: unknown;
  rendered: unknown;
  active: ActiveTransition | null;
  styleKey: string;
  candidates: string[];
}

interface NodeTrack {
  props: Map<string, PropTrack>;
}

const nodeTracks = new Map<string, NodeTrack>();
let frameScheduler: (() => void) | null = null;
let activeTransitions = 0;

/** Installs (or clears) the callback that requests the next animation frame. */
export function setTransitionFrameScheduler(scheduler: (() => void) | null): void {
  frameScheduler = scheduler;
}

/** Drops all transition state (new window, hot reload and tests). */
export function resetTransitions(): void {
  nodeTracks.clear();
  activeTransitions = 0;
}

/** Number of properties currently interpolating (0 when idle). */
export function getActiveTransitionCount(): number {
  return activeTransitions;
}

function evaluate(track: PropTrack, now: number): unknown {
  const active = track.active;
  if (!active) return track.target;
  const elapsed = now - active.start;
  if (elapsed >= active.delay + active.duration) return interpolate(active.interpolation, 1);
  if (elapsed <= active.delay) return interpolate(active.interpolation, 0);
  return interpolate(active.interpolation, active.timing((elapsed - active.delay) / active.duration));
}

function applyNodeTransitions(key: string, style: Record<string, unknown>, now: number): { style: Record<string, unknown>; running: number } {
  let state = nodeTracks.get(key);
  if (!state) {
    state = { props: new Map() };
    nodeTracks.set(key, state);
  }
  const specs = parseTransitionStyle(style);
  const seen = new Set<string>();
  const result: Record<string, unknown> = { ...style };
  let running = 0;

  for (const [styleKey, value] of Object.entries(style)) {
    if (TRANSITION_LONGHANDS.has(styleKey)) continue;
    const candidates = candidatesForStyleKey(styleKey);
    const property = candidates[0];
    let interpolation: Interpolation | null = null;
    if (typeof value === "number" && Number.isFinite(value)) {
      interpolation = { kind: "number", from: value, to: value };
    } else if (typeof value === "string") {
      if (styleKey === "transform") {
        const matrix = parseTransform(value);
        if (matrix) interpolation = { kind: "transform", from: matrix, to: matrix };
      } else {
        const color = parseCssColor(value);
        if (color) interpolation = { kind: "color", from: color, to: color };
      }
    }
    if (!interpolation) continue;
    seen.add(property);

    let track = state.props.get(property);
    if (!track) {
      track = { target: value, rendered: value, active: null, styleKey, candidates };
      state.props.set(property, track);
    } else {
      if (!valuesEqual(track.target, value)) {
        const config = findTransitionConfig(specs, candidates);
        // Animation scale / reduced motion: 0 snaps the transition immediately.
        const timeScale = config ? Math.max(0, getMotionTimeScale()) : 0;
        const duration = config ? config.duration * timeScale : 0;
        const delay = config ? config.delay * timeScale : 0;
        const startValue = track.active ? evaluate(track, now) : track.rendered;
        const nextInterpolation = config && duration + delay > 0
          ? buildInterpolation(styleKey, startValue, value)
          : null;
        track.active = config && nextInterpolation
          ? {
              interpolation: nextInterpolation,
              start: now,
              duration,
              delay,
              timing: config.timing,
            }
          : null;
        track.target = value;
      }
    }

    let rendered: unknown;
    if (track.active) {
      const elapsed = now - track.active.start;
      if (elapsed >= track.active.delay + track.active.duration) {
        rendered = track.target;
        track.active = null;
      } else {
        rendered = evaluate(track, now);
        running++;
      }
    } else {
      rendered = track.target;
    }
    if (!valuesEqual(track.rendered, rendered)) track.rendered = rendered;
    if (!valuesEqual(rendered, value)) result[styleKey] = rendered;
  }

  // Properties that vanished or are no longer animatable drop their history so
  // a later re-add starts fresh from the new value instead of the stale target.
  for (const property of [...state.props.keys()]) {
    if (!seen.has(property)) state.props.delete(property);
  }

  return { style: result, running };
}

/**
 * Applies transitions to every node's target style for one render pass.
 * Returns the animated styles in input order and prunes state for nodes that
 * are no longer in the tree. Requests one frame from the scheduler when any
 * transition is still running.
 */
export function applyTransitionsBatch(inputs: TransitionInput[], now: number): Record<string, unknown>[] {
  const seenNodes = new Set<string>();
  const outputs: Record<string, unknown>[] = [];
  let running = 0;
  for (const input of inputs) {
    if (!input.key) {
      outputs.push(input.style);
      continue;
    }
    seenNodes.add(input.key);
    const applied = applyNodeTransitions(input.key, input.style, now);
    outputs.push(applied.style);
    running += applied.running;
  }
  for (const key of [...nodeTracks.keys()]) {
    if (!seenNodes.has(key)) nodeTracks.delete(key);
  }
  activeTransitions = running;
  if (running > 0 && frameScheduler) frameScheduler();
  return outputs;
}
