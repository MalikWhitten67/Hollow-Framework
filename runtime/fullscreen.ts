/**
 * Window fullscreen state shared by the runtime and components.
 *
 * createWindow registers the native backend once it is loaded, so any
 * component can call setFullscreen()/toggleFullscreen() or read the current
 * state through useFullscreen(). The native switch is best-effort: hosts
 * without fullscreen support still flip the shared flag so in-window
 * fullscreen surfaces (position: fixed overlays) keep working.
 */
import type { HollowNative } from "./host";
import { useEffect, useState } from "./hooks";
import { selectActiveWindowNative } from "./window";

let backend: HollowNative | null = null;
let fullscreenActive = false;
let fullscreenOwner: string | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of Array.from(listeners)) listener();
}

/** Called by createWindow once the native library is loaded (null resets state on close). */
export function registerFullscreenBackend(native: HollowNative | null): void {
  backend = native;
  let actual = false;
  try {
    actual = !!native?.hollow_is_fullscreen?.();
  } catch {
    actual = false;
  }
  const changed = actual !== fullscreenActive;
  fullscreenActive = actual;
  if (!actual) fullscreenOwner = null;
  if (changed) notify();
}

export function isFullscreen(): boolean { return fullscreenActive; }

/** Id of the component that asked for fullscreen (for example a <Video> id), if any. */
export function getFullscreenOwner(): string | null { return fullscreenOwner; }

/** True when the current window backend can switch the OS window itself. */
export function isFullscreenSupported(): boolean { return !!backend?.hollow_set_fullscreen; }

/**
 * Enters or leaves fullscreen. The optional owner tags which component (for
 * example a <Video> id) requested it. Returns the resulting state.
 */
export function setFullscreen(next: boolean, owner?: string | null): boolean {
  const want = !!next;
  const nextOwner = want ? (owner ?? null) : null;
  const changed = fullscreenActive !== want || fullscreenOwner !== nextOwner;
  if (fullscreenActive !== want) {
    try {
      if (backend) selectActiveWindowNative(backend);
      backend?.hollow_set_fullscreen?.(want ? 1 : 0);
    } catch {
      // A failed native switch must not break the in-window fullscreen surface.
    }
  }
  fullscreenActive = want;
  fullscreenOwner = nextOwner;
  if (changed) notify();
  return fullscreenActive;
}

export function toggleFullscreen(owner?: string | null): boolean {
  return setFullscreen(!fullscreenActive, owner);
}

export interface FullscreenApi {
  /** True while the window is in fullscreen. */
  fullscreen: boolean;
  /** Owner tag passed to setFullscreen(), if any. */
  owner: string | null;
  /** True when the window backend can switch the OS window itself. */
  supported: boolean;
  setFullscreen(next: boolean): boolean;
  toggleFullscreen(): boolean;
}

/** Subscribes a component to the shared fullscreen state. */
export function useFullscreen(): FullscreenApi {
  const [active, setActive] = useState<boolean>(fullscreenActive);
  const [owner, setOwner] = useState<string | null>(fullscreenOwner);
  useEffect(() => {
    const listener = () => {
      setActive(fullscreenActive);
      setOwner(fullscreenOwner);
    };
    listeners.add(listener);
    listener();
    return () => { listeners.delete(listener); };
  }, []);
  return {
    fullscreen: active,
    owner,
    supported: isFullscreenSupported(),
    setFullscreen: (next: boolean) => setFullscreen(next),
    toggleFullscreen: () => toggleFullscreen(),
  };
}
