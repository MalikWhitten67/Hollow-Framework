import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resetComponentInstances } from "../runtime/component";
import {
  clipboardImageFromRgba,
  enableFileDrop,
  isFileDropEnabled,
  onFileDrop,
  pollFileDropEvents,
  readClipboardImage,
  readNativeClipboardImage,
  resetFileDropState,
  rgbaToPng,
  writeClipboardImage,
  type FileDropEvent,
} from "../runtime/dnd";
import {
  consumeInitialUrl,
  dispatchOpenUrl,
  findLaunchUrl,
  getInitialUrl,
  getLaunchUrls,
  isDeepLinkUrl,
  normalizeUrlScheme,
  onOpenUrl,
  parseDeepLink,
  pollUrlEvents,
  registerUrlScheme,
  resetDeepLinkState,
  unregisterUrlScheme,
} from "../runtime/deeplinks";
import { setHollowHost, type HollowHost, type HollowNative } from "../runtime/host";
import { beginRender, commitRender, flushEffects, setRenderScheduler } from "../runtime/hooks";
import { createWindow, type HollowWindow } from "../runtime/hollow";
import {
  dispatchLifecycleEvent,
  getAppState,
  onAppLifecycle,
  parseLifecycleCode,
  pollLifecycleEvents,
  resetLifecycleState,
  subscribeAppState,
  useAppActive,
  useAppState,
  type AppLifecycleEvent,
} from "../runtime/lifecycle";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import { setMeasureFn } from "../runtime/measure";
import { resetHostRefs } from "../runtime/refs";
import { render, type RenderNode } from "../runtime/renderer";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import {
  centerWindow,
  getActiveWindowId,
  getWindowPosition,
  getWindowSize,
  getWindowState,
  getWindowTitle,
  listWindowIds,
  listWindows,
  maximizeWindow,
  minimizeWindow,
  registerWindowBackend,
  restoreWindow,
  selectWindow,
  setActiveWindowId,
  setMaxWindowSize,
  setMinWindowSize,
  setWindowPosition,
  setWindowSize,
  setWindowTitle,
  unmaximizeWindow,
  subscribeWindowState,
} from "../runtime/window";

type Call = { name: string; args: unknown[] };

interface FakeWindowRecord {
  id: number;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  maxWidth: number;
  maxHeight: number;
  maximized: boolean;
  minimized: boolean;
  flags: number;
}

class FakeWindowsImpl {
  windows: FakeWindowRecord[] = [];
  active = 0;
  nextId = 1;
  calls: Call[] = [];
  dropCalls: number[] = [];
  lifecycleQueue: number[] = [];
  dropQueue: Array<{ files: string[]; x: number; y: number }> = [];
  urlQueue: string[] = [];
  clipboardImage: { width: number; height: number; rgba: Uint8Array } | null = null;
  clipboardSetResult = 1;
  pollAlive = 1;
  centerCalls = 0;
  createResult = 0;

  private record(name: string, ...args: unknown[]) {
    this.calls.push({ name, args });
  }

  private activeWindow(): FakeWindowRecord | null {
    return this.windows.find((w) => w.id === this.active) ?? null;
  }

  private pushWindow(width: number, height: number, title: string, x: number, y: number, flags: number) {
    const id = this.nextId++;
    this.windows.push({
      id,
      title: title || "Project Hollow",
      x,
      y,
      width: Math.max(1, width),
      height: Math.max(1, height),
      minWidth: 0,
      minHeight: 0,
      maxWidth: 0,
      maxHeight: 0,
      maximized: false,
      minimized: false,
      flags,
    });
    this.active = id;
    return id;
  }

  hollow_create_window(width: number, height: number) {
    this.record("hollow_create_window", width, height);
    if (this.createResult === 0 && this.windows.length > 0) return 0;
    if (this.windows.length > 0) return 0;
    return this.pushWindow(width, height, "Project Hollow", 0, 0, 0);
  }

  hollow_create_window_ex(width: number, height: number, title: string, x: number, y: number, flags: number) {
    this.record("hollow_create_window_ex", width, height, title, x, y, flags);
    return this.pushWindow(width, height, title, x, y, flags);
  }

  hollow_window_select(id: number) {
    this.record("hollow_window_select", id);
    if (!this.windows.some((w) => w.id === id)) return 0;
    this.active = id;
    return 1;
  }

  hollow_window_get_id() {
    return this.active;
  }

  hollow_window_list(capacity = 64) {
    return this.windows.map((w) => w.id).slice(0, Math.max(0, capacity));
  }

  hollow_window_set_title(title: string) {
    this.record("hollow_window_set_title", title);
    const win = this.activeWindow();
    if (win) win.title = title;
  }

  hollow_window_get_title() {
    return this.activeWindow()?.title ?? "";
  }

