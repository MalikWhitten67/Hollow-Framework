/**
 * Gesture-driven paint-stage animations: drag, pan and pinch.
 *
 * The hooks never re-render components or re-run layout while a gesture is
 * active. A gesture node's paint offsets live in runtime/motion.ts keyed by
 * the host node's render path, so dragging only requests motion frames.
 *
 *   const drag = useDrag({ axis: "x", constrain: ({ x }) => ({ x: Math.max(0, x), y: 0 }), inertia: true });
 *   <box ref={drag.ref} {...drag.bind} style={{ width: 120, height: 48 }} />
 *
 *   const pan = usePan({ axis: "both", inertia: true });
 *   <box ref={pan.ref} {...pan.bind} style={{ overflow: "hidden" }}>...</box>
 *
 *   const pinch = usePinch({ min: 0.5, max: 3 });
 *   <box ref={pinch.ref} {...pinch.bind}>...</box>
 *
 * Host mouse events: onMouseDown(localX, localY, absX, absY), onMouseMove is
 * dispatched to the focused node with local + absolute window coordinates and
 * onMouseUp() carries no arguments, so drags track the absolute pointer.
 * Pinch and wheel-panning use onWheel(delta, absX, absY) (wheel notches; a
 * handler returning true consumes the gesture so scrolling does not run).
 */
import { useCallback, useEffect, useRef } from "./hooks";
import { getHollowHostOrNull } from "./host";
import type { RefCallback, HollowNodeHandle } from "./refs";
import {
  animateMotion,
  clearMotionValues,
  getMotionTimeScale,
  getMotionValues,
  motionNow,
  setMotionValues,
  type MotionTarget,
  type MotionTransition,
  type MotionValues,
} from "./motion";

const IDENTITY_VALUES: MotionValues = { opacity: 1, x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotate: 0 };

function readMotion(path: string | undefined): MotionValues {
  const values = path ? getMotionValues(path) : null;
  return values ? { ...values } : { ...IDENTITY_VALUES };
}

// --- Springs ---------------------------------------------------------------

export interface SpringOptions {
  /** Spring stiffness (default 180). */
  stiffness?: number;
  /** Damping coefficient (default 24; lower values overshoot more). */
  damping?: number;
  /** Moving mass (default 1). */
  mass?: number;
  /** Normalized rest threshold used to estimate settle time (default 0.002). */
  restDelta?: number;
}

function springParameters(options: SpringOptions = {}) {
  const stiffness = Math.max(1e-3, Number.isFinite(options.stiffness) ? options.stiffness! : 180);
  const damping = Math.max(0, Number.isFinite(options.damping) ? options.damping! : 24);
  const mass = Math.max(1e-3, Number.isFinite(options.mass) ? options.mass! : 1);
  const restDelta = Math.max(1e-4, Number.isFinite(options.restDelta) ? options.restDelta! : 0.002);
  const omega = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const decay = zeta < 1 ? zeta * omega : omega;
  const settleSeconds = Math.log(1 / restDelta) / Math.max(1e-3, decay);
  return { omega, zeta, settleSeconds };
}

/**
 * Easing function for a damped spring evaluated over normalized time 0..1.
 * Underdamped springs overshoot and settle; critically/overdamped springs
 * ease in without overshoot. Always returns exactly 1 at t = 1.
 */
export function springEasing(options: SpringOptions = {}): (t: number) => number {
  const { omega, zeta, settleSeconds } = springParameters(options);
  if (zeta < 1) {
    const damped = omega * Math.sqrt(1 - zeta * zeta);
    const coefficient = (zeta * omega) / damped;
    return (t: number) => {
      if (t <= 0) return 0;
      if (t >= 1) return 1;
      const time = t * settleSeconds;
      const decay = Math.exp(-zeta * omega * time);
      return 1 - decay * (Math.cos(damped * time) + coefficient * Math.sin(damped * time));
    };
  }
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    const time = t * settleSeconds;
    return 1 - Math.exp(-omega * time) * (1 + omega * time);
  };
}

