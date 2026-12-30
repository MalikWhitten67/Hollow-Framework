/**
 * Responsive helpers: a module-level viewport store kept up to date by the
 * window loop, a pure-TS media query matcher (`matchMediaQuery`) mirroring
 * the C stylesheet engine, and the `useViewport` / `useMediaQuery` hooks.
 *
 * The hooks re-render their component when the window size changes, so JSX
 * can branch on breakpoints the same way stylesheets use `@media`.
 * `prefers-reduced-motion` is evaluated against the motion preference store
 * (host/system setting plus setReducedMotion() overrides; see motion.ts) and
 * `useReducedMotion` / `useAnimationScale` update live. `prefers-color-scheme`
 * still never matches; themes are chosen explicitly with `ThemeProvider`.
 */
import { useEffect, useState } from "./hooks";
import {
  getAnimationScale,
  getReducedMotion,
  matchMotionPreference,
  subscribeMotionPreferences,
} from "./motion";

export interface ViewportSize {
  width: number;
  height: number;
}

/** Common breakpoint widths in CSS pixels (Tailwind-compatible defaults). */
export const BREAKPOINTS = {
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
  xxl: 1536,
} as const;

export type BreakpointName = keyof typeof BREAKPOINTS;

/** Returns the pixel width for a named breakpoint (or the number unchanged). */
export function breakpoint(name: BreakpointName | number): number {
  return typeof name === "number" ? name : BREAKPOINTS[name];
}

/** Builds a min-width media query string for a breakpoint, e.g. "(min-width: 768px)". */
export function mediaUp(name: BreakpointName | number): string {
  return "(min-width: " + breakpoint(name) + "px)";
}

/** Builds a max-width media query string for a breakpoint, e.g. "(max-width: 767px)". */
export function mediaDown(name: BreakpointName | number): string {
  return "(max-width: " + (breakpoint(name) - 1) + "px)";
}

let currentViewport: ViewportSize = { width: 0, height: 0 };
const viewportListeners = new Set<(size: ViewportSize) => void>();

/** Current window viewport in CSS pixels (0x0 before the first frame). */
export function getResponsiveViewport(): ViewportSize {
  return currentViewport;
}

/** Publishes a new viewport size and notifies mounted useViewport/useMediaQuery hooks. */
export function setResponsiveViewport(width: number, height: number): void {
  if (currentViewport.width === width && currentViewport.height === height) return;
  currentViewport = { width, height };
  for (const listener of [...viewportListeners]) listener(currentViewport);
}

/** Subscribes to viewport changes; returns an unsubscribe function. */
export function subscribeViewport(listener: (size: ViewportSize) => void): () => void {
  viewportListeners.add(listener);
  return () => { viewportListeners.delete(listener); };
}

function parseQueryLength(token: string, viewport: ViewportSize): number | null {
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|em|rem|vw|vh)?$/i.exec(token.trim());
  if (!match) return null;
  const value = parseFloat(match[1]);
  const unit = (match[2] ?? "px").toLowerCase();
  if (unit === "px") return value;
  if (unit === "em" || unit === "rem") return value * 16;
  if (unit === "vw") return (value / 100) * viewport.width;
  if (unit === "vh") return (value / 100) * viewport.height;
  return null;
}

