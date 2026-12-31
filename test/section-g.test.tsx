import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setHollowHost, type DirEntry, type FileStat, type FsPaths, type HollowHost, type HollowHttpResponse, type HollowNative } from "../runtime/host";
import {
  dispatchColorSchemeChange,
  getColorScheme,
  getSystemTheme,
  onColorSchemeChange,
  parseThemeCode,
  pollAppearanceEvents,
  refreshColorScheme,
  resetAppearanceState,
} from "../runtime/appearance";
import {
  getDisplayScale,
  getDisplays,
  getPrimaryMonitor,
  listMonitors,
  parseMonitorList,
} from "../runtime/display";
import {
  exists,
  getPaths,
  mkdir,
  readDir,
  readFile,
  readTextFile,
  remove,
  rename,
  stat,
  writeFile,
  writeTextFile,
} from "../runtime/fs";
import { fetch, fetchJson, HttpResponse } from "../runtime/fetch";
import { loadNativeModule } from "../runtime/native-modules";
import {
  dispatchLifecycleEvent,
  getAppState,
  LIFECYCLE_BACK,
  onBackButton,
  parseLifecycleCode,
  resetLifecycleState,
} from "../runtime/lifecycle";
import {
  openFileDialog,
  pickFolderDialog,
  saveFileDialog,
  setSoftKeyboard,
  syncSoftKeyboard,
} from "../runtime/platform";
import { encodeBase64, decodeBase64 } from "../runtime/image-source";

let nativeCalls: Array<{ name: string; args: unknown[] }> = [];
let nativeOverrides: Record<string, unknown> = {};

function makeNative(): HollowNative {
  const base: Record<string, unknown> = {
    hollow_pick_folder: () => null,
    hollow_open_file_dialog: () => null,
    hollow_save_file_dialog: () => null,
    hollow_get_system_theme: () => 1,
  };
  const proxy = new Proxy(base, {
    get(target, prop: string) {
      // Never look like a thenable: `await initNative()` must not treat the stub as a promise.
      if (prop === "then") return undefined;
      if (prop in nativeOverrides) {
        const value = nativeOverrides[prop];
        if (typeof value === "function") {
          return (...args: unknown[]) => {
            nativeCalls.push({ name: prop, args });
            return (value as (...a: unknown[]) => unknown)(...args);
          };
        }
        return value;
      }
      if (prop in target) return target[prop];
      return (...args: unknown[]) => {
        nativeCalls.push({ name: prop, args });
        return 0;
      };
    },
  });
  return proxy as unknown as HollowNative;
}

function installHost(platform = "win32", extra: Partial<HollowHost> = {}) {
  setHollowHost({
    name: "test",
    platform,
    initNative: async () => makeNative(),
    setTimeout: (callback) => {
      queueMicrotask(() => callback());
      return 0;
    },
    clearTimeout: () => {},
    queueMicrotask: (callback) => queueMicrotask(callback),
    now: () => 0,
    ...extra,
  });
}

beforeEach(() => {
  nativeCalls = [];
  nativeOverrides = {};
  resetAppearanceState();
  resetLifecycleState();
  installHost();
});

afterEach(() => {
  resetAppearanceState();
  resetLifecycleState();
});

