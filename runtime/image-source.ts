/**
 * Image source helpers shared by hosts and tests.
 *
 * Hollow's native backends draw images from a file path, so every source has
 * to become a real file the process can open:
 *   - https://...            downloaded by the Bun host and cached on disk
 *   - /abs/path or C:\...    used directly (file:// URLs are unwrapped)
 *   - bundled file assets    `import logo from "./logo.png" with { type: "file" }`
 *                            gives a /$bunfs/... path inside a compiled exe;
 *                            the host copies it to the image cache once
 *   - data:image/...;base64  decoded to a cache file
 */

export type ImageSourceKind = "remote" | "data" | "bundled" | "local" | "unknown";

export function imageSourceKind(src: string): ImageSourceKind {
  if (/^https?:\/\//i.test(src)) return "remote";
  if (/^data:image\//i.test(src)) return "data";
  if (/^\/\$bunfs\//.test(src) || /^[A-Za-z]:\/~BUN\//i.test(src)) return "bundled";
  if (/^file:\/\//i.test(src)) return "local";
  if (/^(\/|\\\\|[A-Za-z]:[\\/])/.test(src)) return "local";
  return "unknown";
}

/** "file:///home/a/b.png" -> "/home/a/b.png"; "file:///C:/a.png" -> "C:/a.png". */
export function fileUrlToPath(src: string): string {
  let path = src.replace(/^file:\/\//i, "");
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Decodes a base64 data:image/... URL; returns null for anything else. */
export function dataUrlToBytes(url: string): Uint8Array | null {
  const match = /^data:image\/[a-z0-9.+-]+(?:;[a-z0-9.+-]+=[a-z0-9.+-]+)*;base64,(.*)$/is.exec(url);
  if (!match) return null;
  try {
    const binary = atob(match[1].replace(/\s+/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** File extension (no dot) for a data URL's media type. */
export function dataUrlExtension(url: string): string {
  const match = /^data:image\/([a-z0-9.+-]+)/i.exec(url);
  const type = (match?.[1] ?? "png").toLowerCase();
  if (type === "jpeg" || type === "jpg") return "jpg";
  if (type === "svg+xml") return "svg";
  return type.replace(/[^a-z0-9]/g, "") || "png";
}

/** Extension of a path/URL (lowercase, no dot); "png" when absent. */
export function imageFileExtension(path: string): string {
  const clean = path.split(/[?#]/)[0];
  const match = /\.([A-Za-z0-9]{1,5})$/.exec(clean);
  return match ? match[1].toLowerCase() : "png";
}

/** Stable cache file name for a source; length is included to avoid stale hits. */
export function imageCacheName(src: string, byteLength: number, extension: string): string {
  let hash = 2166136261;
  for (let i = 0; i < src.length; i++) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${(hash >>> 0).toString(16)}-${byteLength.toString(16)}.${extension}`;
}
