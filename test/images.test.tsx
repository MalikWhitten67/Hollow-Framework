import { afterEach, describe, expect, test } from "bun:test";
import { setHollowHost, type HollowHost } from "../runtime/host";
import { setMeasureFn } from "../runtime/measure";
import { setRenderScheduler, beginRender, commitRender, flushEffects } from "../runtime/hooks";
import { resetComponentInstances } from "../runtime/component";
import { resetHostRefs } from "../runtime/refs";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import { createPaintCommands, type PaintCommand } from "../runtime/paint";
import { render } from "../runtime/renderer";
import { Image } from "../runtime/components/Image";
import {
  clearImageCache,
  getImageState,
  invalidateImage,
  preloadImage,
  subscribeImages,
} from "../runtime/images";
import { clearDiagnostics, getDiagnostics } from "../runtime/devtools";
import { decodeUtf8, inspectImageInfo } from "../runtime/image-info";
import { isSvgBytes, rasterizeSvg, encodePng } from "../runtime/svg";
import { dataUrlToBytes, decodeBase64, encodeBase64 } from "../runtime/image-source";

setRenderScheduler(() => {});

let cached: Record<string, string> = {};
let infos: Record<string, { width: number; height: number; format: "png" | "jpeg" | "gif" | "bmp" | "webp" | "svg" }> = {};
let hostCalls: { invalidated: string[]; cleared: number } = { invalidated: [], cleared: 0 };
let pendingPreload: { url: string; onReady: () => void; onError?: (message: string) => void } | null = null;
let autoPreload: "none" | "ready" | "error" = "none";

function installStubHost() {
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  const host: HollowHost = {
    name: "test",
    platform: "linux",
    initNative: () => { throw new Error("native backend is not available in unit tests"); },
    setTimeout: () => 0,
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
    preloadImage: (url, onReady, onError) => {
      if (autoPreload === "ready") { cached[url] = "/cache/auto"; onReady(); }
      else if (autoPreload === "error") onError?.("auto failure");
      else pendingPreload = { url, onReady, onError };
    },
    getCachedImagePath: (src) => cached[src],
    getImageInfo: (path) => infos[path] ?? null,
    invalidateImage: (src) => { hostCalls.invalidated.push(src); delete cached[src]; },
    clearImageCache: () => { hostCalls.cleared += 1; cached = {}; },
  };
  setHollowHost(host);
}

installStubHost();

afterEach(() => {
  resetComponentInstances();
  try { flushEffects(); } catch { /* cleanups must not mask the test result */ }
  resetHostRefs();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
  setContentHeight(0);
  setRenderScheduler(() => {});
  cached = {};
  infos = {};
  hostCalls = { invalidated: [], cleared: 0 };
  pendingPreload = null;
  autoPreload = "none";
  clearDiagnostics();
  clearImageCache();
  clearImageCache();
  hostCalls = { invalidated: [], cleared: 0 };
  installStubHost();
});

// ---------------------------------------------------------------------------
// Pure decoders + SVG rasterizer
// ---------------------------------------------------------------------------