describe("OS appearance events", () => {
  test("maps native theme codes and queries the backend", async () => {
    expect(parseThemeCode(1)).toBe("light");
    expect(parseThemeCode(2)).toBe("dark");
    expect(parseThemeCode(0)).toBeNull();
    expect(parseThemeCode(99)).toBeNull();

    nativeOverrides.hollow_get_system_theme = () => 2;
    expect(await getSystemTheme()).toBe("dark");
    expect(getColorScheme()).toBeNull();

    nativeOverrides.hollow_get_system_theme = () => 1;
    expect(await refreshColorScheme()).toBe("light");
    expect(getColorScheme()).toBe("light");
  });

  test("returns null when the backend has no theme function", async () => {
    installHost("freebsd", { initNative: async () => ({}) as unknown as HollowNative });
    expect(await getSystemTheme()).toBeNull();
  });

  test("drains queued appearance events and notifies listeners only on change", () => {
    const queue = [2, 2, 1, 0];
    const native = {
      hollow_poll_appearance_event: () => queue.shift() ?? 0,
    } as unknown as HollowNative;
    const seen: string[] = [];
    const unsubscribe = onColorSchemeChange((scheme) => seen.push(scheme));
    pollAppearanceEvents(native);
    expect(seen).toEqual(["dark", "light"]);
    expect(getColorScheme()).toBe("light");
    unsubscribe();

    dispatchColorSchemeChange("light");
    expect(seen).toEqual(["dark", "light"]);
    dispatchColorSchemeChange("dark");
    expect(seen).toEqual(["dark", "light"]);
    expect(getColorScheme()).toBe("dark");
  });

  test("a throwing listener does not stop the others", () => {
    const seen: string[] = [];
    const unsubscribeBad = onColorSchemeChange(() => { throw new Error("bad listener"); });
    const unsubscribeGood = onColorSchemeChange((scheme) => seen.push(scheme));
    const originalError = console.error;
    console.error = () => {};
    try {
      dispatchColorSchemeChange("dark");
    } finally {
      console.error = originalError;
      unsubscribeBad();
      unsubscribeGood();
    }
    expect(seen).toEqual(["dark"]);
  });
});

describe("display and monitor info", () => {
  const sample = JSON.stringify([
    { name: "Primary", x: 0, y: 0, width: 1920, height: 1080, workX: 0, workY: 0, workWidth: 1920, workHeight: 1040, scale: 1.5, primary: true },
    { name: "Side", x: 1920, y: 0, width: 1280, height: 720, workX: 1920, workY: 0, workWidth: 1280, workHeight: 720, scale: 1, primary: false },
  ]);

  test("parses monitor JSON defensively", () => {
    const monitors = parseMonitorList(sample);
    expect(monitors).toHaveLength(2);
    expect(monitors[0]).toEqual({
      name: "Primary", x: 0, y: 0, width: 1920, height: 1080,
      workX: 0, workY: 0, workWidth: 1920, workHeight: 1040, scale: 1.5, primary: true,
    });
    expect(getPrimaryMonitor(monitors)?.name).toBe("Primary");

    // Bad inputs never throw.
    expect(parseMonitorList(null)).toEqual([]);
    expect(parseMonitorList("")).toEqual([]);
    expect(parseMonitorList("not json")).toEqual([]);
    expect(parseMonitorList(JSON.stringify({}))).toEqual([]);

    // Invalid entries are dropped; missing fields get sane defaults.
    const partial = parseMonitorList(JSON.stringify([
      null, 5, { width: 0, height: 100 }, { width: "bad" },
      { width: 800, height: 600, x: 10.4, y: 20.6, scale: -2, primary: "yes" },
    ]));
    expect(partial).toEqual([{
      name: "Monitor 1", x: 10, y: 21, width: 800, height: 600,
      workX: 10, workY: 21, workWidth: 800, workHeight: 600, scale: 1, primary: false,
    }]);
    expect(getPrimaryMonitor(partial)?.name).toBe("Monitor 1");
    expect(getPrimaryMonitor([])).toBeNull();
  });

  test("reads monitors, scale and refresh rate from the backend", async () => {
    nativeOverrides.hollow_list_monitors = () => sample;
    nativeOverrides.hollow_get_scale_factor = () => 1.5;
    nativeOverrides.hollow_get_refresh_rate = () => 120;
    const monitors = await listMonitors();
    expect(monitors).toHaveLength(2);
    expect(await getDisplayScale()).toBe(1.5);

    const displays = await getDisplays();
    expect(displays.primary?.name).toBe("Primary");
    expect(displays.scaleFactor).toBe(1.5);
    expect(displays.refreshRate).toBe(120);
    expect(displays.width).toBe(1920);
    expect(displays.height).toBe(1080);

    // Without monitors, size falls back to the client area.
    nativeOverrides.hollow_list_monitors = () => "[]";
    nativeOverrides.hollow_get_client_width = () => 640;
    nativeOverrides.hollow_get_client_height = () => 480;
    const fallback = await getDisplays();
    expect(fallback.monitors).toEqual([]);
    expect(fallback.primary).toBeNull();
    expect(fallback.width).toBe(640);
    expect(fallback.height).toBe(480);
  });

  test("returns empty results when the backend has no monitor function", async () => {
    installHost("freebsd", { initNative: async () => ({}) as unknown as HollowNative });
    expect(await listMonitors()).toEqual([]);
    expect(await getDisplayScale()).toBe(1);
    const displays = await getDisplays();
    expect(displays.monitors).toEqual([]);
    expect(displays.scaleFactor).toBe(1);
  });
});

