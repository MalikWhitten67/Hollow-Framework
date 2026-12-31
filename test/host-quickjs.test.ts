import { afterEach, describe, expect, test } from "bun:test";
import { clearDiagnostics, getDiagnostics } from "../runtime/devtools";
import {
  clearImageCache,
  getCachedImagePath,
  getImageInfo,
  getImageState,
  invalidateImage,
  preloadImage,
} from "../runtime/images";
import { decodeBase64, encodeBase64 } from "../runtime/image-source";
import { inspectImageInfo } from "../runtime/image-info";
import { exists, getPaths, mkdir, readDir, readFile, readTextFile, remove, rename, stat, writeTextFile } from "../runtime/fs";
import { fetch as hollowFetch, fetchJson } from "../runtime/fetch";
import { loadNativeModule } from "../runtime/native-modules";

const PNG_BYTES = decodeBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)!;
const SVG_BYTES = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#3366ff"/></svg>'
);
const SVG_DATA_URL = "data:image/svg+xml;base64," + encodeBase64(SVG_BYTES);
const PNG_DATA_URL = "data:image/png;base64," + encodeBase64(PNG_BYTES);

interface BridgeState {
  files: Map<string, Uint8Array>;
  written: Map<string, Uint8Array>;
  deleted: string[];
  cleared: number;
  fsFiles: Map<string, Uint8Array>;
  fsDirs: Set<string>;
  httpCalls: Array<{ method: string; url: string; headers: Record<string, string>; body: string }>;
  httpResponse: string | null;
}

