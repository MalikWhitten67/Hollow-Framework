/**
 * Declarative paint-stage motion: <Motion>.
 *
 *   <Motion enter={{ opacity: 0, y: 12 }} exit={{ opacity: 0, y: -8 }} show={open} transition={{ duration: 220 }}>
 *     <box style={{ padding: 12, background: "#ffffff" }}>Hello</box>
 *   </Motion>
 *
 * Values ({ opacity, x, y, scale, scaleX, scaleY, rotate }) animate on the
 * paint stage through runtime/motion.ts keyed by the host node's render path,
 * so a running animation never re-renders components or re-runs layout.
 *
 * - `enter`: starting values when the element appears; animates to the
 *   resting target (defaults, with any `animate` overrides).
 * - `animate`: resting overrides while shown; changes animate from the
 *   currently displayed values.
 * - `exit`: target values when `show` becomes false; the element unmounts
 *   after the exit animation completes (or becomes display:none with
 *   `keepMounted`, so its state is preserved for the next enter).
 * - `layout`: FLIP-animates x/y when siblings reflow (pass true for the
 *   default transition or a transition object).
 * - `transition`: one transition for all phases or
 *   `{ enter, exit, animate, layout }`.
 *
 * On the very first frame of an enter the host node's render path is not yet
 * attached (host refs commit after the frame paints), so the enter values are
 * applied as an inline fallback style for that frame. The effect that starts
 * the real paint-stage animation runs right after refs commit, drops the
 * fallback, and animates from the enter values with no flash.
 */
import { useEffect, useRef, useState, useCallback } from "../hooks";
import { jsx, type HollowChild } from "../jsx-runtime";
import { assignRef, type HollowNodeHandle, type Ref } from "../refs";
import {
  animateMotion,
  animateMotionFrom,
  clearMotionValues,
  isDefaultMotionTarget,
  registerLayoutMotion,
  restingMotionTarget,
  type MotionTarget,
  type MotionTransition,
} from "../motion";

export interface MotionTransitionGroup {
  enter?: MotionTransition;
  exit?: MotionTransition;
  animate?: MotionTransition;
  layout?: MotionTransition;
}

export type MotionPhase = "enter" | "shown" | "exit" | "hidden";

export interface MotionProps {
  /** Whether the element is shown. Default true. */
  show?: boolean;
  /** Starting paint values when the element enters. */
  enter?: MotionTarget;
  /** Target paint values while the element exits (show false). */
  exit?: MotionTarget;
  /** Resting paint overrides while shown; changes animate in place. */
  animate?: MotionTarget;
  /** Transition for every phase, or per-phase transitions. */
  transition?: MotionTransition | MotionTransitionGroup;
  /** FLIP layout animation when the element moves; true or a transition. */
  layout?: boolean | MotionTransition;
  /** Called once when an exit finishes and the element is removed/hidden. */
  onExitComplete?: () => void;
  /** Keep the host element mounted with display:none while hidden. */
  keepMounted?: boolean;
  /** Host element to render. Default "box". */
  as?: "box" | "row" | "column";
  id?: string;
  className?: string;
  style?: Record<string, unknown>;
  /** Receives the rendered host node's handle (path, rect, focus). */
  nodeRef?: Ref<HollowNodeHandle>;
  /** Alias of nodeRef, so <Motion ref={...}> works without forwardRef. */
  ref?: Ref<HollowNodeHandle>;
  children?: HollowChild;
  /** Any other host prop (onClick, role, aria-*, ...) is forwarded. */
  [prop: string]: unknown;
}

interface MotionState {
  /** Host element is rendered (true) or the component returns null. */
  present: boolean;
  /** Host element is display:none (keepMounted after exit). */
  hidden: boolean;
  phase: MotionPhase;
}

const MOTION_PROP_NAMES = ["opacity", "x", "y", "scale", "scaleX", "scaleY", "rotate"] as const;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function targetSignature(target: MotionTarget | undefined): string {
  if (!target) return "";
  const parts: string[] = [];
  for (const prop of MOTION_PROP_NAMES) {
    const value = target[prop];
    if (typeof value === "number" && Number.isFinite(value)) parts.push(prop + ":" + value);
  }
  return parts.join(",");
}

function isTransitionGroup(transition: MotionTransition | MotionTransitionGroup | undefined): transition is MotionTransitionGroup {
  if (!transition) return false;
  return "enter" in transition || "exit" in transition || "animate" in transition || "layout" in transition;
}

function transitionFor(
  transition: MotionTransition | MotionTransitionGroup | undefined,
  kind: "enter" | "exit" | "animate",
): MotionTransition {
  if (!transition) return {};
  if (isTransitionGroup(transition)) return transition[kind] ?? {};
  return transition;
}