/** A MotionTransition that runs a spring: duration from the estimated settle time (or explicit duration). */
export function spring(options: SpringOptions & { duration?: number } = {}): MotionTransition {
  const { settleSeconds } = springParameters(options);
  const estimated = Math.max(120, Math.min(2400, Math.round(settleSeconds * 1000)));
  const duration = typeof options.duration === "number" && Number.isFinite(options.duration)
    ? Math.max(0, options.duration)
    : estimated;
  return { duration, easing: springEasing(options) };
}

// --- Drag / Pan ------------------------------------------------------------

export type GestureAxis = "both" | "x" | "y";

export interface GesturePoint {
  x: number;
  y: number;
}

export interface DragOptions {
  /** Axis the gesture may move along (default "both"). */
  axis?: GestureAxis;
  /** Clamps/transforms the absolute paint offset ({ x, y }, defaults are 0). */
  constrain?: (point: GesturePoint) => GesturePoint;
  /** Continue with a decelerating glide after release (default false; usePan defaults true). */
  inertia?: boolean;
  /** Deceleration in px/s² for inertia (default 2000). */
  inertiaDeceleration?: number;
  /** Minimum release speed in px/s that triggers inertia (default 60). */
  minVelocity?: number;
  /** Animate back to rest (true = { x: 0, y: 0 }) or to the given target after release. */
  snapBack?: boolean | MotionTarget;
  /** Transition for snapBack/API animations (default 320ms ease-out). */
  transition?: MotionTransition;
  disabled?: boolean;
  onStart?: (values: MotionValues) => void;
  onMove?: (values: MotionValues, delta: GesturePoint) => void;
  onEnd?: (values: MotionValues, velocity: GesturePoint) => void;
}

export interface PanOptions extends DragOptions {
  /** Pan with wheel/trackpad while hovering (default true). */
  wheel?: boolean;
  /** Pixels panned per wheel notch (default 48). */
  wheelStep?: number;
}

export interface DragHandlers {
  onMouseDown: (x: number, y: number, absX?: number, absY?: number) => void;
  onMouseMove: (x: number, y: number, absX?: number, absY?: number) => void;
  onMouseUp: () => void;
}

export interface PanHandlers extends DragHandlers {
  onWheel: (delta: number, absX: number, absY: number) => boolean;
}

export interface DragApi {
  /** Attach to the host element: <box ref={drag.ref} {...drag.bind} />. */
  ref: RefCallback<HollowNodeHandle>;
  bind: DragHandlers;
  /** True between mouse down and mouse up of an active drag. */
  isDragging(): boolean;
  /** Current paint-stage values for the node (x/y are the drag offset). */
  values(): MotionValues;
  /** Programmatically sets paint values (animate with the configured transition). */
  set(values: MotionTarget, animate?: boolean): void;
  /** Returns x/y to rest (or the constrained origin); animated by default. */
  reset(animate?: boolean): void;
}

export interface PanApi extends Omit<DragApi, "bind"> {
  bind: PanHandlers;
}

interface DragSession {
  path: string;
  pointerX: number;
  pointerY: number;
  baseX: number;
  baseY: number;
  currentX: number;
  currentY: number;
  lastTime: number;
  velocityX: number;
  velocityY: number;
}

function applyConstrain(constrain: DragOptions["constrain"], x: number, y: number): GesturePoint {
  if (!constrain) return { x, y };
  const next = constrain({ x, y });
  return {
    x: Number.isFinite(next.x) ? next.x : x,
    y: Number.isFinite(next.y) ? next.y : y,
  };
}

const DEFAULT_GESTURE_TRANSITION: MotionTransition = { duration: 320, easing: "ease-out" };

