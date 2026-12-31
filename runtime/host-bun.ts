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
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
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
import { inspectImageInfo, type ImageInfo } from "./image-info";
import { isSvgBytes, rasterizeSvg } from "./svg";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const ready = new Map<string, string>();
const pending = new Map<string, Promise<void>>();
const failed = new Map<string, string>();
const generations = new Map<string, number>();
const infoCache = new Map<string, ImageInfo | null>();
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Validates image bytes and rasterizes SVG sources to a cached PNG so every
 * native backend can draw them. Returns the bytes and their real extension.
 */
function prepareImageBytes(bytes: Uint8Array, extensionHint: string): { bytes: Uint8Array; extension: string } {
  if (!bytes.length) throw new Error("Image is empty");
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error("Image exceeds 20 MB");
  if (isSvgBytes(bytes)) {
    const result = rasterizeSvg(new TextDecoder().decode(bytes));
    return { bytes: result.png, extension: "png" };
  }
  const info = inspectImageInfo(bytes);
  if (!info) throw new Error("Unsupported or corrupt image data");
  void extensionHint;
  const extension = info.format === "jpeg" ? "jpg" : info.format;
  return { bytes, extension };
}

function storePrepared(src: string, cacheKey: string, prepared: { bytes: Uint8Array; extension: string }): string {
  return writeCacheFile(imageCacheName(cacheKey, prepared.bytes.length, prepared.extension), prepared.bytes);
}

function rememberFailed(src: string, message: string): undefined {
  const previous = failed.get(src);
  failed.set(src, message);
  if (previous !== message) console.warn("[Hollow] Unable to load image:", src, message);
  return undefined;
}

function materialize(src: string, kind: "bundled" | "data"): string {
  if (kind === "data") {
    const bytes = dataUrlToBytes(src);
    if (!bytes) throw new Error("Invalid data URL image");
    const prepared = prepareImageBytes(bytes, dataUrlExtension(src));
    return storePrepared(src, src, prepared);
  }
  const bytes = new Uint8Array(readFileSync(src));
  if (!bytes.length) throw new Error("Bundled image is empty");
  const prepared = prepareImageBytes(bytes, imageFileExtension(src));
  // Include a content hash so rebuilding the app with different bytes never reuses a stale copy.
  const key = `${src}#${bytesHash(bytes)}`;
  return storePrepared(src, key, prepared);
}

/** Resolves and validates a local/relative source, rasterizing SVG files to the cache. */
function resolveLocal(src: string, path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const bytes = new Uint8Array(readFileSync(path));
    if (!bytes.length) return rememberFailed(src, "Image file is empty: " + path);
    if (isSvgBytes(bytes)) {
      const result = rasterizeSvg(new TextDecoder().decode(bytes));
      const cached = writeCacheFile(imageCacheName(`${path}#${bytesHash(bytes)}#svg`, result.png.length, "png"), result.png);
      infoCache.set(cached, { width: result.width, height: result.height, format: "png" });
      return cached;
    }
    const info = inspectImageInfo(bytes);
    if (!info) return rememberFailed(src, "Unsupported or corrupt image: " + path);
    infoCache.set(path, info);
    return path;
  } catch (error) {
    return rememberFailed(src, "Unable to read image: " + errorMessage(error));
  }
}

export function getImageInfo(path: string): ImageInfo | null {
  if (infoCache.has(path)) return infoCache.get(path) ?? null;
  try {
    if (!existsSync(path)) return null;
    const info = inspectImageInfo(new Uint8Array(readFileSync(path)));
    infoCache.set(path, info);
    return info;
  } catch {
    return null;
  }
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
      const path = resolveLocal(src, fileUrlToPath(src));
      if (path) ready.set(src, path);
      return path;
    }
    if (kind === "bundled" || kind === "data") {
      const path = materialize(src, kind);
      ready.set(src, path);
      return path;
    }
    if (kind === "unknown" && src) {
      // Relative paths are resolved against the working directory.
      const path = resolveLocal(src, resolve(src));
      if (path) ready.set(src, path);
      return path;
    }
  } catch (error) {
    return rememberFailed(src, errorMessage(error));
  }
  return undefined;
}