function resolveLayoutTransition(
  layout: boolean | MotionTransition | undefined,
  transition: MotionTransition | MotionTransitionGroup | undefined,
): MotionTransition | undefined {
  if (layout === true) return isTransitionGroup(transition) ? transition.layout : undefined;
  if (layout && typeof layout === "object") return layout;
  return undefined;
}

/** CSS text for the paint-stage motion transform (matching paint.ts pivot order). */
function motionTransformCss(target: MotionTarget): string {
  const parts: string[] = [];
  const x = typeof target.x === "number" && Number.isFinite(target.x) ? target.x : 0;
  const y = typeof target.y === "number" && Number.isFinite(target.y) ? target.y : 0;
  if (Math.abs(x) > 1e-4 || Math.abs(y) > 1e-4) parts.push(`translate(${x}px, ${y}px)`);
  const rotate = typeof target.rotate === "number" && Number.isFinite(target.rotate) ? target.rotate : 0;
  if (Math.abs(rotate) > 1e-4) parts.push(`rotate(${rotate}deg)`);
  const scale = typeof target.scale === "number" && Number.isFinite(target.scale) ? target.scale : 1;
  const scaleX = typeof target.scaleX === "number" && Number.isFinite(target.scaleX) ? target.scaleX : 1;
  const scaleY = typeof target.scaleY === "number" && Number.isFinite(target.scaleY) ? target.scaleY : 1;
  const sx = scale * scaleX;
  const sy = scale * scaleY;
  if (Math.abs(sx - 1) > 1e-4 || Math.abs(sy - 1) > 1e-4) parts.push(`scale(${sx}, ${sy})`);
  return parts.join(" ");
}

function ownTransformCss(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object") {
    const matrix = value as Record<string, unknown>;
    if (["a", "b", "c", "d", "e", "f"].every((key) => typeof matrix[key] === "number")) {
      return `matrix(${["a", "b", "c", "d", "e", "f"].map((key) => matrix[key]).join(", ")})`;
    }
  }
  return "";
}

function baseOpacity(style: Record<string, unknown>): number {
  const value = style.opacity;
  if (typeof value === "number" && Number.isFinite(value)) return clamp01(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return clamp01(parsed);
  }
  return 1;
}

/** Applies enter values directly to an inline style (first-frame fallback before the path exists). */
function applyEnterFallback(style: Record<string, unknown>, enter: MotionTarget): Record<string, unknown> {
  const next = { ...style };
  if (typeof enter.opacity === "number" && Number.isFinite(enter.opacity)) {
    next.opacity = clamp01(baseOpacity(style) * clamp01(enter.opacity));
  }
  const motionCss = motionTransformCss(enter);
  if (motionCss) {
    const own = ownTransformCss(style.transform);
    next.transform = own ? `${motionCss} ${own}` : motionCss;
  }
  return next;
}