  hollow_window_set_size(width: number, height: number) {
    this.record("hollow_window_set_size", width, height);
    const win = this.activeWindow();
    if (!win) return;
    let w = Math.max(1, width);
    let h = Math.max(1, height);
    if (win.minWidth > 0 && w < win.minWidth) w = win.minWidth;
    if (win.minHeight > 0 && h < win.minHeight) h = win.minHeight;
    if (win.maxWidth > 0 && w > win.maxWidth) w = win.maxWidth;
    if (win.maxHeight > 0 && h > win.maxHeight) h = win.maxHeight;
    win.width = w;
    win.height = h;
  }

  hollow_window_get_size() {
    const win = this.activeWindow();
    return { width: win?.width ?? 0, height: win?.height ?? 0 };
  }

  hollow_window_set_position(x: number, y: number) {
    this.record("hollow_window_set_position", x, y);
    const win = this.activeWindow();
    if (win) { win.x = x; win.y = y; }
  }

  hollow_window_get_position() {
    const win = this.activeWindow();
    return { x: win?.x ?? 0, y: win?.y ?? 0 };
  }

  hollow_window_center() {
    this.record("hollow_window_center");
    this.centerCalls++;
    const win = this.activeWindow();
    if (win) { win.x = 50; win.y = 30; }
  }

  hollow_window_set_min_size(width: number, height: number) {
    this.record("hollow_window_set_min_size", width, height);
    const win = this.activeWindow();
    if (win) { win.minWidth = width; win.minHeight = height; }
  }

  hollow_window_set_max_size(width: number, height: number) {
    this.record("hollow_window_set_max_size", width, height);
    const win = this.activeWindow();
    if (win) { win.maxWidth = width; win.maxHeight = height; }
  }

  hollow_window_maximize() {
    this.record("hollow_window_maximize");
    const win = this.activeWindow();
    if (win) win.maximized = true;
  }

  hollow_window_unmaximize() {
    this.record("hollow_window_unmaximize");
    const win = this.activeWindow();
    if (win) win.maximized = false;
  }

  hollow_window_minimize() {
    this.record("hollow_window_minimize");
    const win = this.activeWindow();
    if (win) win.minimized = true;
  }

  hollow_window_restore() {
    this.record("hollow_window_restore");
    const win = this.activeWindow();
    if (win) win.minimized = false;
  }

  hollow_window_is_maximized() {
    return this.activeWindow()?.maximized ? 1 : 0;
  }

  hollow_window_is_minimized() {
    return this.activeWindow()?.minimized ? 1 : 0;
  }

  hollow_poll_events() {
    return this.pollAlive;
  }

  hollow_close_window() {
    this.record("hollow_close_window");
    const index = this.windows.findIndex((w) => w.id === this.active);
    if (index >= 0) this.windows.splice(index, 1);
    this.active = this.windows[0]?.id ?? 0;
  }

  hollow_get_client_width() { return this.activeWindow()?.width ?? 400; }
  hollow_get_client_height() { return this.activeWindow()?.height ?? 300; }

  hollow_enable_file_drop(enabled: number) {
    this.record("hollow_enable_file_drop", enabled);
    this.dropCalls.push(enabled);
  }

  hollow_poll_lifecycle_event() {
    return this.lifecycleQueue.shift() ?? 0;
  }

  hollow_drop_event_count() { return this.dropQueue.length; }
  hollow_drop_file_count() { return this.dropQueue[0]?.files.length ?? 0; }
  hollow_get_drop_file(index: number) { return this.dropQueue[0]?.files[index] ?? null; }
  hollow_get_drop_position() {
    const drop = this.dropQueue[0];
    return { x: drop?.x ?? 0, y: drop?.y ?? 0 };
  }
  hollow_drop_event_pop() { this.dropQueue.shift(); }

  hollow_poll_url() { return this.urlQueue.shift() ?? null; }

  hollow_clipboard_get_image() {
    if (!this.clipboardImage) return null;
    return {
      width: this.clipboardImage.width,
      height: this.clipboardImage.height,
      rgba: new Uint8Array(this.clipboardImage.rgba),
    };
  }

  hollow_clipboard_set_image(width: number, height: number, rgba: Uint8Array) {
    this.record("hollow_clipboard_set_image", width, height, rgba.length);
    if (!this.clipboardSetResult) return 0;
    this.clipboardImage = { width, height, rgba: new Uint8Array(rgba) };
    return 1;
  }
}

function createNative(impl: FakeWindowsImpl = new FakeWindowsImpl()): HollowNative {
  const target = impl as unknown as Record<string, unknown>;
  return new Proxy(target, {
    get(obj, property) {
      if (typeof property !== "string" || property === "then") return undefined;
      if (property in obj) return obj[property];
      return () => 0;
    },
  }) as unknown as HollowNative;
}

let currentImpl: FakeWindowsImpl;

function installHost(native?: HollowNative, extra: Partial<HollowHost> = {}) {
  const impl = new FakeWindowsImpl();
  currentImpl = impl;
  const resolved = native ?? createNative(impl);
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setHollowHost({
    name: "test",
    platform: "win32",
    initNative: async () => resolved,
    setTimeout: () => 0,
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
    preloadImage: () => {},
    getCachedImagePath: () => undefined,
    ...extra,
  });
  return { impl, native: resolved };
}

