/**
 * Minimal PNG decoder and golden-image comparison for native screenshot tests.
 * Supports non-interlaced 8-bit RGB/RGBA PNGs (what Hollow's rgbaToPng emits).
 */
import { deflateSync, inflateSync } from "node:zlib";

export interface RgbaImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readU32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(bytes: Uint8Array): RgbaImage {
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) throw new Error("Not a PNG file");
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let bitDepth = 0;
  let interlace = 0;
  const idat: Uint8Array[] = [];
  while (offset + 8 <= bytes.length) {
    const length = readU32(bytes, offset);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    const dataStart = offset + 8;
    const data = bytes.subarray(dataStart, dataStart + length);
    if (type === "IHDR") {
      width = readU32(data, 0);
      height = readU32(data, 4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset = dataStart + length + 4;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error("Unsupported PNG format (bit depth " + bitDepth + ", color type " + colorType + ")");
  }
  if (interlace !== 0) throw new Error("Interlaced PNGs are not supported");
  const channels = colorType === 6 ? 4 : 3;
  const total = idat.reduce((sum, chunk) => sum + chunk.length, 0);
  const compressed = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of idat) {
    compressed.set(chunk, cursor);
    cursor += chunk.length;
  }
  const inflated = new Uint8Array(inflateSync(compressed));
  const stride = width * channels;
  if (inflated.length < (stride + 1) * height) throw new Error("Truncated PNG pixel data");
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const rowStart = y * stride;
    const previousStart = rowStart - stride;
    for (let x = 0; x < stride; x++) {
      const raw = inflated[y * (stride + 1) + 1 + x];
      const left = x >= channels ? pixels[rowStart + x - channels] : 0;
      const up = y > 0 ? pixels[previousStart + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[previousStart + x - channels] : 0;
      let value: number;
      if (filter === 0) value = raw;
      else if (filter === 1) value = (raw + left) & 0xff;
      else if (filter === 2) value = (raw + up) & 0xff;
      else if (filter === 3) value = (raw + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) value = (raw + paeth(left, up, upLeft)) & 0xff;
      else throw new Error("Unsupported PNG filter type " + filter);
      pixels[rowStart + x] = value;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = pixels[i * channels];
    rgba[i * 4 + 1] = pixels[i * channels + 1];
    rgba[i * 4 + 2] = pixels[i * channels + 2];
    rgba[i * 4 + 3] = channels === 4 ? pixels[i * channels + 3] : 255;
  }
  return { width, height, rgba };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

/** Encodes RGBA pixels as a compressed 8-bit RGBA PNG (used for golden files). */
export function encodePngRgba(image: RgbaImage): Uint8Array {
  const { width, height, rgba } = image;
  const stride = width * 4;
  const scanlines = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    scanlines[y * (stride + 1)] = 0;
    scanlines.set(rgba.subarray(y * stride, y * stride + stride), y * (stride + 1) + 1);
  }
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width, false);
  headerView.setUint32(4, height, false);
  header[8] = 8;
  header[9] = 6;
  const idat = deflateSync(scanlines, { level: 9 });
  const chunks = [pngChunk("IHDR", header), pngChunk("IDAT", new Uint8Array(idat)), pngChunk("IEND", new Uint8Array(0))];
  const total = 8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  out.set(PNG_SIGNATURE, 0);
  let offset = 8;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export interface ImageComparison {
  ok: boolean;
  width: number;
  height: number;
  /** Fraction of pixels whose largest channel delta exceeds channelTolerance. */
  mismatchRatio: number;
  /** Largest single-channel delta seen across the image. */
  maxDelta: number;
  /** Number of mismatching pixels. */
  mismatchedPixels: number;
  /** Rectangular bounding box of mismatching pixels; null when none. */
  boundingBox: { x: number; y: number; width: number; height: number } | null;
}

export interface CompareOptions {
  channelTolerance?: number;
  maxMismatchRatio?: number;
}

export function compareImages(actual: RgbaImage, expected: RgbaImage, options: CompareOptions = {}): ImageComparison {
  const channelTolerance = options.channelTolerance ?? 8;
  const maxMismatchRatio = options.maxMismatchRatio ?? 0.005;
  if (actual.width !== expected.width || actual.height !== expected.height) {
    return {
      ok: false,
      width: actual.width,
      height: actual.height,
      mismatchRatio: 1,
      maxDelta: 255,
      mismatchedPixels: actual.width * actual.height,
      boundingBox: { x: 0, y: 0, width: actual.width, height: actual.height },
    };
  }
  let mismatch = 0;
  let maxDelta = 0;
  let minX = actual.width;
  let minY = actual.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < actual.height; y++) {
    for (let x = 0; x < actual.width; x++) {
      const index = (y * actual.width + x) * 4;
      let pixelDelta = 0;
      for (let channel = 0; channel < 4; channel++) {
        const delta = Math.abs(actual.rgba[index + channel] - expected.rgba[index + channel]);
        if (delta > pixelDelta) pixelDelta = delta;
      }
      if (pixelDelta > maxDelta) maxDelta = pixelDelta;
      if (pixelDelta > channelTolerance) {
        mismatch++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const total = actual.width * actual.height;
  const mismatchRatio = total === 0 ? 0 : mismatch / total;
  return {
    ok: mismatchRatio <= maxMismatchRatio,
    width: actual.width,
    height: actual.height,
    mismatchRatio,
    maxDelta,
    mismatchedPixels: mismatch,
    boundingBox: mismatch > 0 ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
  };
}
