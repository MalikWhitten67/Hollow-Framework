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

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i++) table[BASE64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

/** Pure base64 decoder (QuickJS-safe, no atob): returns null on invalid input. */
export function decodeBase64(text: string): Uint8Array | null {
  const clean = text.replace(/\s+/g, "");
  if (!clean) return new Uint8Array(0);
  let padding = 0;
  if (clean.endsWith("==")) padding = 2;
  else if (clean.endsWith("=")) padding = 1;
  const length = clean.length;
  if (length % 4 === 1) return null;
  const outLength = Math.floor((length * 3) / 4) - padding;
  if (outLength < 0) return null;
  const bytes = new Uint8Array(outLength);
  let buffer = 0, bits = 0, offset = 0;
  for (let i = 0; i < length; i++) {
    const code = clean.charCodeAt(i);
    if (code === 61) break; // '='
    if (code >= 128) return null;
    const value = BASE64_LOOKUP[code];
    if (value < 0) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (offset < outLength) bytes[offset++] = (buffer >> bits) & 0xff;
    }
  }
  return bytes;
}

/** Pure base64 encoder (QuickJS-safe, no btoa). */
export function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = i + 1 < bytes.length ? bytes[i + 1] : 0, b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytes.length ? BASE64_ALPHABET[b2 & 63] : "=";
  }
  return out;
}

/** Decodes a base64 data:image/... URL; returns null for anything else. */
export function dataUrlToBytes(url: string): Uint8Array | null {
  const match = /^data:image\/[a-z0-9.+-]+(?:;[a-z0-9.+-]+=[a-z0-9.+-]+)*;base64,(.*)$/is.exec(url);
  if (!match) return null;
  return decodeBase64(match[1]);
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