function collectLayoutText(nodes: LayoutNode[]): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.text) out.push(node.text);
    if (node.children?.length) out.push(...collectLayoutText(node.children));
  }
  return out;
}

let windows: HollowWindow[] = [];

beforeEach(() => {
  setRenderScheduler(() => {});
  resetComponentInstances();
  resetHostRefs();
  resetScrollContainers();
  setContentHeight(0);
  setScrollY(0);
  setViewport(0);
  resetLifecycleState();
  resetDeepLinkState();
  resetFileDropState();
  registerWindowBackend(null);
  setActiveWindowId(0);
  installHost();
});

afterEach(() => {
  for (const win of windows) {
    try { win.close(); } catch { /* ignore */ }
  }
  windows = [];
  resetComponentInstances();
  try { flushEffects(); } catch { /* cleanups must not mask test failures */ }
  resetHostRefs();
  resetScrollContainers();
  setContentHeight(0);
  setScrollY(0);
  setViewport(0);
  resetLifecycleState();
  resetDeepLinkState();
  resetFileDropState();
  registerWindowBackend(null);
  setActiveWindowId(0);
  setRenderScheduler(() => {});
  installHost();
});

describe("multiple windows and window controls", () => {
  test("createWindow opens the primary window and applies title, bounds and window options", async () => {
    const { impl } = installHost();
    const win = await createWindow(() => <text>Main</text>, {
      width: 400,
      height: 300,
      title: "Main",
      center: true,
      minWidth: 200,
      minHeight: 150,
      maxWidth: 800,
      maxHeight: 600,
      maximized: true,
      fileDrop: true,
    });
    windows.push(win);

    expect(win.id).toBe(1);
    expect(impl.windows).toHaveLength(1);
    expect(impl.calls.filter((c) => c.name === "hollow_create_window_ex")).toHaveLength(0);
    expect(impl.windows[0].title).toBe("Main");
    expect(impl.centerCalls).toBe(1);
    expect(impl.windows[0]).toMatchObject({
      x: 50,
      y: 30,
      width: 400,
      height: 300,
      minWidth: 200,
      minHeight: 150,
      maxWidth: 800,
      maxHeight: 600,
      maximized: true,
    });
    expect(impl.dropCalls).toEqual([1]);
    expect(getActiveWindowId()).toBe(1);
    expect(getWindowState()).toEqual({
      id: 1,
      title: "Main",
      x: 50,
      y: 30,
      width: 400,
      height: 300,
      maximized: true,
      minimized: false,
    });
  });

  test("additional windows use hollow_create_window_ex with mapped flags and isolated state", async () => {
    const { impl } = installHost();
    const first = await createWindow(() => <text>First</text>, { width: 400, height: 300, title: "First" });
    windows.push(first);
    const second = await createWindow(() => <text>Second</text>, {
      width: 320,
      height: 240,
      title: "Inspector",
      x: 120,
      y: 80,
      frameless: true,
      alwaysOnTop: true,
    });
    windows.push(second);

    expect(second.id).toBe(2);
    const exCalls = impl.calls.filter((c) => c.name === "hollow_create_window_ex");
    expect(exCalls).toEqual([
      { name: "hollow_create_window_ex", args: [320, 240, "Inspector", 120, 80, 1 | 2 | 4] },
    ]);
    expect(getActiveWindowId()).toBe(2);
    expect(listWindowIds()).toEqual([1, 2]);
    expect(listWindows().map((w) => ({ id: w.id, title: w.title, x: w.x, y: w.y }))).toEqual([
      { id: 1, title: "First", x: 0, y: 0 },
      { id: 2, title: "Inspector", x: 120, y: 80 },
    ]);

    // Global helpers act on the active (focused) window only.
    setWindowTitle("Renamed");
    expect(getWindowTitle(2)).toBe("Renamed");
    expect(getWindowTitle(1)).toBe("First");

    // Controller methods select their own window before touching native state.
    first.setSize(500, 350);
    first.setPosition(7, 9);
    expect(getWindowState(1)).toMatchObject({ width: 500, height: 350, x: 7, y: 9, title: "First" });
    expect(getWindowState(2)).toMatchObject({ width: 320, height: 240, x: 120, y: 80, title: "Renamed" });

    // The active-window pointer is unchanged by controller calls on another window.
    setWindowSize(640, 480);
    expect(getWindowSize(2)).toEqual({ width: 640, height: 480 });
    expect(getWindowSize(1)).toEqual({ width: 500, height: 350 });
  });

  test("selectWindow and global window control helpers update the selected window", async () => {
    const { impl } = installHost();
    const a = await createWindow(() => <text>A</text>, { width: 300, height: 200, title: "A" });
    windows.push(a);
    const b = await createWindow(() => <text>B</text>, { width: 300, height: 200, title: "B" });
    windows.push(b);

    const states: number[] = [];
    const unsubscribe = subscribeWindowState(() => states.push(getActiveWindowId()));

    expect(selectWindow(1)).toBe(true);
    expect(getActiveWindowId()).toBe(1);
    expect(selectWindow(99)).toBe(false);
    expect(getActiveWindowId()).toBe(1);
    expect(selectWindow(0)).toBe(false);

    setMinWindowSize(250, 180);
    setMaxWindowSize(700, 500);
    setWindowSize(100, 100); // clamped to min
    expect(getWindowSize()).toEqual({ width: 250, height: 180 });
    setWindowSize(900, 900); // clamped to max
    expect(getWindowSize()).toEqual({ width: 700, height: 500 });
    setWindowSize(450, 320);
    setWindowPosition(11, 22);
    expect(getWindowPosition()).toEqual({ x: 11, y: 22 });
    centerWindow();
    expect(getWindowPosition()).toEqual({ x: 50, y: 30 });
    maximizeWindow();
    expect(getWindowState()?.maximized).toBe(true);
    unmaximizeWindow();
    expect(getWindowState()?.maximized).toBe(false);
    minimizeWindow();
    expect(getWindowState()?.minimized).toBe(true);
    restoreWindow();
    expect(getWindowState()?.minimized).toBe(false);

    // Window 2 was untouched by the controls aimed at window 1.
    expect(getWindowState(2)).toMatchObject({ width: 300, height: 200, x: 0, y: 0, maximized: false, minimized: false });
    expect(impl.windows[1].maximized).toBe(false);
    expect(states.length).toBeGreaterThan(0);
    unsubscribe();
  });

  test("closing windows moves focus to a remaining window and resets after the last one", async () => {
    installHost();
    const first = await createWindow(() => <text>First</text>, { width: 300, height: 200, title: "First" });
    const second = await createWindow(() => <text>Second</text>, { width: 300, height: 200, title: "Second" });
    windows = [first, second];
    expect(getActiveWindowId()).toBe(2);

    first.close();
    expect(first.id).toBe(1);
    expect(listWindowIds()).toEqual([2]);
    expect(getActiveWindowId()).toBe(2);

    // Closing twice is a no-op.
    const closeCallsBefore = currentImpl.calls.filter((c) => c.name === "hollow_close_window").length;
    first.close();
    expect(currentImpl.calls.filter((c) => c.name === "hollow_close_window").length).toBe(closeCallsBefore);

    second.close();
    expect(listWindowIds()).toEqual([]);
    expect(listWindows()).toEqual([]);
    expect(getActiveWindowId()).toBe(0);
    expect(getWindowState()).toBeNull();
    windows = [];
  });

  test("failed window creation releases the primary window slot", async () => {
    const failing = new FakeWindowsImpl();
    failing.createResult = -1;
    failing.hollow_create_window = () => 0;
    installHost(createNative(failing));
    await expect(createWindow(() => <text>Nope</text>, { width: 300, height: 200 })).rejects.toThrow(
      "Failed to create Hollow window",
    );

    const { impl } = installHost();
    const ok = await createWindow(() => <text>Ok</text>, { width: 300, height: 200, title: "Ok" });
    windows.push(ok);
    expect(impl.calls.filter((c) => c.name === "hollow_create_window")).toHaveLength(1);
    expect(ok.id).toBe(1);
  });

  test("the window tick dispatches lifecycle, drop and URL events and cleans up when the loop ends", async () => {
    const { impl } = installHost();
    impl.lifecycleQueue.push((1 << 8) | 1);
    impl.dropQueue.push({ files: ["C:\\a.txt", "C:\\b c.png"], x: 12, y: 34 });
    impl.urlQueue.push("myapp://item/42?tab=details");
    impl.pollAlive = 0;

    const lifecycle: AppLifecycleEvent[] = [];
    const drops: FileDropEvent[] = [];
    const urls: Array<{ url: string; segments?: string[] }> = [];
    const offLifecycle = onAppLifecycle((event) => lifecycle.push(event));
    const offDrop = onFileDrop((event) => drops.push(event));
    const offUrl = onOpenUrl((url, parsed) => urls.push({ url, segments: parsed?.segments }));
    try {
      const win = await createWindow(() => <text>Loop</text>, { width: 300, height: 200, title: "Loop" });
      windows.push(win);
      await win.run();
      expect(lifecycle).toEqual([{ type: "focus", windowId: 1 }]);
      expect(drops).toEqual([{ files: ["C:\\a.txt", "C:\\b c.png"], x: 12, y: 34 }]);
      expect(urls).toEqual([{ url: "myapp://item/42?tab=details", segments: ["42"] }]);
      expect(impl.dropQueue).toEqual([]);
      expect(impl.urlQueue).toEqual([]);
      // The native window was not closed explicitly; the removed window is dropped from tracking.
      expect(listWindowIds()).toEqual([]);
      expect(getActiveWindowId()).toBe(0);
      windows = [];
    } finally {
      offLifecycle();
      offDrop();
      offUrl();
    }
  });
});

