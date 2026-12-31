/**
 * Application lifecycle events: focus/blur, background/foreground and quit.
 *
 * Backends push lifecycle events (Windows WM_ACTIVATE/WM_SIZE/WM_DESTROY,
 * Linux FocusIn/FocusOut/Unmap, ...) into the shared native queue. The window
 * tick drains them with pollLifecycleEvents() and updates the app state that
 * useAppState() and onAppLifecycle() expose.
 */
import { getHollowHostOrNull, type HollowNative } from "./host";
import { useEffect, useRef, useState } from "./hooks";
import { setActiveWindowId } from "./window";

/** Lifecycle event codes packed into the low byte of hollow_poll_lifecycle_event(). */
export const LIFECYCLE_FOCUS = 1;
export const LIFECYCLE_BLUR = 2;
export const LIFECYCLE_BACKGROUND = 3;
export const LIFECYCLE_FOREGROUND = 4;
export const LIFECYCLE_QUIT = 5;
/** Android Back button press, delivered when a JS Back handler is registered. */
export const LIFECYCLE_BACK = 6;

export type AppLifecycleEventType = "focus" | "blur" | "background" | "foreground" | "quit" | "back";

/**
 * active     focused window owns the app
 * inactive   window is visible but lost focus
 * background minimized or hidden
 * closed     the last window was closed / the app is quitting
 */
export type AppLifecycleStateName = "active" | "inactive" | "background" | "closed";

export interface AppLifecycleEvent {
  type: AppLifecycleEventType;
  /** Native window id (0 when the event did not include one). */
  windowId: number;
}

export interface AppLifecycleState {
  state: AppLifecycleStateName;
  focused: boolean;
  /** Window that last produced a lifecycle event (the focused window for focus). */
  windowId: number;
}

export type AppLifecycleListener = (event: AppLifecycleEvent) => void;

const EVENT_TYPES: Record<number, AppLifecycleEventType> = {
  [LIFECYCLE_FOCUS]: "focus",
  [LIFECYCLE_BLUR]: "blur",
  [LIFECYCLE_BACKGROUND]: "background",
  [LIFECYCLE_FOREGROUND]: "foreground",
  [LIFECYCLE_QUIT]: "quit",
  [LIFECYCLE_BACK]: "back",
};

let currentState: AppLifecycleState = { state: "active", focused: true, windowId: 0 };
const eventListeners = new Set<AppLifecycleListener>();
const stateListeners = new Set<() => void>();
const backListeners = new Set<() => void>();
let nativeBackHandlerEnabled = false;

function updateNativeBackHandler(enabled: boolean): void {
  nativeBackHandlerEnabled = enabled;
  const host = getHollowHostOrNull();
  if (!host) return;
  host.initNative()
    .then((native) => {
      try {
        if (typeof native.hollow_set_back_handler === "function") {
          native.hollow_set_back_handler(enabled ? 1 : 0);
        }
      } catch { /* unsupported backend */ }
    })
    .catch(() => undefined);
}

/**
 * Subscribes to the Android Back button. Registering a handler claims Back
 * (hollow_set_back_handler(1)) so the activity does not close; the listener
 * runs when the user presses Back. Returns an unsubscribe function.
 */
export function onBackButton(listener: () => void): () => void {
  backListeners.add(listener);
  if (!nativeBackHandlerEnabled) updateNativeBackHandler(true);
  return () => {
    backListeners.delete(listener);
    if (backListeners.size === 0 && nativeBackHandlerEnabled) updateNativeBackHandler(false);
  };
}

/** Component hook that registers a Back button handler for its lifetime. */
export function useBackButton(handler: () => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => onBackButton(() => latest.current()), []);
}

/** Decodes a packed hollow_poll_lifecycle_event() value; null for 0/unknown. */
export function parseLifecycleCode(code: number): AppLifecycleEvent | null {
  if (!Number.isFinite(code) || code <= 0) return null;
  const type = EVENT_TYPES[code & 0xff];
  if (!type) return null;
  return { type, windowId: Math.floor(code / 256) };
}

