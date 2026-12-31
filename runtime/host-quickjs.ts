/**
 * QuickJS host adapter. The C embedder (Core/quickjs/hollow_quickjs.c)
 * installs __hollowNative and __hollowHost globals before evaluating a bundle.
 *
 * On Android the embedder also extracts the APK's assets (bundled images,
 * fonts, ...) into the app's files directory and passes those directories in,
 * so image sources resolve to real files the native backend can decode.
 */
import {
  setHollowHost,
  type DirEntry,
  type FileStat,
  type FsPaths,
  type HollowHttpResponse,
  type HollowNative,
} from "./host";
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
  /** App data/cache/temp/asset directories for the public fs API. */
  fsPaths?(): FsPaths;
  /** Reads a file as base64 (at most maxBytes); null when unreadable. */
  fsReadBase64?(path: string, maxBytes?: number): string | null;
  /** Writes base64 bytes to path (creating parent folders); 1/true on success. */
  fsWriteBase64?(path: string, base64: string): number | boolean;
  /** Stats a path; null when missing. */
  fsStat?(path: string): FileStat | null;
  /** Lists a directory; null when unreadable. */
  fsList?(path: string): DirEntry[] | null;
  /** Creates a directory and parents; 1/true on success. */
  fsMkdir?(path: string): number | boolean;
  /** Removes a file or directory; 1/true on success. */
  fsRemove?(path: string, recursive: number | boolean): number | boolean;
  /** Renames/moves a path; 1/true on success. */
  fsRename?(from: string, to: string): number | boolean;
  /** Performs an HTTP request; returns a JSON response or null. */
  httpRequest?(method: string, url: string, headersJson: string, body: string): string | null;
  /** Calls a native/Java module method; returns a JSON string or null. */
  callNative?(module: string, method: string, argsJson: string): string | null;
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

function truthy(value: number | boolean | undefined): boolean {
  return value === true || (typeof value === "number" && value !== 0);
}

/** QuickJS filesystem adapter: forwards to the C bridge (POSIX calls in hollow_quickjs.c). */
const quickJsFs = {
  paths(): FsPaths {
    try {
      if (typeof bridge.fsPaths === "function") return bridge.fsPaths();
    } catch { /* fall through */ }
    return { dataDir: ".", cacheDir: ".", tempDir: "." };
  },
  readFileBase64(path: string, maxBytes?: number): string | null {
    try {
      return typeof bridge.fsReadBase64 === "function" ? (bridge.fsReadBase64(path, maxBytes) ?? null) : null;
    } catch {
      return null;
    }
  },
  writeFileBase64(path: string, base64: string): boolean {
    try {
      if (typeof bridge.fsWriteBase64 !== "function") return false;
      return truthy(bridge.fsWriteBase64(path, base64));
    } catch {
      return false;
    }
  },
  stat(path: string): FileStat | null {
    try {
      return typeof bridge.fsStat === "function" ? (bridge.fsStat(path) ?? null) : null;
    } catch {
      return null;
    }
  },
  readDir(path: string): DirEntry[] | null {
    try {
      const entries = typeof bridge.fsList === "function" ? bridge.fsList(path) : null;
      return Array.isArray(entries) ? entries : null;
    } catch {
      return null;
    }
  },
  mkdir(path: string): boolean {
    try {
      if (typeof bridge.fsMkdir !== "function") return false;
      return truthy(bridge.fsMkdir(path));
    } catch {
      return false;
    }
  },
  remove(path: string, recursive: boolean): boolean {
    try {
      if (typeof bridge.fsRemove !== "function") return false;
      return truthy(bridge.fsRemove(path, recursive ? 1 : 0));
    } catch {
      return false;
    }
  },
  rename(from: string, to: string): boolean {
    try {
      if (typeof bridge.fsRename !== "function") return false;
      return truthy(bridge.fsRename(from, to));
    } catch {
      return false;
    }
  },
};

/** QuickJS networking adapter: __hollowHost.httpRequest returns JSON with bodyBase64. */
const quickJsFetch = (request: {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}): HollowHttpResponse => {
  const failure = (error: string): HollowHttpResponse => ({
    status: 0,
    headers: {},
    body: new Uint8Array(),
    url: request.url,
    error,
  });
  if (typeof bridge.httpRequest !== "function") return failure("networking is unavailable on this host");
  let raw: string | null = null;
  try {
    raw = bridge.httpRequest(request.method, request.url, JSON.stringify(request.headers ?? {}), request.body ?? "");
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
  if (raw === null || raw === undefined) return failure("request failed");
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return failure("invalid response");
  }
  const status = typeof parsed.status === "number" ? parsed.status : 0;
  const headers: Record<string, string> = {};
  if (parsed.headers && typeof parsed.headers === "object") {
    const source = parsed.headers as Record<string, unknown>;
    for (const key of Object.keys(source)) {
      if (typeof source[key] === "string") headers[key] = source[key] as string;
    }
  }
  const bytes = typeof parsed.bodyBase64 === "string" ? decodeBase64(parsed.bodyBase64) : null;
  const body = bytes ?? new Uint8Array();
  const url = typeof parsed.url === "string" && parsed.url ? parsed.url : request.url;
  const error = typeof parsed.error === "string" && parsed.error ? parsed.error : undefined;
  return { status, headers, body, url, error };
};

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
  fs: quickJsFs,
  fetch: quickJsFetch,
});