describe("app lifecycle events", () => {
  test("parseLifecycleCode decodes focus/blur/background/foreground/quit and window ids", () => {
    expect(parseLifecycleCode(0)).toBeNull();
    expect(parseLifecycleCode(-1)).toBeNull();
    expect(parseLifecycleCode(Number.NaN)).toBeNull();
    expect(parseLifecycleCode(99)).toBeNull();
    expect(parseLifecycleCode((1 << 8) | 1)).toEqual({ type: "focus", windowId: 1 });
    expect(parseLifecycleCode((3 << 8) | 2)).toEqual({ type: "blur", windowId: 3 });
    expect(parseLifecycleCode((2 << 8) | 5)).toEqual({ type: "quit", windowId: 2 });
    expect(parseLifecycleCode(4)).toEqual({ type: "foreground", windowId: 0 });
  });

  test("dispatchLifecycleEvent updates app state, ignores other-window events and notifies listeners", () => {
    const lifecycle: AppLifecycleEvent[] = [];
    const offEvents = onAppLifecycle((event) => lifecycle.push(event));
    let stateNotifications = 0;
    const offState = subscribeAppState(() => stateNotifications++);
    try {
      expect(getAppState()).toEqual({ state: "active", focused: true, windowId: 0 });

      dispatchLifecycleEvent({ type: "focus", windowId: 1 });
      expect(getAppState()).toEqual({ state: "active", focused: true, windowId: 1 });
      expect(getActiveWindowId()).toBe(1);

      dispatchLifecycleEvent({ type: "blur", windowId: 1 });
      expect(getAppState()).toEqual({ state: "inactive", focused: false, windowId: 1 });

      // Events for a different (unfocused) window do not change shared state.
      const before = stateNotifications;
      dispatchLifecycleEvent({ type: "background", windowId: 2 });
      expect(getAppState()).toEqual({ state: "inactive", focused: false, windowId: 1 });
      expect(stateNotifications).toBe(before);

      dispatchLifecycleEvent({ type: "focus", windowId: 2 });
      expect(getAppState()).toEqual({ state: "active", focused: true, windowId: 2 });
      expect(getActiveWindowId()).toBe(2);

      dispatchLifecycleEvent({ type: "background", windowId: 2 });
      expect(getAppState()).toEqual({ state: "background", focused: false, windowId: 2 });

      // Blurring an already background window keeps it in the background.
      dispatchLifecycleEvent({ type: "blur", windowId: 2 });
      expect(getAppState().state).toBe("background");

      dispatchLifecycleEvent({ type: "foreground", windowId: 2 });
      expect(getAppState()).toEqual({ state: "active", focused: true, windowId: 2 });

      dispatchLifecycleEvent({ type: "quit", windowId: 2 });
      expect(getAppState()).toEqual({ state: "closed", focused: false, windowId: 2 });

      expect(lifecycle.map((e) => e.type)).toEqual([
        "focus", "blur", "background", "focus", "background", "blur", "foreground", "quit",
      ]);
    } finally {
      offEvents();
      offState();
    }
  });

  test("pollLifecycleEvents drains the native queue and tolerates missing support", () => {
    const events: AppLifecycleEvent[] = [];
    const off = onAppLifecycle((event) => events.push(event));
    try {
      const native = {
        hollow_poll_lifecycle_event: (() => {
          const queue = [(2 << 8) | 1, (2 << 8) | 2, 0];
          return () => queue.shift() ?? 0;
        })(),
      } as unknown as HollowNative;
      const polled = pollLifecycleEvents(native);
      expect(polled).toEqual([
        { type: "focus", windowId: 2 },
        { type: "blur", windowId: 2 },
      ]);
      expect(events).toEqual(polled);
      expect(getAppState()).toEqual({ state: "inactive", focused: false, windowId: 2 });
      expect(pollLifecycleEvents({} as unknown as HollowNative)).toEqual([]);
    } finally {
      off();
    }
  });

  test("useAppState and useAppActive render the live lifecycle state", () => {
    function Probe() {
      const state = useAppState();
      const active = useAppActive();
      return <text id="probe">{`${state.state}:${state.focused}:${active}`}</text>;
    }
    const mount = (): RenderNode[] => {
      beginRender();
      const tree = render(<Probe />);
      commitRender();
      flushEffects();
      return tree;
    };
    const read = () => collectLayoutText(calculateLayout(mount(), 300, 0, 0));
    expect(read()).toEqual(["active:true:true"]);

    dispatchLifecycleEvent({ type: "blur", windowId: 1 });
    expect(read()).toEqual(["inactive:false:false"]);

    dispatchLifecycleEvent({ type: "background", windowId: 1 });
    expect(read()).toEqual(["background:false:false"]);

    dispatchLifecycleEvent({ type: "focus", windowId: 1 });
    expect(read()).toEqual(["active:true:true"]);
  });
});

