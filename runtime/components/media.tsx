import { useEffect, useId, useRef, useState } from "../hooks";
import type { HollowChild } from "../jsx-runtime";
import type { HollowKeyEvent } from "../keyboard";
import { getViewportHeight, getViewportWidth } from "../scroll";
import {
  getFullscreenOwner,
  setFullscreen as setWindowFullscreen,
  useFullscreen,
} from "../fullscreen";
import {
  formatMediaTime,
  useMediaPlayer,
  type MediaPlayerApi,
  type MediaPlayerCallbacks,
  type MediaStatus,
} from "../media";

/** Playback props shared by <Audio> and <Video>. */
export interface MediaPlaybackProps extends MediaPlayerCallbacks {
  /** Audio/video source: local path, file:// URL, bundled asset, data URL or remote URL. */
  src: string;
  /** Start playing as soon as the player is ready. */
  autoPlay?: boolean;
  /** Restart from the beginning when playback reaches the end. */
  loop?: boolean;
  /** Start muted. */
  muted?: boolean;
  /** Volume from 0 (silent) to 1 (full). Default 1. */
  volume?: number;
  /** Initial playback position in seconds. Default 0. */
  startTime?: number;
  id?: string;
  className?: string;
  style?: Record<string, unknown>;
}

export interface AudioProps extends MediaPlaybackProps {
  /**
   * Optional visible content. Pass a render function to build your own audio
   * controls from the player API: `{(player) => <Button onClick={player.togglePlay}>...</Button>}`.
   * With no children the component is headless and only runs the player.
   */
  children?: HollowChild | ((player: MediaPlayerApi) => HollowChild);
}

/**
 * Headless audio playback (or a custom control surface via a render prop).
 * Uses the host's audio backend: the native Windows engine (Media Foundation)
 * on Windows, the GStreamer engine on Linux, or FFmpeg tools (ffplay/ffprobe
 * on PATH) on other Bun hosts.
 */
export function Audio({
  src,
  autoPlay,
  loop,
  muted,
  volume,
  startTime,
  onPlay,
  onPause,
  onEnded,
  onError,
  onTimeUpdate,
  onStateChange,
  id,
  className,
  style,
  children,
}: AudioProps): HollowChild {
  const player = useMediaPlayer({
    kind: "audio",
    src,
    autoPlay,
    loop,
    muted,
    volume,
    startTime,
    onPlay,
    onPause,
    onEnded,
    onError,
    onTimeUpdate,
    onStateChange,
  });
  const content = typeof children === "function" ? children(player) : children;
  if (content === null || content === undefined || content === false) return null;
  return (
    <box id={id} className={className} style={{ flexDirection: "column", ...(style ?? {}) }}>
      {content}
    </box>
  );
}

/** Element ids used by the default video control bar (also exposed to custom controls). */
export interface VideoControlIds {
  /** Overlay container holding the seek bar and buttons (`<id>-controls`). */
  controls: string;
  /** Seek slider (`<id>-seek`). */
  seek: string;
  /** Row of pill buttons (`<id>-buttons`). */
  buttons: string;
  /** Play/pause button (`<id>-play`). */
  play: string;
  /** Mute button (`<id>-mute`). */
  mute: string;
  /** Time readout pill (`<id>-time`). */
  time: string;
  /** Fullscreen toggle (`<id>-fullscreen`). */
  fullscreen: string;
}

/** Colour palette for the default video controls; every token is a hex colour. */
export interface VideoControlColors {
  /** Progress fill and default focus accents. */
  accent: string;
  /** Pill button background. */
  button: string;
  /** Pill button background while hovered or focused. */
  buttonHover: string;
  /** Control label text. */
  text: string;
  /** Unfilled seek track. */
  track: string;
  /** Seek knob. */
  knob: string;
  /** Time readout pill background. */
  time: string;
  /** Focus ring drawn around focused controls. */
  ring: string;
}

/** Default dark, YouTube-style palette used by the built-in video controls. */
export const DEFAULT_VIDEO_CONTROL_COLORS: VideoControlColors = {
  accent: "#ff0033",
  button: "#1f1f23",
  buttonHover: "#3f3f46",
  text: "#ffffff",
  track: "#52525b",
  knob: "#ffffff",
  time: "#1f1f23",
  ring: "#ffffff",
};

