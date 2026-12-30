const cache = new Map<string, number>();
let measureFn: ((text: string, fontSize: number) => number) | null = null;

export function setMeasureFn(fn: (text: string, fontSize: number) => number) {
  measureFn = fn;
  cache.clear();
}

export function measureText(text: string, fontSize: number): number {
  const key = `${fontSize}\u0000${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const width = measureFn ? measureFn(text, fontSize) : text.length * fontSize * 0.55;
  cache.set(key, width);
  return width;
}