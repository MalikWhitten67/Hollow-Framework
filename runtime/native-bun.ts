import { dlopen, ptr } from "bun:ffi";
import { existsSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { HollowNative } from "./host";

type Native = ReturnType<typeof dlopen<typeof SCHEMA>>;

/** C ABI contract: keep these 133 symbols in sync with Core/hollow.h. */
const SCHEMA = {
  hollow_css_reset: { args: [], returns: "void" },
  hollow_css_clear_stylesheets: { args: [], returns: "void" },
  hollow_css_reset_tree: { args: [], returns: "void" },
  hollow_css_add_stylesheet: { args: ["cstring"], returns: "i32" },
  hollow_css_set_viewport: { args: ["f32","f32"], returns: "void" },
  hollow_css_begin_tree: { args: ["i32"], returns: "i32" },
  hollow_css_set_node: { args: ["i32","i32","cstring","cstring","cstring","cstring"], returns: "i32" },
  hollow_css_set_attribute: { args: ["i32","cstring","cstring"], returns: "i32" },
  hollow_css_set_text_content: { args: ["i32","i32"], returns: "i32" },
  hollow_css_compute: { args: [], returns: "i32" },
  hollow_css_get_node_count: { args: [], returns: "i32" },
  hollow_css_get_property: { args: ["i32","cstring","ptr","i32"], returns: "i32" },
  hollow_css_get_computed_style: { args: ["i32","ptr","i32"], returns: "i32" },
  hollow_css_get_applied_style: { args: ["i32","ptr","i32"], returns: "i32" },
  hollow_css_get_diagnostic: { args: ["ptr","i32"], returns: "i32" },
  hollow_create_window:       { args: ["i32", "i32"], returns: "i32" },
  hollow_poll_events:         { args: [], returns: "i32" },
  hollow_close_window:        { args: [], returns: "void" },
  hollow_set_fullscreen:      { args: ["i32"], returns: "i32" },
  hollow_is_fullscreen:       { args: [], returns: "i32" },
  hollow_clipboard_set_text:  { args: ["cstring"], returns: "i32" },
  hollow_clipboard_get_text:  { args: ["ptr", "i32"], returns: "i32" },
  hollow_clear_commands:      { args: [], returns: "void" },
  hollow_fill_rect:           { args: ["i32","i32","i32","i32","i32"], returns: "void" },
  hollow_fill_gradient_rect:  { args: ["i32","i32","i32","i32","i32","i32","i32"], returns: "void" },
  hollow_fill_round_rect:     { args: ["i32","i32","i32","i32","i32","i32","i32","i32"], returns: "void" },
  hollow_fill_shadow:         { args: ["i32","i32","i32","i32","i32","i32","i32","i32","i32","i32","i32"], returns: "void" },
  hollow_draw_text:           { args: ["i32","i32","cstring","i32","i32","i32"], returns: "void" },
  hollow_draw_image_file:     { args: ["i32","i32","i32","i32","cstring"], returns: "void" },
  hollow_request_redraw:      { args: [], returns: "void" },
  hollow_request_redraw_rect: { args: ["i32","i32","i32","i32"], returns: "void" },
  hollow_has_click:           { args: [], returns: "i32" },
  hollow_get_click_x:         { args: [], returns: "i32" },
  hollow_get_click_y:         { args: [], returns: "i32" },
  hollow_clear_click:         { args: [], returns: "void" },
  hollow_has_right_click:     { args: [], returns: "i32" },
  hollow_get_right_click_x:   { args: [], returns: "i32" },
  hollow_get_right_click_y:   { args: [], returns: "i32" },
  hollow_clear_right_click:   { args: [], returns: "void" },
  hollow_dropped_commands:    { args: [], returns: "i32" },
  hollow_get_scale_factor:    { args: [], returns: "f32" },
  hollow_get_client_size:     { args: ["ptr","ptr"], returns: "void" },
  hollow_consume_resized:     { args: [], returns: "i32" },
  hollow_measure_text:        { args: ["cstring","i32"], returns: "i32" },
  hollow_register_font:       { args: ["cstring","cstring"], returns: "i32" },
  hollow_set_font_family:     { args: ["cstring","i32"], returns: "void" },
  hollow_has_scroll:          { args: [], returns: "i32" },
  hollow_get_scroll_delta:    { args: [], returns: "i32" },
  hollow_get_scroll_x:        { args: [], returns: "i32" },
  hollow_get_scroll_y:        { args: [], returns: "i32" },
  hollow_set_clip:            { args: ["i32","i32","i32","i32"], returns: "void" },
  hollow_set_clip_round_rect: { args: ["i32","i32","i32","i32","i32"], returns: "void" },
  hollow_clear_clip:          { args: [], returns: "void" },
  hollow_set_transform:       { args: ["f32","f32","f32","f32","f32","f32"], returns: "void" },
  hollow_is_mouse_down:       { args: [], returns: "i32" },
  hollow_has_mouse_move:      { args: [], returns: "i32" },
  hollow_get_mouse_x:         { args: [], returns: "i32" },
  hollow_get_mouse_y:         { args: [], returns: "i32" },
  hollow_clear_mouse_move:    { args: [], returns: "void" },
  hollow_has_key_event:       { args: [], returns: "i32" },
  hollow_get_key_event_type:  { args: [], returns: "i32" },
  hollow_get_key_event_key_code: { args: [], returns: "i32" },
  hollow_get_key_event_modifiers: { args: [], returns: "i32" },
  hollow_get_key_event_repeat: { args: [], returns: "i32" },
  hollow_get_key_event_codepoint: { args: [], returns: "i32" },
  hollow_pop_key_event:       { args: [], returns: "void" },
  hollow_get_dropped_key_events: { args: [], returns: "i32" },
  hollow_get_client_width:  { args: [], returns: "i32" },
  hollow_get_client_height:  { args: [], returns: "i32" },
  hollow_set_cursor:          { args: ["i32"], returns: "void" },
  hollow_get_refresh_rate:    { args: [], returns: "i32" },
  hollow_pick_folder:         { args: ["ptr", "i32"], returns: "i32" },
  hollow_open_file_dialog:    { args: ["ptr", "i32", "cstring", "cstring"], returns: "i32" },
  hollow_save_file_dialog:    { args: ["ptr", "i32", "cstring", "cstring", "cstring"], returns: "i32" },
  hollow_notify:              { args: ["cstring", "cstring"], returns: "i32" },
  hollow_tray_show:           { args: ["cstring", "cstring"], returns: "i32" },
  hollow_tray_hide:           { args: [], returns: "void" },
  hollow_tray_get_event:      { args: [], returns: "i32" },
  hollow_media_create:        { args: ["i32", "cstring", "i32", "i32", "i32", "f32", "f32"], returns: "i32" },
  hollow_media_destroy:       { args: ["i32"], returns: "void" },
  hollow_media_play:          { args: ["i32"], returns: "void" },
  hollow_media_pause:         { args: ["i32"], returns: "void" },
  hollow_media_stop:          { args: ["i32"], returns: "void" },
  hollow_media_seek:          { args: ["i32", "f32"], returns: "void" },
  hollow_media_set_volume:    { args: ["i32", "f32"], returns: "void" },
  hollow_media_set_muted:     { args: ["i32", "i32"], returns: "void" },
  hollow_media_set_loop:      { args: ["i32", "i32"], returns: "void" },
  hollow_media_get_status:    { args: ["i32", "ptr", "i32"], returns: "i32" },
  hollow_media_draw:          { args: ["i32", "i32", "i32", "i32", "i32"], returns: "void" },
  hollow_create_window_ex:    { args: ["i32", "i32", "cstring", "i32", "i32", "i32"], returns: "i32" },
  hollow_window_select:       { args: ["i32"], returns: "i32" },
  hollow_window_get_id:       { args: [], returns: "i32" },
  hollow_window_list:         { args: ["ptr", "i32"], returns: "i32" },
  hollow_window_set_title:    { args: ["cstring"], returns: "void" },
  hollow_window_get_title:    { args: ["ptr", "i32"], returns: "i32" },
  hollow_window_set_size:     { args: ["i32", "i32"], returns: "void" },
  hollow_window_get_size:     { args: ["ptr", "ptr"], returns: "void" },
  hollow_window_set_position: { args: ["i32", "i32"], returns: "void" },
  hollow_window_get_position: { args: ["ptr", "ptr"], returns: "void" },
  hollow_window_center:       { args: [], returns: "void" },
  hollow_window_set_min_size: { args: ["i32", "i32"], returns: "void" },
  hollow_window_set_max_size: { args: ["i32", "i32"], returns: "void" },
  hollow_window_maximize:     { args: [], returns: "void" },
  hollow_window_unmaximize:   { args: [], returns: "void" },
  hollow_window_minimize:     { args: [], returns: "void" },
  hollow_window_restore:      { args: [], returns: "void" },
  hollow_window_is_maximized: { args: [], returns: "i32" },
  hollow_window_is_minimized: { args: [], returns: "i32" },
  hollow_poll_lifecycle_event: { args: [], returns: "i32" },
  hollow_enable_file_drop:    { args: ["i32"], returns: "void" },
  hollow_drop_event_count:    { args: [], returns: "i32" },
  hollow_drop_file_count:     { args: [], returns: "i32" },
  hollow_get_drop_file:       { args: ["i32", "ptr", "i32"], returns: "i32" },
  hollow_get_drop_position:   { args: ["ptr", "ptr"], returns: "void" },
  hollow_drop_event_pop:      { args: [], returns: "void" },
  hollow_poll_url:            { args: ["ptr", "i32"], returns: "i32" },
  hollow_clipboard_get_image: { args: ["ptr", "ptr", "ptr", "i32"], returns: "i32" },
  hollow_clipboard_set_image: { args: ["i32", "i32", "ptr"], returns: "i32" },
  hollow_pick_file_async:     { args: ["i32", "cstring", "cstring", "cstring"], returns: "i32" },
  hollow_poll_pick_result:    { args: ["ptr", "i32"], returns: "i32" },
  hollow_get_system_theme:    { args: [], returns: "i32" },
  hollow_poll_appearance_event: { args: [], returns: "i32" },
  hollow_set_soft_keyboard:   { args: ["i32"], returns: "i32" },
  hollow_set_back_handler:    { args: ["i32"], returns: "i32" },
  hollow_list_monitors:       { args: ["ptr", "i32"], returns: "i32" },
  hollow_native_module_load:  { args: ["cstring", "cstring"], returns: "i32" },
  hollow_native_module_call:  { args: ["i32", "cstring", "cstring", "ptr", "i32"], returns: "i32" },
  hollow_native_module_unload: { args: ["i32"], returns: "void" },
  hollow_get_text_scale:      { args: [], returns: "f32" },
  hollow_get_high_contrast:   { args: [], returns: "i32" },
  hollow_a11y_set_tree:       { args: ["cstring"], returns: "i32" },
  hollow_a11y_announce:       { args: ["cstring", "i32"], returns: "i32" },
  hollow_a11y_poll_action:    { args: ["ptr", "i32"], returns: "i32" },
} as const;

/** Map platform + arch to the compiled native library filename. */
function platformLibName(): string {
  const plat = process.platform;
  const arch = process.arch;

  if (plat === "win32") {
    // built by `bun run build` into Core/build/hollow.dll
    return "hollow.dll";
  }
  if (plat === "linux") {
    if (arch === "arm64") return "libhollow-linux-aarch64.so";
    return "libhollow-linux-x86_64.so";
  }
  if (plat === "darwin") {
    if (arch === "arm64") return "libhollow-darwin-arm64.dylib";
    return "libhollow-darwin-x64.dylib";
  }
  throw new Error(`Hollow: unsupported platform ${plat} (${arch})`);
}

function candidatePaths(): string[] {
  const out: string[] = [];
  const lib = platformLibName();

  // 1. explicit override
  if (process.env.HOLLOW_LIB) out.push(process.env.HOLLOW_LIB);
  if (process.env.HOLLOW_DLL) out.push(process.env.HOLLOW_DLL);

  // 2. next to native-bun.ts / runtime
  out.push(resolve(import.meta.dir, lib));
  out.push(resolve(import.meta.dir, "..", lib));

  // 3. Core/build output
  out.push(resolve(process.cwd(), "Core", "build", lib));
  out.push(resolve(process.cwd(), "Core", "win32", lib));
  out.push(resolve(process.cwd(), "Core", "linux", lib));
  out.push(resolve(process.cwd(), "Core", "macos", lib));

  // 4. project root / dist / native
  out.push(resolve(process.cwd(), lib));
  out.push(resolve(process.cwd(), "dist", lib));
  out.push(resolve(process.cwd(), "native", lib));

  return out;
}

/** FNV-1a over the library bytes; used to key the extraction cache by content. */
function contentKey(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16).padStart(8, "0")}-${bytes.length.toString(16)}`;
}

/** Per-user cache directory for libraries extracted from a compiled executable. */
function nativeCacheRoot(): string {
  const plat = process.platform;
  const home = process.env.HOME || process.env.USERPROFILE || homedir();
  if (plat === "win32") {
    const base = process.env.LOCALAPPDATA || (home ? join(home, "AppData", "Local") : "");
    if (base) return join(base, "Hollow", "native");
  } else if (plat === "darwin") {
    if (home) return join(home, "Library", "Caches", "hollow", "native");
  } else {
    const base = process.env.XDG_CACHE_HOME || (home ? join(home, ".cache") : "");
    if (base) return join(base, "hollow", "native");
  }
  return join(tmpdir(), "hollow", "native");
}

async function writeIfMissing(outPath: string, bytes: Uint8Array): Promise<void> {
  if (existsSync(outPath)) return;
  mkdirSync(resolve(outPath, ".."), { recursive: true });
  const tmp = `${outPath}.${process.pid}.tmp`;
  await Bun.write(tmp, bytes);
  try {
    renameSync(tmp, outPath);
  } catch (error) {
    // Another process may have extracted the same library first.
    if (existsSync(outPath)) {
      try {
        unlinkSync(tmp);
      } catch {}
      return;
    }
    try {
      unlinkSync(tmp);
    } catch {}
    throw error;
  }
}

/**
 * Extracts the native backend embedded in a `bun build --compile` executable.
 *
 * Bun renames `with { type: "file" }` assets to `<stem>-<hash><ext>`
 * (for example `libhollow-linux-x86_64-cf1g41q9.so`), so the asset is matched
 * loosely and stored under a content-keyed cache directory. That way a new
 * build never reuses a stale copy, and the extracted file is per-user rather
 * than a shared, world-writable temp path.
 */
async function extractEmbedded(): Promise<string | null> {
  const files = Bun.embeddedFiles;
  if (!files?.length) return null;
  const lib = platformLibName();
  const dot = lib.lastIndexOf(".");
  const stem = dot > 0 ? lib.slice(0, dot) : lib;
  const ext = dot > 0 ? lib.slice(dot) : "";
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hashed = new RegExp(`^${escape(stem)}-[a-z0-9]+${escape(ext)}$`, "i");

  const asset =
    files.find((f: any) => f.name === lib || f.name.endsWith("/" + lib)) ??
    files.find((f: any) => hashed.test(f.name)) ??
    files.find((f: any) => {
      const name = f.name.toLowerCase();
      return name.includes("hollow") && name.endsWith(ext.toLowerCase());
    });
  if (!asset) return null;

  const bytes = new Uint8Array(await asset.arrayBuffer());
  const key = contentKey(bytes);

  try {
    const cached = join(nativeCacheRoot(), key, lib);
    await writeIfMissing(cached, bytes);
    return cached;
  } catch {
    // Cache directory not writable: fall back to the temp directory.
    try {
      const fallback = join(tmpdir(), "hollow-native", key, lib);
      await writeIfMissing(fallback, bytes);
      return fallback;
    } catch {
      return null;
    }
  }
}

function findOnDisk(): string | null {
  for (const p of candidatePaths()) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

async function resolveLibPath(): Promise<string> {
  const embedded = await extractEmbedded();
  if (embedded) return embedded;

  const disk = findOnDisk();
  if (disk) return disk;

  const lib = platformLibName();
  throw new Error(
    [
      `Could not locate Hollow native library (${lib}) for ${process.platform}-${process.arch}.`,
      "Tried:",
      ...candidatePaths().map(p => `  - ${p}`),
      "",
      "Build it first:",
      process.platform === "win32" || process.platform === "linux" || process.platform === "darwin"
        ? "  bun run build"
        : "  (prebuilt backends are provided for Windows, Linux and macOS only)",
    ].join("\n")
  );
}

function decode(buffer: Buffer, length?: number): string {
  if (length === undefined) {
    const end = buffer.indexOf(0);
    return buffer.toString("utf8", 0, end < 0 ? buffer.length : end);
  }
  return buffer.toString("utf8", 0, Math.max(0, Math.min(length, buffer.length)));
}

/** Wraps raw FFI symbols so pointer/buffer calls become JS strings. */
function toHollowNative(lib: Native): HollowNative {
  const s = lib.symbols as any;
  const flat: Record<string, (...args: any[]) => any> = {};
  for (const key of Object.keys(s)) {
    flat[key] = (...args: any[]) => s[key](...args);
  }

  flat.hollow_css_get_property = (node: number, property: string): string | null => {
    const buffer = Buffer.alloc(256);
    const found = s.hollow_css_get_property(node, property, ptr(buffer), buffer.length);
    return found ? decode(buffer) : null;
  };
  flat.hollow_css_get_computed_style = (node: number): string => {
    const buffer = Buffer.allocUnsafe(65536);
    const length = s.hollow_css_get_computed_style(node, ptr(buffer), buffer.length);
    return length > 0 ? decode(buffer, length) : "";
  };
  flat.hollow_css_get_applied_style = (node: number): string => {
    const buffer = Buffer.allocUnsafe(8192);
    const length = s.hollow_css_get_applied_style(node, ptr(buffer), buffer.length);
    return length > 0 ? decode(buffer, length) : "";
  };
  flat.hollow_css_get_diagnostic = (): string => {
    const buffer = Buffer.alloc(512);
    s.hollow_css_get_diagnostic(ptr(buffer), buffer.length);
    return decode(buffer);
  };
  flat.hollow_clipboard_get_text = (): string | null => {
    const probe = Buffer.alloc(1);
    const required = s.hollow_clipboard_get_text(ptr(probe), 0);
    if (required <= 0) return null;
    const buffer = Buffer.alloc(required);
    const written = s.hollow_clipboard_get_text(ptr(buffer), buffer.length);
    if (written <= 0 || written > buffer.length) return null;
    return buffer.toString("utf8", 0, Math.max(0, written - 1));
  };
  flat.hollow_pick_folder = (): string | null => {
    const buffer = Buffer.alloc(32768);
    const ok = s.hollow_pick_folder(ptr(buffer), buffer.length);
    if (!ok) return null;
    return decode(buffer);
  };
  flat.hollow_open_file_dialog = (title: string, filters: string): string | null => {
    const buffer = Buffer.alloc(32768);
    const ok = s.hollow_open_file_dialog(ptr(buffer), buffer.length, title, filters);
    if (!ok) return null;
    return decode(buffer);
  };
  flat.hollow_save_file_dialog = (title: string, defaultName: string, filters: string): string | null => {
    const buffer = Buffer.alloc(32768);
    const ok = s.hollow_save_file_dialog(ptr(buffer), buffer.length, title, defaultName, filters);
    if (!ok) return null;
    return decode(buffer);
  };
  flat.hollow_media_get_status = (id: number): string | null => {
    const buffer = Buffer.alloc(2048);
    const ok = s.hollow_media_get_status(id, ptr(buffer), buffer.length);
    return ok ? decode(buffer) : null;
  };
  flat.hollow_window_list = (capacity = 64): number[] => {
    const cap = Math.max(1, Math.floor(capacity || 64));
    const total = s.hollow_window_list(null, 0);
    const count = Math.max(0, Math.min(total, cap));
    if (count === 0) return [];
    const buffer = new Int32Array(count);
    const written = s.hollow_window_list(ptr(buffer), count);
    const ids: number[] = [];
    for (let i = 0; i < Math.min(count, written); i++) ids.push(buffer[i]);
    return ids;
  };
  flat.hollow_window_get_title = (): string => {
    const probe = Buffer.alloc(1);
    const required = s.hollow_window_get_title(ptr(probe), 0);
    if (required <= 0) return "";
    const buffer = Buffer.alloc(required);
    s.hollow_window_get_title(ptr(buffer), buffer.length);
    return buffer.toString("utf8", 0, Math.max(0, required - 1));
  };
  flat.hollow_window_get_size = (): { width: number; height: number } => {
    const width = new Int32Array(1);
    const height = new Int32Array(1);
    s.hollow_window_get_size(ptr(width), ptr(height));
    return { width: width[0], height: height[0] };
  };
  flat.hollow_window_get_position = (): { x: number; y: number } => {
    const x = new Int32Array(1);
    const y = new Int32Array(1);
    s.hollow_window_get_position(ptr(x), ptr(y));
    return { x: x[0], y: y[0] };
  };
  flat.hollow_get_drop_file = (index: number): string | null => {
    const probe = Buffer.alloc(1);
    const required = s.hollow_get_drop_file(index, ptr(probe), 0);
    if (required < 0) return null;
    const buffer = Buffer.alloc(required + 1);
    const written = s.hollow_get_drop_file(index, ptr(buffer), buffer.length);
    if (written < 0) return null;
    return buffer.toString("utf8", 0, Math.min(written, buffer.length));
  };
  flat.hollow_get_drop_position = (): { x: number; y: number } => {
    const x = new Int32Array(1);
    const y = new Int32Array(1);
    s.hollow_get_drop_position(ptr(x), ptr(y));
    return { x: x[0], y: y[0] };
  };
  flat.hollow_poll_url = (): string | null => {
    const probe = Buffer.alloc(1);
    const required = s.hollow_poll_url(ptr(probe), 0);
    if (required <= 0) return null;
    const buffer = Buffer.alloc(required);
    const written = s.hollow_poll_url(ptr(buffer), buffer.length);
    if (written <= 0) return null;
    return buffer.toString("utf8", 0, Math.max(0, written - 1));
  };
  flat.hollow_clipboard_get_image = (): { width: number; height: number; rgba: Uint8Array } | null => {
    const width = new Int32Array(1);
    const height = new Int32Array(1);
    const required = s.hollow_clipboard_get_image(ptr(width), ptr(height), null, 0);
    if (required <= 0 || width[0] <= 0 || height[0] <= 0) return null;
    const buffer = Buffer.alloc(required);
    const written = s.hollow_clipboard_get_image(ptr(width), ptr(height), ptr(buffer), required);
    if (written <= 0) return null;
    const rgba = new Uint8Array(written);
    rgba.set(buffer.subarray(0, written));
    return { width: width[0], height: height[0], rgba };
  };
  flat.hollow_clipboard_set_image = (width: number, height: number, rgba: Uint8Array): number => {
    const bytes = rgba instanceof Uint8Array ? rgba : new Uint8Array(rgba as ArrayBufferLike);
    if (width <= 0 || height <= 0 || bytes.length < width * height * 4) return 0;
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return s.hollow_clipboard_set_image(width, height, ptr(buffer));
  };

  flat.hollow_pick_file_async = (mode: number, title: string, filters: string, defaultName: string): number => {
    return s.hollow_pick_file_async(mode, title, filters, defaultName);
  };
  flat.hollow_poll_pick_result = (): string | number => {
    const required = s.hollow_poll_pick_result(null, 0);
    if (required === 0) return 0;
    if (required < 0) return -1;
    if (required > 65536) return -1;
    const buffer = Buffer.alloc(required);
    const result = s.hollow_poll_pick_result(ptr(buffer), buffer.length);
    if (result === 1) return buffer.toString("utf8", 0, Math.max(0, required - 1));
    return result;
  };
  flat.hollow_list_monitors = (): string => {
    const probe = Buffer.alloc(1);
    const required = s.hollow_list_monitors(ptr(probe), 0);
    if (required <= 1) {
      const tiny = Buffer.alloc(1);
      s.hollow_list_monitors(ptr(tiny), tiny.length);
      return "[]";
    }
    const buffer = Buffer.alloc(required);
    const written = s.hollow_list_monitors(ptr(buffer), buffer.length);
    if (written <= 1) return "[]";
    return buffer.toString("utf8", 0, Math.max(0, Math.min(written, buffer.length) - 1));
  };
  flat.hollow_a11y_poll_action = (): string | null => {
    const required = s.hollow_a11y_poll_action(null, 0);
    if (required <= 0) return null;
    if (required > 1024 * 1024) return null;
    const buffer = Buffer.alloc(required);
    const result = s.hollow_a11y_poll_action(ptr(buffer), buffer.length);
    if (result !== 1) return null;
    return buffer.toString("utf8", 0, Math.max(0, required - 1));
  };
  flat.hollow_native_module_call = (handle: number, method: string, argsJson: string): string | null => {
    // Plugin methods can have side effects, so call once with a generous buffer
    // instead of probing with capacity 0 (which would invoke the method twice).
    let size = 64 * 1024;
    for (let attempt = 0; attempt < 3; attempt++) {
      const buffer = Buffer.alloc(size);
      const written = s.hollow_native_module_call(handle, method, argsJson, ptr(buffer), buffer.length);
      if (written <= 0) return null;
      if (written <= size) return buffer.toString("utf8", 0, Math.min(written, buffer.length) - 1);
      size = written;
    }
    return null;
  };

  return flat as unknown as HollowNative;
}

let native: HollowNative | null = null;
let loading: Promise<HollowNative> | null = null;

export function loadBunNative(): Promise<HollowNative> {
  if (native) return Promise.resolve(native);
  if (loading) return loading;

  loading = (async () => {
    const libPath = await resolveLibPath();
    const lib = dlopen(libPath, SCHEMA as any) as Native;
    native = toHollowNative(lib);
    return native;
  })();

  return loading.finally(() => {
    loading = null;
  });
}
