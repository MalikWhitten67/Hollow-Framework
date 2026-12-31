/**
 * QuickJS host adapter. The C embedder (Core/quickjs/hollow_quickjs.c)
 * installs __hollowNative and __hollowHost globals before evaluating a bundle.
 *
 * On Android the embedder also extracts the APK's assets (bundled images,
 * fonts, ...) into the app's files directory and passes those directories in,
 * so image sources resolve to real files the native backend can decode.
 */
import { setHollowHost, type HollowNative } from "./host";
import { parseMediaFrameId } from "./media-frame";
import { inspectImageInfo, decodeUtf8, type ImageInfo } from "./image-info";
import {
  dataUrlExtension,
  dataUrlToBytes,
  decodeBase64,
  encodeBase64,
  fileUrlToPath,
  imageCacheName,
  imageSourceKind,
} from "./image-source";
import { isSvgBytes, rasterizeSvg } from "./svg";

interface QuickJsBridge {
  platform: string;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(id: number): void;
  log(message: string): void;
  now?(): number;
  reducedMotion?: boolean;
  animationScale?: number;
  /** Resolves an absolute path, or a name relative to the extracted asset directory. */
  resolvePath?(input: string): string | null;
  /** Reads a file as base64 (at most maxBytes); null when unreadable. */
  readFileBase64?(path: string, maxBytes?: number): string | null;
  /** Writes base64 bytes to the app image cache under name; returns the full path. */
  writeCacheFile?(name: string, base64: string): string | null;
  /** Deletes a cached image file created by writeCacheFile. */
  deleteFile?(path: string): void;
  /** Removes every file in the app image cache directory. */
  clearCacheFiles?(): void;
}

/** Diagnostic log on the embedded host if it exposes one. */
export function quickJsLog(message: string): void {
  try { bridge.log(message); } catch { /* logging must never throw */ }
}

declare const __hollowNative: HollowNative;
declare const __hollowHost: QuickJsBridge;

const bridge = __hollowHost;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const INFO_HEADER_BYTES = 262144;
const ready = new Map<string, string>();
const failed = new Map<string, string>();
const generated = new Map<string, string>();
const infoCache = new Map<string, ImageInfo | null>();

function failImage(src: string, message: string): undefined {
  failed.set(src, message);
  return undefined;
}

function rememberBytes(src: string, key: string, bytes: Uint8Array, kindHint: string): string | undefined {
  let output = bytes;
  let extension = kindHint;
  let info: ImageInfo | null = null;
  if (isSvgBytes(bytes)) {
    try {
      const result = rasterizeSvg(decodeUtf8(bytes));
      output = result.png;
      extension = "png";
      info = { width: result.width, height: result.height, format: "png" };
    } catch (error) {
      return failImage(src, "Unable to rasterize SVG: " + (error instanceof Error ? error.message : String(error)));
    }
  } else {
    info = inspectImageInfo(bytes);
    if (!info) return failImage(src, "Unsupported or corrupt image data");
    extension = info.format === "jpeg" ? "jpg" : info.format;
  }
  const name = imageCacheName(key, output.length, extension);
  const path = bridge.writeCacheFile ? bridge.writeCacheFile(name, encodeBase64(output)) : null;
  if (!path) return failImage(src, "Unable to write image cache file");
  infoCache.set(path, info);
  generated.set(src, path);
  return path;
}

function resolveImageSource(src: string): string | undefined {
  const kind = imageSourceKind(src);
  if (kind === "remote") return failImage(src, "Remote images are not supported on this host: " + src);
  if (kind === "data") {
    const bytes = dataUrlToBytes(src);
    if (!bytes || !bytes.length) return failImage(src, "Invalid data URL image");
    if (bytes.length > MAX_IMAGE_BYTES) return failImage(src, "Image exceeds 20 MB");
    return rememberBytes(src, src, bytes, dataUrlExtension(src));
  }
  const input = /^file:\/\//i.test(src) ? fileUrlToPath(src) : src;
  const resolved = bridge.resolvePath ? bridge.resolvePath(input) : null;
  if (!resolved) return failImage(src, "Image file not found: " + input);
  const encoded = bridge.readFileBase64 ? bridge.readFileBase64(resolved, MAX_IMAGE_BYTES) : null;
  if (encoded === null) return failImage(src, "Unable to read image: " + resolved);
  const bytes = decodeBase64(encoded);
  if (!bytes || !bytes.length) return failImage(src, "Image file is empty: " + resolved);
  if (isSvgBytes(bytes)) {
    const key = resolved + "#" + bytes.length + "#svg";
    return rememberBytes(src, key, bytes, "svg");
  }
  const info = inspectImageInfo(bytes);
  if (!info) return failImage(src, "Unsupported or corrupt image: " + resolved);
  infoCache.set(resolved, info);
  return resolved;
}

export function getCachedImagePath(src: string): string | undefined {
  if (parseMediaFrameId(src) !== null) return src;
  const cached = ready.get(src);
  if (cached) return cached;
  if (failed.has(src)) return undefined;
  if (!src) return undefined;
  const path = resolveImageSource(src);
  if (path) { ready.set(src, path); return path; }
  return undefined;
}

export function preloadImage(src: string, onReady: () => void, onError?: (message: string) => void): void {
  if (parseMediaFrameId(src) !== null) return;
  const path = getCachedImagePath(src);
  if (path) { onReady(); return; }
  onError?.(failed.get(src) ?? ("Unable to resolve image: " + src));
}

export function getImageInfo(path: string): ImageInfo | null {
  if (infoCache.has(path)) return infoCache.get(path) ?? null;
  if (!bridge.readFileBase64) return null;
  const encoded = bridge.readFileBase64(path, INFO_HEADER_BYTES);
  if (encoded === null) return null;
  const bytes = decodeBase64(encoded);
  const info = bytes ? inspectImageInfo(bytes) : null;
  infoCache.set(path, info);
  return info;
}

export function invalidateImage(src: string): void {
  const path = generated.get(src);
  if (path && bridge.deleteFile) {
    try { bridge.deleteFile(path); } catch { /* best effort */ }
    infoCache.delete(path);
  }
  generated.delete(src);
  ready.delete(src);
  failed.delete(src);
}

export function clearImageCache(): void {
  for (const src of new Set([...ready.keys(), ...failed.keys(), ...generated.keys()])) {
    invalidateImage(src);
  }
  if (bridge.clearCacheFiles) {
    try { bridge.clearCacheFiles(); } catch { /* best effort */ }
  }
  infoCache.clear();
}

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
  preloadImage,
  getCachedImagePath,
  getImageInfo,
  invalidateImage,
  clearImageCache,
});
