/**
 * QuickJS host adapter. The C embedder (Core/quickjs/hollow_quickjs.c)
 * installs __hollowNative and __hollowHost globals before evaluating a bundle.
 */
import { setHollowHost, type HollowNative } from "./host";

interface QuickJsBridge {
  platform: string;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(id: number): void;
  log(message: string): void;
  now?(): number;
  reducedMotion?: boolean;
  animationScale?: number;
}

/** Diagnostic log on the embedded host if it exposes one. */
export function quickJsLog(message: string): void {
  try { bridge.log(message); } catch { /* logging must never throw */ }
}

declare const __hollowNative: HollowNative;
declare const __hollowHost: QuickJsBridge;

const bridge = __hollowHost;

setHollowHost({
  name: "quickjs",
  platform: bridge.platform,
  initNative: () => Promise.resolve(__hollowNative),
  setTimeout: (callback, ms) => bridge.setTimeout(callback, ms),
  clearTimeout: (id) => bridge.clearTimeout(id),
  queueMicrotask: (callback) => {
    Promise.resolve().then(callback);
  },
  // The C host advances a shared clock in hollow_quickjs_pump(), so timers
  // and JS-visible time stay in sync on device and in the headless harness.
  now: () => (bridge.now ? bridge.now() : Date.now()),
  log: (message) => quickJsLog(message),
  reducedMotion: typeof bridge.reducedMotion === "boolean" ? bridge.reducedMotion : undefined,
  animationScale: typeof bridge.animationScale === "number" ? bridge.animationScale : undefined,
});
