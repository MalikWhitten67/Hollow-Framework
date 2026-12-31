/**
 * Audio/video playback shared runtime.
 *
 * The host owns the actual player (on Windows and Linux the Bun host uses the
 * native backend in runtime/media-native.ts — Media Foundation on Windows,
 * GStreamer on Linux; other Bun hosts fall back to FFmpeg tools in
 * runtime/media-bun.ts). This module supplies a small state/controller layer,
 * a graceful "unsupported" fallback for hosts without a player (QuickJS /
 * Android today), and the useMediaPlayer hook used by <Audio> and <Video>.
 */
import { getHollowHost } from "./host";
import type {
  HollowMediaPlayer,
  MediaKind,
  MediaPlaybackState,
  MediaPlayerOptions,
  MediaStatus,
} from "./host";
import { useCallback, useEffect, useRef, useState } from "./hooks";

export type { HollowMediaPlayer, MediaKind, MediaPlaybackState, MediaPlayerOptions, MediaStatus } from "./host";

export const MEDIA_UNSUPPORTED_MESSAGE = "Media playback is not supported on this host.";

export { MEDIA_FRAME_SCHEME, mediaFrameUrl, parseMediaFrameId } from "./media-frame";

/** Clamps a volume to 0..1; non-finite values fall back to full volume. */
export function clampMediaVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1;
  return Math.max(0, Math.min(1, volume));
}

/** Clamps a time in seconds to 0..duration (or just >= 0 when duration is unknown). */
export function clampMediaTime(seconds: number, duration = 0): number {
  if (!Number.isFinite(seconds)) return 0;
  const nonNegative = Math.max(0, seconds);
  return duration > 0 ? Math.min(nonNegative, duration) : nonNegative;
}

/** Formats seconds as m:ss (or h:mm:ss for an hour or more). */
export function formatMediaTime(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (value: number) => value.toString().padStart(2, "0");
  return hours > 0 ? hours + ":" + pad(minutes) + ":" + pad(secs) : minutes + ":" + pad(secs);
}

/** Initial status for a newly created player, before the host reports anything. */
export function createInitialMediaStatus(options: MediaPlayerOptions): MediaStatus {
  return {
    kind: options.kind,
    src: options.src,
    state: "idle",
    position: clampMediaTime(options.startTime ?? 0),
    duration: 0,
    volume: clampMediaVolume(options.volume ?? 1),
    muted: options.muted ?? false,
    loop: options.loop ?? false,
  };
}

function normalizeMediaStatus(next: MediaStatus, options: MediaPlayerOptions): MediaStatus {
  const duration = Number.isFinite(next.duration) && next.duration > 0 ? next.duration : 0;
  const status: MediaStatus = {
    kind: next.kind === "audio" || next.kind === "video" ? next.kind : options.kind,
    src: typeof next.src === "string" ? next.src : options.src,
    state: next.state ?? "idle",
    position: clampMediaTime(next.position, duration),
    duration,
    volume: clampMediaVolume(next.volume),
    muted: !!next.muted,
    loop: !!next.loop,
  };
  if (typeof next.frame === "string" && next.frame) status.frame = next.frame;
  if (typeof next.videoWidth === "number" && Number.isFinite(next.videoWidth) && next.videoWidth > 0) {
    status.videoWidth = next.videoWidth;
  }
  if (typeof next.videoHeight === "number" && Number.isFinite(next.videoHeight) && next.videoHeight > 0) {
    status.videoHeight = next.videoHeight;
  }
  if (typeof next.error === "string" && next.error) status.error = next.error;
  return status;
}

/** A player that always reports an error; used when the host has no media support. */
export function createUnsupportedMediaPlayer(
  options: MediaPlayerOptions,
  message: string = MEDIA_UNSUPPORTED_MESSAGE
): HollowMediaPlayer {
  const status: MediaStatus = {
    ...createInitialMediaStatus(options),
    state: "error",
    error: message,
  };
  const listeners = new Set<(status: MediaStatus) => void>();
  return {
    getStatus: () => ({ ...status }),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    play() {},
    pause() {},
    stop() {},
    seek() {},
    setVolume() {},
    setMuted() {},
    setLoop() {},
    destroy() { listeners.clear(); },
  };
}

/**
 * Opens a host playback session, falling back to an error player when the host
 * has no media implementation or the factory throws.
 */
