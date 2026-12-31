/**
 * Minimal, dependency-free SVG rasterizer (QuickJS-safe).
 *
 * Supports the vector subset used by icons and illustrations: svg/svg viewBox,
 * g, rect (incl. rx/ry), circle, ellipse, line, polyline, polygon and path
 * (M/L/H/V/C/S/Q/T/A/Z), fill/stroke with opacity, linear gradients,
 * transforms (translate/scale/rotate/skewX/skewY/matrix) and nested groups.
 * Text elements are ignored. Output is an RGBA PNG (uncompressed deflate).
 */

import { decodeUtf8 } from "./image-info";

export interface SvgRasterResult {
  png: Uint8Array;
  width: number;
  height: number;
  /** Number of drawable shapes rasterized. */
  shapes: number;
}

type Matrix = [number, number, number, number, number, number];
type RGBA = [number, number, number, number];
type Point = [number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const MAX_PIXELS = 16 * 1024 * 1024;
const MAX_SIDE = 4096;

function mul(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function apply(m: Matrix, x: number, y: number): Point {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function num(value: string | undefined, fallback = 0): number {
  if (value === undefined) return fallback;
  const match = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i.exec(value);
  return match ? Number(match[0]) : fallback;
}

function length(value: string | undefined, reference: number, fallback = 0): number {
  if (value === undefined) return fallback;
  const text = value.trim();
  if (!text || text === "auto") return fallback;
  const n = num(text, NaN);
  if (!Number.isFinite(n)) return fallback;
  if (text.endsWith("%")) return (n / 100) * reference;
  return n;
}

function parseColor(value: string | undefined): RGBA | null {
  if (!value) return null;
  const text = value.trim().toLowerCase();
  if (!text || text === "none" || text === "transparent") return null;
  let match = /^#([0-9a-f]{3,8})$/.exec(text);
  if (match) {
    const hex = match[1];
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) : 255;
      return [r, g, b, a];
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
      return [r, g, b, a];
    }
    return null;
  }
  match = /^rgba?\(([^)]+)\)$/.exec(text);
  if (match) {
    const parts = match[1].split(/[\s,\/]+/).filter(Boolean).map((part) => parseFloat(part));
    if (parts.length >= 3) {
      const channel = (v: number, max: number) => (Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(max === 1 ? v * 255 : v))) : 0);
      const a = parts.length > 3 ? Math.max(0, Math.min(1, parts[3])) : 1;
      return [channel(parts[0], 255), channel(parts[1], 255), channel(parts[2], 255), Math.round(a * 255)];
    }
  }
  const named: Record<string, string> = {
    black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff",
    yellow: "#ffff00", cyan: "#00ffff", aqua: "#00ffff", magenta: "#ff00ff", fuchsia: "#ff00ff",
    gray: "#808080", grey: "#808080", silver: "#c0c0c0", maroon: "#800000", olive: "#808000",
    lime: "#00ff00", teal: "#008080", navy: "#000080", purple: "#800080", orange: "#ffa500",
    pink: "#ffc0cb", brown: "#a52a2a", gold: "#ffd700", indigo: "#4b0082", violet: "#ee82ee",
    rebeccapurple: "#663399", transparent: "transparent",
  };
  if (named[text]) return parseColor(named[text]);
  return null;
}

interface Tag {
  name: string;
  attrs: Record<string, string>;
  closing: boolean;
  selfClosing: boolean;
}

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source))) attrs[match[1]] = match[2] ?? match[3] ?? "";
  return attrs;
}

function parseStyleAttr(value: string | undefined, attrs: Record<string, string>): Record<string, string> {
  const merged: Record<string, string> = { ...attrs };
  if (value) {
    for (const declaration of value.split(";")) {
      const index = declaration.indexOf(":");
      if (index > 0) merged[declaration.slice(0, index).trim()] = declaration.slice(index + 1).trim();
    }
  }
  return merged;
}