describe("pure text/base64 decoders", () => {
  test("decodeUtf8 decodes ASCII, multibyte and replacement characters", () => {
    const ascii = new Uint8Array([104, 105]);
    expect(decodeUtf8(ascii)).toBe("hi");
    expect(decodeUtf8(new Uint8Array([0x68, 0x69, 0x20, 0x6f, 0x6b]), 3, 5)).toBe("ok");
    // "é" = C3 A9, "€" = E2 82 AC, "😀" = F0 9F 98 80
    expect(decodeUtf8(new Uint8Array([0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]))).toBe("é€😀");
    // Lone continuation byte and truncated sequence become replacement chars.
    expect(decodeUtf8(new Uint8Array([0x80, 0x41]))).toBe("\ufffdA");
    expect(decodeUtf8(new Uint8Array([0xe2, 0x82]))).toBe("\ufffd\ufffd");
  });

  test("encodeBase64/decodeBase64 round-trip and reject invalid input", () => {
    const samples = [
      new Uint8Array([]),
      new Uint8Array([0]),
      new Uint8Array([1, 2]),
      new Uint8Array([1, 2, 3]),
      new Uint8Array([0, 127, 128, 255, 10, 20, 30, 40]),
    ];
    for (const bytes of samples) {
      const encoded = encodeBase64(bytes);
      expect(decodeBase64(encoded)).toEqual(bytes);
      expect(decodeBase64(encoded.replace(/(.{4})/g, "$1\n"))).toEqual(bytes);
    }
    expect(encodeBase64(new Uint8Array([1, 2, 3]))).toBe("AQID");
    expect(encodeBase64(new Uint8Array([1, 2]))).toBe("AQI=");
    expect(encodeBase64(new Uint8Array([1]))).toBe("AQ==");
    expect(decodeBase64("!!!!")).toBeNull();
    expect(decodeBase64("A")).toBeNull();
    expect(decodeBase64("é")).toBeNull();
  });

  test("dataUrlToBytes decodes base64 image data URLs and rejects other strings", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const url = "data:image/png;base64," + encodeBase64(png);
    expect(dataUrlToBytes(url)).toEqual(png);
    expect(dataUrlToBytes("https://example.com/a.png")).toBeNull();
    expect(dataUrlToBytes("data:text/plain;base64,aGk=")).toBeNull();
  });
});