/** State and actions handed to a custom `controls` render function. */
export interface VideoControlsApi {
  /** The underlying playback API (play, pause, seek, mute, ...). */
  player: MediaPlayerApi;
  /** Latest media status (state, position, duration, frame, ...). */
  status: MediaStatus;
  /** Playback progress from 0 to 1. */
  progress: number;
  playing: boolean;
  loading: boolean;
  /** Duration in seconds (0 while unknown). */
  duration: number;
  /** Current position in seconds. */
  position: number;
  /** True while this video is the fullscreen surface. */
  fullscreen: boolean;
  /** True while the controls should be shown (always true unless auto-hide is active). */
  controlsVisible: boolean;
  /** Element ids matching the default control bar. */
  ids: VideoControlIds;
  /** Resolved colour palette. */
  colors: VideoControlColors;
  /** Width of the seek track in pixels. */
  trackWidth: number;
  /** Enters or leaves fullscreen for this video. */
  setFullscreen(next: boolean): void;
  /** Toggles fullscreen for this video. */
  toggleFullscreen(): void;
  /** Seeks to a point along the track (0 = start, 1 = end). */
  seekToRatio(ratio: number): void;
  /**
   * Wire these onto custom focusable controls so keyboard focus keeps an
   * auto-hiding control bar visible (`onFocus={api.activeHandlers.onFocus}`).
   */
  activeHandlers: { onFocus: () => void; onBlur: () => void };
}

export interface VideoProps extends MediaPlaybackProps {
  /** Box width in pixels. Default 480. */
  width?: number;
  /** Box height in pixels. Default 270. */
  height?: number;
  /** Image shown before the first frame is available (or when paused with no frame). */
  poster?: string;
  /** Alternative text for the poster/frame image. */
  alt?: string;
  /**
   * Built-in controls. `true` (default) shows the YouTube-style bar (seek
   * track + play, mute, time and fullscreen pills), `false` hides controls
   * entirely, and a function replaces the bar with your own layout:
   * `controls={(api) => <box ...>...</box>}`.
   */
  controls?: boolean | ((api: VideoControlsApi) => HollowChild);
  /**
   * Hide the controls unless the video is hovered or focused. Defaults to
   * `true` when `autoPlay` is set, so autoplaying videos stay clean.
   */
  autoHideControls?: boolean;
  /** Colour overrides merged over DEFAULT_VIDEO_CONTROL_COLORS. */
  controlColors?: Partial<VideoControlColors>;
  /** Style merged into the bottom control overlay container. */
  controlsStyle?: Record<string, unknown>;
  /** Style merged into the row of pill buttons. */
  buttonsStyle?: Record<string, unknown>;
  /** Style merged into every pill (play, mute, time and fullscreen). */
  buttonStyle?: Record<string, unknown>;
  /** Style merged into the seek bar. */
  progressStyle?: Record<string, unknown>;
  /** Called when this video enters or leaves fullscreen. */
  onFullscreenChange?: (fullscreen: boolean) => void;
}

const CONTROL_PADDING = 8;
const CONTROL_PILL_HEIGHT = 28;
const CONTROL_PILL_GAP = 6;
const SEEK_HEIGHT = 12;
const SEEK_BAR_HEIGHT = 4;
const SEEK_KNOB_SIZE = 12;
const CONTROLS_GAP = 6;
const CONTROLS_HEIGHT = CONTROL_PADDING * 2 + SEEK_HEIGHT + CONTROLS_GAP + CONTROL_PILL_HEIGHT;
const PLAY_WIDTH = 58;
const MUTE_WIDTH = 66;
const FULLSCREEN_WIDTH = 64;

interface ControlPillProps {
  id: string;
  label: string;
  ariaLabel: string;
  width: number;
  colors: VideoControlColors;
  style?: Record<string, unknown>;
  disabled?: boolean;
  onActivate: () => void;
  onKeyDown: (event: HollowKeyEvent) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

/** Rounded dark pill used for every default control button (hover/focus aware). */
function ControlPill({
  id, label, ariaLabel, width, colors, style, disabled = false,
  onActivate, onKeyDown, onFocus, onBlur,
}: ControlPillProps): HollowChild {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <box
      id={id}
      role="button"
      aria-label={ariaLabel}
      aria-disabled={disabled}
      focusable={true}
      tabIndex={0}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => { setFocused(true); onFocus?.(); }}
      onBlur={() => { setFocused(false); onBlur?.(); }}
      onClick={onActivate}
      onKeyDown={onKeyDown}
      style={{
        flex: "none",
        width,
        height: CONTROL_PILL_HEIGHT,
        borderRadius: 999,
        alignItems: "center",
        justifyContent: "center",
        background: hovered || focused ? colors.buttonHover : colors.button,
        borderWidth: focused ? 1 : 0,
        borderColor: focused ? colors.ring : "transparent",
        cursor: "pointer",
        ...(style ?? {}),
      }}
    >
      <text style={{ fontSize: 12, fontWeight: 600, color: colors.text, textAlign: "center" }}>
        {label}
      </text>
    </box>
  );
}

