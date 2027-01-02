/**
 * Helpers for native-window tests (test/native/*.native.tsx).
 *
 * These tests drive a real operating-system window against the built native
 * library: OS-level mouse/keyboard injection, real paint output and screen
 * capture. They are not discovered by the default bun test run; run them
 * explicitly with:
 *
 *   bun run test:native
 *
 * On headless Linux run them under a virtual display:
 *   xvfb-run -a -s "-screen 0 1280x1024x24" bun run test:native
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dlopen, FFIType, ptr, read, toArrayBuffer } from "bun:ffi";
import { join, resolve } from "node:path";

/** Bun accepts plain numbers for FFIType.ptr at runtime; the typings do not. */
function ptrArg(value: number): any {
  return value;
}

export const REPO_ROOT = resolve(import.meta.dir, "../..");
export const IS_WINDOWS = process.platform === "win32";
export const IS_LINUX = process.platform === "linux";

export interface Capture {
  width: number;
  height: number;
  /** Top-down RGBA pixels (alpha always 255). */
  rgba: Uint8Array;
}

/** Resolves the built shared library the same way runtime/native-bun.ts does. */
export function nativeLibPath(): string | null {
  const candidates: string[] = [];
  if (process.env.HOLLOW_LIB) candidates.push(process.env.HOLLOW_LIB);
  if (process.env.HOLLOW_DLL) candidates.push(process.env.HOLLOW_DLL);
  if (IS_WINDOWS) candidates.push(join(REPO_ROOT, "Core", "build", "hollow.dll"));
  else if (IS_LINUX) {
    const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
    candidates.push(join(REPO_ROOT, "Core", "build", "libhollow-linux-" + arch + ".so"));
  }
  for (const candidate of candidates) if (candidate && existsSync(candidate)) return candidate;
  return null;
}

/** Returns false (with a reason) when native window tests cannot run here. */
export function nativeSkipReason(): string | false {
  if (process.env.HOLLOW_NATIVE_TESTS === "0") return "HOLLOW_NATIVE_TESTS=0";
  if (!IS_WINDOWS && !IS_LINUX) return "native window tests are only implemented for Windows and Linux (platform: " + process.platform + ")";
  if (IS_LINUX && !process.env.DISPLAY) return "DISPLAY is not set (run under xvfb-run or a desktop session)";
  if (!nativeLibPath()) return "native library is not built (run bun run build first)";
  return false;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

/** Polls probe until it returns a truthy value or the timeout expires. */
export async function waitFor<T>(
  probe: () => T | Promise<T>,
  description: string,
  timeoutMs = 6000,
  intervalMs = 25,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value as NonNullable<T>;
      lastError = null;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  const detail = lastError ? " (last error: " + (lastError instanceof Error ? lastError.message : String(lastError)) + ")" : "";
  throw new Error("Timed out after " + timeoutMs + "ms waiting for " + description + detail);
}

/* ------------------------------------------------------------------ */
/* Windows (user32 / gdi32 through Bun FFI)                            */
/* ------------------------------------------------------------------ */

interface Win32 {
  user32: ReturnType<typeof loadUser32>;
  gdi32: ReturnType<typeof loadGdi32>;
}

let win32Cache: Win32 | null = null;

function loadUser32() {
  return dlopen("user32.dll", {
    FindWindowA: { args: [FFIType.cstring, FFIType.cstring], returns: FFIType.ptr },
    GetClientRect: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    ClientToScreen: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    GetDC: { args: [FFIType.ptr], returns: FFIType.ptr },
    ReleaseDC: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    ShowWindow: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    SetForegroundWindow: { args: [FFIType.ptr], returns: FFIType.i32 },
    SetWindowPos: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u32],
      returns: FFIType.i32,
    },
    PostMessageA: { args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i32 },
  });
}

