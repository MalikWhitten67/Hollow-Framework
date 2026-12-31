/**
 * Platform integrations: native file dialogs, system notifications and the
 * system tray. Dialogs and notifications are implemented by the Windows, Linux
 * and macOS backends; the system tray is available on Windows, Linux and macOS.
 * Android uses the asynchronous document picker (hollow_pick_file_async) and
 * the shared queue in hollow_poll_pick_result(). Unsupported backends return
 * the unavailable result (0) so callers degrade gracefully.
 */
import { getHollowHost, getHollowHostOrNull, type HollowNative } from "./host";
import { initNative } from "./native";

/** One entry in a native file dialog's file-type dropdown. */
export interface FileDialogFilter {
  /** Label shown in the dialog's file-type list, e.g. "Images". */
  name: string;
  /** Extensions without dots, e.g. ["png", "jpg"], or ["*"] for all files. */
  extensions: string[];
}

export interface OpenFileDialogOptions {
  /** Dialog window title. Omit to keep the system default. */
  title?: string;
  /** File-type filters shown in the dialog. Omit to show all files. */
  filters?: FileDialogFilter[];
}

export interface SaveFileDialogOptions {
  /** Dialog window title. Omit to keep the system default. */
  title?: string;
  /** Suggested file name shown in the name field. */
  defaultName?: string;
  /** File-type filters shown in the dialog. Omit to show all files. */
  filters?: FileDialogFilter[];
}

function serializeFilter(filter: FileDialogFilter): string | null {
  const name = filter.name.trim().replace(/\|/g, " ");
  const patterns: string[] = [];
  for (const raw of filter.extensions) {
    let ext = raw.trim().toLowerCase();
    if (!ext || ext.includes("|")) continue;
    if (ext.startsWith("*.")) ext = ext.slice(2);
    else if (ext.startsWith(".")) ext = ext.slice(1);
    if (!ext) continue;
    patterns.push("*." + ext);
  }
  if (!name || patterns.length === 0) return null;
  return name + "|" + patterns.join(";");
}

/**
 * Serializes filters into the native ABI's "Label|*.ext;*.ext|Label2|*.*"
 * format. Empty or all-invalid filters produce "" (the backend default).
 */
export function serializeFileDialogFilters(filters?: FileDialogFilter[]): string {
  if (!filters?.length) return "";
  const parts: string[] = [];
  for (const filter of filters) {
    const encoded = serializeFilter(filter);
    if (encoded) parts.push(encoded);
  }
  return parts.join("|");
}

function requireDialogPlatform(): void {
  const host = getHollowHost();
  if (host.platform !== "win32" && host.platform !== "linux" && host.platform !== "darwin") {
    throw new Error("Native file dialogs are implemented for Windows, Linux and macOS (Android uses the async picker).");
  }
}

function waitForPickResult(native: HollowNative): Promise<string | null> {
  return new Promise((resolve) => {
    const host = getHollowHost();
    const poll = () => {
      let value: string | number = 0;
      try {
        value = native.hollow_poll_pick_result ? native.hollow_poll_pick_result() : 0;
      } catch {
        value = -1;
      }
      if (typeof value === "string") {
        resolve(value);
        return;
      }
      if (value === -1) {
        resolve(null);
        return;
      }
      host.setTimeout(poll, 30);
    };
    poll();
  });
}

let pickQueue: Promise<unknown> = Promise.resolve();

function pickAsyncNative(
  mode: number,
  title: string,
  defaultName: string,
  filters?: FileDialogFilter[],
): Promise<string | null> {
  const serialized = serializeFileDialogFilters(filters);
  const run = async (): Promise<string | null> => {
    const native = await initNative();
    if (typeof native.hollow_pick_file_async !== "function") return null;
    let requestId = 0;
    try {
      requestId = native.hollow_pick_file_async(mode, title, serialized, defaultName);
    } catch {
      requestId = 0;
    }
    if (!requestId) return null;
    return await waitForPickResult(native);
  };
  // Native pickers are modal; serialize concurrent requests so each poll drains
  // its own result instead of racing for a shared queue entry.
  const next = pickQueue.then(run, run);
  pickQueue = next.then(() => undefined, () => undefined);
  return next;
}

/** Opens the system open-file dialog. Resolves the absolute path, or null if cancelled. */
export async function openFileDialog(options: OpenFileDialogOptions = {}): Promise<string | null> {
  const host = getHollowHost();
  if (host.platform === "android") {
    return pickAsyncNative(0, options.title ?? "", "", options.filters);
  }
  requireDialogPlatform();
  const native = await initNative();
  return native.hollow_open_file_dialog(
    options.title ?? "",
    serializeFileDialogFilters(options.filters),
  );
}