/** Current app state snapshot. */
export function getAppState(): AppLifecycleState {
  return { ...currentState };
}

export function subscribeAppState(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

/** Subscribes to lifecycle events (focus, blur, background, foreground, quit). */
export function onAppLifecycle(listener: AppLifecycleListener): () => void {
  eventListeners.add(listener);
  return () => {
    eventListeners.delete(listener);
  };
}

function notifyState(): void {
  for (const listener of Array.from(stateListeners)) {
    try {
      listener();
    } catch (error) {
      try { console.error("[Hollow] App state listener failed:", error); } catch { /* no console */ }
    }
  }
}

/**
 * Applies a lifecycle event to the shared app state and notifies listeners.
 * Backends reach this through pollLifecycleEvents(); apps and tests can call
 * it directly to simulate lifecycle transitions.
 */
export function dispatchLifecycleEvent(event: AppLifecycleEvent): void {
  const type = event.type;
  const windowId = event.windowId > 0 ? Math.floor(event.windowId) : 0;
  if (!type) return;
  const prev = currentState;
  // Events from a window other than the tracked focused window do not change
  // the shared state (for example minimizing an unfocused second window).
  const sameWindow = windowId === 0 || prev.windowId === 0 || windowId === prev.windowId;
  let next = prev;
  switch (type) {
    case "focus":
      next = { state: "active", focused: true, windowId: windowId || prev.windowId };
      break;
    case "blur":
      if (sameWindow || !prev.focused) {
        next = {
          state: prev.state === "background" ? "background" : "inactive",
          focused: false,
          windowId: windowId || prev.windowId,
        };
      }
      break;
    case "background":
      if (sameWindow) {
        next = { state: "background", focused: false, windowId: windowId || prev.windowId };
      }
      break;
    case "foreground":
      if (sameWindow) {
        next = { state: "active", focused: true, windowId: windowId || prev.windowId };
      }
      break;
    case "quit":
      next = { state: "closed", focused: false, windowId: windowId || prev.windowId };
      break;
    case "back":
      // Back does not change focus/app-state; it only notifies listeners.
      next = prev;
      break;
    default:
      return;
  }
  const changed = next.state !== prev.state || next.focused !== prev.focused || next.windowId !== prev.windowId;
  currentState = next;
  if (type === "focus" && windowId > 0) setActiveWindowId(windowId);
  if (changed) notifyState();
  for (const listener of Array.from(eventListeners)) {
    try {
      listener({ type, windowId });
    } catch (error) {
      try { console.error("[Hollow] Lifecycle listener failed:", error); } catch { /* no console */ }
    }
  }
  if (type === "back") {
    for (const listener of Array.from(backListeners)) {
      try {
        listener();
      } catch (error) {
        try { console.error("[Hollow] Back button handler failed:", error); } catch { /* no console */ }
      }
    }
  }
}

/** Drains queued native lifecycle events, dispatching each one. */
export function pollLifecycleEvents(native: HollowNative): AppLifecycleEvent[] {
  const events: AppLifecycleEvent[] = [];
  if (typeof native.hollow_poll_lifecycle_event !== "function") return events;
  for (;;) {
    let code = 0;
    try {
      code = native.hollow_poll_lifecycle_event();
    } catch {
      break;
    }
    if (!code) break;
    const event = parseLifecycleCode(code);
    if (!event) continue;
    events.push(event);
    dispatchLifecycleEvent(event);
  }
  return events;
}

/** Resets the lifecycle state to active (test helper; also used on reload). */
export function resetLifecycleState(): void {
  currentState = { state: "active", focused: true, windowId: 0 };
  notifyState();
}

/** Subscribes a component to the app lifecycle state. */
export function useAppState(): AppLifecycleState {
  const [state, setState] = useState<AppLifecycleState>(() => getAppState());
  useEffect(() => {
    const listener = () => setState(getAppState());
    stateListeners.add(listener);
    listener();
    return () => {
      stateListeners.delete(listener);
    };
  }, []);
  return state;
}

/** True while the app is focused and in the foreground. */
export function useAppActive(): boolean {
  return useAppState().state === "active";
}
