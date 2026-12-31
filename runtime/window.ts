/**
 * Multiple windows and native window controls.
 *
 * The native ABI keeps one "selected" window whose controls, paint queue and
 * input state the window-* calls operate on. Each HollowWindow remembers its
 * native window id and selects it before touching the native side, so apps can
 * create several windows with createWindow() and control each one through its
 * HollowWindow handle. The global helpers below act on the active (focused)
 * window, which is updated from lifecycle focus events.
 */
import type { HollowNative } from "./host";
import { useEffect, useState } from "./hooks";

export interface WindowSize {
  width: number;
  height: number;
}

export interface WindowPosition {
  x: number;
  y: number;
}

export interface WindowBounds extends WindowPosition, WindowSize {}

export interface WindowState extends WindowBounds {
  id: number;
  title: string;
  maximized: boolean;
  minimized: boolean;
}

/** Flags accepted by hollow_create_window_ex() (WindowOptions maps onto these). */
export const WINDOW_FLAG_FRAMELESS = 1;
export const WINDOW_FLAG_TOPMOST = 2;
export const WINDOW_FLAG_POSITIONED = 4;

let backend: HollowNative | null = null;
let activeWindowId = 0;
let primaryWindowOpened = false;
const stateListeners = new Set<() => void>();

/** Called by createWindow() once the native library is loaded (null resets state). */
export function registerWindowBackend(native: HollowNative | null): void {
  if (native !== backend) {
    // A different (or missing) native library: forget window state from the old one.
    primaryWindowOpened = false;
    activeWindowId = 0;
    backend = native;
    notifyWindowState();
    return;
  }
  backend = native;
  if (!native) {
    activeWindowId = 0;
    primaryWindowOpened = false;
    notifyWindowState();
  }
}

/**
 * The first window of a session uses hollow_create_window() (native id 1);
 * additional windows use hollow_create_window_ex(). Returns true when the
 * caller should create the primary window, false for an additional window.
 */
export function takePrimaryWindowSlot(): boolean {
  if (primaryWindowOpened) return false;
  primaryWindowOpened = true;
  return true;
}

/** Releases the primary slot when window creation failed or no windows remain. */
export function releasePrimaryWindowSlot(): void {
  primaryWindowOpened = false;
}

export function getWindowBackend(): HollowNative | null {
  return backend;
}

/** Native id of the window currently receiving focus (0 before any window exists). */
export function getActiveWindowId(): number {
  return activeWindowId;
}

export function setActiveWindowId(id: number): void {
  const next = Number.isFinite(id) && id > 0 ? Math.floor(id) : 0;
  if (next === activeWindowId) return;
  activeWindowId = next;
  notifyWindowState();
}

/** Notifies useWindowState() subscribers (called after window changes and resizes). */
export function notifyWindowState(): void {
  for (const listener of Array.from(stateListeners)) {
    try {
      listener();
    } catch (error) {
      try { console.error("[Hollow] Window state listener failed:", error); } catch { /* no console */ }
    }
  }
}