function useGestureDrag(options: DragOptions & PanOptions, pan: boolean): PanApi {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const pathRef = useRef("");
  const handleRef = useRef<HollowNodeHandle | null>(null);
  const sessionRef = useRef<DragSession | null>(null);

  useEffect(() => () => {
    sessionRef.current = null;
    const path = pathRef.current;
    if (path) clearMotionValues(path);
  }, []);

  // Stable ref so the host node does not detach/reattach on every render.
  const ref = useCallback((handle: HollowNodeHandle | null) => {
    handleRef.current = handle;
    if (handle) pathRef.current = handle.path;
  }, []);

  const onMouseDown = (x: number, y: number, absX?: number, absY?: number): void => {
    const opt = optionsRef.current;
    if (opt.disabled) return;
    const path = pathRef.current;
    if (!path) return;
    const current = readMotion(path);
    const px = typeof absX === "number" ? absX : x;
    const py = typeof absY === "number" ? absY : y;
    // Grab at the currently displayed offset (stops inertia/enter animations).
    setMotionValues(path, { x: current.x, y: current.y });
    sessionRef.current = {
      path,
      pointerX: px,
      pointerY: py,
      baseX: current.x,
      baseY: current.y,
      currentX: current.x,
      currentY: current.y,
      lastTime: motionNow(),
      velocityX: 0,
      velocityY: 0,
    };
    opt.onStart?.(current);
  };

  const onMouseMove = (x: number, y: number, absX?: number, absY?: number): void => {
    const opt = optionsRef.current;
    const session = sessionRef.current;
    if (!session || opt.disabled) return;
    const px = typeof absX === "number" ? absX : x;
    const py = typeof absY === "number" ? absY : y;
    const now = motionNow();
    const axis = opt.axis ?? "both";
    let nx = session.baseX + (px - session.pointerX);
    let ny = session.baseY + (py - session.pointerY);
    if (axis === "x") ny = session.baseY;
    else if (axis === "y") nx = session.baseX;
    const constrained = applyConstrain(opt.constrain, nx, ny);
    nx = constrained.x;
    ny = constrained.y;
    if (axis === "x") ny = session.baseY;
    else if (axis === "y") nx = session.baseX;
    const dt = now - session.lastTime;
    if (dt > 0) {
      const instX = ((nx - session.currentX) / dt) * 1000;
      const instY = ((ny - session.currentY) / dt) * 1000;
      if (dt > 120) {
        session.velocityX = instX;
        session.velocityY = instY;
      } else {
        session.velocityX = session.velocityX * 0.6 + instX * 0.4;
        session.velocityY = session.velocityY * 0.6 + instY * 0.4;
      }
      session.lastTime = now;
    }
    session.currentX = nx;
    session.currentY = ny;
    if (axis === "x") setMotionValues(session.path, { x: nx });
    else if (axis === "y") setMotionValues(session.path, { y: ny });
    else setMotionValues(session.path, { x: nx, y: ny });
    opt.onMove?.(readMotion(session.path), { x: nx - session.baseX, y: ny - session.baseY });
  };

  const onMouseUp = (): void => {
    const session = sessionRef.current;
    if (!session) return;
    sessionRef.current = null;
    const opt = optionsRef.current;
    const axis = opt.axis ?? "both";
    const now = motionNow();
    const stale = now - session.lastTime > 120;
    let vx = stale ? 0 : session.velocityX;
    let vy = stale ? 0 : session.velocityY;
    if (axis === "x") vy = 0;
    else if (axis === "y") vx = 0;
    const values = readMotion(session.path);
    opt.onEnd?.(values, { x: vx, y: vy });
    const path = session.path;

    // Inertia: glide with constant deceleration and stop at rest.
    if (opt.inertia && getMotionTimeScale() > 0) {
      const speed = Math.hypot(vx, vy);
      const minVelocity = Math.max(0, opt.minVelocity ?? 60);
      if (speed >= minVelocity) {
        const deceleration = Math.max(1, opt.inertiaDeceleration ?? 2000);
        const duration = Math.max(120, Math.min(1400, (speed / deceleration) * 1000));
        const distance = (speed * duration) / 2000;
        const directionX = vx / speed;
        const directionY = vy / speed;
        let tx = axis === "y" ? session.baseX : values.x + directionX * distance;
        let ty = axis === "x" ? session.baseY : values.y + directionY * distance;
        const constrained = applyConstrain(opt.constrain, tx, ty);
        tx = constrained.x;
        ty = constrained.y;
        if (axis === "x") ty = session.baseY;
        else if (axis === "y") tx = session.baseX;
        if (Math.abs(tx - values.x) > 0.5 || Math.abs(ty - values.y) > 0.5) {
          animateMotion(path, axis === "x" ? { x: tx } : axis === "y" ? { y: ty } : { x: tx, y: ty }, { duration, easing: "ease-out" });
          return;
        }
      }
    }

    if (opt.snapBack) {
      const snap = opt.snapBack === true ? { x: 0, y: 0 } : opt.snapBack;
      const target: MotionTarget = { x: snap.x ?? 0, y: snap.y ?? 0 };
      const filtered: MotionTarget = axis === "x" ? { x: target.x } : axis === "y" ? { y: target.y } : target;
      animateMotion(path, filtered, opt.transition ?? DEFAULT_GESTURE_TRANSITION);
    }
  };

  const onWheel = (delta: number, _absX: number, _absY: number): boolean => {
    const opt = optionsRef.current;
    if (!pan || opt.disabled || opt.wheel === false) return false;
    const path = pathRef.current;
    if (!path) return false;
    const values = readMotion(path);
    const step = Math.max(1, opt.wheelStep ?? 48);
    const axis = opt.axis ?? "both";
    const amount = delta * step;
    if (axis === "x") {
      const next = applyConstrain(opt.constrain, values.x + amount, values.y);
      setMotionValues(path, { x: next.x });
      opt.onMove?.(readMotion(path), { x: next.x - values.x, y: 0 });
    } else {
      const next = applyConstrain(opt.constrain, values.x, values.y + amount);
      setMotionValues(path, { y: next.y });
      opt.onMove?.(readMotion(path), { x: 0, y: next.y - values.y });
    }
    return true;
  };

  const set = (values: MotionTarget, animate = false): void => {
    const path = pathRef.current;
    if (!path) return;
    if (animate) animateMotion(path, values, optionsRef.current.transition ?? DEFAULT_GESTURE_TRANSITION);
    else setMotionValues(path, values);
  };

  const reset = (animate = true): void => {
    const path = pathRef.current;
    if (!path) return;
    const axis = optionsRef.current.axis ?? "both";
    const target: MotionTarget = axis === "x" ? { x: 0 } : axis === "y" ? { y: 0 } : { x: 0, y: 0 };
    if (animate) animateMotion(path, target, optionsRef.current.transition ?? DEFAULT_GESTURE_TRANSITION);
    else setMotionValues(path, target);
  };

  const baseHandlers: DragHandlers = { onMouseDown, onMouseMove, onMouseUp };
  const bind: PanHandlers = pan ? { ...baseHandlers, onWheel } : { ...baseHandlers, onWheel };

  return {
    ref,
    bind,
    isDragging: () => sessionRef.current !== null,
    values: () => readMotion(pathRef.current),
    set,
    reset,
  };
}