/** Splits "768px <= width <= 1024px" / "width >= 768px" into comparisons. */
function matchRangeFeature(inner: string, viewport: ViewportSize): boolean | null {
  if (inner.includes(":")) return null;
  const tokens = inner
    .replace(/(<=|>=|<|>|=)/g, " $1 ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length !== 3 && tokens.length !== 5) return null;
  const featureValue = (token: string): number | null => {
    const name = token.toLowerCase();
    if (name === "width") return viewport.width;
    if (name === "height") return viewport.height;
    if (name === "inline-size") return viewport.width;
    if (name === "block-size") return viewport.height;
    return null;
  };
  const compare = (a: number, op: string, b: number): boolean => {
    if (op === "<") return a < b;
    if (op === "<=") return a <= b;
    if (op === ">") return a > b;
    if (op === ">=") return a >= b;
    if (op === "=") return a === b;
    return false;
  };
  if (tokens.length === 3) {
    const leftFeature = featureValue(tokens[0]);
    if (leftFeature !== null) {
      const right = parseQueryLength(tokens[2], viewport);
      return right === null ? false : compare(leftFeature, tokens[1], right);
    }
    const rightFeature = featureValue(tokens[2]);
    if (rightFeature !== null) {
      const left = parseQueryLength(tokens[0], viewport);
      return left === null ? false : compare(left, tokens[1], rightFeature);
    }
    return false;
  }
  const feature = featureValue(tokens[2]);
  if (feature === null) return false;
  const low = parseQueryLength(tokens[0], viewport);
  const high = parseQueryLength(tokens[4], viewport);
  if (low === null || high === null) return false;
  return compare(low, tokens[1], feature) && compare(feature, tokens[3], high);
}

function matchFeature(inner: string, viewport: ViewportSize): boolean {
  const trimmed = inner.trim();
  const colon = trimmed.indexOf(":");
  if (colon < 0) {
    // Boolean feature: (width) is true when non-zero, unknown features false.
    const range = matchRangeFeature(trimmed, viewport);
    if (range !== null) return range;
    const name = trimmed.toLowerCase();
    const motion = matchMotionPreference(name);
    if (motion !== null) return motion;
    if (name === "width" || name === "inline-size") return viewport.width > 0;
    if (name === "height" || name === "block-size") return viewport.height > 0;
    if (name === "color" || name === "screen" || name === "hover" || name === "pointer") return true;
    return false;
  }
  const name = trimmed.slice(0, colon).trim().toLowerCase();
  const value = trimmed.slice(colon + 1).trim().toLowerCase();
  const motionPreference = matchMotionPreference(name, value);
  if (motionPreference !== null) return motionPreference;
  if (name === "min-width" || name === "min-inline-size") {
    const length = parseQueryLength(value, viewport);
    return length !== null && viewport.width >= length;
  }
  if (name === "max-width" || name === "max-inline-size") {
    const length = parseQueryLength(value, viewport);
    return length !== null && viewport.width <= length;
  }
  if (name === "min-height" || name === "min-block-size") {
    const length = parseQueryLength(value, viewport);
    return length !== null && viewport.height >= length;
  }
  if (name === "max-height" || name === "max-block-size") {
    const length = parseQueryLength(value, viewport);
    return length !== null && viewport.height <= length;
  }
  if (name === "width" || name === "inline-size" || name === "height" || name === "block-size") {
    const length = parseQueryLength(value, viewport);
    const actual = name === "width" || name === "inline-size" ? viewport.width : viewport.height;
    return length !== null && actual === length;
  }
  if (name === "orientation") {
    if (value === "landscape") return viewport.width >= viewport.height;
    if (value === "portrait") return viewport.height > viewport.width;
    return false;
  }
  if (name === "aspect-ratio" || name === "min-aspect-ratio" || name === "max-aspect-ratio") {
    const parts = value.split("/");
    const w = parseFloat(parts[0]);
    const h = parts.length > 1 ? parseFloat(parts[1]) : 1;
    if (!Number.isFinite(w) || !Number.isFinite(h) || h === 0 || viewport.height === 0) return false;
    const ratio = viewport.width / viewport.height;
    const target = w / h;
    if (name === "min-aspect-ratio") return ratio >= target;
    if (name === "max-aspect-ratio") return ratio <= target;
    return Math.abs(ratio - target) < 0.01;
  }
  // prefers-color-scheme / unknown features: no match.
  return false;
}

function matchSingleMediaQuery(rawQuery: string, viewport: ViewportSize): boolean {
  let query = rawQuery.trim().toLowerCase();
  if (!query) return false;
  let negate = false;
  if (query.startsWith("not ")) {
    negate = true;
    query = query.slice(4).trim();
  } else if (query.startsWith("only ")) {
    query = query.slice(5).trim();
  }
  const typeMatch = /^([a-z-]+)/.exec(query);
  let matched = true;
  if (typeMatch && !query.startsWith("(")) {
    const type = typeMatch[1];
    if (type === "print" || type === "speech") matched = false;
    query = query.slice(type.length).trim();
    if (query.startsWith("and")) query = query.slice(3).trim();
  }
  if (matched && query.includes("prefers-color-scheme")) {
    matched = false;
  }
  if (matched) {
    let index = 0;
    while (index < query.length) {
      const open = query.indexOf("(", index);
      if (open < 0) break;
      let depth = 0;
      let close = -1;
      for (let i = open; i < query.length; i++) {
        if (query[i] === "(") depth++;
        else if (query[i] === ")") {
          depth--;
          if (depth === 0) { close = i; break; }
        }
      }
      if (close < 0) { matched = false; break; }
      if (!matchFeature(query.slice(open + 1, close), viewport)) { matched = false; break; }
      index = close + 1;
    }
  }
  return negate ? !matched : matched;
}

/**
 * Evaluates a CSS media query list (comma-separated queries, `not`, `and`,
 * `min-width` / `max-width` / `min-height` / `max-height`,
 * `orientation`, `aspect-ratio` and range syntax such as
 * `(width >= 768px)` or `(768px <= width <= 1024px)`) against a viewport.
 * Defaults to the live window viewport.
 */
export function matchMediaQuery(query: string, viewport: ViewportSize = currentViewport): boolean {
  if (typeof query !== "string" || !query.trim()) return false;
  // Split on top-level commas only (parenthesized groups may not contain commas
  // in the syntax we support, but keep the split depth-aware for safety).
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < query.length; i++) {
    const ch = query[i];
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (ch === "," && depth === 0) {
      parts.push(query.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(query.slice(start));
  for (const part of parts) {
    if (matchSingleMediaQuery(part, viewport)) return true;
  }
  return false;
}

/** Orders breakpoint names from smallest to largest. */
const BREAKPOINT_ORDER: BreakpointName[] = ["sm", "md", "lg", "xl", "xxl"];

/**
 * The largest named breakpoint width that fits the current viewport, or
 * `"xs"` below the first breakpoint (640px). Re-renders on resize.
 */
export function useBreakpoint(): BreakpointName | "xs" {
  const viewport = useViewport();
  let current: BreakpointName | "xs" = "xs";
  for (const name of BREAKPOINT_ORDER) {
    if (viewport.width >= BREAKPOINTS[name]) current = name;
  }
  return current;
}

/** Current window viewport size hook; re-renders the component on resize. */
export function useViewport(): ViewportSize {
  const [size, setSize] = useState<ViewportSize>(() => getResponsiveViewport());
  useEffect(() => {
    const update = (next: ViewportSize) => setSize(prev =>
      prev.width === next.width && prev.height === next.height ? prev : { width: next.width, height: next.height }
    );
    update(getResponsiveViewport());
    return subscribeViewport(update);
  }, []);
  return size;
}

/** Matches a CSS media query against the live viewport; re-renders on change. */
export function useMediaQuery(query: string): boolean {
  const viewport = useViewport();
  const preferences = useMotionPreferences();
  void preferences;
  return matchMediaQuery(query, viewport);
}

export interface MotionPreferences {
  /** True when the reduced-motion preference is active. */
  reducedMotion: boolean;
  /** Effective animation speed multiplier (0 when reduced motion is on). */
  animationScale: number;
}

/** Current effective motion preferences (re-renders when they change). */
export function useMotionPreferences(): MotionPreferences {
  const [preferences, setPreferences] = useState<MotionPreferences>(() => ({
    reducedMotion: getReducedMotion(),
    animationScale: getAnimationScale(),
  }));
  useEffect(() => subscribeMotionPreferences(() => {
    const reducedMotion = getReducedMotion();
    const animationScale = getAnimationScale();
    setPreferences(prev => prev.reducedMotion === reducedMotion && prev.animationScale === animationScale
      ? prev
      : { reducedMotion, animationScale });
  }), []);
  return preferences;
}

/** True when the user prefers reduced motion; re-renders when the preference changes. */
export function useReducedMotion(): boolean {
  return useMotionPreferences().reducedMotion;
}

/** Current animation speed multiplier (0 = off); re-renders when it changes. */
export function useAnimationScale(): number {
  return useMotionPreferences().animationScale;
}