export function preloadImage(src: string, onReady: () => void, onError?: (message: string) => void): void {
  // The player's status subscription already repaints native video frames.
  if (parseMediaFrameId(src) !== null) return;
  if (ready.has(src)) { onReady(); return; }
  const failure = failed.get(src);
  if (failure !== undefined) { onError?.(failure); return; }
  if (pending.has(src)) return;
  const kind = imageSourceKind(src);
  if (kind !== "remote") {
    // Local, bundled, data URL and relative sources resolve synchronously.
    const path = getCachedImagePath(src);
    if (path) onReady();
    else {
      const message = failed.get(src) ?? (kind === "local" ? "Image file not found: " + fileUrlToPath(src) : "Unable to resolve image: " + src);
      onError?.(message);
    }
    return;
  }
  const generation = generations.get(src) ?? 0;
  const job = (async () => {
    try {
      const response = await fetch(src, { signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`Image request failed: ${response.status}`);
      const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (!type.startsWith("image/")) throw new Error("Remote resource is not an image");
      const raw = new Uint8Array(await response.arrayBuffer());
      const prepared = prepareImageBytes(raw, contentTypeExtension(type, src));
      if ((generations.get(src) ?? 0) !== generation) return;
      const path = writeCacheFile(imageCacheName(`${src}#${bytesHash(prepared.bytes)}`, prepared.bytes.length, prepared.extension), prepared.bytes);
      ready.set(src, path);
      onReady();
    } catch (error) {
      if ((generations.get(src) ?? 0) !== generation) return;
      const message = errorMessage(error);
      rememberFailed(src, message);
      onError?.(message);
    } finally {
      if (pending.get(src) === job) pending.delete(src);
    }
  })();
  pending.set(src, job);
}

function removeCachedFile(path: string): void {
  try {
    if (!cacheDirectory || resolve(path).startsWith(resolve(cacheDirectory)) === false) return;
    if (existsSync(path)) unlinkSync(path);
  } catch { /* best-effort cache cleanup */ }
}

/** Drops one source from the in-memory and on-disk image cache. */
export function invalidateImage(src: string): void {
  generations.set(src, (generations.get(src) ?? 0) + 1);
  const path = ready.get(src);
  if (path) { removeCachedFile(path); infoCache.delete(path); }
  ready.delete(src);
  failed.delete(src);
  pending.delete(src);
}

/** Drops every cached image and removes the host-managed cache files. */
export function clearImageCache(): void {
  const keys = new Set([...ready.keys(), ...failed.keys(), ...pending.keys()]);
  for (const key of keys) invalidateImage(key);
  try {
    if (cacheDirectory && existsSync(cacheDirectory)) {
      for (const name of readdirSync(cacheDirectory)) {
        try { unlinkSync(join(cacheDirectory, name)); } catch { /* ignore entries in use */ }
      }
    }
  } catch { /* best-effort */ }
  infoCache.clear();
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

/** Deep-link URLs passed as command line arguments (myapp://..., https://..., ...). */
function findLaunchUrls(argv: readonly string[]): string[] {
  const urls: string[] = [];
  for (const arg of argv) {
    if (typeof arg !== "string") continue;
    const trimmed = arg.trim();
    if (/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(trimmed)) urls.push(trimmed);
  }
  return urls;
}

function normalizeUrlScheme(scheme: string): string | null {
  const cleaned = String(scheme ?? "").trim().toLowerCase().replace(/:\/\/?$/, "");
  return /^[a-z][a-z0-9+.-]*$/.test(cleaned) ? cleaned : null;
}

function schemeAppName(): string {
  try {
    const pkg = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf8"));
    const name = pkg?.hollow?.name ?? pkg?.hollow?.appName ?? pkg?.name;
    if (typeof name === "string" && name.trim()) return name.trim();
  } catch {
    // No package.json: fall back to a generic name.
  }
  return "Hollow App";
}

function schemeLaunchCommand(): string {
  const exe = process.execPath;
  const entry = process.argv[1];
  if (entry && /[\\/]bun(\.exe)?$/i.test(exe)) return `"${exe}" "${entry}"`;
  return `"${exe}"`;
}

/** Registers a URL scheme with the desktop OS (Windows registry / XDG .desktop entry). */
function registerBunUrlScheme(schemeInput: string): boolean {
  const scheme = normalizeUrlScheme(schemeInput);
  if (!scheme) return false;
  if (process.platform === "win32") {
    const key = `HKCU\\Software\\Classes\\${scheme}`;
    const command = `${schemeLaunchCommand()} "%1"`;
    const steps: string[][] = [
      ["add", key, "/ve", "/t", "REG_SZ", "/d", "URL Protocol", "/f"],
      ["add", `${key}\\DefaultIcon`, "/ve", "/t", "REG_SZ", "/d", `"${process.execPath}",0`, "/f"],
      ["add", `${key}\\shell\\open\\command`, "/ve", "/t", "REG_SZ", "/d", command, "/f"],
    ];
    for (const args of steps) {
      const result = spawnSync("reg", args, { stdio: "ignore" });
      if (result.error || result.status !== 0) return false;
    }
    return true;
  }
  if (process.platform === "linux") {
    try {
      const appsDir = join(homedir(), ".local", "share", "applications");
      mkdirSync(appsDir, { recursive: true });
      const fileName = `hollow-${scheme}.desktop`;
      const desktop = [
        "[Desktop Entry]",
        "Type=Application",
        "Version=1.0",
        `Name=${schemeAppName()}`,
        `Exec=${schemeLaunchCommand().replace(/%/g, "%%")} %u`,
        "Terminal=false",
        "NoDisplay=true",
        `MimeType=x-scheme-handler/${scheme};`,
        "",
      ].join("\n");
      writeFileSync(join(appsDir, fileName), desktop, "utf8");
      const result = spawnSync("xdg-mime", ["default", fileName, `x-scheme-handler/${scheme}`], { stdio: "ignore" });
      return !result.error && result.status === 0;
    } catch {
      return false;
    }
  }
  return false;
}

function unregisterBunUrlScheme(schemeInput: string): boolean {
  const scheme = normalizeUrlScheme(schemeInput);
  if (!scheme) return false;
  if (process.platform === "win32") {
    const result = spawnSync("reg", ["delete", `HKCU\\Software\\Classes\\${scheme}`, "/f"], { stdio: "ignore" });
    return !result.error && result.status === 0;
  }
  if (process.platform === "linux") {
    try {
      unlinkSync(join(homedir(), ".local", "share", "applications", `hollow-${scheme}.desktop`));
    } catch {
      // Already removed: treat as success.
    }
    return true;
  }
  return false;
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

/** Cache folder for the public fs API (separate from the storage folder). */
function resolveBunCacheRoot(appName: string): string {
  const override = process.env.HOLLOW_CACHE_DIR?.trim();
  if (override) return resolve(override);
  const folder = sanitizeStorageSegment(appName, FALLBACK_STORAGE_APP);
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
    return join(base, "Hollow", folder, "cache");
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Caches", "Hollow", folder);
  }
  const base = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "hollow", folder);
}

/** Bun filesystem backing for runtime/fs.ts. Paths are absolute or relative to dataDir. */
export function createBunFsHost(options: { dataDir?: string; cacheDir?: string; assetsDir?: string } = {}) {
  let dirs: { dataDir: string; cacheDir: string; tempDir: string; assetsDir?: string } | undefined;
  const getDirs = () => {
    if (!dirs) {
      const appName = resolveBunStorageAppName();
      dirs = {
        dataDir: options.dataDir ? resolve(options.dataDir) : resolveBunStorageRoot(appName),
        cacheDir: options.cacheDir ? resolve(options.cacheDir) : resolveBunCacheRoot(appName),
        tempDir: tmpdir(),
        assetsDir: options.assetsDir ? resolve(options.assetsDir) : undefined,
      };
    }
    return dirs;
  };
  const resolvePath = (path: string): string => {
    const dirsNow = getDirs();
    const resolved = isAbsolute(path) ? path : resolve(dirsNow.dataDir, path);
    return resolved;
  };
  return {
    paths: () => ({ ...getDirs() }),
    readFileBase64(path: string, maxBytes = 64 * 1024 * 1024): string | null {
      try {
        const resolved = resolvePath(path);
        const info = statSync(resolved);
        if (!info.isFile()) return null;
        const limit = maxBytes > 0 ? Math.min(maxBytes, 128 * 1024 * 1024) : 64 * 1024 * 1024;
        const size = Math.min(info.size, limit);
        const bytes = readFileSync(resolved);
        return Buffer.from(bytes.subarray(0, size)).toString("base64");
      } catch {
        return null;
      }
    },
    writeFileBase64(path: string, base64: string): boolean {
      try {
        const resolved = resolvePath(path);
        mkdirSync(dirname(resolved), { recursive: true });
        writeFileSync(resolved, Buffer.from(base64, "base64"));
        return true;
      } catch {
        return false;
      }
    },
    stat(path: string) {
      try {
        const resolved = resolvePath(path);
        const info = statSync(resolved);
        return {
          path: resolved,
          isFile: info.isFile(),
          isDirectory: info.isDirectory(),
          size: info.size,
          mtimeMs: info.mtimeMs,
        };
      } catch {
        return null;
      }
    },
    readDir(path: string) {
      try {
        const resolved = resolvePath(path);
        const entries = [];
        for (const entry of readdirSync(resolved, { withFileTypes: true })) {
          const child = join(resolved, entry.name);
          let size = 0;
          try { size = statSync(child).size; } catch { /* broken link */ }
          entries.push({
            name: entry.name,
            path: child,
            isFile: entry.isFile(),
            isDirectory: entry.isDirectory(),
            size,
          });
        }
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        return entries;
      } catch {
        return null;
      }
    },
    mkdir(path: string): boolean {
      try {
        mkdirSync(resolvePath(path), { recursive: true });
        return true;
      } catch {
        return false;
      }
    },
    remove(path: string, recursive: boolean): boolean {
      try {
        rmSync(resolvePath(path), { recursive, force: false });
        return true;
      } catch {
        return false;
      }
    },
    rename(from: string, to: string): boolean {
      try {
        const source = resolvePath(from);
        const target = resolvePath(to);
        mkdirSync(dirname(target), { recursive: true });
        renameSync(source, target);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** Bun networking backing for runtime/fetch.ts using the global fetch implementation. */
export async function bunFetch(request: {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}) {
  try {
    const init: RequestInit = { method: request.method, headers: request.headers };
    if (request.body !== undefined && request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
    const response = await fetch(request.url, init);
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => { headers[key] = value; });
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { status: response.status, headers, body: bytes, url: response.url || request.url };
  } catch (error) {
    return {
      status: 0,
      headers: {},
      body: new Uint8Array(),
      url: request.url,
      error: error instanceof Error ? error.message : String(error),
    };
  }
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
  getImageInfo,
  invalidateImage,
  clearImageCache,
  // Windows decodes with Media Foundation and Linux with GStreamer through
  // the native library; other Bun hosts fall back to the FFmpeg CLI tools.
  createMediaPlayer:
    process.platform === "win32" || process.platform === "linux" ? createNativeMediaPlayer : createBunMediaPlayer,
  storage: createBunStorageBackend(),
  fs: createBunFsHost(),
  fetch: bunFetch,
  reducedMotion: parseEnvBool(process.env.HOLLOW_REDUCED_MOTION),
  animationScale: parseEnvScale(process.env.HOLLOW_ANIMATION_SCALE),
  launchUrls: findLaunchUrls(process.argv.slice(1)),
  registerUrlScheme: registerBunUrlScheme,
  unregisterUrlScheme: unregisterBunUrlScheme,
});
