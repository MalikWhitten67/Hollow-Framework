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
}

function installBridge(files: Map<string, Uint8Array>): BridgeState {
  const state: BridgeState = { files, written: new Map(), deleted: [], cleared: 0 };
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
