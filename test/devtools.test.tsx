import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as api from "../runtime/api";
import { setHollowHost, type HollowNative } from "../runtime/host";
import { setMeasureFn } from "../runtime/measure";
import { beginRender, setRenderScheduler, useState } from "../runtime/hooks";
import { resetComponentInstances } from "../runtime/component";
import { render } from "../runtime/renderer";
import { resetHostRefs } from "../runtime/refs";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { resetInteractionState } from "../runtime/events";
import { setInspectorRenderTree } from "../runtime/inspector";
import { createNativeRenderer } from "../runtime/native-renderer";
import { ErrorBoundary } from "../runtime/components/ErrorBoundary";
import { createWindow } from "../runtime/hollow";
import type { HollowInputEvent, HollowKeyEvent } from "../runtime/keyboard";
import {
  DEVTOOLS_TOGGLE_KEY,
  MAX_DIAGNOSTICS,
  clearDiagnostics,
  createDebugOverlayController,
  describeDevToolsLines,
  formatDevToolsReport,
  formatDiagnostics,
  getComponentRenderCounts,
  getDiagnostics,
  getDevToolsStats,
  recordComponentRender,
  recordFrame,
  reportDiagnostic,
  resetDevTools,
} from "../runtime/devtools";

// --- Stub host + native ABI (no window is created) ---------------------------

let drawn: string[] = [];
let filled: Array<{ x: number; y: number; w: number; h: number; color: number }> = [];
let timerQueue: Array<() => void> = [];
let pendingKeys: Array<{ type: number; keyCode: number }> = [];
let pendingClick: { x: number; y: number } | null = null;
let pendingMove: { x: number; y: number } | null = null;
let cursorX = 0;
let cursorY = 0;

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
      drawn.push(String(text));
    },
    hollow_fill_rect: (x: number, y: number, w: number, h: number, color: number) => {
      filled.push({ x, y, w, h, color });
    },
    hollow_has_key_event: () => pendingKeys.length > 0,
    hollow_get_key_event_type: () => pendingKeys[0]?.type ?? 0,
    hollow_get_key_event_key_code: () => pendingKeys[0]?.keyCode ?? 0,
    hollow_get_key_event_modifiers: () => 0,
    hollow_get_key_event_repeat: () => 0,
    hollow_get_key_event_codepoint: () => 0,
    hollow_pop_key_event: () => {
      pendingKeys.shift();
    },
    hollow_has_mouse_move: () => pendingMove !== null,
    hollow_clear_mouse_move: () => {
      pendingMove = null;
    },
    hollow_get_mouse_x: () => cursorX,
    hollow_get_mouse_y: () => cursorY,
    hollow_is_mouse_down: () => 0,
    hollow_has_click: () => pendingClick !== null,
    hollow_get_click_x: () => pendingClick?.x ?? 0,
    hollow_get_click_y: () => pendingClick?.y ?? 0,
    hollow_clear_click: () => {
      pendingClick = null;
    },
    hollow_consume_resized: () => 0,
  };
  return new Proxy(stub as unknown as HollowNative, {
    get(target, property) {
      if (typeof property !== "string" || property === "then") return undefined;
      if (property in target) return (target as unknown as Record<string, unknown>)[property];
      return () => 0;
    },
  });
}

function installHost(options: { withNative?: boolean; manualTimers?: boolean } = {}) {
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setHollowHost({
    name: "test",
    platform: "win32",
    initNative: async () => {
      if (!options.withNative) throw new Error("native backend is not available in unit tests");
      return createStubNative();
    },
    setTimeout: (callback: () => void) => {
      if (options.manualTimers) {
        timerQueue.push(callback);
        return timerQueue.length;
      }
      return 0;
    },
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
    preloadImage: () => {},
    getCachedImagePath: () => undefined,
  });
}

/** Runs the tick callbacks scheduled since the last pump (each tick reschedules one). */
function pumpTick() {
  const due = timerQueue;
  timerQueue = [];
  for (const callback of due) callback();
}

