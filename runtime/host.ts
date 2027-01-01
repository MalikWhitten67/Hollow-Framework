/**
 * Host boundary for Hollow's shared TypeScript runtime.
 *
 * Bun registers its FFI-backed host in host-bun.ts. The embedded QuickJS
 * runtime registers its C-backed host in host-quickjs.ts. Shared runtime
 * modules must not import Bun or Node APIs directly.
 */

/** JS-friendly view of the native ABI. Buffer-based C calls return strings. */
export interface HollowNative {
  // CSS engine
  hollow_css_reset(): void;
  hollow_css_clear_stylesheets(): void;
  hollow_css_reset_tree(): void;
  hollow_css_add_stylesheet(source: string): number;
  hollow_css_set_viewport(width: number, height: number): void;
  hollow_css_begin_tree(count: number): number;
  hollow_css_set_node(index: number, parent: number, tag: string, id: string, classes: string, inlineStyle: string): number;
  hollow_css_set_attribute(index: number, name: string, value: string): number;
  hollow_css_set_text_content(index: number, hasText: number): number;
  hollow_css_compute(): number;
  hollow_css_get_node_count(): number;
  hollow_css_get_property(node: number, property: string): string | null;
  hollow_css_get_computed_style(node: number): string;
  hollow_css_get_applied_style(node: number): string;
  hollow_css_get_diagnostic(): string;

  // Window and lifecycle
  hollow_create_window(width: number, height: number): number;
  hollow_poll_events(): number;
  hollow_close_window(): void;
  hollow_create_window_ex(width: number, height: number, title: string, x: number, y: number, flags: number): number;
  hollow_window_select(id: number): number;
  hollow_window_get_id(): number;
  hollow_window_list(capacity: number): number[];
  hollow_window_set_title(title: string): void;
  hollow_window_get_title(): string;
  hollow_window_set_size(width: number, height: number): void;
  hollow_window_get_size(): { width: number; height: number };
  hollow_window_set_position(x: number, y: number): void;
  hollow_window_get_position(): { x: number; y: number };
  hollow_window_center(): void;
  hollow_window_set_min_size(width: number, height: number): void;
  hollow_window_set_max_size(width: number, height: number): void;
  hollow_window_maximize(): void;
  hollow_window_unmaximize(): void;
  hollow_window_minimize(): void;
  hollow_window_restore(): void;
  hollow_window_is_maximized(): number;
  hollow_window_is_minimized(): number;
  hollow_poll_lifecycle_event(): number;
  hollow_enable_file_drop(enabled: number): void;
  hollow_drop_event_count(): number;
  hollow_drop_file_count(): number;
  hollow_get_drop_file(index: number): string | null;
  hollow_get_drop_position(): { x: number; y: number };
  hollow_drop_event_pop(): void;
  hollow_poll_url(): string | null;
  hollow_clipboard_get_image(): { width: number; height: number; rgba: Uint8Array } | null;
  hollow_clipboard_set_image(width: number, height: number, rgba: Uint8Array): number;
  hollow_set_fullscreen(fullscreen: number): number;
  hollow_is_fullscreen(): number;
  hollow_get_client_width(): number;
  hollow_get_client_height(): number;
  hollow_consume_resized(): number;
  hollow_request_redraw(): void;
  hollow_request_redraw_rect(x: number, y: number, w: number, h: number): void;
  hollow_get_scale_factor(): number;
  hollow_get_refresh_rate(): number;
  hollow_set_cursor(type: number): void;

  // Clipboard, picker and file dialogs
  hollow_clipboard_set_text(text: string): number;
  hollow_clipboard_get_text(): string | null;
  hollow_pick_folder(): string | null;
  hollow_open_file_dialog(title: string, filters: string): string | null;
  hollow_save_file_dialog(title: string, defaultName: string, filters: string): string | null;

  // Notifications and system tray
  hollow_notify(title: string, body: string): number;
  hollow_tray_show(tooltip: string, iconPath: string): number;
  hollow_tray_hide(): void;
  hollow_tray_get_event(): number;

  // Async picker, appearance, keyboards, Back button, monitors, native modules
  hollow_pick_file_async(mode: number, title: string, filters: string, defaultName: string): number;
  hollow_poll_pick_result(): string | number;
  hollow_get_system_theme(): number;
  hollow_poll_appearance_event(): number;
  hollow_set_soft_keyboard(visible: number): number;
  hollow_set_back_handler(enabled: number): number;
  hollow_list_monitors(): string;
  hollow_native_module_load(path: string, name: string): number;
  hollow_native_module_call(handle: number, method: string, argsJson: string): string | null;
  hollow_native_module_unload(handle: number): void;