function parseTransform(value: string | undefined): Matrix {
  if (!value) return IDENTITY;
  let result: Matrix = IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value))) {
    const args = match[2].split(/[\s,]+/).filter(Boolean).map(Number);
    let next: Matrix = IDENTITY;
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = args;
    switch (match[1]) {
      case "matrix": next = args.length >= 6 ? [a, b, c, d, e, f] : IDENTITY; break;
      case "translate": next = [1, 0, 0, 1, args[0] ?? 0, args[1] ?? 0]; break;
      case "scale": next = [args[0] ?? 1, 0, 0, args[1] ?? args[0] ?? 1, 0, 0]; break;
      case "rotate": {
        const angle = ((args[0] ?? 0) * Math.PI) / 180;
        const cos = Math.cos(angle), sin = Math.sin(angle);
        next = [cos, sin, -sin, cos, 0, 0];
        if (args.length >= 3) {
          const cx = args[1], cy = args[2];
          next = mul(mul([1, 0, 0, 1, cx, cy], next), [1, 0, 0, 1, -cx, -cy]);
        }
        break;
      }
      case "skewX": next = [1, 0, Math.tan(((args[0] ?? 0) * Math.PI) / 180), 1, 0, 0]; break;
      case "skewY": next = [1, Math.tan(((args[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]; break;
    }
    result = mul(result, next);
  }
  return result;
}

interface Gradient {
  x1: number; y1: number; x2: number; y2: number;
  userSpace: boolean;
  stops: Array<{ offset: number; color: RGBA }>;
}

interface Paint {
  kind: "none" | "color" | "gradient";
  color: RGBA;
  gradient?: Gradient;
}

interface Inherited {
  fill: string;
  stroke: string;
  fillOpacity: number;
  strokeOpacity: number;
  strokeWidth: number;
  opacity: number;
  fillRule: "nonzero" | "evenodd";
}

interface PathData {
  points: Array<{ x: number; y: number }>[];
  closed: boolean[];
}

function parsePath(d: string): PathData {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? [];
  const contours: Array<{ x: number; y: number }>[] = [];
  const closed: boolean[] = [];
  let current: Array<{ x: number; y: number }> | null = null;
  let i = 0;
  let x = 0, y = 0, startX = 0, startY = 0;
  let lastControl: Point | null = null, lastCommand = "";
  let command = "";
  const next = () => Number(tokens[i++]);
  const isCommand = (t: string) => /^[A-Za-z]$/.test(t);
  const startContour = (px: number, py: number) => {
    current = [{ x: px, y: py }];
    contours.push(current);
    closed.push(false);
  };
  const lineTo = (px: number, py: number) => {
    if (!current) startContour(x, y);
    current!.push({ x: px, y: py });
  };
  const cubic = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, steps = 16) => {
    const sx = x, sy = y;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps, u = 1 - t;
      lineTo(u * u * u * sx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
             u * u * u * sy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3);
    }
  };
  while (i < tokens.length) {
    if (isCommand(tokens[i])) command = tokens[i++];
    else if (!command) break;
    const rel = command === command.toLowerCase();
    const upper = command.toUpperCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    switch (upper) {
      case "M": {
        x = ox + next(); y = oy + next();
        startX = x; startY = y;
        startContour(x, y);
        command = rel ? "l" : "L";
        lastControl = null;
        break;
      }
      case "L": x = ox + next(); y = oy + next(); lineTo(x, y); lastControl = null; break;
      case "H": x = ox + next(); lineTo(x, y); lastControl = null; break;
      case "V": y = oy + next(); lineTo(x, y); lastControl = null; break;
      case "C": {
        const x1 = ox + next(), y1 = oy + next(), x2 = ox + next(), y2 = oy + next();
        const x3 = ox + next(), y3 = oy + next();
        cubic(x1, y1, x2, y2, x3, y3);
        lastControl = [x2, y2]; x = x3; y = y3;
        break;
      }
      case "S": {
        const x1 = lastControl && "CS".includes(lastCommand.toUpperCase()) ? 2 * x - lastControl[0] : x;
        const y1 = lastControl && "CS".includes(lastCommand.toUpperCase()) ? 2 * y - lastControl[1] : y;
        const x2 = ox + next(), y2 = oy + next(), x3 = ox + next(), y3 = oy + next();
        cubic(x1, y1, x2, y2, x3, y3);
        lastControl = [x2, y2]; x = x3; y = y3;
        break;
      }
      case "Q": {
        const qx = ox + next(), qy = oy + next(), x3 = ox + next(), y3 = oy + next();
        const sx = x, sy = y;
        for (let s = 1; s <= 14; s++) {
          const t = s / 14, u = 1 - t;
          lineTo(u * u * sx + 2 * u * t * qx + t * t * x3, u * u * sy + 2 * u * t * qy + t * t * y3);
        }
        lastControl = [qx, qy]; x = x3; y = y3;
        break;
      }
      case "T": {
        const qx = lastControl && "QT".includes(lastCommand.toUpperCase()) ? 2 * x - lastControl[0] : x;
        const qy = lastControl && "QT".includes(lastCommand.toUpperCase()) ? 2 * y - lastControl[1] : y;
        const x3 = ox + next(), y3 = oy + next();
        const sx = x, sy = y;
        for (let s = 1; s <= 14; s++) {
          const t = s / 14, u = 1 - t;
          lineTo(u * u * sx + 2 * u * t * qx + t * t * x3, u * u * sy + 2 * u * t * qy + t * t * y3);
        }
        lastControl = [qx, qy]; x = x3; y = y3;
        break;
      }
      case "A": {
        const rx = Math.abs(next()), ry = Math.abs(next());
        const rotation = next() * Math.PI / 180;
        const largeArc = next() !== 0, sweep = next() !== 0;
        const ex = ox + next(), ey = oy + next();
        arcTo(x, y, rx, ry, rotation, largeArc, sweep, ex, ey, lineTo);
        x = ex; y = ey; lastControl = null;
        break;
      }
      case "Z": {
        if (current) {
          closed[closed.length - 1] = true;
          const first = current[0];
          x = first.x; y = first.y;
        }
        x = startX; y = startY;
        current = null;
        lastControl = null;
        command = "";
        break;
      }
      default: i = tokens.length; break;
    }
    if (upper !== "M" && upper !== "Z") startX = startX;
    if (upper !== "Z") lastCommand = upper === "M" ? "L" : upper;
  }
  return { points: contours, closed };
}

function arcTo(sx: number, sy: number, rxIn: number, ryIn: number, rotation: number, largeArc: boolean, sweep: boolean, ex: number, ey: number, lineTo: (x: number, y: number) => void): void {
  if (rxIn <= 0 || ryIn <= 0 || (sx === ex && sy === ey)) { lineTo(ex, ey); return; }
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  const dx = (sx - ex) / 2, dy = (sy - ey) / 2;
  const x1 = cos * dx + sin * dy, y1 = -sin * dx + cos * dy;
  let rx = rxIn, ry = ryIn;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) { const s = Math.sqrt(lambda); rx *= s; ry *= s; }
  const sign = largeArc === sweep ? -1 : 1;
  const numerator = Math.max(0, rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1);
  const denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const coef = sign * Math.sqrt(denominator === 0 ? 0 : numerator / denominator);
  const cx1 = (coef * rx * y1) / ry, cy1 = (-coef * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (sx + ex) / 2;
  const cy = sin * cx1 + cos * cy1 + (sy + ey) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const a = Math.acos(len === 0 ? 1 : Math.max(-1, Math.min(1, dot / len)));
    return ux * vy - uy * vx < 0 ? -a : a;
  };
  const theta1 = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let delta = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && delta > 0) delta -= Math.PI * 2;
  if (sweep && delta < 0) delta += Math.PI * 2;
  const steps = Math.max(6, Math.ceil(Math.abs(delta) / (Math.PI / 16)));
  for (let s = 1; s <= steps; s++) {
    const t = theta1 + (delta * s) / steps;
    const px = cx + cos * rx * Math.cos(t) - sin * ry * Math.sin(t);
    const py = cy + sin * rx * Math.cos(t) + cos * ry * Math.sin(t);
    lineTo(px, py);
  }
}

