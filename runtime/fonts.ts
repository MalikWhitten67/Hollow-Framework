import { initNative } from "./native";

/** A font file registered under a CSS family name. */
export interface FontRegistration {
  /** CSS family name used in `fontFamily` / `font-family`. */
  family: string;
  /** Path to a TTF/OTF/TTC font file readable by the app. */
  path: string;
}

let defaultFamilyStack = "";
let defaultWeight = 400;

/** Effective fallback stack used when a node has no fontFamily of its own. */
export function getDefaultFontStack(): string {
  return defaultFamilyStack;
}

/** Effective fallback weight used when a node has no fontWeight of its own. */
export function getDefaultFontWeight(): number {
  return defaultWeight;
}

function normalizeWeight(weight: number): number {
  if (!Number.isFinite(weight)) return 400;
  return Math.max(100, Math.min(900, Math.round(weight)));
}

function normalizeFamilies(families: string | string[]): string {
  const joined = Array.isArray(families) ? families.join(", ") : String(families ?? "");
  return joined.trim();
}

/**
 * Registers a TTF/OTF font file under a CSS family name. Text can then select
 * it with `style={{ fontFamily: "My Font" }}` or `font-family: "My Font"`, and
 * lists fall back left to right (including generic families such as
 * `sans-serif`, `serif` and `monospace`). Returns true when the font loaded.
 */
export async function registerFont(family: string, path: string): Promise<boolean> {
  if (!family || !path) return false;
  const native = await initNative();
  return native.hollow_register_font(family, path) !== 0;
}

/** Registers several fonts at once; returns the family names that loaded. */
export async function registerFonts(fonts: FontRegistration[]): Promise<string[]> {
  const native = await initNative();
  const loaded: string[] = [];
  for (const font of fonts) {
    if (!font || !font.family || !font.path) continue;
    if (native.hollow_register_font(font.family, font.path) !== 0) loaded.push(font.family);
  }
  return loaded;
}

/**
 * Sets the fallback family stack (and weight) used for text that does not
 * specify its own `fontFamily` / `fontWeight`. Accepts a CSS font-family
 * string or an array of family names ordered by preference.
 */
export async function setDefaultFontFamily(
  families: string | string[],
  weight = 400
): Promise<void> {
  defaultFamilyStack = normalizeFamilies(families);
  defaultWeight = normalizeWeight(weight);
  const native = await initNative();
  native.hollow_set_font_family(defaultFamilyStack, defaultWeight);
}