function keydownEvent(keyCode: number): HollowInputEvent {
  const key = keyCode === 0x72 ? DEVTOOLS_TOGGLE_KEY : keyCode === 0x1B ? "Escape" : String.fromCharCode(keyCode);
  return { type: "keydown", key, keyCode, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false };
}

function hasColor(commands: Array<{ type: string; color?: string }>, color: string): boolean {
  return commands.some((command) => (command.type === "rect" || command.type === "text") && command.color === color);
}

function paintTexts(commands: Array<{ type: string; text?: unknown }>): string[] {
  return commands.filter((command) => command.type === "text").map((command) => String(command.text));
}

installHost();
setRenderScheduler(() => {});

// Other test files share the process-wide diagnostic ring, so start every
// test from an empty devtools state.
beforeEach(() => {
  resetDevTools();
  clearDiagnostics();
  setInspectorRenderTree(null);
});

afterEach(() => {
  resetComponentInstances();
  resetHostRefs();
  resetScrollContainers();
  setContentHeight(0);
  setScrollY(0);
  setViewport(0);
  resetInteractionState();
  setRenderScheduler(() => {});
  setInspectorRenderTree(null);
  resetDevTools();
  clearDiagnostics();
  drawn = [];
  filled = [];
  timerQueue = [];
  pendingKeys = [];
  pendingClick = null;
  pendingMove = null;
  cursorX = 0;
  cursorY = 0;
  installHost();
});

// --- Diagnostics --------------------------------------------------------------

describe("developer diagnostics", () => {
  test("dedupe repeated reports and format as text", () => {
    reportDiagnostic("warn", "render", "dup key");
    reportDiagnostic("warn", "render", "dup key");
    reportDiagnostic("warn", "render", "dup key");
    reportDiagnostic("error", "runtime", "boom");
    reportDiagnostic("info", "devtools", "just a note");

    const entries = getDiagnostics();
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ level: "warn", source: "render", message: "dup key", count: 3 });
    expect(entries[1]).toMatchObject({ level: "error", source: "runtime", message: "boom", count: 1 });
    expect(entries[2]).toMatchObject({ level: "info", source: "devtools", message: "just a note", count: 1 });

    expect(formatDiagnostics()).toBe(
      "[warn] render (x3): dup key\n[error] runtime: boom\n[info] devtools: just a note"
    );

    const stats = getDevToolsStats();
    expect(stats.warnings).toBe(3);
    expect(stats.errors).toBe(1);
    expect(stats.diagnostics).toHaveLength(3);
    // Returned entries and formatted maps are copies: mutating them does not leak back.
    entries[0].count = 99;
    expect(getDiagnostics()[0].count).toBe(3);

    clearDiagnostics();
    expect(getDiagnostics()).toEqual([]);
    expect(formatDiagnostics()).toBe("");
  });

  test("keep at most MAX_DIAGNOSTICS entries, dropping the oldest", () => {
    for (let i = 0; i < MAX_DIAGNOSTICS + 3; i++) reportDiagnostic("warn", "render", "problem " + i);
    let entries = getDiagnostics();
    expect(entries).toHaveLength(MAX_DIAGNOSTICS);
    expect(entries[0].message).toBe("problem 3");
    expect(entries[entries.length - 1].message).toBe("problem " + (MAX_DIAGNOSTICS + 2));

    // Repeating the newest entry keeps it at the end without evicting anything.
    reportDiagnostic("warn", "render", "problem " + (MAX_DIAGNOSTICS + 2));
    entries = getDiagnostics();
    expect(entries).toHaveLength(MAX_DIAGNOSTICS);
    expect(entries[entries.length - 1]).toMatchObject({ message: "problem " + (MAX_DIAGNOSTICS + 2), count: 2 });
    expect(entries[0].message).toBe("problem 3");
  });

  test("runtime paths report duplicate keys, invalid paint commands and caught boundary errors", () => {
    const originalWarn = console.warn;
    const originalError = console.error;
    console.warn = () => {};
    console.error = () => {};
    try {
      beginRender();
      render(<box>{[<box key="dup" />, <box key="dup" />]}</box>);

      const calls: string[] = [];
      const native = {
        hollow_clear_commands: () => {},
        hollow_set_clip: () => {},
        hollow_set_clip_round_rect: () => {},
        hollow_set_transform: () => {},
        hollow_draw_text: () => {},
        hollow_clear_clip: () => {},
        hollow_request_redraw: () => calls.push("redraw"),
      } as unknown as HollowNative;
      createNativeRenderer(native).render(
        [{ type: "text", x: 0, y: 0, text: 123 as unknown as string, fontSize: 12, color: "#ffffff" }],
        100,
        100
      );
      expect(calls).toContain("redraw");

      function Broken(): any {
        throw new Error("kaboom");
      }
      beginRender();
      const tree = render(
        <ErrorBoundary fallback={<text>fallback</text>}>
          <Broken />
        </ErrorBoundary>
      );
      expect(JSON.stringify(tree)).toContain("fallback");
    } finally {
      console.warn = originalWarn;
      console.error = originalError;
    }

    const entries = getDiagnostics();
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ level: "warn", source: "render", count: 1 });
    expect(entries[0].message).toContain('Duplicate key "dup"');
    expect(entries[1]).toMatchObject({ level: "warn", source: "paint", message: "Invalid text command: 123", count: 1 });
    expect(entries[2]).toMatchObject({ level: "error", source: "boundary", message: "ErrorBoundary caught: kaboom", count: 1 });
    const stats = getDevToolsStats();
    expect(stats.errors).toBe(1);
    expect(stats.warnings).toBe(2);
  });
});