function ellipsePath(cx: number, cy: number, rx: number, ry: number): Array<{ x: number; y: number }> {
  const points: Array<{ x: number; y: number }> = [];
  const steps = 48;
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    points.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return points;
}

function rectPath(x: number, y: number, w: number, h: number, rx: number, ry: number): Array<{ x: number; y: number }> {
  rx = Math.min(Math.max(0, rx), w / 2);
  ry = Math.min(Math.max(0, ry), h / 2);
  if (rx <= 0 && ry <= 0) return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  const points: Array<{ x: number; y: number }> = [];
  const corner = (cx: number, cy: number, from: number) => {
    for (let i = 0; i <= 6; i++) {
      const a = from + (Math.PI / 2) * (i / 6);
      points.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
    }
  };
  corner(x + w - rx, y + ry, -Math.PI / 2);
  corner(x + w - rx, y + h - ry, 0);
  corner(x + rx, y + h - ry, Math.PI / 2);
  corner(x + rx, y + ry, Math.PI);
  return points;
}

class Raster {
  width: number;
  height: number;
  data: Float32Array; // premultiplied RGBA, 0..1

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.data = new Float32Array(width * height * 4);
  }

  blend(px: number, py: number, color: RGBA, alpha: number) {
    if (alpha <= 0 || px < 0 || py < 0 || px >= this.width || py >= this.height) return;
    const a = Math.max(0, Math.min(1, (color[3] / 255) * alpha));
    if (a <= 0) return;
    const index = (py * this.width + px) * 4;
    const d = this.data;
    const inv = 1 - a;
    d[index] = color[0] / 255 * a + d[index] * inv;
    d[index + 1] = color[1] / 255 * a + d[index + 1] * inv;
    d[index + 2] = color[2] / 255 * a + d[index + 2] * inv;
    d[index + 3] = a + d[index + 3] * inv;
  }

  toPng(): Uint8Array {
    const w = this.width, h = this.height;
    const stride = w * 4 + 1;
    const raw = new Uint8Array(stride * h);
    const d = this.data;
    for (let y = 0; y < h; y++) {
      const row = y * stride;
      raw[row] = 0;
      for (let x = 0; x < w; x++) {
        const src = (y * w + x) * 4;
        const dst = row + 1 + x * 4;
        const a = Math.max(0, Math.min(1, d[src + 3]));
        if (a <= 0) continue;
        raw[dst] = Math.max(0, Math.min(255, Math.round((d[src] / a) * 255)));
        raw[dst + 1] = Math.max(0, Math.min(255, Math.round((d[src + 1] / a) * 255)));
        raw[dst + 2] = Math.max(0, Math.min(255, Math.round((d[src + 2] / a) * 255)));
        raw[dst + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
      }
    }
    return encodePng(w, h, raw);
  }
}

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) {
    crc ^= bytes[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1, b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function writeU32(target: Uint8Array, offset: number, value: number) {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  writeU32(out, 0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  writeU32(out, 8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

/** Encodes RGBA scanlines (each prefixed with filter byte 0) as a PNG. */
export function encodePng(width: number, height: number, rawScanlines: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  writeU32(ihdr, 0, width);
  writeU32(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  // zlib stream with stored (uncompressed) deflate blocks.
  const blockCount = Math.max(1, Math.ceil(rawScanlines.length / 65535));
  const zlib = new Uint8Array(2 + rawScanlines.length + blockCount * 5 + 4);
  zlib[0] = 0x78;
  zlib[1] = 0x01;
  let src = 0, dst = 2;
  for (let b = 0; b < blockCount; b++) {
    const len = Math.min(65535, rawScanlines.length - src);
    zlib[dst++] = b === blockCount - 1 ? 1 : 0;
    zlib[dst++] = len & 0xff;
    zlib[dst++] = (len >>> 8) & 0xff;
    zlib[dst++] = ~len & 0xff;
    zlib[dst++] = (~len >>> 8) & 0xff;
    zlib.set(rawScanlines.subarray(src, src + len), dst);
    src += len;
    dst += len;
  }
  writeU32(zlib, dst, adler32(rawScanlines));
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { png.set(part, offset); offset += part.length; }
  return png;
}

function parseLinearGradient(id: string, attrs: Record<string, string>, children: Tag[], gradients: Map<string, Gradient>) {
  const stops: Array<{ offset: number; color: RGBA }> = [];
  let lastOffset = 0;
  for (const child of children) {
    if (child.name !== "stop" || child.closing) continue;
    const a = parseStyleAttr(child.attrs.style, child.attrs);
    const offsetText = a.offset ?? "0";
    const offset = offsetText.trim().endsWith("%") ? num(offsetText) / 100 : num(offsetText);
    const color = parseColor(a["stop-color"] ?? a.color ?? "#000000") ?? [0, 0, 0, 255];
    const opacity = a["stop-opacity"] !== undefined ? Math.max(0, Math.min(1, num(a["stop-opacity"], 1))) : 1;
    lastOffset = Math.max(lastOffset, Math.max(0, Math.min(1, offset)));
    stops.push({ offset: lastOffset, color: [color[0], color[1], color[2], Math.round(color[3] * opacity)] });
  }
  if (stops.length === 0) stops.push({ offset: 0, color: [0, 0, 0, 255] }, { offset: 1, color: [0, 0, 0, 255] });
  if (stops.length === 1) stops.push({ offset: 1, color: stops[0].color });
  const userSpace = (attrs.gradientUnits ?? "objectBoundingBox") === "userSpaceOnUse";
  gradients.set(id, {
    x1: attrs.x1 !== undefined ? num(attrs.x1, 0) : 0,
    y1: attrs.y1 !== undefined ? num(attrs.y1, 0) : 0,
    x2: attrs.x2 !== undefined ? num(attrs.x2, 1) : 1,
    y2: attrs.y2 !== undefined ? num(attrs.y2, 0) : 0,
    userSpace,
    stops,
  });
}

function gradientColor(gradient: Gradient, gx: number, gy: number, bbox: [number, number, number, number], baseColor: RGBA): RGBA {
  let x1 = gradient.x1, y1 = gradient.y1, x2 = gradient.x2, y2 = gradient.y2;
  if (!gradient.userSpace) {
    const [bx, by, bw, bh] = bbox;
    x1 = bx + x1 * bw; x2 = bx + x2 * bw; y1 = by + y1 * bh; y2 = by + y2 * bh;
  }
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((gx - x1) * dx + (gy - y1) * dy) / len2));
  const stops = gradient.stops;
  let a = stops[0], b = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i++) {
    if (t >= stops[i].offset && t <= stops[i + 1].offset) { a = stops[i]; b = stops[i + 1]; break; }
  }
  const span = b.offset - a.offset;
  const k = span <= 0 ? 0 : (t - a.offset) / span;
  return [
    Math.round(a.color[0] + (b.color[0] - a.color[0]) * k),
    Math.round(a.color[1] + (b.color[1] - a.color[1]) * k),
    Math.round(a.color[2] + (b.color[2] - a.color[2]) * k),
    Math.round(a.color[3] + (b.color[3] - a.color[3]) * k),
  ];
}

/** Rasterizes SVG source text to PNG. Throws when the document has no usable size. */
export function rasterizeSvg(svgText: string, options: { width?: number; height?: number } = {}): SvgRasterResult {
  const text = svgText.replace(/<!--[\s\S]*?-->/g, "").replace(/<\?[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[^>]*>/gi, "");
  const tags: Tag[] = [];
  const tagRe = /<\/?\s*([A-Za-z][\w:.-]*)((?:\s+[^<>]*?)?)\/?\s*>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(text))) {
    const raw = match[0];
    tags.push({
      name: match[1].replace(/^.*:/, ""),
      attrs: parseAttributes(match[2] ?? ""),
      closing: raw.startsWith("</"),
      selfClosing: raw.endsWith("/>"),
    });
  }
  const root = tags.find((tag) => tag.name === "svg" && !tag.closing);
  if (!root) throw new Error("SVG root element not found");
  const viewBox = (root.attrs.viewBox ?? "").split(/[\s,]+/).filter(Boolean).map(Number);
  const hasViewBox = viewBox.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0;
  const vbX = hasViewBox ? viewBox[0] : 0, vbY = hasViewBox ? viewBox[1] : 0;
  const vbW = hasViewBox ? viewBox[2] : length(root.attrs.width, 300, 300);
  const vbH = hasViewBox ? viewBox[3] : length(root.attrs.height, 150, 150);
  let outW = options.width ?? (root.attrs.width && !root.attrs.width.endsWith("%") ? length(root.attrs.width, vbW, vbW) : vbW);
  let outH = options.height ?? (root.attrs.height && !root.attrs.height.endsWith("%") ? length(root.attrs.height, vbH, vbH) : vbH);
  if (options.width !== undefined && options.height === undefined) outH = outW * (vbH / vbW);
  if (options.height !== undefined && options.width === undefined) outW = outH * (vbW / vbH);
  if (!Number.isFinite(outW) || !Number.isFinite(outH) || outW <= 0 || outH <= 0) throw new Error("SVG has no usable size");
  const scaleDown = Math.min(1, MAX_SIDE / outW, MAX_SIDE / outH, Math.sqrt(MAX_PIXELS / (outW * outH)));
  outW = Math.max(1, Math.round(outW * scaleDown));
  outH = Math.max(1, Math.round(outH * scaleDown));

  // Root viewBox -> viewport mapping (preserveAspectRatio default xMidYMid meet).
  const ratio = root.attrs.preserveAspectRatio ?? "xMidYMid meet";
  let sx = outW / vbW, sy = outH / vbH, tx = -vbX * sx, ty = -vbY * sy;
  if (hasViewBox && !/none/.test(ratio)) {
    const slice = /slice/.test(ratio);
    const s = slice ? Math.max(sx, sy) : Math.min(sx, sy);
    let alignX = 0.5, alignY = 0.5;
    if (/xMin/.test(ratio)) alignX = 0; else if (/xMax/.test(ratio)) alignX = 1;
    if (/YMin/.test(ratio)) alignY = 0; else if (/YMax/.test(ratio)) alignY = 1;
    tx = (outW - vbW * s) * alignX - vbX * s;
    ty = (outH - vbH * s) * alignY - vbY * s;
    sx = sy = s;
  }
  const rootMatrix: Matrix = [sx, 0, 0, sy, tx, ty];

  // Collect gradients declared anywhere in the document.
  const gradients = new Map<string, Gradient>();
  for (let i = 0; i < tags.length; i++) {
    const tag = tags[i];
    if (tag.closing || tag.name !== "linearGradient") continue;
    const children: Tag[] = [];
    let depth = 1;
    for (let j = i + 1; j < tags.length && depth > 0; j++) {
      const t = tags[j];
      if (t.name === "linearGradient") depth += t.closing ? -1 : (t.selfClosing ? 0 : 1);
      if (depth === 1) children.push(t);
    }
    parseLinearGradient(tag.attrs.id ?? "", tag.attrs, children, gradients);
  }

  const raster = new Raster(outW, outH);
  const SS = 4;
  const samples = SS * SS;
  let shapes = 0;
  let currentGradient: Gradient | undefined;
  let shapeCounter = 0;

  const resolvePaint = (value: string | undefined, inherited: string, fallback: string): Paint => {
    const raw = (value ?? inherited ?? fallback).trim();
    const ref = /^url\(\s*#([^)\s]+)\s*\)/.exec(raw);
    if (ref) {
      const gradient = gradients.get(ref[1]);
      if (gradient && gradient.stops.length) return { kind: "gradient", color: gradient.stops[0].color, gradient };
      return { kind: "none", color: [0, 0, 0, 0] };
    }
    const color = parseColor(raw);
    return color ? { kind: "color", color } : { kind: "none", color: [0, 0, 0, 0] };
  };

  const drawContours = (contours: Array<Array<{ x: number; y: number }>>, closedFlags: boolean[], matrix: Matrix, inh: Inherited, attrs: Record<string, string>, strokeOverride?: boolean) => {
    // Transform to device space.
    const device = contours.map((contour) => contour.map((p) => apply(matrix, p.x, p.y)));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const contour of device) for (const p of contour) {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    }
    if (!Number.isFinite(minX)) return;
    const fillPaint = resolvePaint(attrs.fill, inh.fill, "#000000");
    const strokePaint = resolvePaint(attrs.stroke, inh.stroke, "none");
    const fillOpacity = Math.max(0, Math.min(1, num(attrs["fill-opacity"], inh.fillOpacity))) * inh.opacity;
    const strokeOpacity = Math.max(0, Math.min(1, num(attrs["stroke-opacity"], inh.strokeOpacity))) * inh.opacity;
    const strokeWidthAttr = attrs["stroke-width"] !== undefined ? length(attrs["stroke-width"], vbW, inh.strokeWidth) : inh.strokeWidth;
    const detScale = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
    const halfStroke = Math.max(0, strokeWidthAttr * detScale) / 2;
    const evenOdd = (attrs["fill-rule"] ?? inh.fillRule) === "evenodd";
    const drawFill = fillPaint.kind !== "none" && fillOpacity > 0;
    const drawStroke = strokePaint.kind !== "none" && halfStroke > 0 && strokeOpacity > 0;
    if (!drawFill && !drawStroke) return;
    shapes++;

    const bbox: [number, number, number, number] = [minX, minY, Math.max(1e-6, maxX - minX), Math.max(1e-6, maxY - minY)];
    const pad = Math.ceil(halfStroke + 1);
    const x0 = Math.max(0, Math.floor(minX - pad)), x1 = Math.min(outW - 1, Math.ceil(maxX + pad));
    const y0 = Math.max(0, Math.floor(minY - pad)), y1 = Math.min(outH - 1, Math.ceil(maxY + pad));
    const insideFill = (px: number, py: number): boolean => {
      let winding = 0, crossings = 0;
      for (const contour of device) {
        const n = contour.length;
        if (n < 2) continue;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          const ax = contour[j][0], ay = contour[j][1], bx = contour[i][0], by = contour[i][1];
          if ((ay > py) !== (by > py)) {
            const ix = ax + ((py - ay) * (bx - ax)) / (by - ay);
            if (ix > px) {
              crossings++;
              if (by > ay) winding++; else winding--;
            }
          }
        }
      }
      return evenOdd ? (crossings & 1) === 1 : winding !== 0;
    };
    const nearStroke = (px: number, py: number): boolean => {
      for (const contour of device) {
        const n = contour.length;
        if (n < 2) continue;
        const limit = n;
        for (let i = 0; i < limit; i++) {
          const a = contour[i], b = contour[(i + 1) % n];
          const dx = b[0] - a[0], dy = b[1] - a[1];
          const len2 = dx * dx + dy * dy;
          let t = len2 === 0 ? 0 : ((px - a[0]) * dx + (py - a[1]) * dy) / len2;
          t = Math.max(0, Math.min(1, t));
          const ex = px - (a[0] + dx * t), ey = py - (a[1] + dy * t);
          if (ex * ex + ey * ey <= halfStroke * halfStroke) return true;
        }
      }
      return false;
    };
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        let fillHits = 0, strokeHits = 0;
        for (let sy = 0; sy < SS; sy++) {
          for (let sx2 = 0; sx2 < SS; sx2++) {
            const fx = px + (sx2 + 0.5) / SS, fy = py + (sy + 0.5) / SS;
            const isFill = drawFill && insideFill(fx, fy);
            if (isFill) fillHits++;
            else if (drawStroke && nearStroke(fx, fy)) strokeHits++;
          }
        }
        if (fillHits > 0) {
          let color = fillPaint.color;
          if (fillPaint.kind === "gradient" && fillPaint.gradient) {
            // Evaluate the gradient at the pixel center; objectBoundingBox uses the shape bbox.
            const cx = px + 0.5, cy = py + 0.5;
            color = gradientColor(fillPaint.gradient, cx, cy, bbox, fillPaint.color);
          }
          raster.blend(px, py, color, fillOpacity * (fillHits / samples));
        }
        if (strokeHits > 0) {
          let color = strokePaint.color;
          if (strokePaint.kind === "gradient" && strokePaint.gradient) {
            color = gradientColor(strokePaint.gradient, px + 0.5, py + 0.5, bbox, strokePaint.color);
          }
          // Blend stroke over any fill already placed at this pixel.
          raster.blend(px, py, color, strokeOpacity * (strokeHits / samples));
        }
      }
    }
  };

  const shapeFromTag = (tag: Tag): { contours: Array<Array<{ x: number; y: number }>>; closed: boolean[] } | null => {
    const a = tag.attrs;
    const w = length(a.width, vbW, 0), h = length(a.height, vbH, 0);
    const x = length(a.x, vbW, 0), y = length(a.y, vbH, 0);
    switch (tag.name) {
      case "rect": {
        const rxAttr = a.rx !== undefined ? length(a.rx, vbW, 0) : undefined;
        const ryAttr = a.ry !== undefined ? length(a.ry, vbH, 0) : undefined;
        const rx = rxAttr ?? ryAttr ?? 0, ry = ryAttr ?? rxAttr ?? 0;
        return { contours: [rectPath(x, y, w, h, rx, ry)], closed: [true] };
      }
      case "circle": {
        const r = length(a.r, Math.hypot(vbW, vbH) / Math.SQRT2, 0);
        return { contours: [ellipsePath(length(a.cx, vbW, 0), length(a.cy, vbH, 0), r, r)], closed: [true] };
      }
      case "ellipse":
        return { contours: [ellipsePath(length(a.cx, vbW, 0), length(a.cy, vbH, 0), length(a.rx, vbW, 0), length(a.ry, vbH, 0))], closed: [true] };
      case "line":
        return { contours: [[{ x: length(a.x1, vbW, 0), y: length(a.y1, vbH, 0) }, { x: length(a.x2, vbW, 0), y: length(a.y2, vbH, 0) }]], closed: [false] };
      case "polyline":
      case "polygon": {
        const nums = (a.points ?? "").split(/[\s,]+/).filter(Boolean).map(Number);
        const pts: Array<{ x: number; y: number }> = [];
        for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
        return { contours: [pts], closed: [tag.name === "polygon"] };
      }
      case "path": {
        const parsed = parsePath(a.d ?? "");
        // Open path contours are implicitly closed for filling; strokes also
        // connect the last point back to the first (SVG paints closed subpaths).
        return { contours: parsed.points, closed: parsed.closed.map(() => true) };
      }
      default: return null;
    }
  };

  // Walk the tag stream, maintaining an inherited style and transform stack.
  const stack: Array<{ matrix: Matrix; inherited: Inherited; skip: boolean }> = [];
  let matrix = rootMatrix;
  let inh: Inherited = {
    fill: root.attrs.fill ?? "#000000",
    stroke: root.attrs.stroke ?? "none",
    fillOpacity: 1, strokeOpacity: 1, strokeWidth: 1, opacity: 1,
    fillRule: "nonzero",
  };
  let skipDepth = 0;
  let svgDepth = 0;
  for (const tag of tags) {
    if (tag.closing) {
      if (tag.name === "defs" || tag.name === "linearGradient" || tag.name === "clipPath" || tag.name === "mask" || tag.name === "symbol") {
        if (skipDepth > 0) skipDepth--;
      } else if (tag.name === "svg") {
        svgDepth--;
      } else {
        const frame = stack.pop();
        if (frame) { matrix = frame.matrix; inh = frame.inherited; }
      }
      continue;
    }
    if (tag.name === "svg") {
      svgDepth++;
      // Nested <svg> is treated as a group (with its own transform if present).
      const a = tag.attrs;
      const local = parseTransform(a.transform);
      const left = length(a.x, vbW, 0), top = length(a.y, vbH, 0);
      stack.push({ matrix, inherited: inh, skip: false });
      matrix = mul(matrix, mul([1, 0, 0, 1, left, top], local));
      if (!tag.selfClosing) {
        const style = parseStyleAttr(a.style, {});
        const nextInherited = extendInherited(inh, style, vbW);
        if (a.opacity !== undefined) nextInherited.opacity = inh.opacity * num(a.opacity, 1);
        inh = nextInherited;
      }
      if (tag.selfClosing) { const frame = stack.pop(); if (frame) { matrix = frame.matrix; inh = frame.inherited; } svgDepth--; }
      continue;
    }
    if (tag.name === "defs" || tag.name === "linearGradient" || tag.name === "clipPath" || tag.name === "mask" || tag.name === "symbol") {
      if (!tag.selfClosing) skipDepth++;
      continue;
    }
    if (skipDepth > 0) continue;
    const a = parseStyleAttr(tag.attrs.style, tag.attrs);
    if (tag.name === "g" || tag.name === "a" || tag.name === "switch") {
      if (!tag.selfClosing) {
        stack.push({ matrix, inherited: inh, skip: false });
        matrix = mul(matrix, parseTransform(a.transform));
        const nextInherited = extendInherited(inh, a, vbW);
        if (a.opacity !== undefined) nextInherited.opacity = inh.opacity * Math.max(0, Math.min(1, num(a.opacity, 1)));
        inh = nextInherited;
      }
      continue;
    }
    const shape = shapeFromTag(tag);
    if (!shape) continue;
    const local = parseTransform(a.transform);
    // Individual shapes can carry their own opacity (multiplied with group opacity).
    const shapeInherited: Inherited = { ...inh };
    if (a.opacity !== undefined) shapeInherited.opacity = inh.opacity * Math.max(0, Math.min(1, num(a.opacity, 1)));
    if (a["stroke-width"] !== undefined) shapeInherited.strokeWidth = length(a["stroke-width"], vbW, inh.strokeWidth);
    if (a["fill-opacity"] !== undefined) shapeInherited.fillOpacity = Math.max(0, Math.min(1, num(a["fill-opacity"], 1)));
    if (a["stroke-opacity"] !== undefined) shapeInherited.strokeOpacity = Math.max(0, Math.min(1, num(a["stroke-opacity"], 1)));
    if (a["fill-rule"] !== undefined) shapeInherited.fillRule = a["fill-rule"] === "evenodd" ? "evenodd" : "nonzero";
    // Shape attributes override the inherited style values.
    const shapeAttrs: Record<string, string> = { ...a };
    if (a.fill === undefined) shapeAttrs.fill = inh.fill;
    if (a.stroke === undefined) shapeAttrs.stroke = inh.stroke;
    drawContours(shape.contours, shape.closed, mul(matrix, local), shapeInherited, shapeAttrs);
  }
  shapeCounter++;

  return { png: raster.toPng(), width: outW, height: outH, shapes };
}

