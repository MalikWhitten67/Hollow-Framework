/**
 * Bun host adapter: FFI native loading, timers, and the image cache.
 * Importing this module registers the Bun host for the shared runtime.
 *
 * Image sources (see image-source.ts):
 *   - https://...            fetched here, cached on disk, redraw on ready
 *   - /abs/path, C:\..., file://  passed straight to the native renderer
 *   - bundled assets         imported with `with { type: "file" }`, copied from
 *                            the exe's /$bunfs/ filesystem into the cache
 *   - data:image/...;base64  decoded into the cache
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setHollowHost, type HollowStorageBackend } from "./host";
import { getConfiguredStorageAppName } from "./storage";
import { createBunMediaPlayer } from "./media-bun";
import { createNativeMediaPlayer } from "./media-native";
import { parseMediaFrameId } from "./media-frame";
import { loadBunNative } from "./native-bun";
import {
  dataUrlExtension,
  dataUrlToBytes,
  fileUrlToPath,
  imageCacheName,
  imageFileExtension,
  imageSourceKind,
} from "./image-source";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const ready = new Map<string, string>();
const pending = new Map<string, Promise<void>>();
const failed = new Set<string>();
let cacheDirectory: string | undefined;
let tempCounter = 0;

function getCacheDirectory(): string {
  if (!cacheDirectory) {
    cacheDirectory = join(tmpdir(), "hollow-image-cache");
    mkdirSync(cacheDirectory, { recursive: true });
  }
  return cacheDirectory;
}

function bytesHash(bytes: Uint8Array): string {
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

/** Writes bytes atomically (temp file + rename) so other processes never see a partial image. */
function writeCacheFile(name: string, bytes: Uint8Array): string {
  const path = join(getCacheDirectory(), name);
  if (existsSync(path)) return path;
  const temp = `${path}.${process.pid}.${++tempCounter}.tmp`;
  writeFileSync(temp, bytes);
  try {
    renameSync(temp, path);
  } catch {
    // Another process cached the same image first; either copy is valid.
    if (!existsSync(path)) throw new Error("Unable to store cached image");
  }
  return path;
}

function contentTypeExtension(type: string, src: string): string {
  const head = (type ?? "").split(";")[0].trim().toLowerCase();
  if (head.startsWith("image/")) {
    const extension = dataUrlExtension("data:" + head);
    if (extension) return extension;
  }
  return imageFileExtension(src);
}

function materialize(src: string, kind: "bundled" | "data"): string {
  if (kind === "data") {
    const bytes = dataUrlToBytes(src);
    if (!bytes || !bytes.length) throw new Error("Invalid data URL image");
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error("Image exceeds 20 MB");
    return writeCacheFile(imageCacheName(src, bytes.length, dataUrlExtension(src)), bytes);
  }
  const bytes = new Uint8Array(readFileSync(src));
  if (!bytes.length) throw new Error("Bundled image is empty");
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error("Image exceeds 20 MB");
  // Include a content hash so rebuilding the app with different bytes never reuses a stale copy.
  const key = `${src}#${bytesHash(bytes)}`;
  return writeCacheFile(imageCacheName(key, bytes.length, imageFileExtension(src)), bytes);
}

export function getCachedImagePath(src: string): string | undefined {
  // Native video surfaces ("hollow-media://<id>") are drawn by the renderer
  // itself, so they pass through untouched and never touch the image cache.
  if (parseMediaFrameId(src) !== null) return src;
  const cached = ready.get(src);
  if (cached) return cached;
  if (failed.has(src)) return undefined;
  const kind = imageSourceKind(src);
  try {
    if (kind === "local") {
      const path = fileUrlToPath(src);
      if (existsSync(path)) {
        ready.set(src, path);
        return path;
      }
      // Missing file: leave it uncached so it appears if the file is created later.
      return undefined;
    }
    if (kind === "bundled" || kind === "data") {
      const path = materialize(src, kind);
      ready.set(src, path);
      return path;
    }
    if (kind === "unknown" && src) {
      // Relative paths are resolved against the working directory.
      const path = resolve(src);
      if (existsSync(path)) {
        ready.set(src, path);
        return path;
      }
    }
  } catch (error) {
    failed.add(src);
    console.warn("[Hollow] Unable to load image:", src, error);
  }
  return undefined;
}

