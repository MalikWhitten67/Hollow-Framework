/**
 * Paint-stage motion: opacity, transforms and FLIP layout offsets applied when
 * paint commands are built. Tracks are keyed by a host node's stable render
 * path (`__hollowPath`), so ticking an animation only rebuilds paint commands
 * and never re-renders components or re-runs layout (the UI-thread animation
 * path). The window installs a frame scheduler that repaints on the host timer
 * while any track is animating.
 *
 * This module also owns the motion preferences: the reduced-motion flag and
 * the animation scale (0 = off, 1 = normal, 0.5 = half speed, 2 = double).
 * Transitions, tween hooks, declarative `<Motion>` and the media query
 * matcher all read `getMotionTimeScale()`, so one setting slows or stops
 * every Hollow animation consistently.
 */
import { getHollowHostOrNull } from "./host";

export type MotionProp = "opacity" | "x" | "y" | "scale" | "scaleX" | "scaleY" | "rotate";

export interface MotionValues {
  /** Multiplies the node's painted opacity (0..1). Default 1. */
  opacity: number;
  /** Paint-only translation in window pixels. Default 0. */
  x: number;
  y: number;
  /** Uniform paint-only scale around the transform origin. Default 1. */
  scale: number;
  /** Extra per-axis scale multiplied with `scale`. Default 1. */
  scaleX: number;
  scaleY: number;
  /** Paint-only rotation around the transform origin, in degrees. Default 0. */
  rotate: number;
}

/** Partial motion values accepted by animation APIs. */
export type MotionTarget = Partial<MotionValues>;

export type MotionEasing = "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out" | ((t: number) => number);

export interface MotionTransition {
  /** Duration in milliseconds. Scaled by the animation scale. Default 240. */
  duration?: number;
  /** Delay in milliseconds. Scaled by the animation scale. Default 0. */
  delay?: number;
  /** Timing function. Default "ease-out". */
  easing?: MotionEasing;
}

export interface MotionHandle {
  /** Resolves when every property in this animation reaches its target (or is cancelled). */
  finished: Promise<void>;
  /** Stops the animation, keeping the currently displayed values. */
  cancel(): void;
  /** Jumps to the target values immediately. */
  finish(): void;
}

export interface MotionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const DEFAULT_VALUES: MotionValues = { opacity: 1, x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotate: 0 };
const MOTION_PROPS: MotionProp[] = ["opacity", "x", "y", "scale", "scaleX", "scaleY", "rotate"];