function createMemoryFs() {
  type Node = { kind: "file"; bytes: Uint8Array } | { kind: "dir" };
  const nodes = new Map<string, Node>();
  nodes.set("/data", { kind: "dir" });
  const norm = (path: string): string => {
    let p = path.startsWith("/") ? path : "/data/" + path;
    while (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
    return p;
  };
  const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
  const ensureParents = (p: string) => {
    let cur = parent(p);
    const missing: string[] = [];
    while (cur && cur !== "/" && !nodes.has(cur)) { missing.unshift(cur); cur = parent(cur); }
    for (const dir of missing) nodes.set(dir, { kind: "dir" });
  };
  let writeWorks = true;
  const fs = {
    paths: (): FsPaths => ({ dataDir: "/data", cacheDir: "/cache", tempDir: "/tmp", assetsDir: "/assets" }),
    readFileBase64(path: string, maxBytes = 1024 * 1024): string | null {
      const node = nodes.get(norm(path));
      if (!node || node.kind !== "file") return null;
      return encodeBase64(node.bytes.subarray(0, maxBytes));
    },
    writeFileBase64(path: string, base64: string): boolean {
      if (!writeWorks) return false;
      const p = norm(path);
      const bytes = decodeBase64(base64);
      if (!bytes) return false;
      ensureParents(p);
      nodes.set(p, { kind: "file", bytes });
      return true;
    },
    stat(path: string): FileStat | null {
      const p = norm(path);
      const node = nodes.get(p);
      if (!node) return null;
      return {
        path: p,
        isFile: node.kind === "file",
        isDirectory: node.kind === "dir",
        size: node.kind === "file" ? node.bytes.length : 0,
        mtimeMs: 1000,
      };
    },
    readDir(path: string): DirEntry[] | null {
      const p = norm(path);
      const node = nodes.get(p);
      if (!node || node.kind !== "dir") return null;
      const entries: DirEntry[] = [];
      for (const [key, value] of nodes) {
        if (key === p || parent(key) !== p) continue;
        entries.push({
          name: key.slice(p.length + 1),
          path: key,
          isFile: value.kind === "file",
          isDirectory: value.kind === "dir",
          size: value.kind === "file" ? value.bytes.length : 0,
        });
      }
      return entries;
    },
    mkdir(path: string): boolean {
      const p = norm(path);
      const node = nodes.get(p);
      if (node && node.kind !== "dir") return false;
      ensureParents(p);
      nodes.set(p, { kind: "dir" });
      return true;
    },
    remove(path: string, recursive: boolean): boolean {
      const p = norm(path);
      const node = nodes.get(p);
      if (!node) return false;
      if (node.kind === "dir") {
        const children = [...nodes.keys()].filter((key) => key.startsWith(p + "/"));
        if (children.length > 0 && !recursive) return false;
        for (const child of children) nodes.delete(child);
      }
      nodes.delete(p);
      return true;
    },
    rename(from: string, to: string): boolean {
      const source = norm(from);
      const target = norm(to);
      const node = nodes.get(source);
      if (!node || nodes.has(target)) return false;
      const moved: Array<[string, Node]> = [];
      for (const [key, value] of nodes) {
        if (key === source) moved.push([target, value]);
        else if (key.startsWith(source + "/")) moved.push([target + key.slice(source.length), value]);
      }
      for (const [key] of moved) {
        if (key !== source && !key.startsWith(source + "/")) nodes.delete(key);
      }
      for (const key of [...nodes.keys()]) {
        if (key === source || key.startsWith(source + "/")) nodes.delete(key);
      }
      ensureParents(target);
      for (const [key, value] of moved) nodes.set(key, value);
      return true;
    },
    setWriteWorks(value: boolean) { writeWorks = value; },
    nodes,
  };
  return fs;
}

describe("filesystem API", () => {
  test("reads, writes, lists and manipulates files through the host", async () => {
    const memfs = createMemoryFs();
    installHost("bun", { fs: memfs });
    expect(getPaths()).toEqual({ dataDir: "/data", cacheDir: "/cache", tempDir: "/tmp", assetsDir: "/assets" });

    expect(await exists("notes/hello.txt")).toBe(false);
    expect(await stat("notes/hello.txt")).toBeNull();

    await writeTextFile("notes/hello.txt", "héllo world");
    expect(await exists("notes/hello.txt")).toBe(true);
    const info = await stat("notes/hello.txt");
    expect(info?.isFile).toBe(true);
    expect(info?.size).toBe(12);
    expect(await readTextFile("notes/hello.txt")).toBe("héllo world");
    expect(await readFile("notes/hello.txt")).toEqual(new TextEncoder().encode("héllo world"));

    await writeFile("notes/raw.bin", new Uint8Array([0, 1, 2, 255]));
    expect(Array.from(await readFile("notes/raw.bin"))).toEqual([0, 1, 2, 255]);

    const entries = await readDir("notes");
    expect(entries.map((entry) => entry.name).sort()).toEqual(["hello.txt", "raw.bin"]);
    expect(await readDir("missing")).toEqual([]);

    expect(await mkdir("notes")).toBe(true);
    expect(await mkdir("notes/hello.txt")).toBe(false);

    expect(await rename("notes/hello.txt", "archive/greeting.txt")).toBe(true);
    expect(await exists("notes/hello.txt")).toBe(false);
    expect(await readTextFile("archive/greeting.txt")).toBe("héllo world");
    expect(await rename("archive/greeting.txt", "notes/raw.bin")).toBe(false);

    expect(await remove("archive")).toBe(false);
    expect(await remove("archive", { recursive: true })).toBe(true);
    expect(await exists("archive/greeting.txt")).toBe(false);

    memfs.setWriteWorks(false);
    await expect(writeFile("nope.txt", "x")).rejects.toThrow("unable to write");
    await expect(readFile("missing.txt")).rejects.toThrow("unable to read");
  });

  test("throws a clear error when the host has no filesystem", async () => {
    installHost("freebsd");
    expect(() => getPaths()).toThrow("does not provide a filesystem");
    await expect(readFile("a.txt")).rejects.toThrow("does not provide a filesystem");
    await expect(writeFile("a.txt", "x")).rejects.toThrow("does not provide a filesystem");
  });
});

describe("networking API", () => {
  test("forwards method, headers and body and decodes the response", async () => {
    const requests: unknown[] = [];
    const body = new TextEncoder().encode(JSON.stringify({ answer: 42 }));
    installHost("bun", {
      fetch: async (request) => {
        requests.push(request);
        return {
          status: 201,
          headers: { "content-type": "application/json", "x-test": "yes" },
          body,
          url: request.url + "?done",
        } satisfies HollowHttpResponse;
      },
    });

    const response = await fetch("https://example.test/api", {
      method: "post",
      headers: { "X-Custom": "1" },
      body: '{"q":1}',
    });
    expect(requests).toEqual([{
      method: "POST",
      url: "https://example.test/api",
      headers: { "X-Custom": "1" },
      body: '{"q":1}',
    }]);
    expect(response).toBeInstanceOf(HttpResponse);
    expect(response.status).toBe(201);
    expect(response.ok).toBe(true);
    expect(response.url).toBe("https://example.test/api?done");
    expect(response.headers["x-test"]).toBe("yes");
    expect(response.byteLength).toBe(body.length);
    expect(response.text()).toBe('{"answer":42}');
    expect(response.json()).toEqual({ answer: 42 });
    expect(response.bytes()).toEqual(body);
    expect(new TextDecoder().decode(response.arrayBuffer())).toBe('{"answer":42}');
    // Mutating the returned bytes does not change the response body.
    const copy = response.bytes();
    copy[0] = 0;
    expect(response.text()).toBe('{"answer":42}');
  });

  test("reports network errors as status 0 responses", async () => {
    installHost("bun", {
      fetch: async (request) => ({ status: 0, headers: {}, body: new Uint8Array(), url: request.url, error: "offline" }),
    });
    const response = await fetch("https://example.test/");
    expect(response.status).toBe(0);
    expect(response.ok).toBe(false);
    expect(response.error).toBe("offline");
    expect(response.text()).toBe("");
    await expect(fetchJson("https://example.test/")).rejects.toThrow("HTTP 0 (offline)");
  });

  test("fetchJson parses successful bodies and rejects HTTP errors", async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    installHost("bun", {
      fetch: async (request) => {
        if (request.url.endsWith("/ok")) {
          return { status: 200, headers: {}, body: encode('{"value":"yes"}'), url: request.url };
        }
        return { status: 404, headers: {}, body: encode("missing"), url: request.url };
      },
    });
    expect(await fetchJson("https://example.test/ok")).toEqual({ value: "yes" });
    await expect(fetchJson("https://example.test/nope")).rejects.toThrow("HTTP 404");
  });

  test("validates arguments and missing host support", async () => {
    await expect(fetch("")).rejects.toThrow(TypeError);
    installHost("freebsd");
    await expect(fetch("https://example.test/")).rejects.toThrow("does not provide networking");
  });
});

