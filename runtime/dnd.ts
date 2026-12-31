/**
 * Drag-and-drop files and clipboard images.
 *
 * enableFileDrop() turns on OS file drops for the active window; dropped
 * batches are queued natively and delivered from the window tick through
 * pollFileDropEvents() to onFileDrop() listeners. Clipboard images are read
 * and written as RGBA pixels (8 bits per channel, top-down); readClipboardImage()
 * also returns a PNG and a data: URL built with the pure-TS PNG encoder so the
 * result can be shown with <Image src={...}> on every host.
 */
import type { HollowNative } from "./host";
import { initNative } from "./native";
import { encodePng } from "./svg";
import { encodeBase64 } from "./image-source";

export interface FileDropEvent {
  /** Dropped paths (UTF-8), in the order reported by the OS. */
  files: string[];
  /** Drop position in logical window coordinates. */
  x: number;
  y: number;
}

export type FileDropListener = (event: FileDropEvent) => void;

export interface ClipboardImage {
  width: number;
  height: number;
  /** RGBA pixels, 8 bits per channel, top-down, width * height * 4 bytes. */
  rgba: Uint8Array;
  /** PNG encoding of the same pixels. */
  png: Uint8Array;
  /** data:image/png;base64,... URL for <Image src={...}>. */
  dataUrl: string;
}

const listeners = new Set<FileDropListener>();
let dropEnabled = false;

/** Subscribes to file drops from any Hollow window. */
export function onFileDrop(listener: FileDropListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Enables or disables OS file drag-and-drop on the active window. */
export function enableFileDrop(native: HollowNative, enabled = true): void {
  dropEnabled = !!enabled;
  try {
    native.hollow_enable_file_drop?.(enabled ? 1 : 0);
  } catch {
    // Hosts without drag-and-drop report no events; keep the flag best-effort.
  }
}

export function isFileDropEnabled(): boolean {
  return dropEnabled;
}

/** Drains queued drop batches and notifies onFileDrop() listeners. */
export function pollFileDropEvents(native: HollowNative): FileDropEvent[] {
  const events: FileDropEvent[] = [];
  if (typeof native.hollow_drop_event_count !== "function") return events;
  for (;;) {
    let pending = 0;
    try {
      pending = native.hollow_drop_event_count();
    } catch {
      break;
    }
    if (!pending || pending <= 0) break;
    const count = typeof native.hollow_drop_file_count === "function" ? native.hollow_drop_file_count() : 0;
    const files: string[] = [];
    for (let i = 0; i < count; i++) {
      let file: string | null = null;
      try {
        file = native.hollow_get_drop_file?.(i) ?? null;
      } catch {
        file = null;
      }
      if (file) files.push(file);
    }
    const position = typeof native.hollow_get_drop_position === "function"
      ? native.hollow_get_drop_position()
      : { x: 0, y: 0 };
    try {
      native.hollow_drop_event_pop?.();
    } catch {
      break;
    }
    if (files.length === 0) continue;
    const event: FileDropEvent = { files, x: position?.x ?? 0, y: position?.y ?? 0 };
    events.push(event);
    for (const listener of Array.from(listeners)) {
      try {
        listener(event);
      } catch (error) {
        try { console.error("[Hollow] File drop handler failed:", error); } catch { /* no console */ }
      }
    }
  }
  return events;
}

/** Encodes top-down RGBA pixels as a PNG. */
export function rgbaToPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const stride = width * 4;
  const scanlines = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const dst = y * (stride + 1);
    scanlines[dst] = 0; // filter type: none
    scanlines.set(rgba.subarray(y * stride, y * stride + stride), dst + 1);
  }
  return encodePng(width, height, scanlines);
}

/** Reads an RGBA image from the native clipboard (null when none or unsupported). */
export function readNativeClipboardImage(native: HollowNative): { width: number; height: number; rgba: Uint8Array } | null {
  if (typeof native.hollow_clipboard_get_image !== "function") return null;
  try {
    const image = native.hollow_clipboard_get_image();
    if (!image || image.width <= 0 || image.height <= 0) return null;
    const rgba = image.rgba instanceof Uint8Array ? image.rgba : new Uint8Array(image.rgba as ArrayBufferLike);
    if (rgba.length < image.width * image.height * 4) return null;
    return { width: image.width, height: image.height, rgba };
  } catch {
    return null;
  }
}

export function clipboardImageFromRgba(width: number, height: number, rgba: Uint8Array): ClipboardImage {
  const png = rgbaToPng(width, height, rgba);
  return {
    width,
    height,
    rgba,
    png,
    dataUrl: "data:image/png;base64," + encodeBase64(png),
  };
}

/**
 * Reads an image from the OS clipboard as RGBA pixels plus PNG bytes and a
 * data URL (useful for pasting screenshots into an <Image>). Returns null
 * when the clipboard has no image.
 */
export async function readClipboardImage(): Promise<ClipboardImage | null> {
  const native = await initNative();
  const image = readNativeClipboardImage(native);
  if (!image) return null;
  return clipboardImageFromRgba(image.width, image.height, image.rgba);
}

/** Writes an RGBA image (8 bits per channel, top-down) to the OS clipboard. */
export async function writeClipboardImage(
  width: number,
  height: number,
  rgba: Uint8Array,
  native?: HollowNative
): Promise<boolean> {
  const target = native ?? (await initNative());
  if (typeof target.hollow_clipboard_set_image !== "function") return false;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return false;
  if (!rgba || rgba.length < width * height * 4) return false;
  try {
    return target.hollow_clipboard_set_image(width, height, rgba) !== 0;
  } catch {
    return false;
  }
}

/** Resets drop listeners/flag (test helper). */
export function resetFileDropState(): void {
  listeners.clear();
  dropEnabled = false;
}