export function Motion(props: MotionProps): HollowChild {
  const {
    show = true,
    enter,
    exit,
    animate,
    transition,
    layout,
    onExitComplete,
    keepMounted = false,
    as = "box",
    id,
    className,
    style,
    nodeRef,
    ref,
    children,
    ...rest
  } = props;

  const hasEnter = !isDefaultMotionTarget(enter);
  const hasExit = !isDefaultMotionTarget(exit);

  const [state, setState] = useState<MotionState>(() => {
    if (show) return { present: true, hidden: false, phase: hasEnter ? "enter" : "shown" };
    return keepMounted
      ? { present: true, hidden: true, phase: "hidden" }
      : { present: false, hidden: true, phase: "hidden" };
  });

  const handleRef = useRef<HollowNodeHandle | null>(null);
  // Last known render path; kept after detach so unmount cleanup can clear the
  // motion track (host refs detach before component effect cleanups run).
  const pathRef = useRef("");
  const generationRef = useRef(0);
  const exitNotifiedRef = useRef(false);
  const lastAnimateRef = useRef<string | null>(null);
  const layoutKeyRef = useRef("");
  const layoutCleanupRef = useRef<(() => void) | null>(null);
  const showRef = useRef(show);
  const keepMountedRef = useRef(keepMounted);
  const onExitCompleteRef = useRef(onExitComplete);
  const nodeRefRef = useRef(nodeRef);
  const refRef = useRef(ref);
  const attachRef = useRef<((handle: HollowNodeHandle | null) => void) | null>(null);
  showRef.current = show;
  keepMountedRef.current = keepMounted;
  onExitCompleteRef.current = onExitComplete;
  nodeRefRef.current = nodeRef;
  refRef.current = ref;

  const setNode = useCallback((handle: HollowNodeHandle | null) => {
    handleRef.current = handle;
    if (handle) pathRef.current = handle.path;
    assignRef(nodeRefRef.current, handle);
    assignRef(refRef.current, handle);
    attachRef.current?.(handle);
  }, []);

  function finishExit(path: string): void {
    if (exitNotifiedRef.current) return;
    exitNotifiedRef.current = true;
    if (path) clearMotionValues(path);
    if (keepMountedRef.current) {
      setState((prev) => (prev.present ? { present: true, hidden: true, phase: "hidden" } : prev));
    } else {
      setState({ present: false, hidden: true, phase: "hidden" });
    }
    const notify = onExitCompleteRef.current;
    if (notify) notify();
  }

  // Runs after refs commit (handleRef is already attached): drives show/exit,
  // enter/animate animations and the FLIP layout registration.
  useEffect(() => {
    const path = handleRef.current?.path ?? "";
    const animateSignature = targetSignature(animate);

    // FLIP layout registration. Re-registering with the same key updates the
    // transition without forgetting the previous rect (no cleanup call).
    const layoutKey = layout && path && state.present ? path : "";
    if (layoutKey !== layoutKeyRef.current) {
      layoutCleanupRef.current?.();
      layoutCleanupRef.current = null;
      layoutKeyRef.current = layoutKey;
    }
    if (layoutKey) {
      layoutCleanupRef.current = registerLayoutMotion(layoutKey, resolveLayoutTransition(layout, transition));
    }

    // Hidden / not rendered: wait for show.
    if (!show) {
      if (!state.present || state.hidden || state.phase === "hidden" || state.phase === "exit") return;
      if (!path || !hasExit) {
        finishExit(path);
        return;
      }
      const generation = ++generationRef.current;
      setState((prev) => (prev.phase === "exit" ? prev : { ...prev, phase: "exit" }));
      const handle = animateMotion(path, exit!, transitionFor(transition, "exit"));
      void handle.finished.then(() => {
        if (generationRef.current !== generation) return;
        if (showRef.current) return;
        finishExit(path);
      });
      return;
    }

    // show is true.
    if (!state.present || state.hidden) {
      // Bring the element back: render it (with the enter fallback style) and
      // let the next commit start the enter animation now that the path exists.
      exitNotifiedRef.current = false;
      lastAnimateRef.current = null;
      setState({ present: true, hidden: false, phase: hasEnter ? "enter" : "shown" });
      return;
    }

    if (state.phase === "enter") {
      if (!path) return;
      exitNotifiedRef.current = false;
      ++generationRef.current;
      const target = restingMotionTarget(enter, animate, exit);
      animateMotionFrom(path, hasEnter ? enter : undefined, target, transitionFor(transition, "enter"));
      lastAnimateRef.current = animateSignature;
      // Drop the inline fallback: the motion track now holds the enter values.
      setState((prev) => (prev.phase === "enter" ? { ...prev, phase: "shown" } : prev));
      return;
    }

    if (state.phase === "exit") {
      // show turned true again mid-exit: reverse from the displayed values.
      if (!path) return;
      exitNotifiedRef.current = false;
      ++generationRef.current;
      const target = restingMotionTarget(enter, animate, exit);
      animateMotion(path, target, transitionFor(transition, "enter"));
      lastAnimateRef.current = animateSignature;
      setState((prev) => (prev.phase === "exit" ? { ...prev, phase: "shown" } : prev));
      return;
    }

    // Shown: animate changes to the resting target in place.
    if (path && animateSignature !== lastAnimateRef.current) {
      lastAnimateRef.current = animateSignature;
      const target = restingMotionTarget(enter, animate, exit);
      animateMotion(path, target, transitionFor(transition, "animate"));
    }
  });

  // Unmount cleanup: unregister FLIP and drop any paint overrides for this node.
  useEffect(() => () => {
    layoutCleanupRef.current?.();
    layoutCleanupRef.current = null;
    layoutKeyRef.current = "";
    ++generationRef.current;
    const path = pathRef.current;
    if (path) clearMotionValues(path);
  }, []);

  if (!state.present) return null;

  let finalStyle: Record<string, unknown> | undefined = style ? { ...style } : undefined;
  if (state.phase === "enter" && hasEnter && !state.hidden) {
    finalStyle = applyEnterFallback(finalStyle ?? {}, enter!);
  }
  if (state.hidden) {
    finalStyle = { ...(finalStyle ?? {}), display: "none" };
  }

  const hostProps: Record<string, unknown> = {
    ...rest,
    ref: setNode,
    style: finalStyle,
  };
  if (id !== undefined) hostProps.id = id;
  if (className !== undefined) hostProps.className = className;
  if (children !== undefined) hostProps.children = children;
  return jsx(as, hostProps) as HollowChild;
}
