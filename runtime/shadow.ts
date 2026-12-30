/**
 * CSS box-shadow parsing shared by the paint stage.
 *
 * Native paint commands are RGB-only; shadows are the one primitive that
 * carries its own alpha, passed to the backend as ARGB. This module keeps the
 * CSS syntax (multiple comma-separated shadows, inset, spread, blur and
 * hex/rgb/hsl colors) independent from any platform backend.
 */

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  /** Alpha in 0..255. */
  a: number;
}

export interface BoxShadow {
  offsetX: number;
  offsetY: number;
  blur: number;
  spread: number;
  inset: boolean;
  color: RgbaColor;
}

const NAMED_COLORS: Record<string, [number, number, number, number]> = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 255],
  white: [255, 255, 255, 255],
  red: [255, 0, 0, 255],
  green: [0, 128, 0, 255],
  blue: [0, 0, 255, 255],
  yellow: [255, 255, 0, 255],
  gray: [128, 128, 128, 255],
  grey: [128, 128, 128, 255],
  orange: [255, 165, 0, 255],
  purple: [128, 0, 128, 255],
  pink: [255, 192, 203, 255],
  silver: [192, 192, 192, 255],
  navy: [0, 0, 128, 255],
  teal: [0, 128, 128, 255],
  maroon: [128, 0, 0, 255],
  olive: [128, 128, 0, 255],
  lime: [0, 255, 0, 255],
  aqua: [0, 255, 255, 255],
  cyan: [0, 255, 255, 255],
  fuchsia: [255, 0, 255, 255],
  magenta: [255, 0, 255, 255],
};

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function parseAlpha(part: string | undefined): number {
  if (part === undefined) return 255;
  const trimmed = part.trim();
  const value = parseFloat(trimmed);
  if (!Number.isFinite(value)) return 255;
  return clampByte((trimmed.endsWith("%") ? value / 100 : value) * 255);
}

function parseRgbChannel(part: string): number {
  const trimmed = part.trim();
  const value = parseFloat(trimmed);
  if (!Number.isFinite(value)) return 0;
  return clampByte(trimmed.endsWith("%") ? value * 2.55 : value);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  // h in degrees, s/l in 0..1
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (hue < 60) { r = c; g = x; }
  else if (hue < 120) { r = x; g = c; }
  else if (hue < 180) { g = c; b = x; }
  else if (hue < 240) { g = x; b = c; }
  else if (hue < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return [clampByte((r + m) * 255), clampByte((g + m) * 255), clampByte((b + m) * 255)];
}

/** Parses a CSS color token. Returns null when the token is not a color. */
export function parseCssColor(input: string, currentColor: RgbaColor = { r: 0, g: 0, b: 0, a: 255 }): RgbaColor | null {
  const value = String(input ?? "").trim().toLowerCase();
  if (!value) return null;
  if (value === "currentcolor") return { ...currentColor };
  if (Object.prototype.hasOwnProperty.call(NAMED_COLORS, value)) {
    const [r, g, b, a] = NAMED_COLORS[value];
    return { r, g, b, a };
  }
  if (value.startsWith("#")) {
    const hex = value.slice(1);
    if (!/^[0-9a-f]+$/.test(hex)) return null;
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) : 255;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
      return { r, g, b, a };
    }
    return null;
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(value);
  if (rgb) {
    // Accept both rgb(r, g, b, a) and rgb(r g b / a).
    const parts = rgb[1].split(/[\s,\/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    return {
      r: parseRgbChannel(parts[0]),
      g: parseRgbChannel(parts[1]),
      b: parseRgbChannel(parts[2]),
      a: parseAlpha(parts[3]),
    };
  }
  const hsl = /^hsla?\(([^)]+)\)$/.exec(value);
  if (hsl) {
    const parts = hsl[1].split(/[\s,\/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const hueText = parts[0];
    let hue = parseFloat(hueText);
    if (hueText.endsWith("rad")) hue = hue * 180 / Math.PI;
    else if (hueText.endsWith("turn")) hue = hue * 360;
    else if (hueText.endsWith("grad")) hue = hue * 0.9;
    const sat = Math.max(0, Math.min(1, parseFloat(parts[1]) / 100));
    const light = Math.max(0, Math.min(1, parseFloat(parts[2]) / 100));
    if (![hue, sat, light].every(Number.isFinite)) return null;
    const [r, g, b] = hslToRgb(hue, sat, light);
    return { r, g, b, a: parseAlpha(parts[3]) };
  }
  return null;
}

/** ARGB integer (alpha in the high byte, as signed 32-bit) for the native ABI. */
export function colorToArgb(color: RgbaColor): number {
  return (((color.a & 255) << 24) | ((color.r & 255) << 16) | ((color.g & 255) << 8) | (color.b & 255)) | 0;
}

/** Canonical #rrggbbaa string stored on paint commands. */
export function colorToHex8(color: RgbaColor): string {
  const hex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
  return "#" + hex(color.r) + hex(color.g) + hex(color.b) + hex(color.a);
}

/** Parses a #rrggbbaa / rgba() / #rrggbb command color back to ARGB. */
export function parseArgbColor(input: string, currentColor: RgbaColor = { r: 0, g: 0, b: 0, a: 255 }): number {
  const color = parseCssColor(input, currentColor);
  return color ? colorToArgb(color) : 0;
}

function splitTopLevel(value: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (ch === delimiter && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

function parseLengthToken(token: string): number | null {
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))(px)?$/i.exec(token);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/**
 * Parses CSS box-shadow into shadows ordered as authored (first shadow is
 * painted on top). Returns [] for "none" / empty / fully invalid input.
 */
export function parseBoxShadow(value: unknown, currentColor: RgbaColor = { r: 0, g: 0, b: 0, a: 255 }): BoxShadow[] {
  if (typeof value !== "string") return [];
  const input = value.trim();
  if (!input || input.toLowerCase() === "none") return [];
  const shadows: BoxShadow[] = [];
  for (const rawPart of splitTopLevel(input, ",")) {
    const part = rawPart.trim();
    if (!part) continue;
    let inset = false;
    let color: RgbaColor | null = null;
    const lengths: number[] = [];
    let valid = true;
    // Split on whitespace while keeping functional color tokens together.
    const tokens = part.match(/(?:[^\s(]+(?:\([^)]*\))?)/g) ?? [];
    for (const token of tokens) {
      if (token.toLowerCase() === "inset") {
        if (inset) { valid = false; break; }
        inset = true;
        continue;
      }
      const length = parseLengthToken(token);
      if (length !== null) {
        lengths.push(length);
        continue;
      }
      const parsed = parseCssColor(token, currentColor);
      if (parsed && !color) {
        color = parsed;
        continue;
      }
      valid = false;
      break;
    }
    if (!valid || lengths.length < 2 || lengths.length > 4) continue;
    const [offsetX, offsetY, blur = 0, spread = 0] = lengths;
    if (blur < 0) continue;
    shadows.push({
      offsetX,
      offsetY,
      blur,
      spread,
      inset,
      color: color ?? { ...currentColor },
    });
  }
  return shadows;
}