describe("SVG rasterizer", () => {
  test("encodePng writes an inspectable PNG header", () => {
    const png = encodePng(1, 1, new Uint8Array([0, 255, 0, 0, 255]));
    expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(inspectImageInfo(png)).toEqual({ width: 1, height: 1, format: "png" });
  });

  test("rasterizes SVG to a PNG honouring explicit and viewBox sizes", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#ff0000"/></svg>';
    expect(isSvgBytes(new TextEncoder().encode(svg))).toBe(true);
    expect(isSvgBytes(new TextEncoder().encode('<?xml version="1.0"?><svg width="2" height="2"></svg>'))).toBe(true);
    expect(isSvgBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false);

    const scaled = rasterizeSvg(svg, { width: 8 });
    expect(scaled.width).toBe(8);
    expect(scaled.height).toBe(8);
    expect(inspectImageInfo(scaled.png)).toEqual({ width: 8, height: 8, format: "png" });

    const intrinsic = rasterizeSvg('<svg width="4" height="2" viewBox="0 0 4 2"><circle cx="2" cy="1" r="1" fill="blue"/></svg>');
    expect(intrinsic.width).toBe(4);
    expect(intrinsic.height).toBe(2);
    expect(inspectImageInfo(intrinsic.png)).toEqual({ width: 4, height: 2, format: "png" });

    expect(() => rasterizeSvg("<div>not svg</div>")).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Image state, callbacks, invalidation and diagnostics
// ---------------------------------------------------------------------------

describe("image state and cache controls", () => {
  test("preloadImage tracks loading, loaded and error states and notifies subscribers", () => {
    let notified = 0;
    const unsubscribe = subscribeImages(() => { notified += 1; });
    let ready = 0;
    let readyError: string | undefined;
    preloadImage("https://example.com/a.png", () => { ready += 1; });
    expect(getImageState("https://example.com/a.png").status).toBe("loading");
    expect(notified).toBe(1);
    pendingPreload!.onReady();
    expect(ready).toBe(1);
    expect(getImageState("https://example.com/a.png").status).toBe("loaded");
    expect(notified).toBe(2);

    preloadImage("https://example.com/b.png", () => {}, (message) => { readyError = message; });
    pendingPreload!.onError!("decode failed");
    expect(readyError).toBe("decode failed");
    expect(getImageState("https://example.com/b.png")).toEqual({ status: "error", error: "decode failed" });
    const diagnostics = getDiagnostics().filter((entry) => entry.source === "image");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].message).toContain("decode failed");
    expect(diagnostics[0].message).toContain("https://example.com/b.png");

    // The same failure reason is reported only once.
    const before = notified;
    preloadImage("https://example.com/b.png", () => {}, () => {});
    pendingPreload!.onError!("decode failed");
    expect(getDiagnostics().filter((entry) => entry.source === "image")).toHaveLength(1);
    expect(notified).toBe(before);
    unsubscribe();
  });

  test("invalidateImage and clearImageCache reset host caches, state and diagnostics", () => {
    autoPreload = "error";
    preloadImage("https://example.com/bad.png", () => {}, () => {});
    expect(getDiagnostics().filter((entry) => entry.source === "image")).toHaveLength(1);
    autoPreload = "none";
    cached["https://example.com/ok.png"] = "/cache/ok.png";
    expect(getImageState("https://example.com/ok.png")).toEqual({ status: "loaded", path: "/cache/ok.png" });

    let notified = 0;
    const unsubscribe = subscribeImages(() => { notified += 1; });
    invalidateImage("https://example.com/bad.png");
    expect(hostCalls.invalidated).toEqual(["https://example.com/bad.png"]);
    expect(getImageState("https://example.com/bad.png").status).toBe("idle");
    expect(notified).toBe(1);
    // The failure report was forgotten by invalidation, so reporting the same
    // reason again is not suppressed.
    expect(notified).toBe(1);
    autoPreload = "error";
    preloadImage("https://example.com/bad.png", () => {}, () => {});
    const badDiagnostics = getDiagnostics().filter((entry) => entry.source === "image");
    expect(badDiagnostics).toHaveLength(1);
    expect(badDiagnostics[0].count).toBe(2);

    invalidateImage("https://example.com/ok.png");
    expect(getImageState("https://example.com/ok.png").status).toBe("idle");
    cached["https://example.com/ok.png"] = "/cache/ok.png";
    clearImageCache();
    expect(hostCalls.cleared).toBe(1);
    expect(getImageState("https://example.com/ok.png").status).toBe("idle");
    unsubscribe();
  });

  test("Image fires onLoad with intrinsic info and forwards fit props", () => {
    cached["https://example.com/pic.png"] = "/cache/pic.png";
    infos["/cache/pic.png"] = { width: 100, height: 50, format: "png" };
    const loaded: unknown[] = [];
    let errors = 0;
    beginRender();
    const tree = render(
      <Image
        src="https://example.com/pic.png"
        width={120}
        height={60}
        resizeMode="contain"
        onLoad={(info) => loaded.push(info)}
        onError={() => { errors += 1; }}
      />
    );
    commitRender();
    flushEffects();
    expect(loaded).toEqual([{ width: 100, height: 50, format: "png" }]);
    expect(errors).toBe(0);
    const node = tree[0];
    expect(node.props.resizeMode).toBe("contain");
    expect(node.props.objectFit).toBe("contain");
    const style = node.props.style as Record<string, unknown>;
    expect(style.width).toBe(120);
    expect(style.height).toBe(60);
    expect(style.objectFit).toBe("contain");
  });

  test("Image fires onError for failed sources and accepts the objectFit alias", () => {
    autoPreload = "error";
    preloadImage("https://example.com/broken.png", () => {}, () => {});
    autoPreload = "none";
    const errors: string[] = [];
    beginRender();
    const tree = render(
      <Image
        src="https://example.com/broken.png"
        objectFit="cover"
        onError={(message) => errors.push(message)}
      />
    );
    commitRender();
    flushEffects();
    expect(errors).toEqual(["auto failure"]);
    expect(tree[0].props.resizeMode).toBe("cover");
    expect((tree[0].props.style as Record<string, unknown>).objectFit).toBe("cover");
  });
});

// ---------------------------------------------------------------------------
// Paint-stage fit modes
// ---------------------------------------------------------------------------

function imageCommands(commands: PaintCommand[]) {
  return commands.filter((command): command is Extract<PaintCommand, { type: "image" }> => command.type === "image");
}

function clips(commands: PaintCommand[]) {
  return commands.filter((command): command is Extract<PaintCommand, { type: "clip" }> => command.type === "clip");
}

describe("image fit modes in paint", () => {
  function paint(fit: string | undefined) {
    cached["pic"] = "/cache/pic.png";
    infos["/cache/pic.png"] = { width: 100, height: 50, format: "png" };
    const node = {
      type: "img",
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      imageSrc: "pic",
      ...(fit ? { imageFit: fit } : {}),
      children: [],
    } as unknown as LayoutNode;
    return createPaintCommands([node], 400, 400, 0);
  }

  test("stretch fills the box without consulting intrinsic size", () => {
    const commands = paint(undefined);
    expect(imageCommands(commands)).toEqual([
      { type: "image", x: 0, y: 0, width: 200, height: 200, path: "/cache/pic.png" },
    ]);
  });

  test("contain letterboxes and centers the image", () => {
    const commands = paint("contain");
    expect(imageCommands(commands)).toEqual([
      { type: "image", x: 0, y: 50, width: 200, height: 100, path: "/cache/pic.png" },
    ]);
    // The scaled image fits inside the box, so no cropping clip is added.
    expect(clips(commands).some((clip) => clip.width === 200 && clip.height === 200)).toBe(false);
  });

  test("cover fills the box, centers and clips the overflow to the box", () => {
    const commands = paint("cover");
    expect(imageCommands(commands)).toEqual([
      { type: "image", x: -100, y: 0, width: 400, height: 200, path: "/cache/pic.png" },
    ]);
    expect(clips(commands).some((clip) => clip.x === 0 && clip.y === 0 && clip.width === 200 && clip.height === 200)).toBe(true);
  });

  test("scale-down uses intrinsic size when it already fits, otherwise behaves like contain", () => {
    // 100x50 fits inside 200x200, so scale-down keeps it centered at natural size.
    let commands = paint("scale-down");
    expect(imageCommands(commands)).toEqual([
      { type: "image", x: 50, y: 75, width: 100, height: 50, path: "/cache/pic.png" },
    ]);
    // A smaller box (100x40) forces contain-style scaling.
    cached["pic"] = "/cache/pic.png";
    infos["/cache/pic.png"] = { width: 200, height: 100, format: "png" };
    const small = {
      type: "img", x: 0, y: 0, width: 100, height: 40, imageSrc: "pic", imageFit: "scale-down", children: [],
    } as unknown as LayoutNode;
    commands = createPaintCommands([small], 400, 400, 0);
    // scale = min(1, 0.5, 0.4) = 0.4 -> 80x40 centered horizontally.
    expect(imageCommands(commands)).toEqual([
      { type: "image", x: 10, y: 0, width: 80, height: 40, path: "/cache/pic.png" },
    ]);
  });

  test("none and center keep the intrinsic size centered in the box", () => {
    for (const fit of ["none", "center"]) {
      const commands = paint(fit);
      expect(imageCommands(commands)).toEqual([
        { type: "image", x: 50, y: 75, width: 100, height: 50, path: "/cache/pic.png" },
      ]);
    }
  });

  test("rounded image crops combine the box radius with the fit crop clip", () => {
    cached["pic"] = "/cache/pic.png";
    infos["/cache/pic.png"] = { width: 100, height: 50, format: "png" };
    const node = {
      type: "img", x: 10, y: 20, width: 100, height: 100, imageSrc: "pic", imageFit: "cover", borderRadius: 12, children: [],
    } as unknown as LayoutNode;
    const commands = createPaintCommands([node], 400, 400, 0);
    expect(imageCommands(commands)).toEqual([
      { type: "image", x: -40, y: 20, width: 200, height: 100, path: "/cache/pic.png" },
    ]);
    expect(clips(commands).some((clip) => clip.x === 10 && clip.y === 20 && clip.width === 100 && clip.height === 100 && clip.radius === 12)).toBe(true);
  });
});
