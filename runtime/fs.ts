/**
 * Filesystem API for app code. Both hosts provide it:
 *   - Bun: node:fs backed (host-bun.ts), paths relative to the app data folder.
 *   - QuickJS/Android: POSIX calls in hollow_quickjs.c under the app data
 *     folder (parent of the extracted assets directory).
 */
import { getHollowHost, type DirEntry, type FileStat, type FsPaths, type HollowFsHost } from "./host";
import { decodeBase64, encodeBase64 } from "./image-source";
import { decodeUtf8 } from "./image-info";

export type { DirEntry, FileStat, FsPaths };

function requireFs(): HollowFsHost {
  const host = getHollowHost();
  if (!host.fs) throw new Error("Hollow: this host does not provide a filesystem (host.fs is missing).");
  return host.fs;
}

/** Encodes a JS string as UTF-8 without relying on TextEncoder (QuickJS-safe). */
export function encodeUtf8(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return new Uint8Array(out);
}

/** App data, cache, temp and asset directories for this app. */
export function getPaths(): FsPaths {
  const host = getHollowHost();
  if (!host.fs) throw new Error("Hollow: this host does not provide a filesystem.");
  return host.fs.paths();
}

/** True when a file or directory exists at path. */
export async function exists(path: string): Promise<boolean> {
  return requireFs().stat(path) !== null;
}

/** Stat a path; resolves null when it does not exist. */
export async function stat(path: string): Promise<FileStat | null> {
  return requireFs().stat(path);
}

/** Reads a file as bytes. Rejects when the file cannot be read. */
export async function readFile(path: string, maxBytes = 64 * 1024 * 1024): Promise<Uint8Array> {
  const encoded = requireFs().readFileBase64(path, maxBytes);
  if (encoded === null) throw new Error("Hollow fs: unable to read " + path);
  const bytes = decodeBase64(encoded);
  if (!bytes) throw new Error("Hollow fs: invalid file data for " + path);
  return bytes;
}

/** Reads a UTF-8 text file. */
export async function readTextFile(path: string, maxBytes = 16 * 1024 * 1024): Promise<string> {
  return decodeUtf8(await readFile(path, maxBytes));
}

/** Writes bytes or a UTF-8 string, creating parent directories as needed. */
export async function writeFile(path: string, data: Uint8Array | string): Promise<void> {
  const bytes = typeof data === "string" ? encodeUtf8(data) : data;
  const ok = requireFs().writeFileBase64(path, encodeBase64(bytes));
  if (!ok) throw new Error("Hollow fs: unable to write " + path);
}

/** Writes UTF-8 text (alias of writeFile(path, string)). */
export async function writeTextFile(path: string, text: string): Promise<void> {
  await writeFile(path, text);
}

/** Lists directory entries; resolves [] when the directory is unreadable. */
export async function readDir(path: string): Promise<DirEntry[]> {
  return requireFs().readDir(path) ?? [];
}

/** Creates a directory (and parents). Resolves true on success. */
export async function mkdir(path: string): Promise<boolean> {
  return requireFs().mkdir(path);
}

/** Removes a file or (with recursive) a directory tree. */
export async function remove(path: string, options: { recursive?: boolean } = {}): Promise<boolean> {
  return requireFs().remove(path, options.recursive === true);
}

/** Renames/moves a file or directory (creates the destination parent). */
export async function rename(from: string, to: string): Promise<boolean> {
  return requireFs().rename(from, to);
}