/** Mouse drag with paint-stage x/y offsets, optional constraints, inertia and snap-back. */
export function useDrag(options: DragOptions = {}): DragApi {
  const api = useGestureDrag(options, false);
  const bind: DragHandlers = {
    onMouseDown: api.bind.onMouseDown,
    onMouseMove: api.bind.onMouseMove,
    onMouseUp: api.bind.onMouseUp,
  };
  return { ref: api.ref, bind, isDragging: api.isDragging, values: api.values, set: api.set, reset: api.reset };
}

/** Drag plus wheel/trackpad panning and inertia by default (scrollable content, maps, canvases). */
export function usePan(options: PanOptions = {}): PanApi {
  const withDefaults: PanOptions = { inertia: true, wheel: true, ...options };
  return useGestureDrag(withDefaults, true);
}

// --- Pinch -----------------------------------------------------------------

export interface PinchOptions {
  /** Minimum scale (default 0.25). */
  min?: number;
  /** Maximum scale (default 4). */
  max?: number;
  /** Multiplicative sensitivity per wheel notch (default 0.02). */
  sensitivity?: number;
  disabled?: boolean;
  /** Transition for animated setScale/reset (default 200ms ease-out). */
  transition?: MotionTransition;
  onChange?: (values: MotionValues) => void;
  onStart?: (values: MotionValues) => void;
  onEnd?: (values: MotionValues) => void;
}

export interface PinchApi {
  /** Attach to the host element: <box ref={pinch.ref} {...pinch.bind} />. */
  ref: RefCallback<HollowNodeHandle>;
  /** Wheel handler: opt-in scale gesture (wheel notches zoom the element). */
  bind: { onWheel: (delta: number, absX: number, absY: number) => boolean };
  /** True while a wheel pinch gesture is in progress (or between begin/end). */
  active(): boolean;
  /** Current scale value (default 1). */
  scale(): number;
  /** Sets an absolute scale, clamped to [min, max]. */
  setScale(scale: number, animate?: boolean): void;
  /** Multiplies the current scale by a factor (for custom two-finger pinch tracking). */
  applyFactor(factor: number, animate?: boolean): void;
  /** Marks the start of a custom pinch gesture. */
  begin(): void;
  /** Marks the end of a custom pinch gesture. */
  end(): void;
  /** Returns scale to 1; animated by default. */
  reset(animate?: boolean): void;
}