  // Native media playback
  hollow_media_create(kind: number, src: string, autoPlay: number, loop: number, muted: number, volume: number, startTime: number): number;
  hollow_media_destroy(id: number): void;
  hollow_media_play(id: number): void;
  hollow_media_pause(id: number): void;
  hollow_media_stop(id: number): void;
  hollow_media_seek(id: number, seconds: number): void;
  hollow_media_set_volume(id: number, volume: number): void;
  hollow_media_set_muted(id: number, muted: number): void;
  hollow_media_set_loop(id: number, loop: number): void;
  hollow_media_get_status(id: number): string | null;
  hollow_media_draw(id: number, x: number, y: number, w: number, h: number): void;

  // Accessibility (text scale, high contrast, UIA/AT-SPI tree, announcements, actions)
  hollow_get_text_scale(): number;
  hollow_get_high_contrast(): number;
  hollow_a11y_set_tree(tree: string): number;
  hollow_a11y_announce(text: string, priority: number): number;
  hollow_a11y_poll_action(): string | null;

  // Command queue
  hollow_clear_commands(): void;
  hollow_dropped_commands(): number;
  hollow_set_clip(x: number, y: number, w: number, h: number): void;
  hollow_set_clip_round_rect(x: number, y: number, w: number, h: number, radius: number): void;
  hollow_clear_clip(): void;
  hollow_set_transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  hollow_fill_rect(x: number, y: number, w: number, h: number, color: number): void;
  hollow_fill_gradient_rect(x: number, y: number, w: number, h: number, from: number, to: number, vertical: number): void;
  hollow_fill_round_rect(x: number, y: number, w: number, h: number, color: number, radius: number, borderWidth: number, borderColor: number): void;
  hollow_fill_shadow(x: number, y: number, w: number, h: number, radius: number, color: number, blur: number, dx: number, dy: number, spread: number, inset: number): void;
  hollow_draw_text(x: number, y: number, text: string, fontSize: number, color: number, maxWidth: number): void;
  hollow_draw_image_file(x: number, y: number, w: number, h: number, path: string): void;
  hollow_measure_text(text: string, fontSize: number): number;
  hollow_register_font(family: string, path: string): number;
  hollow_set_font_family(families: string, weight: number): void;

  // Pointer / scroll input
  hollow_has_click(): number;
  hollow_get_click_x(): number;
  hollow_get_click_y(): number;
  hollow_clear_click(): void;
  hollow_has_right_click(): number;
  hollow_get_right_click_x(): number;
  hollow_get_right_click_y(): number;
  hollow_clear_right_click(): void;
  hollow_is_mouse_down(): number;
  hollow_has_mouse_move(): number;
  hollow_get_mouse_x(): number;
  hollow_get_mouse_y(): number;
  hollow_clear_mouse_move(): void;
  hollow_has_scroll(): number;
  hollow_get_scroll_delta(): number;
  hollow_get_scroll_x(): number;
  hollow_get_scroll_y(): number;

  // Keyboard input
  hollow_has_key_event(): number;
  hollow_get_key_event_type(): number;
  hollow_get_key_event_key_code(): number;
  hollow_get_key_event_modifiers(): number;
  hollow_get_key_event_repeat(): number;
  hollow_get_key_event_codepoint(): number;
  hollow_pop_key_event(): void;
  hollow_get_dropped_key_events(): number;
}

export type MediaKind = "audio" | "video";

export type MediaPlaybackState = "idle" | "loading" | "playing" | "paused" | "stopped" | "ended" | "error";

/** Snapshot of a media player's state, delivered to subscribers and getStatus(). */
export interface MediaStatus {
  kind: MediaKind;
  src: string;
  state: MediaPlaybackState;
  /** Current playback position in seconds. */
  position: number;
  /** Total duration in seconds; 0 when the host could not determine it. */
  duration: number;
  /** Volume from 0 (silent) to 1 (full). */
  volume: number;
  muted: boolean;
  loop: boolean;
  /** Current video frame as a local image path or a "hollow-media://<id>" native surface (video players only). */
  frame?: string;
  /** Intrinsic video dimensions in pixels, when known. */
  videoWidth?: number;
  videoHeight?: number;
  /** Human-readable reason when state is "error". */
  error?: string;
}

export interface MediaPlayerOptions {
  kind: MediaKind;
  src: string;
  autoPlay?: boolean;
  loop?: boolean;
  muted?: boolean;
  /** Initial volume (0..1); defaults to 1. */
  volume?: number;
  /** Initial playback position in seconds; defaults to 0. */
  startTime?: number;
}

/** A host-provided playback session. Shared runtime code only talks to this interface. */
export interface HollowMediaPlayer {
  getStatus(): MediaStatus;
  /** Subscribes to state/time/frame changes. Returns an unsubscribe function. */
  subscribe(listener: (status: MediaStatus) => void): () => void;
  play(): void;
  pause(): void;
  stop(): void;
  seek(seconds: number): void;
  setVolume(volume: number): void;
  setMuted(muted: boolean): void;
  setLoop(loop: boolean): void;
  destroy(): void;
}