// --- Frame stats --------------------------------------------------------------

describe("frame and component stats", () => {
  test("aggregate frame timings, paint counts and component render counts", () => {
    expect(getDevToolsStats()).toMatchObject({ frames: 0, last: null, maxTotalMs: 0, componentRenders: 0 });

    recordFrame({ renderMs: 1, layoutMs: 2, paintMs: 3, totalMs: 6, paintCommands: 10, hostNodes: 5, componentRenders: 2 });
    recordFrame({ renderMs: 3, layoutMs: 4, paintMs: 5, totalMs: 14, paintCommands: 20, hostNodes: 7, componentRenders: 4 });
    recordComponentRender("Button");
    recordComponentRender("Button");
    recordComponentRender("Button");
    recordComponentRender("Card");
    recordComponentRender("Card");
    recordComponentRender("Alert");
    recordComponentRender("Zeta");
    recordComponentRender("Alpha");
    recordComponentRender("");

    const stats = getDevToolsStats();
    expect(stats.frames).toBe(2);
    expect(stats.last).toEqual({ renderMs: 3, layoutMs: 4, paintMs: 5, totalMs: 14, paintCommands: 20, hostNodes: 7, componentRenders: 4 });
    expect(stats.average).toEqual({
      renderMs: 2, layoutMs: 3, paintMs: 4, totalMs: 10, paintCommands: 15, hostNodes: 6, componentRenders: 3,
    });
    expect(stats.maxTotalMs).toBe(14);
    expect(stats.componentRenders).toBe(8);
    expect(getComponentRenderCounts()).toEqual([
      { name: "Button", count: 3 },
      { name: "Card", count: 2 },
      { name: "Alert", count: 1 },
      { name: "Alpha", count: 1 },
      { name: "Zeta", count: 1 },
    ]);
    expect(stats.components[0]).toEqual({ name: "Button", count: 3 });
  });

  test("average, max and last cover the most recent samples only", () => {
    for (let i = 0; i < 5; i++) {
      recordFrame({ renderMs: 50, layoutMs: 30, paintMs: 20, totalMs: 100, paintCommands: 1, hostNodes: 1, componentRenders: 0 });
    }
    for (let i = 0; i < 120; i++) {
      recordFrame({ renderMs: 1, layoutMs: 2, paintMs: 3, totalMs: 10, paintCommands: 4, hostNodes: 2, componentRenders: 1 });
    }
    const stats = getDevToolsStats();
    expect(stats.frames).toBe(125);
    expect(stats.average.totalMs).toBe(10);
    expect(stats.maxTotalMs).toBe(10);
    expect(stats.last!.totalMs).toBe(10);
    // A single slow frame inside the window raises the max again.
    recordFrame({ renderMs: 1, layoutMs: 2, paintMs: 3, totalMs: 40, paintCommands: 4, hostNodes: 2, componentRenders: 1 });
    expect(getDevToolsStats().maxTotalMs).toBe(40);
  });

  test("resetDevTools clears stats and component counts but keeps diagnostics", () => {
    recordFrame({ renderMs: 1, layoutMs: 1, paintMs: 1, totalMs: 3, paintCommands: 1, hostNodes: 1, componentRenders: 1 });
    recordComponentRender("Button");
    reportDiagnostic("warn", "render", "kept");
    resetDevTools();
    const stats = getDevToolsStats();
    expect(stats.frames).toBe(0);
    expect(stats.last).toBeNull();
    expect(stats.componentRenders).toBe(0);
    expect(stats.components).toEqual([]);
    expect(getComponentRenderCounts()).toEqual([]);
    expect(getDiagnostics()).toHaveLength(1);
    expect(stats.warnings).toBe(1);
  });

  test("text report and HUD lines describe stats and diagnostics", () => {
    expect(formatDevToolsReport()).toContain("last: (no frames rendered yet)");
    expect(describeDevToolsLines()).toContain("no frames rendered yet");
    expect(describeDevToolsLines()).toContain("no diagnostics reported");

    recordFrame({ renderMs: 1, layoutMs: 2, paintMs: 3, totalMs: 6, paintCommands: 10, hostNodes: 5, componentRenders: 2 });
    recordComponentRender("Button");
    recordComponentRender("Button");
    recordComponentRender("Card");
    reportDiagnostic("warn", "render", "dup key");
    reportDiagnostic("warn", "render", "dup key");
    reportDiagnostic("error", "runtime", "boom");

    const report = formatDevToolsReport();
    const lines = report.split("\n");
    expect(lines[0]).toBe("Hollow devtools report");
    expect(lines).toContain("frames: 1 (samples: last 120)");
    expect(lines).toContain("last: render 1.00 ms, layout 2.00 ms, paint 3.00 ms, total 6.00 ms");
    expect(lines).toContain("last: 10 paint commands, 5 host nodes, 2 component renders");
    expect(lines).toContain("average: render 1.00 ms, layout 2.00 ms, paint 3.00 ms, total 6.00 ms, max 6.00 ms");
    expect(lines).toContain("components: 3 renders (top: Button 2, Card 1)");
    expect(lines).toContain("diagnostics: 1 errors, 2 warnings");
    expect(lines).toContain("  [warn] render (x2): dup key");
    expect(lines).toContain("  [error] runtime: boom");
    // The HUD puts the diagnostics (newest last) after the health line.
    const hud = describeDevToolsLines();
    expect(hud[0]).toBe("frame 1  render 1.00 ms  layout 2.00 ms  paint 3.00 ms  total 6.00 ms");
    expect(hud[1]).toBe("avg 6.00 ms  max 6.00 ms  commands 10  hosts 5");
    expect(hud[2]).toBe("components: 3 renders  top: Button 2, Card 1");
    expect(hud).toContain("diagnostics: 1 errors, 2 warnings");
    expect(hud).toContain("[warn] render (x2): dup key");
    expect(hud).toContain("[error] runtime: boom");
    expect(hud[hud.length - 1]).toBe("F3 toggles this HUD  |  F12 inspector (dev mode)");
  });
});