/** Opt-in pinch-to-zoom: wheel/trackpad notches (or custom begin/applyFactor/end calls) scale the element in paint. */
export function usePinch(options: PinchOptions = {}): PinchApi {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const pathRef = useRef("");
  const handleRef = useRef<HollowNodeHandle | null>(null);
  const activeRef = useRef(false);
  const endTimerRef = useRef<number | null>(null);

  const clearEndTimer = (): void => {
    if (endTimerRef.current !== null) {
      const host = getHollowHostOrNull();
      if (host) host.clearTimeout(endTimerRef.current);
      endTimerRef.current = null;
    }
  };

  useEffect(() => () => {
    if (endTimerRef.current !== null) {
      const host = getHollowHostOrNull();
      if (host) host.clearTimeout(endTimerRef.current);
      endTimerRef.current = null;
    }
    activeRef.current = false;
    const path = pathRef.current;
    if (path) clearMotionValues(path);
  }, []);

  const ref = useCallback((handle: HollowNodeHandle | null) => {
    handleRef.current = handle;
    if (handle) pathRef.current = handle.path;
  }, []);

  const bounds = (): [number, number] => {
    const opt = optionsRef.current;
    const min = typeof opt.min === "number" && Number.isFinite(opt.min) ? Math.max(0.01, opt.min) : 0.25;
    const max = typeof opt.max === "number" && Number.isFinite(opt.max) ? Math.max(min, opt.max) : 4;
    return [min, Math.max(min, max)];
  };

  const begin = (): void => {
    if (activeRef.current) return;
    activeRef.current = true;
    optionsRef.current.onStart?.(readMotion(pathRef.current));
  };

  const end = (): void => {
    clearEndTimer();
    if (!activeRef.current) return;
    activeRef.current = false;
    optionsRef.current.onEnd?.(readMotion(pathRef.current));
  };

  const setScale = (scale: number, animate = false): void => {
    const path = pathRef.current;
    if (!path) return;
    const opt = optionsRef.current;
    if (opt.disabled) return;
    const [min, max] = bounds();
    const next = Math.max(min, Math.min(max, Number.isFinite(scale) ? scale : 1));
    if (animate) animateMotion(path, { scale: next }, opt.transition ?? { duration: 200, easing: "ease-out" });
    else setMotionValues(path, { scale: next });
    opt.onChange?.(readMotion(path));
  };

  const applyFactor = (factor: number, animate = false): void => {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const current = readMotion(pathRef.current).scale;
    setScale(current * factor, animate);
  };

  const reset = (animate = true): void => {
    const path = pathRef.current;
    if (!path) return;
    const opt = optionsRef.current;
    if (animate) animateMotion(path, { scale: 1, scaleX: 1, scaleY: 1 }, opt.transition ?? { duration: 200, easing: "ease-out" });
    else setMotionValues(path, { scale: 1, scaleX: 1, scaleY: 1 });
    opt.onChange?.(readMotion(path));
  };

  const onWheel = (delta: number, _absX: number, _absY: number): boolean => {
    const opt = optionsRef.current;
    if (opt.disabled) return false;
    const path = pathRef.current;
    if (!path) return false;
    clearEndTimer();
    begin();
    const sensitivity = typeof opt.sensitivity === "number" && Number.isFinite(opt.sensitivity) ? opt.sensitivity : 0.02;
    const factor = Math.max(0.1, 1 + delta * sensitivity);
    applyFactor(factor, false);
    const host = getHollowHostOrNull();
    if (host) {
      endTimerRef.current = host.setTimeout(() => {
        endTimerRef.current = null;
        end();
      }, 160);
    } else {
      end();
    }
    return true;
  };

  return {
    ref,
    bind: { onWheel },
    active: () => activeRef.current,
    scale: () => readMotion(pathRef.current).scale,
    setScale,
    applyFactor,
    begin,
    end,
    reset,
  };
}