/** Opens the system save-file dialog. Resolves the absolute path, or null if cancelled. */
export async function saveFileDialog(options: SaveFileDialogOptions = {}): Promise<string | null> {
  const host = getHollowHost();
  if (host.platform === "android") {
    return pickAsyncNative(1, options.title ?? "", options.defaultName ?? "", options.filters);
  }
  requireDialogPlatform();
  const native = await initNative();
  return native.hollow_save_file_dialog(
    options.title ?? "",
    options.defaultName ?? "",
    serializeFileDialogFilters(options.filters),
  );
}

/** Opens the folder picker. Android returns a document-tree URI string. */
export async function pickFolderDialog(options: { title?: string } = {}): Promise<string | null> {
  const host = getHollowHost();
  if (host.platform === "android") {
    return pickAsyncNative(2, options.title ?? "", "");
  }
  requireDialogPlatform();
  const native = await initNative();
  if (typeof native.hollow_pick_folder !== "function") return null;
  return native.hollow_pick_folder();
}

/**
 * Shows a system notification. Resolves true when the notification was handed
 * to the OS, false on platforms without native notifications or when the OS
 * declines it (for example with notifications disabled). Linux sends it through
 * the freedesktop.org notification service on the D-Bus session bus.
 */
export async function showNotification(title: string, body = ""): Promise<boolean> {
  const host = getHollowHost();
  if (host.platform !== "win32" && host.platform !== "linux" && host.platform !== "darwin" && host.platform !== "android") return false;
  const native = await initNative();
  if (typeof native.hollow_notify !== "function") return false;
  return native.hollow_notify(title, body) !== 0;
}

/** Events delivered by the system tray icon. */
export type TrayEvent = "click" | "right-click" | "double-click" | "notification-click";

export type TrayEventListener = (event: TrayEvent) => void;

export interface TrayIconOptions {
  /** Hover tooltip shown by the operating system. */
  tooltip?: string;
  /** Absolute path to an .ico file; defaults to the application icon. */
  icon?: string;
}

const TRAY_EVENT_CODES: Record<number, TrayEvent> = {
  1: "click",
  2: "right-click",
  3: "double-click",
  4: "notification-click",
};

const trayListeners = new Set<TrayEventListener>();

/**
 * Shows (or updates) the system tray icon. Resolves true when the icon is
 * visible, false on platforms without tray support or when the OS rejects it.
 */
export async function showTrayIcon(options: TrayIconOptions = {}): Promise<boolean> {
  const host = getHollowHost();
  if (host.platform !== "win32" && host.platform !== "linux" && host.platform !== "darwin") return false;
  const native = await initNative();
  if (typeof native.hollow_tray_show !== "function") return false;
  return native.hollow_tray_show(options.tooltip ?? "", options.icon ?? "") !== 0;
}

/** Removes the system tray icon. Resolves even when no icon is visible. */
export async function hideTrayIcon(): Promise<void> {
  const host = getHollowHost();
  if (host.platform !== "win32" && host.platform !== "linux" && host.platform !== "darwin") return;
  const native = await initNative();
  native.hollow_tray_hide?.();
}

/**
 * Subscribes to system tray icon clicks. Tray events are drained by the
 * Hollow window's event loop and delivered on the next tick. Returns an
 * unsubscribe function.
 */
export function onTrayEvent(listener: TrayEventListener): () => void {
  trayListeners.add(listener);
  return () => {
    trayListeners.delete(listener);
  };
}

/** Drains queued native tray events and notifies registered listeners. */
export function pollTrayEvents(native: HollowNative): void {
  if (typeof native.hollow_tray_get_event !== "function") return;
  for (;;) {
    const code = native.hollow_tray_get_event();
    if (!code) break;
    const event = TRAY_EVENT_CODES[code];
    if (!event) continue;
    for (const listener of Array.from(trayListeners)) {
      try {
        listener(event);
      } catch (error) {
        try { console.error("[Hollow] Tray event handler failed:", error); } catch { /* no console */ }
      }
    }
  }
}

/**
 * Shows or hides the on-screen keyboard (Android IME). Resolves true when the
 * backend supports it; a no-op returning false on desktop backends.
 */
export async function setSoftKeyboard(visible: boolean): Promise<boolean> {
  const host = getHollowHostOrNull();
  if (!host || host.platform !== "android") return false;
  const native = await initNative();
  if (typeof native.hollow_set_soft_keyboard !== "function") return false;
  return native.hollow_set_soft_keyboard(visible ? 1 : 0) !== 0;
}

/** Fire-and-forget soft keyboard sync used by text inputs on focus/blur. */
export function syncSoftKeyboard(visible: boolean): void {
  void setSoftKeyboard(visible).catch(() => {});
}