/**
 * Video playback surface. Decoded frames fill the box, with a YouTube-style
 * control bar along the bottom edge by default: a thin seek track (red fill,
 * white knob) above a row of rounded pills for play/pause, mute, the time
 * readout and fullscreen. Pass `controls` as a render function to replace the
 * bar, or tweak `controlColors` / `controlsStyle` / `buttonsStyle` /
 * `buttonStyle` / `progressStyle` to restyle it.
 *
 * Controls hide automatically on autoplaying videos (`autoHideControls`
 * defaults to `autoPlay`) and reappear while the video is hovered or focused.
 * The fullscreen pill (or the F key while focused) switches the window to real
 * OS fullscreen and expands the video to fill the window with `position: fixed`;
 * Escape leaves fullscreen. Clicking the video toggles playback and the arrow
 * keys seek by 5 seconds.
 *
 * Windows decodes natively with Media Foundation and Linux with GStreamer;
 * other Bun hosts fall back to ffmpeg/ffprobe. Native frames arrive as
 * "hollow-media://<id>" pseudo URLs that the renderer paints from the player's
 * latest decoded frame. On Windows video playback is silent (audio is
 * available via <Audio>); on Linux the video's audio track plays too.
 */
export function Video({
  src,
  autoPlay,
  loop,
  muted,
  volume,
  startTime,
  onPlay,
  onPause,
  onEnded,
  onError,
  onTimeUpdate,
  onStateChange,
  width = 480,
  height = 270,
  poster,
  alt = "",
  controls = true,
  autoHideControls,
  controlColors,
  controlsStyle,
  buttonsStyle,
  buttonStyle,
  progressStyle,
  onFullscreenChange,
  id,
  className,
  style,
}: VideoProps): HollowChild {
  const generatedId = useId();
  const baseId = id ?? generatedId;
  const player = useMediaPlayer({
    kind: "video",
    src,
    autoPlay,
    loop,
    muted,
    volume,
    startTime,
    onPlay,
    onPause,
    onEnded,
    onError,
    onTimeUpdate,
    onStateChange,
  });
  const fullscreen = useFullscreen();
  const ownFullscreen = fullscreen.fullscreen && fullscreen.owner === baseId;

  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);

  // Leave fullscreen when this video unmounts while it still owns it. The
  // owner tag is read at cleanup time so an unmount right after requesting
  // fullscreen (before the next render updates ownFullscreen) still exits.
  useEffect(() => {
    return () => {
      if (getFullscreenOwner() === baseId) setWindowFullscreen(false);
    };
  }, []);

  // Notify the app only when the fullscreen state actually changes.
  const wasFullscreen = useRef(false);
  useEffect(() => {
    if (wasFullscreen.current !== ownFullscreen) {
      wasFullscreen.current = ownFullscreen;
      onFullscreenChange?.(ownFullscreen);
    }
  }, [ownFullscreen]);

  const status = player.status;
  const containerWidth = typeof style?.width === "number" ? style.width : width;
  const containerHeight = typeof style?.height === "number" ? style.height : height;
  const viewportWidth = getViewportWidth();
  const viewportHeight = getViewportHeight();
  const surfaceWidth = ownFullscreen ? (viewportWidth > 0 ? viewportWidth : containerWidth) : containerWidth;
  const surfaceHeight = ownFullscreen ? (viewportHeight > 0 ? viewportHeight : containerHeight) : containerHeight;

  const colors: VideoControlColors = { ...DEFAULT_VIDEO_CONTROL_COLORS, ...(controlColors ?? {}) };
  const ids: VideoControlIds = {
    controls: baseId + "-controls",
    seek: baseId + "-seek",
    buttons: baseId + "-buttons",
    play: baseId + "-play",
    mute: baseId + "-mute",
    time: baseId + "-time",
    fullscreen: baseId + "-fullscreen",
  };
  const frameSrc = status.frame ?? (poster || undefined);
  const error = status.state === "error" ? (status.error || "Unable to play video.") : undefined;
  const playing = status.state === "playing";
  const loading = status.state === "loading";
  const duration = status.duration;
  const position = status.position;
  const progress = duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0;
  const trackWidth = Math.max(1, surfaceWidth - CONTROL_PADDING * 2);
  const seekToRatio = (ratio: number) => {
    if (duration <= 0) return;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
    player.seek(clamped * duration);
  };

  const customControls = typeof controls === "function" ? controls : null;
  const hasControls = controls !== false;
  const autoHide = autoHideControls ?? !!autoPlay;
  const controlsVisible = hasControls && (!autoHide || hovered || focusWithin);

  const enterFullscreen = () => { setWindowFullscreen(true, baseId); };
  const exitFullscreen = () => { if (ownFullscreen) setWindowFullscreen(false); };
  const toggleFullscreen = () => {
    if (ownFullscreen) setWindowFullscreen(false);
    else setWindowFullscreen(true, baseId);
  };
  const handleControlFocus = () => { setFocusWithin(true); };
  const handleControlBlur = () => { setFocusWithin(false); };

  const rootStyle: Record<string, unknown> = {
    position: "relative",
    flexDirection: "column",
    width: containerWidth,
    height: containerHeight,
    borderRadius: 8,
    overflow: "hidden",
    background: "#000000",
    ...(style ?? {}),
  };
  if (ownFullscreen) {
    // Real fullscreen surface: anchored to the window viewport above page content.
    Object.assign(rootStyle, {
      position: "fixed",
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      width: undefined,
      height: undefined,
      borderRadius: 0,
      zIndex: 2000,
      cursor: "default",
    });
  }

  const frameStyle: Record<string, unknown> = ownFullscreen
    ? { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }
    : { position: "absolute", left: 0, top: 0, width: containerWidth, height: containerHeight };

  const timeText = formatMediaTime(position) + " / " + formatMediaTime(duration);
  const timeWidth = Math.ceil(timeText.length * 7.4) + 20;
  const knobLeft = Math.max(0, Math.min(trackWidth - SEEK_KNOB_SIZE, trackWidth * progress - SEEK_KNOB_SIZE / 2));
  const placeholderBottom = hasControls && !customControls ? CONTROLS_HEIGHT + 12 : 12;

  const controlsApi: VideoControlsApi = {
    player,
    status,
    progress,
    playing,
    loading,
    duration,
    position,
    fullscreen: ownFullscreen,
    controlsVisible,
    ids,
    colors,
    trackWidth,
    setFullscreen: (next: boolean) => {
      if (next) enterFullscreen();
      else setWindowFullscreen(false);
    },
    toggleFullscreen,
    seekToRatio,
    activeHandlers: { onFocus: handleControlFocus, onBlur: handleControlBlur },
  };

  const pillKeyDown = (activate: () => void) => (event: HollowKeyEvent) => {
    if (event.key === "Escape") { exitFullscreen(); return; }
    if (event.key === "Enter" || event.key === " ") {
      if (!event.repeat) activate();
    }
  };

  const seekKeyDown = (event: HollowKeyEvent) => {
    if (event.key === "Escape") { exitFullscreen(); return; }
    if (event.key === "ArrowLeft") { player.seekBy(-5); return; }
    if (event.key === "ArrowRight") { player.seekBy(5); return; }
    if (event.key === "Home") { player.seek(0); return; }
    if (event.key === "End") { if (duration > 0) player.seek(duration); }
  };

  const rootKeyDown = (event: HollowKeyEvent) => {
    if (event.key === "Escape") { exitFullscreen(); return; }
    if (event.key === " " || event.key === "Enter") {
      if (!event.repeat) player.togglePlay();
      return;
    }
    if (event.key === "ArrowLeft") { player.seekBy(-5); return; }
    if (event.key === "ArrowRight") { player.seekBy(5); return; }
    if (event.key === "f" || event.key === "F") {
      if (!event.repeat) toggleFullscreen();
    }
  };

  const defaultControls = (
    <box
      id={ids.controls}
      role="group"
      aria-label="Video controls"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: CONTROLS_HEIGHT,
        padding: CONTROL_PADDING,
        flexDirection: "column",
        borderRadius:7,
        gap: CONTROLS_GAP,
        ...(controlsStyle ?? {}),
      }}
    >
      <box
        id={ids.seek}
        role="slider"
        aria-label="Seek video"
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={position}
        focusable={true}
        tabIndex={0}
        onMouseDown={(x: number) => { seekToRatio(x / trackWidth); }}
        onMouseMove={(x: number) => { seekToRatio(x / trackWidth); }}
        onFocus={handleControlFocus}
        onBlur={handleControlBlur}
        onKeyDown={seekKeyDown}
        style={{
          position: "relative",
          width: trackWidth,
          height: SEEK_HEIGHT,
          cursor: duration > 0 ? "pointer" : "default",
          ...(progressStyle ?? {}),
        }}
      >
        <box
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: (SEEK_HEIGHT - SEEK_BAR_HEIGHT) / 2,
            height: SEEK_BAR_HEIGHT,
            borderRadius: SEEK_BAR_HEIGHT / 2,
            background: colors.track,
          }}
        />
        <box
          style={{
            position: "absolute",
            left: 0,
            top: (SEEK_HEIGHT - SEEK_BAR_HEIGHT) / 2,
            width: trackWidth * progress,
            height: SEEK_BAR_HEIGHT,
            borderRadius: SEEK_BAR_HEIGHT / 2,
            background: colors.accent,
          }}
        />
        <box
          style={{
            position: "absolute",
            left: knobLeft,
            top: (SEEK_HEIGHT - SEEK_KNOB_SIZE) / 2,
            width: SEEK_KNOB_SIZE,
            height: SEEK_KNOB_SIZE,
            borderRadius: SEEK_KNOB_SIZE / 2,
            background: colors.knob,
          }}
        />
      </box>

      <box
        id={ids.buttons}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: CONTROL_PILL_GAP,
          width: trackWidth,
          ...(buttonsStyle ?? {}),
        }}
      >
        <ControlPill
          id={ids.play}
          label={playing ? "Pause" : loading ? "Wait" : "Play"}
          ariaLabel={playing ? "Pause video" : "Play video"}
          width={PLAY_WIDTH}
          colors={colors}
          disabled={loading}
          style={buttonStyle}
          onActivate={() => player.togglePlay()}
          onKeyDown={pillKeyDown(() => player.togglePlay())}
          onFocus={handleControlFocus}
          onBlur={handleControlBlur}
        />
        <ControlPill
          id={ids.mute}
          label={status.muted ? "Unmute" : "Mute"}
          ariaLabel={status.muted ? "Unmute video" : "Mute video"}
          width={MUTE_WIDTH}
          colors={colors}
          style={buttonStyle}
          onActivate={() => player.toggleMute()}
          onKeyDown={pillKeyDown(() => player.toggleMute())}
          onFocus={handleControlFocus}
          onBlur={handleControlBlur}
        />
        <box
          id={ids.time}
          style={{
            flex: "none",
            width: timeWidth,
            height: CONTROL_PILL_HEIGHT,
            borderRadius: 999,
            alignItems: "center",
            justifyContent: "center",
            background: colors.time,
            ...(buttonStyle ?? {}),
          }}
        >
          <text style={{ fontSize: 12, fontWeight: 600, color: colors.text, textAlign: "center" }}>
            {timeText}
          </text>
        </box>
        <box style={{ flex: 1 }} />
        <ControlPill
          id={ids.fullscreen}
          label={ownFullscreen ? "Exit" : "Full"}
          ariaLabel={ownFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          width={FULLSCREEN_WIDTH}
          colors={colors}
          style={buttonStyle}
          onActivate={toggleFullscreen}
          onKeyDown={pillKeyDown(toggleFullscreen)}
          onFocus={handleControlFocus}
          onBlur={handleControlBlur}
        />
      </box>
    </box>
  );

  return (
    <box
      id={id}
      className={className}
      focusable={true}
      tabIndex={0}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocusWithin(true)}
      onBlur={() => setFocusWithin(false)}
      onClick={() => player.togglePlay()}
      onKeyDown={rootKeyDown}
      style={rootStyle}
    >
      {frameSrc ? <img src={frameSrc} alt={alt} style={frameStyle} /> : null}

      {error ? (
        <box
          style={{
            position: "absolute",
            left: 12,
            right: 12,
            top: 12,
            bottom: placeholderBottom,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <text style={{ fontSize: 13, color: "#fca5a5", textAlign: "center" }}>{error}</text>
        </box>
      ) : !frameSrc ? (
        <box
          style={{
            position: "absolute",
            left: 12,
            right: 12,
            top: 12,
            bottom: placeholderBottom,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <text style={{ fontSize: 13, color: "#a1a1aa", textAlign: "center" }}>
            {loading ? "Loading video..." : status.state === "stopped" ? "Stopped" : "No video frame"}
          </text>
        </box>
      ) : null}

      {controlsVisible ? (customControls ? customControls(controlsApi) : defaultControls) : null}
    </box>
  );
}