function loadGdi32() {
  return dlopen("gdi32.dll", {
    CreateCompatibleDC: { args: [FFIType.ptr], returns: FFIType.ptr },
    CreateCompatibleBitmap: { args: [FFIType.ptr, FFIType.i32, FFIType.i32], returns: FFIType.ptr },
    SelectObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
    GetDIBits: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
    DeleteObject: { args: [FFIType.ptr], returns: FFIType.i32 },
    DeleteDC: { args: [FFIType.ptr], returns: FFIType.i32 },
    BitBlt: {
      args: [FFIType.ptr, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.i32, FFIType.u32],
      returns: FFIType.i32,
    },
  });
}

function win32(): Win32 {
  if (!win32Cache) win32Cache = { user32: loadUser32(), gdi32: loadGdi32() };
  return win32Cache;
}

export function windowsWindowHandle(title: string): number | null {
  const api = win32().user32;
  const hwnd = api.symbols.FindWindowA(Buffer.from("HollowWindow\0", "latin1"), Buffer.from(title + "\0", "utf8"));
  return hwnd ? Number(hwnd) : null;
}

function windowsBringToFront(hwnd: number): void {
  const api = win32().user32.symbols;
  api.ShowWindow(hwnd, 5 /* SW_SHOW */);
  // HWND_TOPMOST + SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW: without topmost
  // the window can sit behind other windows and a screen capture sees those.
  api.SetWindowPos(hwnd, -1, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
  api.SetForegroundWindow(ptrArg(hwnd));
}

function windowsCaptureClient(hwnd: number): Capture {
  const { user32, gdi32 } = win32();
  const rect = new Int32Array(4);
  if (!user32.symbols.GetClientRect(ptrArg(hwnd), ptr(rect))) throw new Error("GetClientRect failed");
  const width = rect[2];
  const height = rect[3];
  if (width <= 0 || height <= 0) throw new Error("Window has an empty client area (" + width + "x" + height + ")");
  const origin = new Int32Array(2);
  if (!user32.symbols.ClientToScreen(ptrArg(hwnd), ptr(origin))) throw new Error("ClientToScreen failed");

  const screenDc = user32.symbols.GetDC(ptrArg(0));
  if (!screenDc) throw new Error("GetDC(NULL) failed");
  const memDc = gdi32.symbols.CreateCompatibleDC(screenDc);
  const bitmap = gdi32.symbols.CreateCompatibleBitmap(screenDc, width, height);
  const previous = gdi32.symbols.SelectObject(memDc, bitmap);
  try {
    const copied = gdi32.symbols.BitBlt(
      memDc, 0, 0, width, height, screenDc, origin[0], origin[1], 0x00cc0020 | 0x40000000 /* SRCCOPY | CAPTUREBLT */,
    );
    if (!copied) throw new Error("BitBlt failed");
    // Deselect before GetDIBits: the docs require the bitmap not to be selected into a DC.
    gdi32.symbols.SelectObject(memDc, previous);
    const info = new Uint8Array(44);
    const infoView = new DataView(info.buffer);
    infoView.setUint32(0, 44, true);
    infoView.setInt32(4, width, true);
    infoView.setInt32(8, -height, true); // top-down
    infoView.setUint16(12, 1, true);
    infoView.setUint16(14, 32, true);
    infoView.setUint32(16, 0, true); // BI_RGB
    const bgra = new Uint8Array(width * height * 4);
    const lines = gdi32.symbols.GetDIBits(memDc, bitmap, 0, height, ptr(bgra), ptr(info), 0);
    if (lines !== height) throw new Error("GetDIBits returned " + lines + " of " + height + " scanlines");
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = bgra[i * 4 + 2];
      rgba[i * 4 + 1] = bgra[i * 4 + 1];
      rgba[i * 4 + 2] = bgra[i * 4];
      rgba[i * 4 + 3] = 255;
    }
    return { width, height, rgba };
  } finally {
    gdi32.symbols.DeleteObject(bitmap);
    gdi32.symbols.DeleteDC(memDc);
    user32.symbols.ReleaseDC(ptrArg(0), screenDc);
  }
}

function requireWin32Window(title: string): number {
  const hwnd = windowsWindowHandle(title);
  if (!hwnd) throw new Error("No real window titled " + JSON.stringify(title) + " was found");
  return hwnd;
}

