/**
 * Native OS media backend (Bun host). Windows decodes through Media Foundation
 * in the Hollow library (Core/win32/windows_media.c) and plays audio through
 * the OS mixer; Linux decodes through GStreamer 1.0 (Core/linux/linux_media.c)
 * with the default audio sink. Android/QuickJS report unsupported.
 *
 * The native player exposes a tiny polling API: hollow_media_create returns a
 * player id, hollow_media_get_status returns a JSON snapshot, and
 * hollow_media_draw queues the latest decoded video frame as an image command.
 * Video frames are published as the pseudo URL "hollow-media://<id>", which
 * the native renderer maps back to hollow_media_draw (silent video on Windows).
 *
 * This module is imported only by host-bun.ts (never by shared runtime code).
 */
import { loadBunNative } from "./native-bun";
import { resolveMediaSource } from "./media-bun";
import {
  clampMediaTime,
  clampMediaVolume,
  type HollowMediaPlayer,
  type MediaKind,
  type MediaPlaybackState,
  type MediaPlayerOptions,
  type MediaStatus,
} from "./media";
import { mediaFrameUrl } from "./media-frame";
import type { HollowNative } from "./host";

const POLL_INTERVAL_MS = 40;
const PLAYBACK_STATES: MediaPlaybackState[] = ["loading", "playing", "paused", "stopped", "ended", "error"];

export const NATIVE_MEDIA_LOAD_ERROR = "Unable to start the native media player.";
export const NATIVE_MEDIA_OPEN_ERROR = "Unable to open the media source.";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Applies a parsed hollow_media_get_status() snapshot to a MediaStatus in place. */
export function applyNativeMediaStatus(target: MediaStatus, snapshot: any, playerId: number): void {
  const rawState = typeof snapshot?.state === "string" ? snapshot.state : "";
  if ((PLAYBACK_STATES as string[]).includes(rawState)) {
    target.state = rawState as MediaPlaybackState;
  }
  const duration = Number(snapshot?.duration);
  target.duration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const position = Number(snapshot?.position);
  target.position = clampMediaTime(Number.isFinite(position) ? position : target.position, target.duration);
  const volume = Number(snapshot?.volume);
  if (Number.isFinite(volume)) target.volume = clampMediaVolume(volume);
  target.muted = !!snapshot?.muted;
  target.loop = !!snapshot?.loop;
  const width = Number(snapshot?.videoWidth);
  const height = Number(snapshot?.videoHeight);
  if (Number.isFinite(width) && width > 0) target.videoWidth = width;
  if (Number.isFinite(height) && height > 0) target.videoHeight = height;
  // The native frame flag becomes a pseudo image URL the renderer understands.
  // Only the snapshot's own dimensions count: a stale videoWidth from an
  // earlier status must not publish a surface the native player cannot draw.
  if (target.kind === "video" && snapshot?.frame === true && Number.isFinite(width) && width > 0) {
    target.frame = mediaFrameUrl(playerId);
  } else {
    delete target.frame;
  }
  if (target.state === "error") {
    const message = typeof snapshot?.error === "string" ? snapshot.error : "";
    target.error = message || NATIVE_MEDIA_OPEN_ERROR;
  } else {
    delete target.error;
  }
}

