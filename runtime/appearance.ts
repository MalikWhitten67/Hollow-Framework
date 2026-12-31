/**
 * OS appearance (light/dark) queries and change events.
 *
 * Backends implement hollow_get_system_theme() and push changes through the
 * shared queue drained by hollow_poll_appearance_event(). The window tick calls
 * pollAppearanceEvents() so onColorSchemeChange() / useColorScheme() update
 * live when the OS switches themes.
 */
import { getHollowHostOrNull, type HollowNative } from "./host";
import { initNative } from "./native";
import { useEffect, useState } from "./hooks";

export type ColorScheme = "light" | "dark";

let currentScheme: ColorScheme | null = null;
const listeners = new Set<(scheme: ColorScheme) => void>();

/** Maps a native theme code (1 light, 2 dark). */
export function parseThemeCode(code: number): ColorScheme | null {
  if (code === 2) return "dark";
  if (code === 1) return "light";
  return null;
}

/** Current known color scheme (null before the first query or event). */
export function getColorScheme(): ColorScheme | null {
  return currentScheme;
}

function setColorScheme(scheme: ColorScheme | null, notify: boolean): void {
  if (!scheme || scheme === currentScheme) return;
  currentScheme = scheme;
  if (!notify) return;
  for (const listener of Array.from(listeners)) {
    try {
      listener(scheme);
    } catch (error) {
      try { console.error("[Hollow] Color scheme listener failed:", error); } catch { /* no console */ }
    }
  }
}

/**
 * Applies a color scheme from native events or tests and notifies listeners
 * when it changed.
 */
export function dispatchColorSchemeChange(scheme: ColorScheme): void {
  setColorScheme(scheme, true);
}

/** Queries the OS theme directly. Resolves null when the backend is unknown. */
export async function getSystemTheme(): Promise<ColorScheme | null> {
  const native = await initNative();
  if (typeof native.hollow_get_system_theme !== "function") return null;
  try {
    return parseThemeCode(native.hollow_get_system_theme());
  } catch {
    return null;
  }
}

/** Queries the OS theme and updates getColorScheme()/listeners if it changed. */
export async function refreshColorScheme(): Promise<ColorScheme | null> {
  const scheme = await getSystemTheme();
  if (scheme) setColorScheme(scheme, true);
  return scheme;
}

/** Subscribes to color scheme changes. Returns an unsubscribe function. */
export function onColorSchemeChange(listener: (scheme: ColorScheme) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Drains queued native appearance events and notifies listeners. */
export function pollAppearanceEvents(native: HollowNative): void {
  if (typeof native.hollow_poll_appearance_event !== "function") return;
  for (;;) {
    let code = 0;
    try {
      code = native.hollow_poll_appearance_event();
    } catch {
      break;
    }
    if (!code) break;
    const scheme = parseThemeCode(code);
    if (scheme) setColorScheme(scheme, true);
  }
}

/** Reactive current color scheme; queries the OS once when first used. */
export function useColorScheme(): ColorScheme | null {
  const [scheme, setScheme] = useState<ColorScheme | null>(() => currentScheme);
  useEffect(() => {
    const listener = (next: ColorScheme) => setScheme(next);
    listeners.add(listener);
    setScheme(currentScheme);
    if (currentScheme === null) {
      const host = getHollowHostOrNull();
      if (host) {
        host.initNative()
          .then((native) => {
            if (typeof native.hollow_get_system_theme !== "function") return null;
            const next = parseThemeCode(native.hollow_get_system_theme());
            if (next) setColorScheme(next, true);
            return next;
          })
          .catch(() => undefined);
      }
    }
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return scheme;
}

/** Resets cached appearance state (tests / reload). */
export function resetAppearanceState(): void {
  currentScheme = null;
}