export function windowsClick(title: string, x: number, y: number, scale = 1): void {
  const hwnd = requireWin32Window(title);
  const api = win32().user32.symbols;
  const px = Math.max(0, Math.round(x * scale));
  const py = Math.max(0, Math.round(y * scale));
  const lParam = BigInt(((py & 0xffff) << 16) | (px & 0xffff));
  api.PostMessageA(hwnd, 0x0201 /* WM_LBUTTONDOWN */, 1n /* MK_LBUTTON */, lParam);
  api.PostMessageA(hwnd, 0x0202 /* WM_LBUTTONUP */, 0n, lParam);
}

export function windowsKey(title: string, virtualKey: number): void {
  const hwnd = requireWin32Window(title);
  const api = win32().user32.symbols;
  api.PostMessageA(hwnd, 0x0100 /* WM_KEYDOWN */, BigInt(virtualKey), 1n);
  api.PostMessageA(hwnd, 0x0101 /* WM_KEYUP */, BigInt(virtualKey), BigInt(0xc0000001));
}

export function windowsTypeText(title: string, text: string): void {
  const hwnd = requireWin32Window(title);
  const api = win32().user32.symbols;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    api.PostMessageA(hwnd, 0x0102 /* WM_CHAR */, BigInt(codePoint), 1n);
  }
}

/* ------------------------------------------------------------------ */
/* Linux (X11 screen capture through FFI, input through xdotool)       */
/* ------------------------------------------------------------------ */

let x11Cache: ReturnType<typeof loadX11> | null = null;