function extendInherited(inh: Inherited, attrs: Record<string, string>, reference: number): Inherited {
  const next: Inherited = { ...inh };
  if (attrs.fill !== undefined) next.fill = attrs.fill;
  if (attrs.stroke !== undefined) next.stroke = attrs.stroke;
  if (attrs["fill-opacity"] !== undefined) next.fillOpacity = Math.max(0, Math.min(1, num(attrs["fill-opacity"], 1)));
  if (attrs["stroke-opacity"] !== undefined) next.strokeOpacity = Math.max(0, Math.min(1, num(attrs["stroke-opacity"], 1)));
  if (attrs["stroke-width"] !== undefined) next.strokeWidth = length(attrs["stroke-width"], reference, 1);
  if (attrs["fill-rule"] !== undefined) next.fillRule = attrs["fill-rule"] === "evenodd" ? "evenodd" : "nonzero";
  return next;
}

/** True when bytes look like an SVG/XML document containing an <svg> element. */
export function isSvgBytes(bytes: Uint8Array): boolean {
  const sample = decodeUtf8(bytes, 0, Math.min(bytes.length, 4096)).trimStart();
  return (sample.startsWith("<svg") || (sample.startsWith("<?xml") && /<svg[\s>]/i.test(sample))) && /<svg[\s>]/i.test(sample);
}