export function subscribeWindowState(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

/**
 * Selects the native window used by subsequent native calls. Passing no id
 * selects the active window. Returns the selected id (0 when unknown).
 */
export function selectNativeWindow(native: HollowNative, id?: number): number {
  const target = id && id > 0 ? Math.floor(id) : activeWindowId;
  if (target > 0 && typeof native.hollow_window_select === "function") {
    native.hollow_window_select(target);
  }
  return target;
}

export function selectActiveWindowNative(native: HollowNative): number {
  return selectNativeWindow(native, activeWindowId);
}

export function listWindowIds(): number[] {
  const native = backend;
  if (!native || typeof native.hollow_window_list !== "function") return [];
  try {
    const ids = native.hollow_window_list(64);
    return Array.isArray(ids) ? ids.filter((id) => Number.isFinite(id) && id > 0) : [];
  } catch {
    return [];
  }
}

function readWindowState(native: HollowNative, id: number): WindowState {
  const size = typeof native.hollow_window_get_size === "function"
    ? native.hollow_window_get_size()
    : { width: 0, height: 0 };
  const position = typeof native.hollow_window_get_position === "function"
    ? native.hollow_window_get_position()
    : { x: 0, y: 0 };
  const title = typeof native.hollow_window_get_title === "function"
    ? native.hollow_window_get_title()
    : "";
  const maximized = typeof native.hollow_window_is_maximized === "function"
    ? !!native.hollow_window_is_maximized()
    : false;
  const minimized = typeof native.hollow_window_is_minimized === "function"
    ? !!native.hollow_window_is_minimized()
    : false;
  return {
    id,
    title: title ?? "",
    x: position?.x ?? 0,
    y: position?.y ?? 0,
    width: size?.width ?? 0,
    height: size?.height ?? 0,
    maximized,
    minimized,
  };
}

/**
 * Snapshot of a window's title, bounds and maximized/minimized state.
 * Defaults to the active window; pass an id to inspect another open window.
 */
export function getWindowState(id?: number): WindowState | null {
  const native = backend;
  if (!native) return null;
  let target = id && id > 0 ? Math.floor(id) : activeWindowId;
  if (target <= 0) {
    if (typeof native.hollow_window_get_id !== "function") return null;
    target = native.hollow_window_get_id() || 0;
    if (target <= 0) return null;
  }
  selectNativeWindow(native, target);
  return readWindowState(native, target);
}

export function listWindows(): WindowState[] {
  return listWindowIds()
    .map((id) => getWindowState(id))
    .filter((state): state is WindowState => state !== null);
}

/** Makes an open window the active one for the global window helpers. */
export function selectWindow(id: number): boolean {
  const native = backend;
  if (!native || !Number.isFinite(id) || id <= 0) return false;
  const target = Math.floor(id);
  const ok = typeof native.hollow_window_select === "function"
    ? !!native.hollow_window_select(target)
    : target > 0;
  if (ok) setActiveWindowId(target);
  return ok;
}

function mutate(id: number | undefined, action: (native: HollowNative) => void): void {
  const native = backend;
  if (!native) return;
  selectNativeWindow(native, id);
  try {
    action(native);
  } finally {
    notifyWindowState();
  }
}

export function setWindowTitle(title: string, id?: number): void {
  mutate(id, (native) => native.hollow_window_set_title?.(title));
}

export function getWindowTitle(id?: number): string {
  return getWindowState(id)?.title ?? "";
}

export function setWindowSize(width: number, height: number, id?: number): void {
  mutate(id, (native) => native.hollow_window_set_size?.(width, height));
}

export function getWindowSize(id?: number): WindowSize {
  const state = getWindowState(id);
  return { width: state?.width ?? 0, height: state?.height ?? 0 };
}

export function setWindowPosition(x: number, y: number, id?: number): void {
  mutate(id, (native) => native.hollow_window_set_position?.(x, y));
}

export function getWindowPosition(id?: number): WindowPosition {
  const state = getWindowState(id);
  return { x: state?.x ?? 0, y: state?.y ?? 0 };
}

export function centerWindow(id?: number): void {
  mutate(id, (native) => native.hollow_window_center?.());
}

/** Minimum client size in logical px; 0 for either dimension clears that bound. */
export function setMinWindowSize(width: number, height: number, id?: number): void {
  mutate(id, (native) => native.hollow_window_set_min_size?.(width, height));
}

/** Maximum client size in logical px; 0 for either dimension clears that bound. */
export function setMaxWindowSize(width: number, height: number, id?: number): void {
  mutate(id, (native) => native.hollow_window_set_max_size?.(width, height));
}

export function maximizeWindow(id?: number): void {
  mutate(id, (native) => native.hollow_window_maximize?.());
}

export function unmaximizeWindow(id?: number): void {
  mutate(id, (native) => native.hollow_window_unmaximize?.());
}

export function minimizeWindow(id?: number): void {
  mutate(id, (native) => native.hollow_window_minimize?.());
}

export function restoreWindow(id?: number): void {
  mutate(id, (native) => native.hollow_window_restore?.());
}

export function isWindowMaximized(id?: number): boolean {
  return !!getWindowState(id)?.maximized;
}

export function isWindowMinimized(id?: number): boolean {
  return !!getWindowState(id)?.minimized;
}

/** Subscribes a component to a window's state (defaults to the active window). */
export function useWindowState(id?: number): WindowState | null {
  const [state, setState] = useState<WindowState | null>(() => getWindowState(id));
  useEffect(() => {
    const listener = () => setState(getWindowState(id));
    stateListeners.add(listener);
    listener();
    return () => {
      stateListeners.delete(listener);
    };
  }, [id]);
  return state;
}

/** Native handle behind each HollowWindow's window-control methods. */
export interface WindowController {
  readonly id: number;
  setTitle(title: string): void;
  getTitle(): string;
  setSize(width: number, height: number): void;
  getSize(): WindowSize;
  setPosition(x: number, y: number): void;
  getPosition(): WindowPosition;
  center(): void;
  setMinSize(width: number, height: number): void;
  setMaxSize(width: number, height: number): void;
  maximize(): void;
  unmaximize(): void;
  minimize(): void;
  restore(): void;
  isMaximized(): boolean;
  isMinimized(): boolean;
  getState(): WindowState;
}

/**
 * In-memory window controller with no native backend, for placeholder windows
 * (for example the object returned to launchApp() during dev-mode capture).
 */
export function createDetachedWindowController(id = 1, state?: Partial<WindowState>): WindowController {
  let snapshot: WindowState = {
    id,
    title: state?.title ?? "",
    x: state?.x ?? 0,
    y: state?.y ?? 0,
    width: state?.width ?? 0,
    height: state?.height ?? 0,
    maximized: state?.maximized ?? false,
    minimized: state?.minimized ?? false,
  };
  return {
    id,
    setTitle(title: string) { snapshot = { ...snapshot, title }; notifyWindowState(); },
    getTitle() { return snapshot.title; },
    setSize(width: number, height: number) { snapshot = { ...snapshot, width, height }; notifyWindowState(); },
    getSize() { return { width: snapshot.width, height: snapshot.height }; },
    setPosition(x: number, y: number) { snapshot = { ...snapshot, x, y }; notifyWindowState(); },
    getPosition() { return { x: snapshot.x, y: snapshot.y }; },
    center() { /* no native window */ },
    setMinSize() { /* no native window */ },
    setMaxSize() { /* no native window */ },
    maximize() { snapshot = { ...snapshot, maximized: true }; notifyWindowState(); },
    unmaximize() { snapshot = { ...snapshot, maximized: false }; notifyWindowState(); },
    minimize() { snapshot = { ...snapshot, minimized: true }; notifyWindowState(); },
    restore() { snapshot = { ...snapshot, minimized: false }; notifyWindowState(); },
    isMaximized() { return snapshot.maximized; },
    isMinimized() { return snapshot.minimized; },
    getState() { return { ...snapshot }; },
  };
}

/** Builds the per-window controller mixed into HollowWindow by createWindow(). */
export function createWindowController(native: HollowNative, id: number): WindowController {
  const select = () => {
    selectNativeWindow(native, id);
  };
  return {
    id,
    setTitle(title: string) {
      select();
      native.hollow_window_set_title?.(title);
      notifyWindowState();
    },
    getTitle() {
      select();
      return native.hollow_window_get_title?.() ?? "";
    },
    setSize(width: number, height: number) {
      select();
      native.hollow_window_set_size?.(width, height);
      notifyWindowState();
    },
    getSize() {
      select();
      return native.hollow_window_get_size?.() ?? { width: 0, height: 0 };
    },
    setPosition(x: number, y: number) {
      select();
      native.hollow_window_set_position?.(x, y);
      notifyWindowState();
    },
    getPosition() {
      select();
      return native.hollow_window_get_position?.() ?? { x: 0, y: 0 };
    },
    center() {
      select();
      native.hollow_window_center?.();
      notifyWindowState();
    },
    setMinSize(width: number, height: number) {
      select();
      native.hollow_window_set_min_size?.(width, height);
      notifyWindowState();
    },
    setMaxSize(width: number, height: number) {
      select();
      native.hollow_window_set_max_size?.(width, height);
      notifyWindowState();
    },
    maximize() {
      select();
      native.hollow_window_maximize?.();
      notifyWindowState();
    },
    unmaximize() {
      select();
      native.hollow_window_unmaximize?.();
      notifyWindowState();
    },
    minimize() {
      select();
      native.hollow_window_minimize?.();
      notifyWindowState();
    },
    restore() {
      select();
      native.hollow_window_restore?.();
      notifyWindowState();
    },
    isMaximized() {
      select();
      return !!native.hollow_window_is_maximized?.();
    },
    isMinimized() {
      select();
      return !!native.hollow_window_is_minimized?.();
    },
    getState() {
      select();
      return readWindowState(native, id);
    },
  };
}
