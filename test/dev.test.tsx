import { afterEach, describe, expect, test } from "bun:test";
import { setHollowHost, type HollowNative } from "../runtime/host";
import { setMeasureFn } from "../runtime/measure";
import { setRenderScheduler, useEffect, useState } from "../runtime/hooks";
import { resetComponentInstances } from "../runtime/component";
import { createWindow, launchApp, setLaunchHandler, type HollowWindow } from "../runtime/hollow";
import { createDetachedWindowController } from "../runtime/window";
import { resetHostRefs } from "../runtime/refs";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { ERROR_OVERLAY_TITLE } from "../runtime/error-overlay";

// --- Stub host + native ABI: records drawn text, no window is created --------

let drawn: string[] = [];
let nativeCalls: string[] = [];

function createStubNative(): HollowNative {
  const stub: Record<string, unknown> = {
    hollow_create_window: () => 1,
    hollow_poll_events: () => 1,
    hollow_get_client_width: () => 400,
    hollow_get_client_height: () => 300,
    hollow_css_begin_tree: () => 0,
    hollow_get_refresh_rate: () => 60,
    hollow_measure_text: (text: string, fontSize: number) => text.length * fontSize * 0.6,
    hollow_draw_text: (_x: number, _y: number, text: string) => {
      drawn.push(text);
    },
  };
  return new Proxy(stub as unknown as HollowNative, {
    get(target, property) {
      // Keep the stub from looking like a thenable when initNative() resolves to it.
      if (typeof property !== "string" || property === "then") return undefined;
      if (property in target) return (target as unknown as Record<string, unknown>)[property];
      // Any other ABI call is a no-op that records its name.
      return () => {
        nativeCalls.push(property);
        return 0;
      };
    },
  });
}

function installStubHost(options: { withNative?: boolean } = {}) {
  drawn = [];
  nativeCalls = [];
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setHollowHost({
    name: "test",
    platform: "win32",
    initNative: async () => {
      if (!options.withNative) throw new Error("native backend is not available in unit tests");
      return createStubNative();
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
    preloadImage: () => {},
    getCachedImagePath: () => undefined,
  });
}

installStubHost();
setRenderScheduler(() => {});

afterEach(() => {
  setLaunchHandler(null);
  resetComponentInstances();
  resetHostRefs();
  resetScrollContainers();
  setContentHeight(0);
  setScrollY(0);
  setViewport(0);
  setRenderScheduler(() => {});
  installStubHost();
});

describe("dev mode hot reload", () => {
  test("reload swaps the root, resets component state and runs previous effect cleanups", async () => {
    installStubHost({ withNative: true });
    const events: string[] = [];
    let bump: (value: number) => void = () => {};

    function Counter() {
      const [count, setCount] = useState(1);
      bump = setCount;
      useEffect(() => {
        events.push("mount " + count);
        return () => {
          events.push("cleanup " + count);
        };
      }, [count]);
      return <text id="counter">{`count ${count}`}</text>;
    }

    const win = await createWindow(Counter, { width: 400, height: 300, padding: 0 });
    expect(drawn).toContain("count 1");
    expect(events).toEqual(["mount 1"]);

    // State setter triggers the window scheduler (host.queueMicrotask runs inline here).
    bump(5);
    expect(drawn.at(-1)).toBe("count 5");
    expect(events).toEqual(["mount 1", "cleanup 1", "mount 5"]);

    // Hot reload with the same (edited) component: state starts over at 1,
    // the old tree's effect is cleaned up and the new tree mounts.
    drawn = [];
    win.reload(Counter);
    expect(drawn).toContain("count 1");
    expect(drawn).not.toContain("count 5");
    expect(events).toEqual(["mount 1", "cleanup 1", "mount 5", "cleanup 5", "mount 1"]);

    // Swapping in a different root paints the new tree.
    drawn = [];
    const Greeting = () => <text id="greeting">hello dev</text>;
    win.reload(Greeting);
    expect(drawn).toContain("hello dev");
    expect(drawn).not.toContain("count 1");

    // The window stayed alive: no extra native window was created.
    expect(nativeCalls).not.toContain("hollow_create_window");
    expect(nativeCalls).not.toContain("hollow_close_window");
  });

  test("reload after close and reportError after close are ignored", async () => {
    installStubHost({ withNative: true });
    const win = await createWindow(() => <text id="ok">alive</text>, { width: 400, height: 300, padding: 0 });
    win.close();
    drawn = [];
    win.reload(() => <text id="ok">swapped</text>);
    win.reportError(new Error("too late"));
    expect(drawn).toEqual([]);
  });

  test("reportError paints the error overlay and the next reload clears it", async () => {
    installStubHost({ withNative: true });
    const win = await createWindow(() => <text id="ok">fine</text>, { width: 400, height: 300, padding: 0 });
    expect(drawn).toEqual(["fine"]);

    drawn = [];
    win.reportError(new Error("dev rebuild failed"));
    expect(drawn[0]).toBe(ERROR_OVERLAY_TITLE);

    // A component that throws during the reloaded render also shows the
    // overlay; the following one recovers in the same window.
    drawn = [];
    const Broken = () => {
      throw new Error("boom");
    };
    expect(() => win.reload(Broken)).not.toThrow();
    expect(drawn[0]).toBe(ERROR_OVERLAY_TITLE);

    drawn = [];
    win.reload(() => <text id="ok">recovered</text>);
    expect(drawn).toEqual(["recovered"]);
  });

  test("setLaunchHandler intercepts launchApp until cleared", async () => {
    const seen: Array<{ root: () => unknown; options: unknown }> = [];
    const fakeWindow: HollowWindow = {
      ...createDetachedWindowController(),
      close() {},
      requestRedraw() {},
      reload() {},
      reportError() {},
      run: async () => {},
    };
    setLaunchHandler(async (root, options) => {
      seen.push({ root, options });
      return fakeWindow;
    });

    const root = () => null;
    const win = await launchApp(root, { width: 320, height: 240 });
    expect(win).toBe(fakeWindow);
    expect(seen).toHaveLength(1);
    expect(seen[0].root).toBe(root);
    expect(seen[0].options).toEqual({ width: 320, height: 240 });

    // Clearing the handler restores the normal launch path (which needs the
    // native backend and therefore fails with the stub host).
    setLaunchHandler(null);
    await expect(launchApp(root, { width: 320 })).rejects.toThrow("native backend is not available");
  });
});