// --- Debug HUD ----------------------------------------------------------------

describe("debug HUD overlay", () => {
  test("F3 toggles a non-modal HUD that paints stats, tinted diagnostics and stays inside the viewport", () => {
    recordFrame({ renderMs: 1, layoutMs: 2, paintMs: 3, totalMs: 6, paintCommands: 10, hostNodes: 5, componentRenders: 2 });
    recordFrame({ renderMs: 2, layoutMs: 2, paintMs: 2, totalMs: 6, paintCommands: 12, hostNodes: 6, componentRenders: 3 });
    recordComponentRender("Button");
    reportDiagnostic("warn", "render", "bad key");
    reportDiagnostic("error", "runtime", "boom");

    const controller = createDebugOverlayController();
    expect(controller.enabled).toBe(false);
    expect(controller.paint(400, 300)).toEqual([]);
    // Closed HUD passes every key through, including F3 keyup.
    expect(controller.handleKey(keydownEvent(0x41))).toBe(false);
    const f3Keyup: HollowInputEvent = {
      type: "keyup", key: "F3", keyCode: 0x72,
      shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false,
    };
    expect(controller.handleKey(f3Keyup)).toBe(false);

    expect(controller.handleKey(keydownEvent(0x72))).toBe(true); // F3 opens
    expect(controller.enabled).toBe(true);
    // The HUD is not modal: other keys (and Escape) still reach the app.
    expect(controller.handleKey(keydownEvent(0x41))).toBe(false);
    expect(controller.handleKey(keydownEvent(0x1B))).toBe(false);
    expect(controller.enabled).toBe(true);

    const commands = controller.paint(400, 300);
    expect(commands[0]).toEqual({ type: "clip", x: 0, y: 0, width: 400, height: 300 });
    expect(hasColor(commands, "#0f172a")).toBe(true); // panel background
    expect(hasColor(commands, "#1e293b")).toBe(true); // panel header
    expect(hasColor(commands, "#475569")).toBe(true); // borders
    expect(hasColor(commands, "#fbbf24")).toBe(true); // warning line + footer hint
    expect(hasColor(commands, "#f87171")).toBe(true); // error line

    const panel = commands
      .filter((command) => command.type === "rect" && command.color === "#0f172a")
      .map((command) => command as { x: number; y: number; width: number; height: number })[0];
    expect(panel.x).toBe(8);
    expect(panel.width).toBe(384); // min(520, viewportW - 16)
    expect(panel.y + panel.height).toBe(300 - 8); // pinned to the bottom-left corner
    expect(panel.y).toBeGreaterThanOrEqual(8);

    const texts = paintTexts(commands);
    expect(texts[0]).toBe("Hollow devtools  frames 2");
    expect(texts.some((text) => text.startsWith("frame 2  render 2.00 ms"))).toBe(true);
    expect(texts.some((text) => text.includes("avg 6.00 ms") && text.includes("max 6.00 ms"))).toBe(true);
    expect(texts).toContain("components: 1 renders  top: Button 1");
    expect(texts).toContain("diagnostics: 1 errors, 1 warnings");
    expect(texts).toContain("[warn] render: bad key");
    expect(texts).toContain("[error] runtime: boom");
    expect(texts).toContain("F3 toggles this HUD  |  F12 inspector (dev mode)");

    // A short viewport keeps only lines that fit and clamps the panel inside it.
    const short = controller.paint(400, 40);
    const shortTexts = paintTexts(short);
    expect(shortTexts).toHaveLength(1); // title only
    const shortPanel = short
      .filter((command) => command.type === "rect" && command.color === "#0f172a")
      .map((command) => command as { x: number; y: number; width: number; height: number })[0];
    expect(shortPanel.height).toBe(22);
    expect(shortPanel.y).toBe(10);
    expect(shortPanel.y + shortPanel.height).toBeLessThanOrEqual(40);

    expect(controller.paint(0, 300)).toEqual([]);
    expect(controller.paint(400, 0)).toEqual([]);

    // F3 closes it again.
    expect(controller.handleKey(keydownEvent(0x72))).toBe(true);
    expect(controller.enabled).toBe(false);
    expect(controller.paint(400, 300)).toEqual([]);

    // Explicitly starting enabled works and setEnabled closes it.
    const always = createDebugOverlayController({ enabled: true });
    expect(always.enabled).toBe(true);
    expect(always.paint(400, 300).length).toBeGreaterThan(4);
    always.setEnabled(false);
    expect(always.paint(400, 300)).toEqual([]);
  });
});