export function preloadImage(src: string, onReady: () => void): void {
  // The player's status subscription already repaints native video frames.
  if (parseMediaFrameId(src) !== null) return;
  if (ready.has(src) || failed.has(src) || pending.has(src)) return;
  const kind = imageSourceKind(src);
  if (kind !== "remote") {
    // Local, bundled, data URL and relative sources resolve synchronously.
    if (getCachedImagePath(src)) onReady();
    return;
  }
  const job = (async () => {
    try {
      const response = await fetch(src, { signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`Image request failed: ${response.status}`);
      const type = response.headers.get("content-type") ?? "";
      if (!type.startsWith("image/")) throw new Error("Remote resource is not an image");
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error("Image is empty or exceeds 20 MB");
      const path = writeCacheFile(imageCacheName(src, bytes.length, contentTypeExtension(type, src)), bytes);
      ready.set(src, path);
      onReady();
    } catch (error) {
      failed.add(src);
      console.warn("[Hollow] Unable to load image:", src, error);
    } finally {
      pending.delete(src);
    }
  })();
  pending.set(src, job);
}

// ---------------------------------------------------------------------------
// Persistent storage (one JSON document per namespace under the app's folder)
// ---------------------------------------------------------------------------

export interface BunStorageBackendOptions {
  /** Directory holding the namespace JSON files. Overrides the platform default. */
  directory?: string;
  /** App folder name. Overrides the configured/env/package/exe name. */
  appName?: string;
}

const FALLBACK_STORAGE_APP = "HollowApp";
const WINDOWS_RESERVED_FILE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function sanitizeStorageSegment(value: string, fallback: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/[. ]+$/, "").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
  return cleaned;
}