/**
 * Synchronous document store behind persistent settings (see storage.ts).
 * The Bun host persists one JSON document per namespace under the app's data
 * folder; hosts without a filesystem omit HollowHost.storage and apps get an
 * in-memory fallback.
 */
export interface HollowStorageBackend {
  /** True when writes survive a restart (disk-backed); false for memory/test doubles. */
  persistent: boolean;
  /** Human-readable data location, when known (shown on the store as `location`). */
  location?: string;
  /** Returns the saved document for a namespace, or null when absent or unreadable. */
  read(namespace: string): string | null;
  /** Persists a document; true when it was written. */
  write(namespace: string, contents: string): boolean;
  /** Deletes a namespace's document; missing documents are ignored. */
  remove(namespace: string): void;
}

/** Application data locations reported by the host filesystem layer. */
export interface FsPaths {
  dataDir: string;
  cacheDir: string;
  tempDir: string;
  assetsDir?: string;
}

export interface FileStat {
  path: string;
  isFile: boolean;
  isDirectory: boolean;
  size: number;
  mtimeMs?: number;
}

export interface DirEntry {
  name: string;
  path: string;
  isFile: boolean;
  isDirectory: boolean;
  size: number;
}

/**
 * Host filesystem backing the public fs API (see fs.ts). Paths are absolute or
 * relative to FsPaths.dataDir. Base64 is used so the interface works across
 * the Bun FFI/native boundary and the QuickJS C bridge without node APIs.
 */
export interface HollowFsHost {
  paths(): FsPaths;
  readFileBase64(path: string, maxBytes?: number): string | null;
  writeFileBase64(path: string, base64: string): boolean;
  stat(path: string): FileStat | null;
  readDir(path: string): DirEntry[] | null;
  mkdir(path: string): boolean;
  remove(path: string, recursive: boolean): boolean;
  rename(from: string, to: string): boolean;
}

export interface HollowHttpRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface HollowHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
  url: string;
  error?: string;
}

export interface HollowHost {
  /** Short identifier: "bun", "quickjs". */
  name: string;
  /** Host platform: "win32", "linux", "darwin", "android", "ios". */
  platform: string;
  initNative(): Promise<HollowNative>;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(id: number): void;
  queueMicrotask(callback: () => void): void;
  now(): number;
  /** Optional diagnostic sink; embedded hosts route this to logcat/stderr. */
  log?(message: string): void;
  preloadImage?(url: string, onReady: () => void, onError?: (message: string) => void): void;
  getCachedImagePath?(url: string): string | undefined;
  /** Intrinsic dimensions of a resolved/cached image file (used for object-fit sizing). */
  getImageInfo?(path: string): import("./image-info").ImageInfo | null;
  /** Drops cached state for one source so it is resolved again on the next frame. */
  invalidateImage?(url: string): void;
  /** Drops every cached image (in-memory and on-disk cache files). */
  clearImageCache?(): void;
  /** Optional audio/video playback session factory (Bun host: FFmpeg-backed). */
  createMediaPlayer?(options: MediaPlayerOptions): HollowMediaPlayer;
  /** Optional persistent storage backend (Bun host: per-app JSON files). */
  storage?: HollowStorageBackend;
  /** System reduced-motion preference (default false); setReducedMotion() overrides it. */
  reducedMotion?: boolean;
  /** System animation speed multiplier (0 = off, 1 = normal, 0.5 = half speed; default 1). */
  animationScale?: number;
  /** Deep-link URLs the app was launched with (command line arguments, intent data, ...). */
  launchUrls?: string[];
  /** Registers a URL scheme (for example "myapp" for myapp://...) with the operating system. */
  registerUrlScheme?(scheme: string): boolean | Promise<boolean>;
  /** Removes a previously registered URL scheme. */
  unregisterUrlScheme?(scheme: string): boolean | Promise<boolean>;
  /** Optional filesystem backing for the fs API (Bun and QuickJS hosts). */
  fs?: HollowFsHost;
  /** Optional networking backing for the fetch API (Bun and QuickJS hosts). */
  fetch?(request: HollowHttpRequest): HollowHttpResponse | Promise<HollowHttpResponse>;
}

let currentHost: HollowHost | null = null;

export function setHollowHost(host: HollowHost): void {
  currentHost = host;
}

export function getHollowHost(): HollowHost {
  if (!currentHost) {
    throw new Error(
      "Hollow: no host runtime is registered. Import \"@vaderjs/hollow\" or register a host with setHollowHost()."
    );
  }
  return currentHost;
}

/** Like getHollowHost(), but returns null before any host is registered. */
export function getHollowHostOrNull(): HollowHost | null {
  return currentHost;
}