function isDefaultValue(prop: MotionProp, value: number): boolean {
  return Math.abs(value - DEFAULT_VALUES[prop]) < 1e-4;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function normalizeTarget(target: MotionTarget): MotionTarget {
  const out: MotionTarget = {};
  for (const prop of MOTION_PROPS) {
    const value = target[prop];
    if (typeof value === "number" && Number.isFinite(value)) {
      out[prop] = prop === "opacity" ? clamp01(value) : prop === "scale" || prop === "scaleX" || prop === "scaleY" ? Math.max(0, value) : value;
    }
  }
  return out;
}

// --- Preferences -----------------------------------------------------------

let systemReducedMotion = false;
let systemAnimationScale = 1;
let reducedMotionOverride: boolean | null = null;
let animationScaleOverride: number | null = null;
const preferenceListeners = new Set<() => void>();

function notifyPreferences(): void {
  for (const listener of [...preferenceListeners]) {
    try { listener(); } catch { /* a listener must not break motion */ }
  }
}

/**
 * Publishes the host/system motion settings. Explicit overrides installed with
 * setReducedMotion()/setAnimationScale() take precedence until cleared with
 * null.
 */
export function configureMotionPreferences(preferences: { reducedMotion?: boolean; animationScale?: number }): void {
  let changed = false;
  if (typeof preferences.reducedMotion === "boolean" && preferences.reducedMotion !== systemReducedMotion) {
    systemReducedMotion = preferences.reducedMotion;
    changed = true;
  }
  if (typeof preferences.animationScale === "number" && Number.isFinite(preferences.animationScale)) {
    const next = Math.max(0, Math.min(10, preferences.animationScale));
    if (next !== systemAnimationScale) {
      systemAnimationScale = next;
      changed = true;
    }
  }
  if (changed) notifyPreferences();
}

/** True when animations should be skipped (reduced-motion preference). */
export function getReducedMotion(): boolean {
  return reducedMotionOverride ?? systemReducedMotion;
}

/** Current animation scale multiplier: 0 when reduced motion is active, else the configured scale. */
export function getAnimationScale(): number {
  if (getReducedMotion()) return 0;
  return animationScaleOverride ?? systemAnimationScale;
}

/** 0 when motion is disabled, otherwise the animation scale multiplier. */
export function getMotionTimeScale(): number {
  return getAnimationScale();
}

/** Overrides the reduced-motion preference (null restores the host/system value). */
export function setReducedMotion(reduced: boolean | null): void {
  const next = typeof reduced === "boolean" ? reduced : null;
  if (next === reducedMotionOverride) return;
  reducedMotionOverride = next;
  notifyPreferences();
}

/** Sets the global animation scale (clamped to 0..10; null restores the host/system value). */
export function setAnimationScale(scale: number | null): void {
  const next = typeof scale === "number" && Number.isFinite(scale) ? Math.max(0, Math.min(10, scale)) : null;
  if (next === animationScaleOverride) return;
  animationScaleOverride = next;
  notifyPreferences();
}

/** Subscribes to preference/scale changes; returns an unsubscribe function. */
export function subscribeMotionPreferences(listener: () => void): () => void {
  preferenceListeners.add(listener);
  return () => { preferenceListeners.delete(listener); };
}

/**
 * Evaluates a reduced-motion / no-preference CSS media feature. Other feature
 * names return null so the general media matcher can handle them.
 */
export function matchMotionPreference(name: string, value?: string): boolean | null {
  if (name !== "prefers-reduced-motion") return null;
  const reduced = getReducedMotion();
  if (value === undefined) return true; // boolean feature: the preference always exists
  if (value === "reduce" || value === "reduce-motion") return reduced;
  if (value === "no-preference") return !reduced;
  return false;
}

// --- Clock -----------------------------------------------------------------

function clock(): number {
  const host = getHollowHostOrNull();
  if (host && typeof host.now === "function") return host.now();
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return perf && typeof perf.now === "function" ? perf.now() : Date.now();
}

/** Shared motion clock (milliseconds from the host, or performance.now fallback). */
export function motionNow(): number {
  return clock();
}

// --- Track store -----------------------------------------------------------

interface PropAnimation {
  from: number;
  to: number;
  start: number;
  delay: number;
  duration: number;
  easing: (t: number) => number;
  resolve: () => void;
}

interface MotionTrack {
  base: Partial<Record<MotionProp, number>>;
  anims: Partial<Record<MotionProp, PropAnimation>>;
}

const tracks = new Map<string, MotionTrack>();
const layoutKeys = new Map<string, MotionTransition | undefined>();
const layoutRects = new Map<string, MotionRect>();
let frameScheduler: (() => void) | null = null;

function ease(kind: MotionEasing | undefined): (t: number) => number {
  if (typeof kind === "function") return kind;
  switch (kind) {
    case "linear": return (t) => t;
    case "ease-in": return (t) => t * t * t;
    case "ease": return (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    case "ease-in-out": return (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    case "ease-out":
    default: return (t) => 1 - Math.pow(1 - t, 3);
  }
}

function baseValue(track: MotionTrack | undefined, prop: MotionProp): number {
  const value = track?.base[prop];
  return typeof value === "number" ? value : DEFAULT_VALUES[prop];
}

function animateValue(anim: PropAnimation, now: number): number {
  const elapsed = now - anim.start;
  if (elapsed >= anim.delay + anim.duration || anim.duration <= 0) return anim.to;
  if (elapsed <= anim.delay) return anim.from;
  return anim.from + (anim.to - anim.from) * anim.easing((elapsed - anim.delay) / anim.duration);
}

function valueAt(track: MotionTrack | undefined, prop: MotionProp, now: number): number {
  const anim = track?.anims[prop];
  return anim ? animateValue(anim, now) : baseValue(track, prop);
}

function trackIsEmpty(track: MotionTrack): boolean {
  if (Object.keys(track.anims).length > 0) return false;
  for (const prop of MOTION_PROPS) {
    const value = track.base[prop];
    if (value !== undefined && !isDefaultValue(prop, value)) return false;
  }
  return true;
}

function cleanupTrack(key: string, track: MotionTrack): void {
  if (trackIsEmpty(track)) tracks.delete(key);
}

function activeAnimationCount(): number {
  let count = 0;
  for (const track of tracks.values()) count += Object.keys(track.anims).length;
  return count;
}

function requestFrame(): void {
  if (frameScheduler) frameScheduler();
}

/** Installs (or clears) the callback that repaints the next motion frame. */
export function setMotionFrameScheduler(scheduler: (() => void) | null): void {
  frameScheduler = scheduler;
}

/**
 * Current paint-stage values for a node, or null when the node has no active
 * overrides (so the common case costs one map lookup). Values of running
 * animations are sampled at `now` without waiting for the next tick.
 */
export function getMotionValues(key: string | undefined, now: number = clock()): MotionValues | null {
  if (!key) return null;
  const track = tracks.get(key);
  if (!track) return null;
  const values: MotionValues = { ...DEFAULT_VALUES };
  let differs = false;
  for (const prop of MOTION_PROPS) {
    const value = valueAt(track, prop, now);
    values[prop] = value;
    if (!isDefaultValue(prop, value)) differs = true;
  }
  return differs ? values : null;
}

/** Number of property animations currently running (gesture offsets at rest are not counted). */
export function getActiveMotionCount(): number {
  return activeAnimationCount();
}

/** Directly sets paint-stage values (gesture drag frames), cancelling running animations on those properties. */
export function setMotionValues(key: string, values: MotionTarget, repaint = true): void {
  if (!key) return;
  const target = normalizeTarget(values);
  let track = tracks.get(key);
  if (!track) {
    track = { base: {}, anims: {} };
    tracks.set(key, track);
  }
  for (const prop of MOTION_PROPS) {
    const value = target[prop];
    if (value === undefined) continue;
    const anim = track.anims[prop];
    if (anim) {
      anim.resolve();
      delete track.anims[prop];
    }
    track.base[prop] = value;
  }
  cleanupTrack(key, track);
  if (repaint) requestFrame();
}

function snapProp(key: string, prop: MotionProp, value: number): void {
  const track = tracks.get(key);
  if (!track) return;
  const anim = track.anims[prop];
  if (anim) {
    anim.resolve();
    delete track.anims[prop];
  }
  track.base[prop] = value;
  cleanupTrack(key, track);
}

/** Stops running animations (for one node, or one property) and keeps displayed values. */
export function cancelMotion(key: string, props?: MotionProp[]): void {
  const track = tracks.get(key);
  if (!track) return;
  const now = clock();
  const list = props ?? MOTION_PROPS;
  let changed = false;
  for (const prop of list) {
    const anim = track.anims[prop];
    if (!anim) continue;
    const value = prop === "opacity" ? clamp01(animateValue(anim, now)) : animateValue(anim, now);
    delete track.anims[prop];
    track.base[prop] = value;
    anim.resolve();
    changed = true;
  }
  cleanupTrack(key, track);
  if (changed) requestFrame();
}

/** Immediately removes all paint overrides for a node. */
export function clearMotionValues(key: string): void {
  const track = tracks.get(key);
  if (!track) return;
  for (const anim of Object.values(track.anims)) anim.resolve?.();
  tracks.delete(key);
  requestFrame();
}

function startAnimation(key: string, prop: MotionProp, from: number, to: number, transition: MotionTransition, startNow: number): PropAnimation | null {
  const scale = getMotionTimeScale();
  const duration = Math.max(0, transition.duration ?? 240) * scale;
  const delay = Math.max(0, transition.delay ?? 0) * scale;
  if (duration + delay <= 0 || Math.abs(to - from) < 1e-6) {
    snapProp(key, prop, to);
    return null;
  }
  let track = tracks.get(key);
  if (!track) {
    track = { base: {}, anims: {} };
    tracks.set(key, track);
  }
  const previous = track.anims[prop];
  if (previous) previous.resolve();
  const anim: PropAnimation = { from, to, start: startNow, delay, duration, easing: ease(transition.easing), resolve: () => {} };
  track.anims[prop] = anim;
  return anim;
}

/**
 * Animates one or more paint-stage properties to `to`. Unspecified
 * properties are left alone. `from` is the displayed value at the current
 * time (so retargeting mid-flight is seamless).
 */
export function animateMotion(key: string, to: MotionTarget, transition: MotionTransition = {}): MotionHandle {
  const target = normalizeTarget(to);
  const now = clock();
  let track = tracks.get(key);
  const pending: PropAnimation[] = [];
  const entries: Array<[MotionProp, number, number]> = [];
  for (const prop of MOTION_PROPS) {
    const nextValue = target[prop];
    if (nextValue === undefined) continue;
    const from = valueAt(track, prop, now);
    if (!track) {
      track = { base: {}, anims: {} };
      tracks.set(key, track);
    }
    if (!isDefaultValue(prop, from)) track.base[prop] = from;
    const anim = startAnimation(key, prop, from, nextValue, transition, now);
    if (anim) pending.push(anim);
    entries.push([prop, from, nextValue]);
  }
  if (track) cleanupTrack(key, track);
  requestFrame();

  let settled = false;
  let resolveFinished: () => void = () => {};
  const finished = new Promise<void>((resolve) => { resolveFinished = resolve; });
  const settle = () => {
    if (settled) return;
    settled = true;
    resolveFinished();
  };
  // Resolve only after every property animation has finished or been cancelled.
  let remaining = pending.length;
  const onPropDone = () => {
    remaining -= 1;
    if (remaining <= 0) settle();
  };
  for (const anim of pending) anim.resolve = onPropDone;
  if (pending.length === 0) settle();

  return {
    finished,
    cancel() {
      const now = clock();
      const current = tracks.get(key);
      for (const [prop] of entries) {
        const anim = current?.anims[prop];
        if (anim && pending.includes(anim)) {
          const shown = animateValue(anim, now);
          delete current!.anims[prop];
          current!.base[prop] = prop === "opacity" ? clamp01(shown) : shown;
          anim.resolve();
        }
      }
      if (current) cleanupTrack(key, current);
      requestFrame();
    },
    finish() {
      for (const [prop, , toValue] of entries) snapProp(key, prop, toValue);
      settle();
      requestFrame();
    },
  };
}

/** Throws away all motion tracks, layout state and pending animations (window create, reload, close). */
export function resetMotion(): void {
  for (const track of tracks.values()) {
    for (const anim of Object.values(track.anims)) anim.resolve?.();
  }
  tracks.clear();
  layoutKeys.clear();
  layoutRects.clear();
}

/**
 * Advances animations to `now`: finished properties commit their target and
 * resolve their handles. Returns the number of property animations still
 * running and requests the next frame when any remain. The window calls this
 * from its motion frame timer right before a paint-only repaint.
 */
export function tickMotion(now: number = clock()): number {
  for (const [key, track] of [...tracks]) {
    for (const prop of MOTION_PROPS) {
      const anim = track.anims[prop];
      if (!anim) continue;
      if (now >= anim.start + anim.delay + anim.duration) {
        delete track.anims[prop];
        track.base[prop] = anim.to;
        anim.resolve();
      }
    }
    cleanupTrack(key, track);
  }
  const remaining = activeAnimationCount();
  if (remaining > 0) requestFrame();
  return remaining;
}

/** True when every supplied motion value is at its default (no motion override needed). */
export function isDefaultMotionTarget(target: MotionTarget | undefined): boolean {
  if (!target) return true;
  for (const prop of MOTION_PROPS) {
    const value = target[prop];
    if (typeof value === "number" && Number.isFinite(value) && !isDefaultValue(prop, value)) return false;
  }
  return true;
}

/**
 * Resting target for a <Motion> enter/animate pair: properties set by `enter`
 * return to their defaults unless `animate` overrides them.
 */
export function restingMotionTarget(
  enter: MotionTarget | undefined,
  animate: MotionTarget | undefined,
  exit?: MotionTarget,
): MotionTarget {
  const target: MotionTarget = {};
  for (const prop of MOTION_PROPS) {
    if (typeof enter?.[prop] === "number" || typeof exit?.[prop] === "number") target[prop] = DEFAULT_VALUES[prop];
    if (typeof animate?.[prop] === "number") target[prop] = animate[prop];
  }
  return target;
}

/** Snaps paint-stage values (cancelling running animations on them) and reports the displayed values. */
export function snapMotionValues(key: string, values: MotionTarget): void {
  setMotionValues(key, values, false);
}

/**
 * Sets start values immediately (no repaint), then animates to the target
 * with the transition. Used by <Motion> phases (enter/exit/animate).
 */
export function animateMotionFrom(
  key: string,
  from: MotionTarget | undefined,
  to: MotionTarget,
  transition: MotionTransition = {},
): MotionHandle {
  if (from) setMotionValues(key, from, false);
  return animateMotion(key, to, transition);
}

// --- FLIP layout animation -------------------------------------------------

/** Marks a node path as layout-animated (with an optional FLIP transition); returns an unregister function. */
export function registerLayoutMotion(key: string, transition?: MotionTransition): () => void {
  if (!key) return () => {};
  layoutKeys.set(key, transition);
  return () => {
    layoutKeys.delete(key);
    layoutRects.delete(key);
  };
}

function addPropDelta(key: string, prop: MotionProp, delta: number, transition: MotionTransition, now: number): void {
  if (Math.abs(delta) < 0.01) return;
  let track = tracks.get(key);
  if (!track) {
    track = { base: {}, anims: {} };
    tracks.set(key, track);
  }
  const from = valueAt(track, prop, now) + delta;
  const to = baseValue(track, prop);
  startAnimation(key, prop, from, to, transition, now);
}

/**
 * FLIP pass called with the current layout rects before painting. For every
 * registered node whose x/y moved since the previous frame, starts a
 * paint-stage offset animation from the old position to the new one (so no
 * frame is ever painted at the wrong place). Size changes are recorded but
 * not distorted by scaling.
 */
export function applyLayoutMotion(rects: Map<string, MotionRect>, now: number = clock()): void {
  const scale = getMotionTimeScale();
  let changed = false;
  for (const key of [...layoutKeys.keys()]) {
    const rect = rects.get(key);
    if (!rect) {
      // Keep the previous rect while a node is display:none so showing it
      // again can animate from where it was last seen.
      continue;
    }
    const previous = layoutRects.get(key);
    layoutRects.set(key, rect);
    if (!previous || scale <= 0) continue;
    const dx = previous.x - rect.x;
    const dy = previous.y - rect.y;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    const transition = layoutKeys.get(key) ?? layoutTransition;
    addPropDelta(key, "x", dx, transition, now);
    addPropDelta(key, "y", dy, transition, now);
    changed = true;
  }
  for (const key of [...layoutRects.keys()]) {
    if (!layoutKeys.has(key)) layoutRects.delete(key);
  }
  if (changed) requestFrame();
}

/** Default transition used by FLIP layout animations (<Motion layout>). */
export const layoutTransition: MotionTransition = { duration: 260, easing: "ease-out" };

// --- Reduced-motion stylesheet rewriting -----------------------------------

/** Finds the next top-level `@media` block: [start, openBrace, closeBrace]. */
function nextMediaBlock(css: string, from: number): { start: number; prelude: string; open: number; close: number } | null {
  const lower = css.toLowerCase();
  let index = from;
  while ((index = lower.indexOf("@media", index)) >= 0) {
    // Skip occurrences inside comments or strings by scanning from a safe cursor.
    let cursor = index + 6;
    let quote = "";
    for (let i = 0; i < index; i++) {
      const ch = css[i];
      if (quote) { if (ch === quote && css[i - 1] !== "\\") quote = ""; }
      else if (ch === '"' || ch === "'") quote = ch;
    }
    if (quote) { index += 6; continue; }
    // Find the opening brace (respecting parentheses and quotes in the prelude).
    quote = "";
    let paren = 0;
    let open = -1;
    for (; cursor < css.length; cursor++) {
      const ch = css[cursor];
      if (quote) { if (ch === quote && css[cursor - 1] !== "\\") quote = ""; continue; }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "(") paren++;
      else if (ch === ")") paren--;
      else if (ch === "{" && paren === 0) { open = cursor; break; }
    }
    if (open < 0) return null;
    quote = "";
    let depth = 1;
    let close = -1;
    for (let i = open + 1; i < css.length; i++) {
      const ch = css[i];
      if (quote) { if (ch === quote && css[i - 1] !== "\\") quote = ""; continue; }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === "/" && css[i + 1] === "*") {
        const end = css.indexOf("*/", i + 2);
        if (end < 0) return null;
        i = end + 1;
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") { depth--; if (depth === 0) { close = i; break; } }
    }
    if (close < 0) return null;
    return { start: index, prelude: css.slice(index + 6, open).trim(), open, close };
  }
  return null;
}

/**
 * Rewrites reduced-motion `@media` blocks so the C stylesheet engine (which
 * has no access to the live preference) evaluates them correctly: matching
 * blocks are unwrapped in place, non-matching blocks are removed. Other media
 * blocks are left untouched. `matcher` evaluates a media query prelude.
 */
export function rewriteReducedMotionCss(
  css: string,
  matcher: (query: string) => boolean,
): string {
  if (!css || !/prefers-reduced-motion/i.test(css)) return css;
  let result = "";
  let cursor = 0;
  for (;;) {
    const block = nextMediaBlock(css, cursor);
    if (!block) { result += css.slice(cursor); break; }
    const body = rewriteReducedMotionCss(css.slice(block.open + 1, block.close), matcher);
    result += css.slice(cursor, block.start);
    if (/prefers-reduced-motion/i.test(block.prelude)) {
      if (matcher(block.prelude)) result += body;
    } else {
      result += css.slice(block.start, block.open + 1) + body + "}";
    }
    cursor = block.close + 2 > css.length ? css.length : block.close + 1;
  }
  return result;
}
