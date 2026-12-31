/** Pure image header inspection (QuickJS-safe): dimensions and format without full decode. */

/** Decodes UTF-8 bytes to a string without relying on TextDecoder (QuickJS-safe). */
export function decodeUtf8(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let out = "";
  const limit = Math.min(end, bytes.length);
  for (let i = Math.max(0, start); i < limit; ) {
    const b = bytes[i];
    if (b < 0x80) { out += String.fromCharCode(b); i++; continue; }
    let cp = 0, extra = 0;
    if ((b & 0xe0) === 0xc0) { cp = b & 0x1f; extra = 1; }
    else if ((b & 0xf0) === 0xe0) { cp = b & 0x0f; extra = 2; }
    else if ((b & 0xf8) === 0xf0) { cp = b & 0x07; extra = 3; }
    else { out += "\ufffd"; i++; continue; }
    let ok = true;
    for (let k = 1; k <= extra; k++) {
      if (i + k >= limit) { ok = false; break; }
      const c = bytes[i + k];
      if ((c & 0xc0) !== 0x80) { ok = false; break; }
      cp = (cp << 6) | (c & 0x3f);
    }
    if (!ok) { out += "\ufffd"; i++; continue; }
    i += extra + 1;
    if (cp <= 0xffff) out += String.fromCharCode(cp);
    else { cp -= 0x10000; out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)); }
  }
  return out;
}

export interface ImageInfo {
  width: number;
  height: number;
  format: "png" | "jpeg" | "gif" | "bmp" | "webp" | "svg";
}

function u16be(b: Uint8Array, o: number) { return (b[o] << 8) | b[o + 1]; }
function u16le(b: Uint8Array, o: number) { return b[o] | (b[o + 1] << 8); }
function u32be(b: Uint8Array, o: number) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
function u32le(b: Uint8Array, o: number) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function ascii(b: Uint8Array, o: number, len: number): string {
  let s = "";
  for (let i = 0; i < len && o + i < b.length; i++) s += String.fromCharCode(b[o + i]);
  return s;
}

function svgInfo(bytes: Uint8Array): ImageInfo | null {
  const head = decodeUtf8(bytes, 0, Math.min(bytes.length, 8192));
  const start = head.search(/<svg[\s>]/i);
  if (start < 0) return null;
  const tagEnd = head.indexOf(">", start);
  const tag = head.slice(start, tagEnd < 0 ? undefined : tagEnd + 1);
  const attr = (name: string) => {
    const m = new RegExp(name + "\\s*=\\s*[\"']([^\"']+)[\"']", "i").exec(tag);
    return m ? m[1].trim() : "";
  };
  const numeric = (value: string): number | null => {
    const m = /^(-?[\d.]+)(px)?$/i.exec(value);
    return m ? Number(m[1]) : null;
  };
  let width = numeric(attr("width"));
  let height = numeric(attr("height"));
  const viewBox = attr("viewBox").split(/[\s,]+/).filter(Boolean).map(Number);
  if ((width === null || width <= 0 || height === null || height <= 0) && viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0) {
    width = viewBox[2];
    height = viewBox[3];
  }
  if (width === null || width <= 0) width = 300;
  if (height === null || height <= 0) height = 150;
  return { width: Math.round(width), height: Math.round(height), format: "svg" };
}

/** Reads intrinsic dimensions from common image headers; null when unrecognized/corrupt. */
export function inspectImageInfo(bytes: Uint8Array): ImageInfo | null {
  if (!bytes || bytes.length < 8) return null;
  // PNG: signature + IHDR
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes.length >= 24) {
    const width = u32be(bytes, 16), height = u32be(bytes, 20);
    return width > 0 && height > 0 ? { width, height, format: "png" } : null;
  }
  // GIF
  if (ascii(bytes, 0, 3) === "GIF" && bytes.length >= 10) {
    const width = u16le(bytes, 6), height = u16le(bytes, 8);
    return width > 0 && height > 0 ? { width, height, format: "gif" } : null;
  }
  // BMP
  if (bytes[0] === 0x42 && bytes[1] === 0x4d && bytes.length >= 26) {
    const width = Math.abs(u32le(bytes, 18) | 0), height = Math.abs(u32le(bytes, 22) | 0);
    return width > 0 && height > 0 ? { width, height, format: "bmp" } : null;
  }
  // WebP (RIFF....WEBP)
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP" && bytes.length >= 30) {
    const chunk = ascii(bytes, 12, 4);
    if (chunk === "VP8X" && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return width > 0 && height > 0 ? { width, height, format: "webp" } : null;
    }
    if (chunk === "VP8 " && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = u16le(bytes, 26) & 0x3fff, height = u16le(bytes, 28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height, format: "webp" } : null;
    }
    if (chunk === "VP8L" && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0;
      const width = (bits & 0x3fff) + 1, height = ((bits >>> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height, format: "webp" } : null;
    }
    return null;
  }
  // JPEG: scan markers for a SOFn frame header.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset++; continue; }
      let marker = bytes[offset + 1];
      while (marker === 0xff && offset + 2 < bytes.length) { offset++; marker = bytes[offset + 1]; }
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      if (offset + 4 > bytes.length) break;
      const size = u16be(bytes, offset + 2);
      if (size < 2) break;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (offset + 9 <= bytes.length) {
          const height = u16be(bytes, offset + 5), width = u16be(bytes, offset + 7);
          return width > 0 && height > 0 ? { width, height, format: "jpeg" } : null;
        }
        break;
      }
      offset += 2 + size;
    }
    return null;
  }
  // SVG
  const head = ascii(bytes, 0, Math.min(bytes.length, 64)).trimStart();
  if (head.startsWith("<svg") || head.startsWith("<?xml") || head.startsWith("<!--") || head.startsWith("<!")) {
    return svgInfo(bytes);
  }
  return null;
}
