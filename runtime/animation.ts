/**
 * Animation primitives.
 *
 * `useAnimatedValue` tweens a number (sizes, positions, colors via
 * `mixColor(from, to, t)`, counts, or anything a component renders from).
 * For motion that must not re-render components or re-run layout, use the
 * paint-stage APIs: `animateMotion` / `setMotionValues` / `useDrag` and the
 * declarative `<Motion>` component, which animate opacity, transform and FLIP
 * layout offsets directly in paint commands.
 *
 *   const opacityish = useAnimatedValue(expanded ? 1 : 0, { duration: 180 });
 *   <box style={{ background: mixColor("#1f2937", "#5968e8", opacityish) }} />
 *
 * The tween runs on the host timer (the same timer the window loop uses), so
 * it works on the Bun host and the embedded QuickJS host alike. Duration is
 * scaled by the animation scale and snaps when reduced motion is active. The
 * cleanup cancels pending frames when the component unmounts or the target changes.
 */
import { useEffect, useRef, useState } from "./hooks";
import { getHollowHost } from "./host";
import { useMotionPreferences } from "./responsive";

export type Easing = (t: number) => number;

export const Easing = {
  linear: (t: number): number => t,
  easeIn: (t: number): number => t * t,
  easeOut: (t: number): number => 1 - (1 - t) * (1 - t),
  easeInOut: (t: number): number => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
};

export interface AnimationOptions {
  /** Milliseconds for the tween. 0 jumps straight to the target. Default 200. */
  duration?: number;
  /** Default Easing.easeOut. */
  easing?: Easing;
  /** Frame interval in ms. Default 16. */
  frameMs?: number;
}

/** Linearly interpolates between two numbers. */
export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

function parseHexColor(color: string): [number, number, number] | null {
  const value = color.trim();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
  if (short) return [parseInt(short[1] + short[1], 16), parseInt(short[2] + short[2], 16), parseInt(short[3] + short[3], 16)];
  const full = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
  if (full) return [parseInt(full[1], 16), parseInt(full[2], 16), parseInt(full[3], 16)];
  return null;
}

/** Blends two #rgb / #rrggbb colors; t is clamped to 0..1. Falls back to `to` when t >= 1. */
export function mixColor(from: string, to: string, t: number): string {
  const clamped = Math.min(1, Math.max(0, t));
  const a = parseHexColor(from);
  const b = parseHexColor(to);
  if (!a || !b) return clamped >= 1 ? to : from;
  const channel = (i: number) => Math.round(a[i] + (b[i] - a[i]) * clamped).toString(16).padStart(2, "0");
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}

/**
 * Tweens a number towards `target` and returns the current value. Changing
 * `target` starts a new tween from wherever the previous one had reached.
 */
export function useAnimatedValue(target: number, options: AnimationOptions = {}): number {
  // Re-render (and restart from the current value) when the motion preference
  // changes; scale 0 (reduced motion) makes the tween snap to its target.
  const animationScale = useMotionPreferences().animationScale;
  const duration = (options.duration ?? 200) * animationScale;
  const easing = options.easing ?? Easing.easeOut;
  const frameMs = Math.max(4, options.frameMs ?? 16);

  const [value, setValue] = useState(target);
  const current = useRef(target);
  const timer = useRef<number | null>(null);
  const host = getHollowHost();

  useEffect(() => {
    if (timer.current !== null) {
      host.clearTimeout(timer.current);
      timer.current = null;
    }
    const from = current.current;
    if (duration <= 0 || from === target) {
      current.current = target;
      setValue(target);
      return;
    }
    const start = host.now();
    const step = () => {
      const progress = Math.min(1, Math.max(0, (host.now() - start) / duration));
      const next = from + (target - from) * easing(progress);
      current.current = progress >= 1 ? target : next;
      setValue(current.current);
      timer.current = progress < 1 ? host.setTimeout(step, frameMs) : null;
    };
    step();
    return () => {
      if (timer.current !== null) {
        host.clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [target, duration, frameMs, easing]);

  return value;
}