/** Parses the JSON written by hollow_media_get_status(); null on malformed text. */
export function parseNativeMediaStatus(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function statusSignature(status: MediaStatus): string {
  return [
    status.state,
    status.position.toFixed(3),
    status.duration.toFixed(3),
    status.volume.toFixed(3),
    status.muted ? "1" : "0",
    status.loop ? "1" : "0",
    status.frame ?? "",
    status.videoWidth ?? 0,
    status.videoHeight ?? 0,
    status.error ?? "",
  ].join("|");
}

type NativeLoader = () => Promise<HollowNative>;
type ResolveSource = (src: string) => Promise<string>;

/** Polling adapter around the native hollow_media_* ABI. */
export class NativeMediaPlayer implements HollowMediaPlayer {
  private options: MediaPlayerOptions;
  private status: MediaStatus;
  private listeners = new Set<(status: MediaStatus) => void>();
  private loader: NativeLoader;
  private resolver: ResolveSource;
  private native: HollowNative | null = null;
  private id = 0;
  private destroyed = false;
  private wantPlay: boolean;
  private pendingSeek: number | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastSignature = "";
  /** After play()/seek() from "ended", keep polling briefly while the native state catches up. */
  private awaitingStateUntil = 0;

  constructor(options: MediaPlayerOptions, loader: NativeLoader = loadBunNative, resolver: ResolveSource = resolveMediaSource) {
    this.options = { ...options };
    this.loader = loader;
    this.resolver = resolver;
    this.status = {
      kind: options.kind,
      src: options.src,
      state: "loading",
      position: clampMediaTime(options.startTime ?? 0),
      duration: 0,
      volume: clampMediaVolume(options.volume ?? 1),
      muted: !!options.muted,
      loop: !!options.loop,
    };
    this.wantPlay = !!options.autoPlay;
    void this.prepare();
  }

  getStatus(): MediaStatus {
    return { ...this.status };
  }

  subscribe(listener: (status: MediaStatus) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  // --- playback control -----------------------------------------------------

  play(): void {
    if (this.destroyed || this.status.state === "error") return;
    this.wantPlay = true;
    if (this.native && this.id && this.status.state !== "loading") {
      if (this.status.state === "ended") this.awaitingStateUntil = Date.now() + 1000;
      this.native.hollow_media_play(this.id);
      this.startTicker();
    }
  }

  pause(): void {
    if (this.destroyed) return;
    this.wantPlay = false;
    if (this.native && this.id) this.native.hollow_media_pause(this.id);
  }

  stop(): void {
    if (this.destroyed) return;
    this.wantPlay = false;
    if (this.native && this.id) this.native.hollow_media_stop(this.id);
  }

  seek(seconds: number): void {
    if (this.destroyed || this.status.state === "error") return;
    const target = clampMediaTime(seconds, this.status.duration);
    if (!this.native || !this.id || this.status.state === "loading") {
      // Not created yet: the start position is applied when the player opens.
      this.pendingSeek = target;
      this.status.position = target;
      return;
    }
    if (this.status.state === "ended") this.awaitingStateUntil = Date.now() + 1000;
    this.native.hollow_media_seek(this.id, target);
    this.startTicker();
  }

  setVolume(volume: number): void {
    if (this.destroyed) return;
    const next = clampMediaVolume(volume);
    if (next === this.status.volume) return;
    this.status.volume = next;
    if (this.native && this.id) this.native.hollow_media_set_volume(this.id, next);
    this.emit();
  }

  setMuted(muted: boolean): void {
    if (this.destroyed) return;
    const next = !!muted;
    if (next === this.status.muted) return;
    this.status.muted = next;
    if (this.native && this.id) this.native.hollow_media_set_muted(this.id, next ? 1 : 0);
    this.emit();
  }

  setLoop(loop: boolean): void {
    if (this.destroyed) return;
    const next = !!loop;
    if (next === this.status.loop) return;
    this.status.loop = next;
    if (this.native && this.id) this.native.hollow_media_set_loop(this.id, next ? 1 : 0);
    this.emit();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearTicker();
    const native = this.native;
    const id = this.id;
    this.id = 0;
    if (native && id) {
      try {
        native.hollow_media_destroy(id);
      } catch { /* the library may already be gone during shutdown */ }
    }
    this.listeners.clear();
  }

  // --- internals ------------------------------------------------------------

  private emit(force = false): void {
    if (this.destroyed) return;
    const signature = statusSignature(this.status);
    if (!force && signature === this.lastSignature) return;
    this.lastSignature = signature;
    for (const listener of Array.from(this.listeners)) {
      try {
        listener({ ...this.status });
      } catch (error) {
        console.warn("[Hollow] Media listener failed:", error);
      }
    }
  }

  private fail(message: string): void {
    if (this.destroyed) return;
    this.clearTicker();
    this.wantPlay = false;
    this.status.state = "error";
    this.status.error = message;
    delete this.status.frame;
    this.emit(true);
  }

  private async prepare(): Promise<void> {
    let native: HollowNative;
    try {
      native = await this.loader();
    } catch (error) {
      this.fail(`${NATIVE_MEDIA_LOAD_ERROR} ${errorMessage(error)}`);
      return;
    }
    if (this.destroyed) return;
    this.native = native;

    let source: string;
    try {
      source = await this.resolver(this.options.src);
    } catch (error) {
      if (!this.destroyed) this.fail(errorMessage(error));
      return;
    }
    if (this.destroyed) return;

    const kind: MediaKind = this.options.kind === "video" ? "video" : "audio";
    const startTime = this.pendingSeek ?? this.status.position;
    this.pendingSeek = null;
    let id = 0;
    try {
      id = native.hollow_media_create(
        kind === "video" ? 1 : 0,
        source,
        this.wantPlay ? 1 : 0,
        this.status.loop ? 1 : 0,
        this.status.muted ? 1 : 0,
        this.status.volume,
        startTime
      );
    } catch (error) {
      this.fail(`${NATIVE_MEDIA_OPEN_ERROR} ${errorMessage(error)}`);
      return;
    }
    if (!id) {
      this.fail(NATIVE_MEDIA_OPEN_ERROR);
      return;
    }
    if (this.destroyed) {
      try { native.hollow_media_destroy(id); } catch { /* ignore */ }
      return;
    }
    this.id = id;
    if (!this.wantPlay) native.hollow_media_pause(id);
    this.startTicker();
    this.poll();
  }

  private startTicker(): void {
    if (this.ticker !== null || this.destroyed) return;
    this.ticker = setInterval(() => this.poll(), POLL_INTERVAL_MS);
  }

  private clearTicker(): void {
    if (this.ticker !== null) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  private poll(): void {
    if (this.destroyed || !this.native || !this.id) {
      this.clearTicker();
      return;
    }
    let raw: string | null = null;
    try {
      raw = this.native.hollow_media_get_status(this.id);
    } catch {
      raw = null;
    }
    const snapshot = raw ? parseNativeMediaStatus(raw) : null;
    if (!snapshot) {
      this.id = 0;
      this.fail("The native media player is no longer available.");
      return;
    }
    applyNativeMediaStatus(this.status, snapshot, this.id);
    this.emit();
    // Terminal states only change on play()/seek(). A poll that still reports
    // "ended" right after play()/seek() gets a short grace period so it cannot
    // stop the ticker before the native worker leaves the ended state.
    if (this.status.state === "error") {
      this.clearTicker();
    } else if (this.status.state === "ended") {
      if (this.awaitingStateUntil && Date.now() < this.awaitingStateUntil) {
        // Keep polling.
      } else {
        this.awaitingStateUntil = 0;
        this.clearTicker();
      }
    } else {
      this.awaitingStateUntil = 0;
    }
  }
}

/** Creates a native (Media Foundation on Windows, GStreamer on Linux) playback session. */
export function createNativeMediaPlayer(options: MediaPlayerOptions): HollowMediaPlayer {
  return new NativeMediaPlayer(options);
}