describe("deep links and URL schemes", () => {
  test("parseDeepLink extracts scheme, host, path segments, query, hash and merged params", () => {
    const parsed = parseDeepLink("myapp://item/42/notes?tab=details&x=hello+world#section&y=2");
    expect(parsed).toEqual({
      url: "myapp://item/42/notes?tab=details&x=hello+world#section&y=2",
      scheme: "myapp",
      host: "item",
      path: "/42/notes",
      segments: ["42", "notes"],
      query: { tab: "details", x: "hello world" },
      hash: "section&y=2",
      params: { tab: "details", x: "hello world", section: "", y: "2" },
    });

    const profile = parseDeepLink("  MYAPP://user@Host/Path%20Name/?a=1&b=%E2%9C%93#frag%20x  ");
    expect(profile).toMatchObject({
      scheme: "myapp",
      host: "Host",
      path: "/Path%20Name/",
      segments: ["Path Name"],
      query: { a: "1", b: "✓" },
      hash: "frag x",
      params: { a: "1", b: "✓" },
    });

    const opaque = parseDeepLink("myapp:open/item?x=1");
    expect(opaque).toMatchObject({ scheme: "myapp", host: "", path: "open/item", segments: ["open", "item"], query: { x: "1" } });

    expect(parseDeepLink("plain/path")).toBeNull();
    expect(parseDeepLink("")).toBeNull();
    expect(parseDeepLink("   ")).toBeNull();
    expect(parseDeepLink("://missing")).toBeNull();
  });

  test("isDeepLinkUrl, findLaunchUrl and normalizeUrlScheme validate inputs", () => {
    expect(isDeepLinkUrl("myapp://open/1")).toBe(true);
    expect(isDeepLinkUrl("https://example.com")).toBe(true);
    expect(isDeepLinkUrl(" C:\\app.exe ")).toBe(false);
    expect(isDeepLinkUrl("myapp:open")).toBe(false);
    expect(isDeepLinkUrl(42)).toBe(false);

    expect(findLaunchUrl(["--flag", "C:\\app.exe", " myapp://open/1 ", "other://x"])).toBe("myapp://open/1");
    expect(findLaunchUrl(["C:\\app.exe", "plain"])).toBeNull();

    expect(normalizeUrlScheme(" MyApp:// ")).toBe("myapp");
    expect(normalizeUrlScheme("my-app+1.0")).toBe("my-app+1.0");
    expect(normalizeUrlScheme("1bad")).toBeNull();
    expect(normalizeUrlScheme("")).toBeNull();
  });

  test("launch URLs come from the host once and are consumed in order", async () => {
    const { impl } = installHost(undefined, {
      launchUrls: ["myapp://a", " myapp://b ", "myapp://a", ""],
    });
    resetDeepLinkState();
    expect(getLaunchUrls()).toEqual(["myapp://a", "myapp://b"]);
    expect(getInitialUrl()).toBe("myapp://a");
    expect(getLaunchUrls()).toEqual(["myapp://a", "myapp://b"]);
    expect(consumeInitialUrl()).toBe("myapp://a");
    expect(getInitialUrl()).toBe("myapp://b");
    expect(consumeInitialUrl()).toBe("myapp://b");
    expect(getInitialUrl()).toBeNull();
    expect(consumeInitialUrl()).toBeNull();
    expect(impl.windows).toHaveLength(0);
  });

  test("onOpenUrl, dispatchOpenUrl and pollUrlEvents deliver parsed links", () => {
    const seen: Array<{ url: string; parsed: ReturnType<typeof parseDeepLink> }> = [];
    const errors: unknown[][] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => { errors.push(args); };
    const offBroken = onOpenUrl(() => { throw new Error("boom"); });
    const offGood = onOpenUrl((url, parsed) => seen.push({ url, parsed }));
    try {
      const parsed = dispatchOpenUrl("myapp://item/7?tab=info");
      expect(parsed?.segments).toEqual(["7"]);
      expect(seen).toHaveLength(1);
      expect(seen[0].parsed?.query).toEqual({ tab: "info" });
      expect(errors).toHaveLength(1);

      const native = {
        hollow_poll_url: (() => {
          const queue = ["myapp://one", "myapp://two?x=1"];
          return () => queue.shift() ?? null;
        })(),
      } as unknown as HollowNative;
      expect(pollUrlEvents(native)).toEqual(["myapp://one", "myapp://two?x=1"]);
      expect(seen.map((entry) => entry.url)).toEqual(["myapp://item/7?tab=info", "myapp://one", "myapp://two?x=1"]);
      expect(pollUrlEvents({} as unknown as HollowNative)).toEqual([]);
    } finally {
      console.error = originalError;
      offBroken();
      offGood();
    }
  });

  test("registerUrlScheme and unregisterUrlScheme normalize and forward to the host", async () => {
    const calls: string[] = [];
    installHost(undefined, {
      registerUrlScheme: (scheme) => { calls.push("register:" + scheme); return true; },
      unregisterUrlScheme: async (scheme) => { calls.push("unregister:" + scheme); return true; },
    });
    expect(await registerUrlScheme(" MyApp:// ")).toBe(true);
    expect(await unregisterUrlScheme("MyApp")).toBe(true);
    expect(await registerUrlScheme("1bad")).toBe(false);
    expect(calls).toEqual(["register:myapp", "unregister:myapp"]);

    installHost(undefined, {
      registerUrlScheme: () => { throw new Error("no registry"); },
      unregisterUrlScheme: async () => false,
    });
    expect(await registerUrlScheme("myapp")).toBe(false);
    expect(await unregisterUrlScheme("myapp")).toBe(false);
  });
});