describe("native modules", () => {
  test("loads a plugin, calls methods and unloads it", async () => {
    nativeOverrides.hollow_native_module_load = (_path: string, _name: string) => 7;
    nativeOverrides.hollow_native_module_call = (_handle: number, method: string, argsJson: string) => {
      if (method === "add") {
        const args = JSON.parse(argsJson) as { a: number; b: number };
        return JSON.stringify(args.a + args.b);
      }
      if (method === "greet") return JSON.stringify({ hello: "world" });
      return "plain-text";
    };
    const mod = await loadNativeModule("/opt/plugins/demo.so", { name: "demo" });
    expect(mod).not.toBeNull();
    expect(mod!.handle).toBe(7);
    expect(mod!.name).toBe("demo");

    expect(mod!.call<number>("add", { a: 2, b: 3 })).toBe(5);
    expect(mod!.callRaw("greet")).toBe('{"hello":"world"}');
    expect(mod!.call("plain")).toBe("plain-text");
    expect(nativeCalls.filter((call) => call.name === "hollow_native_module_call").map((call) => call.args)).toEqual([
      [7, "add", '{"a":2,"b":3}'],
      [7, "greet", "{}"],
      [7, "plain", "{}"],
    ]);

    mod!.unload();
    expect(nativeCalls.some((call) => call.name === "hollow_native_module_unload" && call.args[0] === 7)).toBe(true);
  });

  test("resolves null when loading fails or is unsupported", async () => {
    nativeOverrides.hollow_native_module_load = () => 0;
    expect(await loadNativeModule("/missing.so")).toBeNull();

    installHost("freebsd", { initNative: async () => ({}) as unknown as HollowNative });
    expect(await loadNativeModule("/x.so")).toBeNull();
  });
});