// --- Window integration --------------------------------------------------------

describe("devtools window integration", () => {
  test("F3 HUD coexists with app input and reports live frame and component stats", async () => {
    installHost({ withNative: true, manualTimers: true });
    timerQueue = [];
    drawn = [];
    filled = [];
    let clicks = 0;
    let keys = 0;
    const seenKeys: string[] = [];

    function DevApp() {
      const [clickCount, setClickCount] = useState(0);
      const [keyCount, setKeyCount] = useState(0);
      return (
        <box id="root" padding={20} width={360} background="#ffffff">
          <box
            id="target"
            focusable
            tabIndex={0}
            width={140}
            height={60}
            background="#cbd5e1"
            onClick={() => {
              clicks++;
              setClickCount(clicks);
            }}
            onKeyDown={(event: HollowKeyEvent) => {
              seenKeys.push(event.key);
              if (event.key === "a" || event.key === "b") {
                keys++;
                setKeyCount(keys);
              }
            }}
          >
            <text id="label">{`c${clickCount}k${keyCount}`}</text>
          </box>
        </box>
      );
    }

    const win = await createWindow(DevApp, { width: 400, height: 300, padding: 0, devtools: true });
    void win.run();

    // Baseline: clicks and keys reach the app; the HUD is closed.
    pendingClick = { x: 70, y: 50 };
    pumpTick();
    expect(clicks).toBe(1);
    expect(drawn).toContain("c1k0");
    expect(drawn.some((text) => text.startsWith("Hollow devtools"))).toBe(false);

    pendingKeys = [{ type: 1, keyCode: 0x41 }]; // "a"
    pumpTick();
    expect(keys).toBe(1);
    expect(seenKeys).toEqual(["a"]);
    expect(drawn).toContain("c1k1");

    // F3 is consumed by the tool and paints the HUD; the app does not see it.
    drawn = [];
    filled = [];
    pendingKeys = [{ type: 1, keyCode: 0x72 }];
    pumpTick();
    expect(seenKeys).toEqual(["a"]);
    expect(drawn.some((text) => text.startsWith("Hollow devtools  frames "))).toBe(true);
    expect(filled.some((rect) => rect.color === 0x0f172a)).toBe(true);

    // The HUD is non-modal: clicks and keys still reach the app, and the HUD
    // repaints with fresh stats on every frame.
    drawn = [];
    pendingClick = { x: 70, y: 50 };
    pumpTick();
    expect(clicks).toBe(2);
    expect(drawn).toContain("c2k1");
    expect(drawn.some((text) => text.startsWith("Hollow devtools  frames "))).toBe(true);

    pendingKeys = [{ type: 1, keyCode: 0x42 }]; // "b"
    pumpTick();
    expect(keys).toBe(2);
    expect(seenKeys).toEqual(["a", "b"]);
    expect(drawn).toContain("c2k2");

    // Stats reflect the real render loop.
    const stats = getDevToolsStats();
    expect(stats.frames).toBeGreaterThanOrEqual(3);
    expect(stats.last).not.toBeNull();
    expect(stats.last!.hostNodes).toBe(3); // root box, target box, label text
    expect(stats.last!.componentRenders).toBe(1); // DevApp
    expect(stats.last!.paintCommands).toBeGreaterThan(0);
    expect(stats.last!.totalMs).toBeGreaterThanOrEqual(0);
    expect(stats.componentRenders).toBeGreaterThanOrEqual(1);
    const app = stats.components.find((entry) => entry.name === "DevApp");
    expect(app?.count).toBeGreaterThanOrEqual(1);
    expect(stats.warnings).toBe(0);
    expect(stats.errors).toBe(0);

    // F3 closes the HUD again (and is still not forwarded to the app).
    drawn = [];
    filled = [];
    pendingKeys = [{ type: 1, keyCode: 0x72 }];
    pumpTick();
    expect(seenKeys).toEqual(["a", "b"]);
    expect(drawn.some((text) => text.startsWith("Hollow devtools"))).toBe(false);
    expect(filled.some((rect) => rect.color === 0x0f172a)).toBe(false);

    win.close();
    pumpTick();
    expect(timerQueue.length).toBe(0);
  });

  test("windows created without devtools pass F3 to the app and paint no HUD", async () => {
    installHost({ withNative: true, manualTimers: true });
    timerQueue = [];
    drawn = [];
    filled = [];
    const seenKeys: string[] = [];

    function PlainApp() {
      return (
        <box id="root" padding={20} width={360}>
          <box id="target" focusable tabIndex={0} width={140} height={60} onKeyDown={(event: HollowKeyEvent) => seenKeys.push(event.key)}>
            <text>plain</text>
          </box>
        </box>
      );
    }

    const win = await createWindow(PlainApp, { width: 400, height: 300, padding: 0 });
    void win.run();

    drawn = [];
    filled = [];
    pendingKeys = [{ type: 1, keyCode: 0x72 }]; // F3
    pumpTick();
    expect(seenKeys).toEqual(["F3"]);
    expect(drawn.some((text) => text.startsWith("Hollow devtools"))).toBe(false);
    expect(filled.some((rect) => rect.color === 0x0f172a)).toBe(false);

    win.close();
    pumpTick();
  });

  test("a throwing root is recorded once per distinct error and counted again after recovery", async () => {
    installHost({ withNative: true, manualTimers: true });
    timerQueue = [];
    drawn = [];
    const originalError = console.error;
    console.error = () => {};
    try {
      function Broken(): any {
        throw new Error("root exploded");
      }
      const win = await createWindow(Broken, { width: 400, height: 300, padding: 0 });
      void win.run();

      let entries = getDiagnostics().filter((entry) => entry.source === "runtime");
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ level: "error", message: "Error: root exploded", count: 1 });
      expect(getDevToolsStats().errors).toBe(1);

      // A good render clears the error overlay; the same failure afterwards
      // bumps the existing diagnostic instead of adding a duplicate.
      win.reload(() => (
        <box id="ok" width={100} height={40}>
          <text>ok</text>
        </box>
      ));
      expect(drawn).toContain("ok");
      win.reload(Broken);
      entries = getDiagnostics().filter((entry) => entry.source === "runtime");
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ message: "Error: root exploded", count: 2 });
      expect(getDevToolsStats().errors).toBe(2);

      const report = formatDevToolsReport();
      expect(report).toContain("[error] runtime (x2): Error: root exploded");

      win.close();
      pumpTick();
    } finally {
      console.error = originalError;
    }
  });
});

describe("public API", () => {
  test("exports the inspector and developer debugging tools", () => {
    expect(typeof api.inspectTree).toBe("function");
    expect(typeof api.formatInspectorTree).toBe("function");
    expect(api.INSPECTOR_TOGGLE_KEY).toBe("F12");
    expect(api.INSPECTOR_CLOSE_KEY).toBe("Escape");
    expect(api.DEVTOOLS_TOGGLE_KEY).toBe("F3");
    expect(typeof api.reportDiagnostic).toBe("function");
    expect(typeof api.getDiagnostics).toBe("function");
    expect(typeof api.clearDiagnostics).toBe("function");
    expect(typeof api.formatDiagnostics).toBe("function");
    expect(typeof api.getDevToolsStats).toBe("function");
    expect(typeof api.resetDevTools).toBe("function");
    expect(typeof api.getComponentRenderCounts).toBe("function");
    expect(typeof api.formatDevToolsReport).toBe("function");
    expect(typeof api.createDebugOverlayController).toBe("function");
  });
});