describe("drag-and-drop files", () => {
  test("enableFileDrop forwards to native and tracks the enabled flag", () => {
    const { impl, native } = installHost();
    enableFileDrop(native, true);
    expect(isFileDropEnabled()).toBe(true);
    expect(impl.dropCalls).toEqual([1]);
    enableFileDrop(native, false);
    expect(isFileDropEnabled()).toBe(false);
    expect(impl.dropCalls).toEqual([1, 0]);
  });

  test("pollFileDropEvents drains batches, skips empty batches and notifies listeners", () => {
    const { impl, native } = installHost();
    impl.dropQueue.push(
      { files: ["C:\\a.txt", "C:\\b c.png"], x: 10, y: 20 },
      { files: [], x: 1, y: 1 },
      { files: ["/tmp/one"], x: 5, y: 6 },
    );
    const seen: FileDropEvent[] = [];
    const errors: unknown[][] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => { errors.push(args); };
    const offBroken = onFileDrop(() => { throw new Error("boom"); });
    const offGood = onFileDrop((event) => seen.push(event));
    try {
      const events = pollFileDropEvents(native);
      expect(events).toEqual([
        { files: ["C:\\a.txt", "C:\\b c.png"], x: 10, y: 20 },
        { files: ["/tmp/one"], x: 5, y: 6 },
      ]);
      expect(seen).toEqual(events);
      expect(errors).toHaveLength(2);
      expect(impl.dropQueue).toEqual([]);
      expect(pollFileDropEvents(native)).toEqual([]);
      expect(pollFileDropEvents({} as unknown as HollowNative)).toEqual([]);
    } finally {
      console.error = originalError;
      offBroken();
      offGood();
    }
  });
});