function installBridge(files: Map<string, Uint8Array>): BridgeState {
  const state: BridgeState = {
    files,
    written: new Map(),
    deleted: [],
    cleared: 0,
    fsFiles: new Map(),
    fsDirs: new Set(["/data"]),
    httpCalls: [],
    httpResponse: null,
  };
  const resolveFs = (path: string) => (path.startsWith("/") ? path : "/data/" + path.replace(/^\.\//, ""));
  const fsExists = (path: string) => state.fsFiles.has(path) || state.fsDirs.has(path);
  const fsParent = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
  const ensureParents = (path: string) => {
    let cur = fsParent(path);
    while (cur && cur !== "/" && !state.fsDirs.has(cur)) {
      state.fsDirs.add(cur);
      cur = fsParent(cur);
    }
  };
  (globalThis as Record<string, unknown>).__hollowNative = {};
  (globalThis as Record<string, unknown>).__hollowHost = {
    platform: "android",
    setTimeout: () => 1,
    clearTimeout: () => {},
    log: () => {},
    now: () => 42,
    resolvePath(input: string) {
      if (state.files.has(input)) return input;
      const relative = input.replace(/^\.\//, "").replace(/^\/+/, "");
      const candidate = "/assets/" + relative;
      return state.files.has(candidate) ? candidate : null;
    },
    readFileBase64(path: string, maxBytes = 8 * 1024 * 1024) {
      const bytes = state.files.get(path) ?? state.written.get(path);
      if (!bytes) return null;
      return encodeBase64(bytes.subarray(0, maxBytes));
    },
    writeCacheFile(name: string, base64: string) {
      const bytes = decodeBase64(base64);
      if (!bytes) return null;
      const full = "/cache/" + name;
      state.written.set(full, bytes);
      return full;
    },
    deleteFile(path: string) {
      state.deleted.push(path);
      state.written.delete(path);
    },
    clearCacheFiles() {
      state.cleared += 1;
      state.written.clear();
    },
    fsPaths() {
      return { dataDir: "/data", cacheDir: "/cache", tempDir: "/tmp", assetsDir: "/assets" };
    },
    fsReadBase64(input: string, maxBytes = 64 * 1024 * 1024) {
      const bytes = state.fsFiles.get(resolveFs(input));
      if (!bytes) return null;
      return encodeBase64(bytes.subarray(0, maxBytes));
    },
    fsWriteBase64(input: string, base64: string) {
      const path = resolveFs(input);
      const bytes = decodeBase64(base64);
      if (!bytes) return 0;
      state.fsFiles.delete(path);
      state.fsDirs.delete(path);
      ensureParents(path);
      state.fsFiles.set(path, bytes);
      return 1;
    },
    fsStat(input: string) {
      const path = resolveFs(input);
      if (state.fsFiles.has(path)) {
        return { path, isFile: true, isDirectory: false, size: state.fsFiles.get(path)!.length, mtimeMs: 1000 };
      }
      if (state.fsDirs.has(path)) {
        return { path, isFile: false, isDirectory: true, size: 0, mtimeMs: 1000 };
      }
      return null;
    },
    fsList(input: string) {
      const path = resolveFs(input);
      if (!state.fsDirs.has(path)) return null;
      const entries: Array<{ name: string; path: string; isFile: boolean; isDirectory: boolean; size: number }> = [];
      for (const [p, bytes] of state.fsFiles) {
        if (fsParent(p) === path) {
          entries.push({ name: p.slice(path.length + 1), path: p, isFile: true, isDirectory: false, size: bytes.length });
        }
      }
      for (const dir of state.fsDirs) {
        if (dir !== path && fsParent(dir) === path) {
          entries.push({ name: dir.slice(path.length + 1), path: dir, isFile: false, isDirectory: true, size: 0 });
        }
      }
      return entries;
    },
    fsMkdir(input: string) {
      const path = resolveFs(input);
      if (state.fsFiles.has(path)) return 0;
      ensureParents(path);
      state.fsDirs.add(path);
      return 1;
    },
    fsRemove(input: string, recursive: number | boolean) {
      const path = resolveFs(input);
      if (state.fsFiles.delete(path)) return 1;
      if (!state.fsDirs.has(path)) return 0;
      const children = [...state.fsFiles.keys(), ...state.fsDirs].filter((key) => key.startsWith(path + "/"));
      if (children.length > 0 && !recursive) return 0;
      for (const key of children) {
        state.fsFiles.delete(key);
        state.fsDirs.delete(key);
      }
      state.fsDirs.delete(path);
      return 1;
    },
    fsRename(inputFrom: string, inputTo: string) {
      const from = resolveFs(inputFrom);
      const to = resolveFs(inputTo);
      if (!fsExists(from) || fsExists(to)) return 0;
      ensureParents(to);
      const move = (source: string, target: string) => {
        if (state.fsFiles.has(source)) {
          state.fsFiles.set(target, state.fsFiles.get(source)!);
          state.fsFiles.delete(source);
        } else {
          state.fsDirs.delete(source);
          state.fsDirs.add(target);
        }
      };
      const children = [...state.fsFiles.keys(), ...state.fsDirs].filter((key) => key.startsWith(from + "/"));
      for (const key of children) move(key, to + key.slice(from.length));
      move(from, to);
      return 1;
    },
    httpRequest(method: string, url: string, headersJson: string, body: string) {
      state.httpCalls.push({ method, url, headers: JSON.parse(headersJson) as Record<string, string>, body });
      return state.httpResponse;
    },
  };
  return state;
}

let caseId = 0;
async function loadHost(files: Record<string, Uint8Array> = {}) {
  const state = installBridge(new Map(Object.entries(files)));
  caseId += 1;
  const mod = await import(`../runtime/host-quickjs?case=${caseId}`);
  clearImageCache();
  clearDiagnostics();
  state.cleared = 0;
  state.deleted.length = 0;
  return { state, mod };
}

afterEach(() => {
  clearImageCache();
  clearDiagnostics();
});

describe("QuickJS image host", () => {
  test("resolves absolute local images and caches their intrinsic info", async () => {
    const { state } = await loadHost({ "/pics/a.png": PNG_BYTES });
    expect(getCachedImagePath("/pics/a.png")).toBe("/pics/a.png");
    expect(getImageInfo("/pics/a.png")).toEqual({ width: 1, height: 1, format: "png" });
    expect(getImageState("/pics/a.png")).toEqual({ status: "loaded", path: "/pics/a.png" });

    let ready = 0;
    let error: string | undefined;
    preloadImage("/pics/a.png", () => { ready += 1; }, (message) => { error = message; });
    expect(ready).toBe(1);
    expect(error).toBeUndefined();
    expect(state.written.size).toBe(0);
  });

  test("resolves bundled relative assets and file:// URLs, rasterizing SVG sources into the cache", async () => {
    const { state } = await loadHost({
      "/assets/hollow-app-asset-abc.png": PNG_BYTES,
      "/assets/icon.svg": SVG_BYTES,
    });
    expect(getCachedImagePath("./hollow-app-asset-abc.png")).toBe("/assets/hollow-app-asset-abc.png");
    expect(getCachedImagePath("hollow-app-asset-abc.png")).toBe("/assets/hollow-app-asset-abc.png");

    const generated = getCachedImagePath("file:///assets/icon.svg");
    expect(generated).toBeDefined();
    expect(generated!.startsWith("/cache/")).toBe(true);
    const cachedBytes = state.written.get(generated!);
    expect(cachedBytes).toBeDefined();
    expect(inspectImageInfo(cachedBytes!)).toEqual({ width: 24, height: 24, format: "png" });
    // The rasterized cache file reports the intrinsic dimensions of the SVG.
    expect(getImageInfo(generated!)).toEqual({ width: 24, height: 24, format: "png" });
    expect(getImageState("file:///assets/icon.svg")).toEqual({ status: "loaded", path: generated });
  });

  test("validates data URLs, rasterizes SVG data URLs and reports unsupported sources", async () => {
    const { state } = await loadHost();
    const pngPath = getCachedImagePath(PNG_DATA_URL);
    expect(pngPath).toBeDefined();
    expect(state.written.has(pngPath!)).toBe(true);
    expect(getImageInfo(pngPath!)).toEqual({ width: 1, height: 1, format: "png" });

    const svgPath = getCachedImagePath(SVG_DATA_URL);
    expect(svgPath).toBeDefined();
    expect(getImageInfo(svgPath!)).toEqual({ width: 24, height: 24, format: "png" });

    expect(getCachedImagePath("https://example.com/x.png")).toBeUndefined();
    expect(getCachedImagePath("/missing.png")).toBeUndefined();
    expect(getCachedImagePath("data:image/png;base64,AAAA")).toBeUndefined();

    const errors: string[] = [];
    preloadImage("https://example.com/x.png", () => {}, (message) => errors.push(message));
    preloadImage("/missing.png", () => {}, (message) => errors.push(message));
    preloadImage("data:image/png;base64,AAAA", () => {}, (message) => errors.push(message));
    expect(errors[0]).toContain("Remote images are not supported");
    expect(errors[1]).toContain("Image file not found");
    expect(errors[2]).toContain("Unsupported or corrupt image data");
    const diagnostics = getDiagnostics().filter((entry) => entry.source === "image");
    expect(diagnostics).toHaveLength(3);
    expect(diagnostics.every((entry) => entry.level === "warn")).toBe(true);
  });

  test("invalidateImage deletes generated cache files and clearImageCache flushes the cache", async () => {
    const { state } = await loadHost({
      "/assets/icon.svg": SVG_BYTES,
      "/pics/a.png": PNG_BYTES,
    });
    const generated = getCachedImagePath("/assets/icon.svg")!;
    expect(state.written.has(generated)).toBe(true);
    invalidateImage("/assets/icon.svg");
    expect(state.deleted).toEqual([generated]);
    expect(state.written.has(generated)).toBe(false);
    // Re-resolving an existing source regenerates the cache file.
    expect(getImageState("/assets/icon.svg")).toEqual({ status: "loaded", path: generated });
    expect(state.written.has(generated)).toBe(true);

    // Invalidating a missing source drops its recorded failure so it becomes idle.
    expect(getCachedImagePath("/gone.png")).toBeUndefined();
    preloadImage("/gone.png", () => {}, () => {});
    expect(getImageState("/gone.png").status).toBe("error");
    invalidateImage("/gone.png");
    expect(getImageState("/gone.png").status).toBe("idle");

    expect(getCachedImagePath("/pics/a.png")).toBe("/pics/a.png");
    clearImageCache();
    expect(state.cleared).toBe(1);
    expect(state.written.size).toBe(0);
    // Remove the files so the cleared host cannot immediately resolve them again.
    state.files.clear();
    expect(getImageState("/pics/a.png").status).toBe("idle");
    expect(getImageState("/assets/icon.svg").status).toBe("idle");
  });
});

describe("QuickJS filesystem and networking hosts", () => {
  test("fs API round-trips files through the bridge", async () => {
    const { state } = await loadHost();
    expect(getPaths()).toEqual({ dataDir: "/data", cacheDir: "/cache", tempDir: "/tmp", assetsDir: "/assets" });
    expect(await exists("notes/a.txt")).toBe(false);
    expect(await stat("notes/a.txt")).toBeNull();

    await writeTextFile("notes/a.txt", "héllo");
    expect(await exists("notes/a.txt")).toBe(true);
    expect((await stat("notes/a.txt"))?.size).toBe(6);
    expect(await readTextFile("notes/a.txt")).toBe("héllo");
    expect(Array.from(await readFile("notes/a.txt"))).toEqual(Array.from(new TextEncoder().encode("héllo")));
    expect(state.fsDirs.has("/data/notes")).toBe(true);

    expect(await mkdir("other")).toBe(true);
    expect(await rename("notes/a.txt", "other/b.txt")).toBe(true);
    expect(await exists("notes/a.txt")).toBe(false);
    expect(await readTextFile("other/b.txt")).toBe("héllo");
    const entries = await readDir("other");
    expect(entries.map((entry) => entry.name)).toEqual(["b.txt"]);
    expect(entries[0]).toMatchObject({ isFile: true, isDirectory: false, size: 6 });
    expect(await readDir("missing")).toEqual([]);

    expect(await remove("other")).toBe(false);
    expect(await remove("other", { recursive: true })).toBe(true);
    expect(await exists("other/b.txt")).toBe(false);
    await expect(readFile("missing.txt")).rejects.toThrow("unable to read");
  });

  test("fetch API decodes the bridge response and reports failures", async () => {
    const { state } = await loadHost();
    const body = encodeBase64(new TextEncoder().encode('{"ok":true}'));
    state.httpResponse = JSON.stringify({
      status: 200,
      headers: { "content-type": "application/json" },
      bodyBase64: body,
      url: "https://example.test/api?x=1",
    });
    const response = await hollowFetch("https://example.test/api", {
      method: "post",
      headers: { "X-Custom": "1" },
      body: '{"q":1}',
    });
    expect(state.httpCalls).toEqual([
      { method: "POST", url: "https://example.test/api", headers: { "X-Custom": "1" }, body: '{"q":1}' },
    ]);
    expect(response.status).toBe(200);
    expect(response.ok).toBe(true);
    expect(response.url).toBe("https://example.test/api?x=1");
    expect(response.headers["content-type"]).toBe("application/json");
    expect(response.text()).toBe('{"ok":true}');
    expect(await fetchJson("https://example.test/api")).toEqual({ ok: true });

    state.httpResponse = null;
    const failed = await hollowFetch("https://example.test/");
    expect(failed.status).toBe(0);
    expect(failed.ok).toBe(false);
    expect(failed.error).toBe("request failed");

    state.httpResponse = "not json";
    expect((await hollowFetch("https://example.test/")).error).toBe("invalid response");

    state.httpResponse = JSON.stringify({ status: 404, bodyBase64: encodeBase64(new TextEncoder().encode("nope")) });
    await expect(fetchJson("https://example.test/missing")).rejects.toThrow("HTTP 404");
  });

  test("native module loading uses __hollowNative from the QuickJS bridge", async () => {
    const { state } = await loadHost();
    const native = (globalThis as unknown as Record<string, Record<string, unknown>>).__hollowNative;
    const calls: unknown[] = [];
    native.hollow_native_module_load = (path: string, name: string) => {
      calls.push(["load", path, name]);
      return path.includes("calc") ? 3 : 0;
    };
    native.hollow_native_module_call = (handle: number, method: string, argsJson: string) => {
      calls.push(["call", handle, method, argsJson]);
      return JSON.stringify({ sum: (JSON.parse(argsJson) as { a: number; b: number }).a + (JSON.parse(argsJson) as { a: number; b: number }).b });
    };
    native.hollow_native_module_unload = (handle: number) => {
      calls.push(["unload", handle]);
    };

    expect(await loadNativeModule("/missing.so")).toBeNull();
    const mod = await loadNativeModule("/plugins/calc.so", { name: "calc" });
    expect(mod).not.toBeNull();
    expect(mod!.call("add", { a: 2, b: 5 })).toEqual({ sum: 7 });
    mod!.unload();
    expect(calls).toEqual([
      ["load", "/missing.so", ""],
      ["load", "/plugins/calc.so", "calc"],
      ["call", 3, "add", '{"a":2,"b":5}'],
      ["unload", 3],
    ]);
    expect(state.httpCalls).toEqual([]);
  });
});