export function openMediaPlayer(options: MediaPlayerOptions): HollowMediaPlayer {
  try {
    const host = getHollowHost();
    const player = host.createMediaPlayer?.(options);
    if (player) return player;
    return createUnsupportedMediaPlayer(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return createUnsupportedMediaPlayer(options, "Unable to start media playback: " + message);
  }
}

export interface MediaPlayerCallbacks {
  onPlay?: (status: MediaStatus) => void;
  onPause?: (status: MediaStatus) => void;
  onEnded?: (status: MediaStatus) => void;
  onError?: (status: MediaStatus) => void;
  /** Fired on every host status update (including time and frame changes). */
  onTimeUpdate?: (status: MediaStatus) => void;
  /** Fired whenever the playback state changes. */
  onStateChange?: (status: MediaStatus) => void;
}

export interface UseMediaPlayerOptions extends MediaPlayerOptions, MediaPlayerCallbacks {}

export interface MediaPlayerApi {
  status: MediaStatus;
  play(): void;
  pause(): void;
  togglePlay(): void;
  stop(): void;
  seek(seconds: number): void;
  seekBy(deltaSeconds: number): void;
  setVolume(volume: number): void;
  setMuted(muted: boolean): void;
  toggleMute(): void;
  setLoop(loop: boolean): void;
}

/**
 * Creates a media player for `kind`/`src`, subscribes to its status, and
 * destroys it on unmount or when the source changes. `volume`, `muted` and
 * `loop` stay in sync with prop changes; `autoPlay` and `startTime` apply when a
 * player is created.
 */
export function useMediaPlayer(options: UseMediaPlayerOptions): MediaPlayerApi {
  const [status, setStatus] = useState<MediaStatus>(() => createInitialMediaStatus(options));
  const playerRef = useRef<HollowMediaPlayer | null>(null);
  const optionsRef = useRef<UseMediaPlayerOptions>(options);
  optionsRef.current = options;
  const previousStateRef = useRef<MediaPlaybackState>(status.state);
  const previousErrorRef = useRef<string | undefined>(status.error);

  useEffect(() => {
    const current = optionsRef.current;
    const initial = createInitialMediaStatus({
      kind: options.kind,
      src: options.src,
      startTime: current.startTime,
      volume: current.volume,
      muted: current.muted,
      loop: current.loop,
    });
    previousStateRef.current = initial.state;
    previousErrorRef.current = undefined;
    setStatus(initial);

    const player = openMediaPlayer({
      kind: options.kind,
      src: options.src,
      autoPlay: !!current.autoPlay,
      loop: !!current.loop,
      muted: !!current.muted,
      volume: current.volume,
      startTime: current.startTime,
    });
    playerRef.current = player;

    const apply = (raw: MediaStatus) => {
      const next = normalizeMediaStatus(raw, { kind: options.kind, src: options.src });
      const previousState = previousStateRef.current;
      const previousError = previousErrorRef.current;
      previousStateRef.current = next.state;
      previousErrorRef.current = next.error;
      setStatus(next);

      const callbacks = optionsRef.current;
      if (next.state !== previousState) {
        callbacks.onStateChange?.(next);
        if (next.state === "playing" && previousState !== "playing") callbacks.onPlay?.(next);
        else if (next.state === "paused" && previousState === "playing") callbacks.onPause?.(next);
        else if (next.state === "ended" && previousState !== "ended") callbacks.onEnded?.(next);
      }
      if (next.error && next.error !== previousError) callbacks.onError?.(next);
      callbacks.onTimeUpdate?.(next);
    };

    const unsubscribe = player.subscribe(apply);
    const first = player.getStatus();
    if (first) {
      const firstError = first.error;
      if (first.state !== initial.state || firstError !== undefined ||
          first.position !== initial.position || first.duration !== initial.duration ||
          first.frame !== undefined) {
        apply(first);
      }
    }
    if (current.autoPlay) player.play();

    return () => {
      unsubscribe();
      if (playerRef.current === player) playerRef.current = null;
      player.destroy();
    };
  }, [options.kind, options.src]);

  // Keep mutable playback settings in sync without recreating the player.
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    if (options.volume !== undefined) player.setVolume(options.volume);
    if (options.muted !== undefined) player.setMuted(options.muted);
    if (options.loop !== undefined) player.setLoop(options.loop);
  }, [options.kind, options.src, options.volume, options.muted, options.loop]);

  const play = useCallback(() => { playerRef.current?.play(); }, []);
  const pause = useCallback(() => { playerRef.current?.pause(); }, []);
  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    if (player.getStatus().state === "playing") player.pause();
    else player.play();
  }, []);
  const stop = useCallback(() => { playerRef.current?.stop(); }, []);
  const seek = useCallback((seconds: number) => { playerRef.current?.seek(seconds); }, []);
  const seekBy = useCallback((deltaSeconds: number) => {
    const player = playerRef.current;
    if (!player) return;
    player.seek(player.getStatus().position + deltaSeconds);
  }, []);
  const setVolume = useCallback((volume: number) => { playerRef.current?.setVolume(volume); }, []);
  const setMuted = useCallback((muted: boolean) => { playerRef.current?.setMuted(muted); }, []);
  const toggleMute = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    player.setMuted(!player.getStatus().muted);
  }, []);
  const setLoop = useCallback((loop: boolean) => { playerRef.current?.setLoop(loop); }, []);

  return { status, play, pause, togglePlay, stop, seek, seekBy, setVolume, setMuted, toggleMute, setLoop };
}