describe("clipboard images", () => {
  test("readNativeClipboardImage validates dimensions and pixel length", () => {
    const { impl, native } = installHost();
    expect(readNativeClipboardImage(native)).toBeNull();

    const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]);
    impl.clipboardImage = { width: 2, height: 1, rgba };
    const image = readNativeClipboardImage({ hollow_clipboard_get_image: () => ({ width: 2, height: 1, rgba }) } as unknown as HollowNative);
    expect(image).not.toBeNull();
    expect(image?.width).toBe(2);
    expect(image?.height).toBe(1);
    expect(Array.from(image!.rgba)).toEqual(Array.from(rgba));

    expect(readNativeClipboardImage({
      hollow_clipboard_get_image: () => ({ width: 2, height: 1, rgba: new Uint8Array(4) }),
    } as unknown as HollowNative)).toBeNull();
    expect(readNativeClipboardImage({
      hollow_clipboard_get_image: () => ({ width: 0, height: 1, rgba: new Uint8Array(4) }),
    } as unknown as HollowNative)).toBeNull();
    expect(readNativeClipboardImage({} as unknown as HollowNative)).toBeNull();
  });

  test("writeClipboardImage forwards RGBA pixels and validates arguments", async () => {
    const { impl, native } = installHost();
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]);
    expect(await writeClipboardImage(2, 1, rgba, native)).toBe(true);
    expect(impl.clipboardImage).not.toBeNull();
    expect(impl.clipboardImage!.width).toBe(2);
    expect(impl.clipboardImage!.height).toBe(1);
    expect(Array.from(impl.clipboardImage!.rgba)).toEqual(Array.from(rgba));

    expect(await writeClipboardImage(0, 1, rgba, native)).toBe(false);
    expect(await writeClipboardImage(1.5, 1, rgba, native)).toBe(false);
    expect(await writeClipboardImage(2, 1, new Uint8Array(4), native)).toBe(false);
    impl.clipboardSetResult = 0;
    expect(await writeClipboardImage(2, 1, rgba, native)).toBe(false);
    expect(await writeClipboardImage(2, 1, rgba, {} as unknown as HollowNative)).toBe(false);
  });

  test("readClipboardImage returns RGBA, PNG bytes and a data URL through the host", async () => {
    const { impl } = installHost();
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
    impl.clipboardImage = { width: 2, height: 2, rgba };
    const image = await readClipboardImage();
    expect(image).not.toBeNull();
    expect(image!.width).toBe(2);
    expect(image!.height).toBe(2);
    expect(Array.from(image!.rgba)).toEqual(Array.from(rgba));
    expect(Array.from(image!.png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(image!.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(image!.png).toEqual(rgbaToPng(2, 2, rgba));

    impl.clipboardImage = null;
    expect(await readClipboardImage()).toBeNull();
  });

  test("rgbaToPng and clipboardImageFromRgba produce a PNG signature and matching payload", () => {
    const rgba = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255]);
    const png = rgbaToPng(2, 1, rgba);
    expect(Array.from(png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.length).toBeGreaterThan(8);
    const encoded = clipboardImageFromRgba(2, 1, rgba);
    expect(encoded.width).toBe(2);
    expect(encoded.height).toBe(1);
    expect(encoded.rgba).toBe(rgba);
    expect(encoded.png).toEqual(png);
    expect(encoded.dataUrl).toBe("data:image/png;base64," + Buffer.from(png).toString("base64"));
  });
});

