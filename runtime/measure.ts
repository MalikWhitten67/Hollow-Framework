const cache = new Map<string, number>();
let measureFn:
  | ((text: string, fontSize: number, fontFamily?: string, fontWeight?: number) => number)
  | null = null;

export function setMeasureFn(
  fn: (text: string, fontSize: number, fontFamily?: string, fontWeight?: number) => number
) {
  measureFn = fn;
  cache.clear();
}

export function clearMeasureCache() {
  cache.clear();
}

/**
 * Measures text in logical pixels. The optional font family stack and weight
 * select the same engine state used by the native text painter; omitting them
 * measures with the default font stack.
 */
export function measureText(
  text: string,
  fontSize: number,
  fontFamily?: string,
  fontWeight?: number
): number {
  const key = `${fontSize}\u0000${fontWeight ?? ""}\u0000${fontFamily ?? ""}\u0000${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const width = measureFn
    ? measureFn(text, fontSize, fontFamily, fontWeight)
    : text.length * fontSize * 0.55;
  cache.set(key, width);
  return width;
}
