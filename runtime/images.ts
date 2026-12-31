import { getHollowHost, getHollowHostOrNull } from "./host";
import { reportDiagnostic } from "./devtools";
import type { ImageInfo } from "./image-info";

export type ImageStatus = "idle" | "loading" | "loaded" | "error";

export interface ImageState {
  status: ImageStatus;
  /** Resolved local file path once loaded. */
  path?: string;
  /** Failure reason when status is "error". */
  error?: string;
}

const states = new Map<string, ImageState>();
const reportedFailures = new Set<string>();
const listeners = new Set<() => void>();

/** Host-provided image cache. The Bun host downloads remote images; QuickJS has no network host yet. */
export function getCachedImagePath(url: string): string | undefined {
  return getHollowHostOrNull()?.getCachedImagePath?.(url);
}

/** Intrinsic image size for a resolved path, when the host can inspect it. */
export function getImageInfo(path: string): ImageInfo | null {
  return getHollowHostOrNull()?.getImageInfo?.(path) ?? null;
}

/** Current known state for an image source; consults the host cache first. */
export function getImageState(src: string): ImageState {
  const path = getCachedImagePath(src);
  if (path) return { status: "loaded", path };
  const known = states.get(src);
  if (known) return known;
  return { status: "idle" };
}

/** Subscribes to image load/error/cache-invalidation changes (returns an unsubscribe function). */
export function subscribeImages(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyImagesChanged(): void {
  for (const listener of [...listeners]) {
    try { listener(); } catch { /* listener failures must not break image loading */ }
  }
}

/** Records and reports an image load/decode failure once per distinct reason. */
export function reportImageFailure(src: string, message: string): void {
  const previous = states.get(src);
  if (previous?.status === "error" && previous.error === message) return;
  states.set(src, { status: "error", error: message });
  const signature = src + "\u0000" + message;
  if (!reportedFailures.has(signature)) {
    reportedFailures.add(signature);
    reportDiagnostic("warn", "image", message + " (" + src + ")");
  }
  notifyImagesChanged();
}

function markLoaded(src: string, path?: string): void {
  const previous = states.get(src);
  const resolved = path ?? getCachedImagePath(src);
  if (previous?.status === "loaded" && previous.path === resolved) return;
  states.set(src, { status: "loaded", path: resolved });
  notifyImagesChanged();
}

function markLoading(src: string): void {
  const previous = states.get(src);
  if (previous?.status === "loading" || previous?.status === "error") return;
  states.set(src, { status: "loading" });
  notifyImagesChanged();
}

export function preloadImage(url: string, onReady: () => void, onError?: (message: string) => void): void {
  if (getCachedImagePath(url)) {
    markLoaded(url);
    onReady();
    return;
  }
  const host = getHollowHostOrNull();
  if (!host?.preloadImage) {
    // Hosts without an image loader only report through getCachedImagePath.
    return;
  }
  markLoading(url);
  host.preloadImage(url, () => {
    markLoaded(url);
    onReady();
  }, (message) => {
    const reason = message || "Unable to load image";
    const previous = states.get(url);
    if (previous?.status === "error" && previous.error === reason) return;
    states.set(url, { status: "error", error: reason });
    const signature = url + "\u0000" + reason;
    if (!reportedFailures.has(signature)) {
      reportedFailures.add(signature);
      reportDiagnostic("warn", "image", reason + " (" + url + ")");
    }
    onError?.(reason);
    notifyImagesChanged();
  });
}

export function preloadImages(nodes: any[], onReady: () => void): void {
  const visit = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "img" && typeof node.props?.src === "string") {
      preloadImage(node.props.src, onReady);
    }
    if (Array.isArray(node.children)) node.children.forEach(visit);
  };
  nodes.forEach(visit);
}

/** Drops cached state (and any on-disk cached copy) for one source, then repaints. */
export function invalidateImage(src: string): void {
  getHollowHostOrNull()?.invalidateImage?.(src);
  states.delete(src);
  reportedFailures.forEach((entry) => { if (entry.startsWith(src + "\u0000")) reportedFailures.delete(entry); });
  notifyImagesChanged();
}

/** Drops every cached image so sources are re-fetched/re-decoded on the next frame. */
export function clearImageCache(): void {
  getHollowHostOrNull()?.clearImageCache?.();
  states.clear();
  reportedFailures.clear();
  notifyImagesChanged();
}

/** Compatibility helper for callers that only want the resolved cache path. */
export function resolveImagePath(url: string): string | undefined {
  return getCachedImagePath(url) ?? states.get(url)?.path;
}

// Keep getHollowHost referenced for hosts that expect a thrown error outside a runtime.
void getHollowHost;