function loadX11() {
  return dlopen("libX11.so.6", {
    XOpenDisplay: { args: [FFIType.ptr], returns: FFIType.ptr },
    XCloseDisplay: { args: [FFIType.ptr], returns: FFIType.i32 },
    XDefaultRootWindow: { args: [FFIType.ptr], returns: FFIType.u64 },
    XGetImage: {
      args: [FFIType.ptr, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.u32, FFIType.u32, FFIType.u64, FFIType.i32],
      returns: FFIType.ptr,
    },
    XDestroyImage: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
}

function x11() {
  if (!x11Cache) x11Cache = loadX11();
  return x11Cache.symbols;
}

function xdotool(args: string[], allowFailure = false): string {
  const result = spawnSync("xdotool", args, { encoding: "utf8", timeout: 10000 });
  if (result.error) {
    if (allowFailure) return "";
    throw new Error("xdotool is required for Linux native tests: " + result.error.message);
  }
  if (result.status !== 0) {
    if (allowFailure) return "";
    throw new Error("xdotool " + args.join(" ") + " failed (exit " + result.status + "): " + (result.stderr ?? "").trim());
  }
  return (result.stdout ?? "").trim();
}

function escapeRegex(text: string): string {
  const special = ".*+?^$()[]{}|\\";
  let out = "";
  for (const ch of text) out += special.includes(ch) ? "\\" + ch : ch;
  return out;
}

export function linuxWindowId(title: string): number | null {
  const output = xdotool(["search", "--onlyvisible", "--name", "^" + escapeRegex(title) + "$"], true);
  if (!output) return null;
  const lines = output.split("\n").map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    const id = Number(line);
    if (Number.isFinite(id) && id > 0) return id;
  }
  return null;
}

interface LinuxGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

function linuxWindowGeometry(id: number): LinuxGeometry {
  const output = xdotool(["getwindowgeometry", "--shell", String(id)]);
  const values: Record<string, number> = {};
  for (const line of output.split("\n")) {
    const match = /^([A-Z]+)=(-?\d+)$/.exec(line.trim());
    if (match) values[match[1]] = Number(match[2]);
  }
  if (!(values.WIDTH > 0) || !(values.HEIGHT > 0)) throw new Error("Could not parse xdotool geometry: " + output);
  return { x: values.X ?? 0, y: values.Y ?? 0, width: values.WIDTH, height: values.HEIGHT };
}

function trailingZeros(mask: bigint): number {
  let shift = 0;
  while (shift < 64 && ((mask >> BigInt(shift)) & 1n) === 0n) shift++;
  return shift;
}

function linuxCaptureAt(x: number, y: number, width: number, height: number): Capture {
  const api = x11();
  const display = api.XOpenDisplay(ptrArg(0));
  if (!display) throw new Error("XOpenDisplay failed (is DISPLAY set?)");
  try {
    const root = api.XDefaultRootWindow(display);
    const image = api.XGetImage(display, root, x, y, width, height, 0xffffffffn, 2 /* ZPixmap */);
    if (!image) throw new Error("XGetImage failed for " + width + "x" + height + " at " + x + "," + y);
    try {
      const bytesPerLine = read.i32(image, 44);
      const bitsPerPixel = read.i32(image, 48);
      const byteOrder = read.i32(image, 24); // 0 = LSBFirst, 1 = MSBFirst
      const redMask = read.u64(image, 56);
      const greenMask = read.u64(image, 64);
      const blueMask = read.u64(image, 72);
      const data = read.ptr(image, 16);
      if (bitsPerPixel !== 24 && bitsPerPixel !== 32) {
        throw new Error("Unsupported XImage pixel size " + bitsPerPixel + " bpp");
      }
      const bytesPerPixel = bitsPerPixel / 8;
      const raw = new Uint8Array(toArrayBuffer(data, 0, bytesPerLine * height));
      const channels: Array<{ mask: bigint; shift: number; max: number }> = [redMask, greenMask, blueMask].map((mask) => {
        const shift = trailingZeros(mask);
        const max = Number(mask >> BigInt(shift));
        return { mask, shift, max };
      });
      const rgba = new Uint8Array(width * height * 4);
      for (let py = 0; py < height; py++) {
        const row = py * bytesPerLine;
        for (let px = 0; px < width; px++) {
          const offset = row + px * bytesPerPixel;
          let pixel: number;
          if (byteOrder === 0) {
            pixel = raw[offset] | (raw[offset + 1] << 8) | (raw[offset + 2] << 16);
            if (bytesPerPixel === 4) pixel = (pixel | (raw[offset + 3] << 24)) >>> 0;
          } else {
            pixel = bytesPerPixel === 4
              ? ((raw[offset] << 24) | (raw[offset + 1] << 16) | (raw[offset + 2] << 8) | raw[offset + 3]) >>> 0
              : ((raw[offset] << 16) | (raw[offset + 1] << 8) | raw[offset + 2]) >>> 0;
          }
          const target = (py * width + px) * 4;
          for (let channel = 0; channel < 3; channel++) {
            const { mask, shift, max } = channels[channel];
            const value = (BigInt(pixel) & mask) >> BigInt(shift);
            rgba[target + channel] = max === 255 ? Number(value) : Math.round((Number(value) * 255) / max);
          }
          rgba[target + 3] = 255;
        }
      }
      return { width, height, rgba };
    } finally {
      api.XDestroyImage(image);
    }
  } finally {
    api.XCloseDisplay(display);
  }
}

export function linuxClick(title: string, x: number, y: number): void {
  const id = linuxWindowId(title);
  if (!id) throw new Error("No real window titled " + JSON.stringify(title) + " was found");
  xdotool(["mousemove", "--window", String(id), String(Math.round(x)), String(Math.round(y)), "click", "1"]);
}

export function linuxKey(title: string, key: string): void {
  const id = linuxWindowId(title);
  if (!id) throw new Error("No real window titled " + JSON.stringify(title) + " was found");
  xdotool(["windowfocus", "--sync", String(id)], true);
  xdotool(["key", "--clearmodifiers", "--window", String(id), key]);
}

export function linuxTypeText(title: string, text: string): void {
  const id = linuxWindowId(title);
  if (!id) throw new Error("No real window titled " + JSON.stringify(title) + " was found");
  xdotool(["windowfocus", "--sync", String(id)], true);
  xdotool(["type", "--window", String(id), "--delay", "30", text]);
}

/* ------------------------------------------------------------------ */
/* Cross-platform window helpers                                       */
/* ------------------------------------------------------------------ */

/**
 * Waits until the real OS window with this title exists (HollowWindow class
 * on Windows, a named X11 window on Linux). Returns an opaque handle.
 */
export async function waitForNativeWindow(title: string, timeoutMs = 6000): Promise<number> {
  return waitFor(
    () => (IS_WINDOWS ? windowsWindowHandle(title) : linuxWindowId(title)),
    "native window " + JSON.stringify(title),
    timeoutMs,
  );
}

/** Captures the current client-area pixels of the visible window. */
export function captureWindowClient(title: string): Capture {
  if (IS_WINDOWS) {
    const hwnd = requireWin32Window(title);
    return windowsCaptureClient(hwnd);
  }
  const id = linuxWindowId(title);
  if (!id) throw new Error("No real window titled " + JSON.stringify(title) + " was found");
  const geometry = linuxWindowGeometry(id);
  return linuxCaptureAt(geometry.x, geometry.y, geometry.width, geometry.height);
}

/** Physical client size and display scale of the real window. */
export async function physicalClientSize(title: string): Promise<{ width: number; height: number; scale: number }> {
  if (IS_WINDOWS) {
    const hwnd = await waitForNativeWindow(title);
    const rect = new Int32Array(4);
    if (!win32().user32.symbols.GetClientRect(ptrArg(hwnd), ptr(rect))) throw new Error("GetClientRect failed");
    return { width: rect[2], height: rect[3], scale: await displayScale() };
  }
  const id = await waitForNativeWindow(title);
  const geometry = linuxWindowGeometry(id);
  return { width: geometry.width, height: geometry.height, scale: await displayScale() };
}

export async function displayScale(): Promise<number> {
  const { getDisplayScale } = await import("../../runtime/display");
  try {
    return (await getDisplayScale()) || 1;
  } catch {
    return 1;
  }
}

export async function clickWindow(title: string, x: number, y: number): Promise<void> {
  if (IS_WINDOWS) {
    windowsClick(title, x, y, await displayScale());
  } else {
    linuxClick(title, x, y);
  }
}

export async function pressKey(title: string, key: "Enter" | "Tab"): Promise<void> {
  if (IS_WINDOWS) {
    windowsKey(title, key === "Enter" ? 0x0d : 0x09);
  } else {
    linuxKey(title, key === "Enter" ? "Return" : "Tab");
  }
}

export async function typeText(title: string, text: string): Promise<void> {
  if (IS_WINDOWS) windowsTypeText(title, text);
  else linuxTypeText(title, text);
}

/** Brings the window to the front before screen capture. */
export async function focusWindowForCapture(title: string): Promise<number> {
  const handle = await waitForNativeWindow(title);
  if (IS_WINDOWS) windowsBringToFront(handle);
  else xdotool(["windowactivate", "--sync", String(handle)], true);
  await sleep(150);
  return handle;
}

/**
 * Polls screen captures until two consecutive captures are identical and
 * not a single uniform colour, i.e. the window has painted its content.
 */
export async function capturePaintedWindow(title: string, timeoutMs = 8000): Promise<Capture> {
  await focusWindowForCapture(title);
  let previous: Capture | null = null;
  let lastError: unknown = null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await sleep(80);
      const capture = captureWindowClient(title);
      lastError = null;
      if (previous && previous.width === capture.width && previous.height === capture.height && samePixels(previous, capture)) {
        if (!isUniform(capture)) return capture;
      }
      previous = capture;
    } catch (error) {
      lastError = error;
      previous = null;
    }
  }
  throw new Error(
    "Timed out waiting for a painted window " + JSON.stringify(title) +
      (lastError ? " (last error: " + (lastError instanceof Error ? lastError.message : String(lastError)) + ")" : ""),
  );
}

function isUniform(capture: Capture): boolean {
  const { rgba } = capture;
  if (rgba.length < 8) return true;
  const r = rgba[0], g = rgba[1], b = rgba[2];
  for (let i = 4; i < rgba.length; i += 4) {
    if (rgba[i] !== r || rgba[i + 1] !== g || rgba[i + 2] !== b) return false;
  }
  return true;
}

function samePixels(a: Capture, b: Capture): boolean {
  if (a.rgba.length !== b.rgba.length) return false;
  for (let i = 0; i < a.rgba.length; i++) if (a.rgba[i] !== b.rgba[i]) return false;
  return true;
}