describe("Android back button", () => {
  test("parses back lifecycle codes without changing app state", () => {
    expect(parseLifecycleCode(1 << 8 | LIFECYCLE_BACK)).toEqual({ type: "back", windowId: 1 });
    const before = getAppState();
    dispatchLifecycleEvent({ type: "back", windowId: 1 });
    expect(getAppState()).toEqual(before);
  });

  test("registers the back handler only while listeners exist and dispatches presses", async () => {
    const pressed: number[] = [];
    nativeOverrides.hollow_set_back_handler = (enabled: number) => { pressed.push(enabled); return 1; };

    const calls: number[] = [];
    const unsubscribeA = onBackButton(() => calls.push(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pressed).toEqual([1]);
    expect(nativeCalls.some((call) => call.name === "hollow_set_back_handler" && call.args[0] === 1)).toBe(true);

    const unsubscribeB = onBackButton(() => calls.push(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pressed).toEqual([1]);

    dispatchLifecycleEvent({ type: "back", windowId: 1 });
    expect(calls).toEqual([1, 2]);

    unsubscribeA();
    dispatchLifecycleEvent({ type: "back", windowId: 1 });
    expect(calls).toEqual([1, 2, 2]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pressed).toEqual([1]);

    unsubscribeB();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pressed).toEqual([1, 0]);
    dispatchLifecycleEvent({ type: "back", windowId: 1 });
    expect(calls).toEqual([1, 2, 2]);
  });
});

describe("async picker and soft keyboard", () => {
  test("Android openFileDialog uses the async picker and drains the result queue", async () => {
    const results: Array<string | number> = [0, 14, "/sdcard/notes.txt"];
    // waitForPickResult treats a string as the finished path, so mimic the FFI
    // wrapper: pending → required length → path.
    let pollCount = 0;
    nativeOverrides.hollow_pick_file_async = (_mode: number, _title: string, _filters: string, _defaultName: string) => 5;
    nativeOverrides.hollow_poll_pick_result = () => {
      pollCount++;
      const next = results.shift();
      return next ?? 0;
    };
    installHost("android");

    const path = await openFileDialog({
      title: "Pick file",
      filters: [{ name: "Text", extensions: ["txt"] }],
    });
    expect(path).toBe("/sdcard/notes.txt");
    expect(pollCount).toBe(3);
    const call = nativeCalls.find((entry) => entry.name === "hollow_pick_file_async");
    expect(call?.args).toEqual([0, "Pick file", "Text|*.txt", ""]);
  });

  test("Android picker cancellation resolves null and later requests still work", async () => {
    let request = 0;
    const queues: Array<Array<string | number>> = [[-1], ["/sdcard/saved.txt"]];
    nativeOverrides.hollow_pick_file_async = () => ++request;
    nativeOverrides.hollow_poll_pick_result = () => queues[request - 1]?.shift() ?? 0;
    installHost("android");

    expect(await openFileDialog()).toBeNull();
    expect(await saveFileDialog({ title: "Save", defaultName: "note.txt" })).toBe("/sdcard/saved.txt");
    const calls = nativeCalls.filter((entry) => entry.name === "hollow_pick_file_async").map((entry) => entry.args);
    expect(calls).toEqual([
      [0, "", "", ""],
      [1, "Save", "", "note.txt"],
    ]);
  });

  test("Android folder picker resolves a document URI", async () => {
    nativeOverrides.hollow_pick_file_async = () => 1;
    nativeOverrides.hollow_poll_pick_result = () => "content://com.android.externalstorage.documents/tree/primary%3ADocs";
    installHost("android");
    expect(await pickFolderDialog({ title: "Choose" })).toBe("content://com.android.externalstorage.documents/tree/primary%3ADocs");
    const call = nativeCalls.find((entry) => entry.name === "hollow_pick_file_async");
    expect(call?.args).toEqual([2, "Choose", "", ""]);
  });

  test("desktop pickFolderDialog forwards to hollow_pick_folder", async () => {
    nativeOverrides.hollow_pick_folder = () => "/home/me/project";
    expect(await pickFolderDialog()).toBe("/home/me/project");
  });

  test("setSoftKeyboard targets Android and is a no-op elsewhere", async () => {
    nativeOverrides.hollow_set_soft_keyboard = (visible: number) => visible;
    installHost("android");
    expect(await setSoftKeyboard(true)).toBe(true);
    expect(await setSoftKeyboard(false)).toBe(false);
    expect(nativeCalls.filter((entry) => entry.name === "hollow_set_soft_keyboard").map((entry) => entry.args)).toEqual([[1], [0]]);

    syncSoftKeyboard(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    installHost("win32");
    expect(await setSoftKeyboard(true)).toBe(false);
  });
});