function fnv1a(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

/** File name for a namespace: URL-encoded, length-capped and safe on Windows. */
function storageFileName(namespace: string): string {
  // Lone surrogates make encodeURIComponent throw; replace them first.
  let encoded = encodeURIComponent(namespace.replace(/[\uD800-\uDFFF]/g, "_")).replace(
    /[!'()*]/g,
    (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase(),
  );
  if (!encoded) encoded = "_";
  if (encoded.length > 120) encoded = `${encoded.slice(0, 100)}-${fnv1a(namespace)}`;
  if (WINDOWS_RESERVED_FILE.test(encoded)) encoded = "_" + encoded;
  return encoded + ".json";
}

/** App folder name: build-injected name, HOLLOW_APP_NAME, the exe, or package.json in dev. */
function resolveBunStorageAppName(): string {
  const configured = getConfiguredStorageAppName();
  if (configured) return configured;
  const fromEnv = process.env.HOLLOW_APP_NAME?.trim();
  if (fromEnv) return fromEnv;
  // Running from source ("bun run demo"): execPath is the bun binary itself,
  // so use the package being run instead of a shared "bun" folder.
  const executable = basename(process.execPath).replace(/\.exe$/i, "");
  if (/^bun(-debug)?$/i.test(executable)) {
    try {
      const pkgPath = join(process.cwd(), "package.json");
      if (existsSync(pkgPath)) {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
        const hollow = pkg && typeof pkg.hollow === "object" && pkg.hollow !== null ? pkg.hollow : {};
        const raw =
          typeof hollow.name === "string" && hollow.name.trim()
            ? hollow.name
            : typeof pkg.name === "string" ? pkg.name : "";
        const base = raw.trim().replace(/^@[^/]+\//, "").replace(/[^A-Za-z0-9._ -]+/g, " ").trim();
        if (base) return base;
      }
    } catch {
      // Unreadable package.json: fall through to the generic folder.
    }
    return FALLBACK_STORAGE_APP;
  }
  return executable || FALLBACK_STORAGE_APP;
}

function resolveBunStorageRoot(appName: string): string {
  const override = process.env.HOLLOW_STORAGE_DIR?.trim();
  if (override) return resolve(override);
  const folder = sanitizeStorageSegment(appName, FALLBACK_STORAGE_APP);
  if (process.platform === "win32") {
    const base = process.env.APPDATA || join(homedir(), "AppData", "Roaming");
    return join(base, "Hollow", folder);
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "Hollow", folder);
  }
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "hollow", folder);
}

/**
 * Persistent storage backend for Bun hosts. Documents are written atomically
 * (temp file + rename) to `<app data folder>/<namespace>.json`. The folder is
 * resolved lazily: %APPDATA%\Hollow\<App> on Windows, ~/Library/Application
 * Support/Hollow/<App> on macOS and $XDG_CONFIG_HOME/hollow/<App> (or
 * ~/.config/hollow/<App>) elsewhere. HOLLOW_STORAGE_DIR overrides it entirely.
 * Read and write failures return null/false instead of throwing.
 */
export function createBunStorageBackend(options: BunStorageBackendOptions = {}): HollowStorageBackend {
  let directory: string | undefined;
  let tempCounter = 0;
  const getDirectory = (): string => {
    if (directory === undefined) {
      directory = options.directory
        ? resolve(options.directory)
        : resolveBunStorageRoot(options.appName?.trim() || resolveBunStorageAppName());
    }
    return directory;
  };
  const pathFor = (namespace: string): string => join(getDirectory(), storageFileName(namespace));
  return {
    persistent: true,
    get location() { return getDirectory(); },
    read(namespace) {
      try {
        return readFileSync(pathFor(namespace), "utf8");
      } catch {
        return null;
      }
    },
    write(namespace, contents) {
      const path = pathFor(namespace);
      const temp = `${path}.${process.pid}.${++tempCounter}.tmp`;
      try {
        mkdirSync(getDirectory(), { recursive: true });
        writeFileSync(temp, contents, "utf8");
        try {
          renameSync(temp, path);
        } catch {
          // Windows can briefly refuse to replace a file that an indexer or
          // scanner has open; write in place so the change is not lost.
          writeFileSync(path, contents, "utf8");
          try { unlinkSync(temp); } catch { /* best effort */ }
        }
        return true;
      } catch {
        try { unlinkSync(temp); } catch { /* best effort */ }
        return false;
      }
    },
    remove(namespace) {
      try {
        unlinkSync(pathFor(namespace));
      } catch {
        // Missing or locked: nothing else to do.
      }
    },
  };
}

function parseEnvBool(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") return true;
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") return false;
  return undefined;
}

function parseEnvScale(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(10, parsed)) : undefined;
}

setHollowHost({
  name: "bun",
  platform: process.platform,
  initNative: loadBunNative,
  setTimeout: (callback, ms) => setTimeout(callback, ms) as unknown as number,
  clearTimeout: (id) => clearTimeout(id as any),
  queueMicrotask: (callback) => queueMicrotask(callback),
  now: () => Date.now(),
  preloadImage,
  getCachedImagePath,
  // Windows decodes with Media Foundation and Linux with GStreamer through
  // the native library; other Bun hosts fall back to the FFmpeg CLI tools.
  createMediaPlayer:
    process.platform === "win32" || process.platform === "linux" ? createNativeMediaPlayer : createBunMediaPlayer,
  storage: createBunStorageBackend(),
  reducedMotion: parseEnvBool(process.env.HOLLOW_REDUCED_MOTION),
  animationScale: parseEnvScale(process.env.HOLLOW_ANIMATION_SCALE),
});