describe("window and lifecycle ABI declarations", () => {
  const PLATFORM_SYMBOLS = [
    "hollow_create_window_ex",
    "hollow_window_select",
    "hollow_window_get_id",
    "hollow_window_list",
    "hollow_window_set_title",
    "hollow_window_get_title",
    "hollow_window_set_size",
    "hollow_window_get_size",
    "hollow_window_set_position",
    "hollow_window_get_position",
    "hollow_window_center",
    "hollow_window_set_min_size",
    "hollow_window_set_max_size",
    "hollow_window_maximize",
    "hollow_window_unmaximize",
    "hollow_window_minimize",
    "hollow_window_restore",
    "hollow_window_is_maximized",
    "hollow_window_is_minimized",
    "hollow_enable_file_drop",
    "hollow_clipboard_get_image",
    "hollow_clipboard_set_image",
    "hollow_pick_file_async",
    "hollow_get_system_theme",
    "hollow_set_soft_keyboard",
    "hollow_set_back_handler",
    "hollow_list_monitors",
    "hollow_native_module_load",
    "hollow_native_module_call",
    "hollow_native_module_unload",
    "hollow_get_text_scale",
    "hollow_get_high_contrast",
    "hollow_a11y_set_tree",
    "hollow_a11y_announce",
  ];
  const SHARED_SYMBOLS = [
    "hollow_poll_lifecycle_event",
    "hollow_drop_event_count",
    "hollow_drop_file_count",
    "hollow_get_drop_file",
    "hollow_get_drop_position",
    "hollow_drop_event_pop",
    "hollow_poll_url",
    "hollow_poll_pick_result",
    "hollow_poll_appearance_event",
    "hollow_a11y_poll_action",
    "hollow_has_right_click",
    "hollow_get_right_click_x",
    "hollow_get_right_click_y",
    "hollow_clear_right_click",
  ];

  test("Core/hollow.h, the Bun FFI schema, the QuickJS bridge and every backend declare the new symbols", () => {
    const root = process.cwd();
    const header = readFileSync(join(root, "Core", "hollow.h"), "utf8");
    const schemaSource = readFileSync(join(root, "runtime", "native-bun.ts"), "utf8");
    const schemaBlock = schemaSource.slice(
      schemaSource.indexOf("const SCHEMA = {"),
      schemaSource.indexOf("} as const;", schemaSource.indexOf("const SCHEMA = {")),
    );
    const quickjs = readFileSync(join(root, "Core", "quickjs", "hollow_quickjs.c"), "utf8");
    const platformSources = [
      // The Windows UIA provider lives in uia_bridge.c, which windows.c #includes at the end.
      readFileSync(join(root, "Core", "win32", "windows.c"), "utf8") +
        readFileSync(join(root, "Core", "win32", "uia_bridge.c"), "utf8"),
      ...[join(root, "Core", "linux", "linux.c"), join(root, "Core", "android", "android.c"),
        join(root, "Core", "macos", "macos.m"), join(root, "test", "quickjs_stub_backend.c")]
        .map((file) => readFileSync(file, "utf8")),
    ];
    const coreSource = readFileSync(join(root, "Core", "common", "hollow_core.c"), "utf8");

    for (const symbol of [...PLATFORM_SYMBOLS, ...SHARED_SYMBOLS]) {
      expect(new RegExp("HOLLOW_EXPORT[^(]*\\b" + symbol + "\\(").test(header)).toBe(true);
      expect(new RegExp("^\\s+" + symbol + ":", "m").test(schemaBlock)).toBe(true);
      expect(quickjs).toContain('"' + symbol + '"');
    }
    for (const symbol of PLATFORM_SYMBOLS) {
      for (const source of platformSources) {
        expect(new RegExp("HOLLOW_EXPORT[^(]*\\b" + symbol + "\\(").test(source)).toBe(true);
      }
    }
    for (const symbol of SHARED_SYMBOLS) {
      expect(new RegExp("HOLLOW_EXPORT[^(]*\\b" + symbol + "\\(").test(coreSource)).toBe(true);
    }
  });
});
