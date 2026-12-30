/**
 * Bun host media backend: audio and video playback through FFmpeg tools found
 * on PATH. This module is imported only by host-bun.ts (never by shared
 * runtime modules, which must stay platform-neutral).
 *
 *   - audio: ffplay -nodisp -autoexit, with a JS clock for position/ended/loop
 *   - video: ffmpeg -re writing MJPEG frames to stdout; the player splits the
 *     stream into JPEG frames, writes each to a cache file and publishes it
 *     as MediaStatus.frame for <Video> to draw with the normal image painter
 *   - metadata: ffprobe (duration, dimensions, frame rate)
 *
 * Sources resolve to local files first: absolute/file:// paths, bundled
 * assets, data:audio|video URLs and remote URLs (cached under the user's
 * temp directory). Missing tools or bad sources surface as an "error" status.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileUrlToPath } from "./image-source";
import {
  clampMediaTime,
  clampMediaVolume,
  type HollowMediaPlayer,
  type MediaKind,
  type MediaPlayerOptions,
  type MediaPlaybackState,
  type MediaStatus,
} from "./media";

export const MEDIA_AUDIO_MISSING_TOOLS_MESSAGE =
  "Audio playback requires ffplay and ffprobe on PATH. Install FFmpeg and restart the app.";
export const MEDIA_VIDEO_MISSING_TOOLS_MESSAGE =
  "Video playback requires ffmpeg and ffprobe on PATH. Install FFmpeg and restart the app.";

const MAX_MEDIA_BYTES = 512 * 1024 * 1024;
const REMOTE_TIMEOUT_MS = 30000;
const TICK_INTERVAL_MS = 50;

// ---------------------------------------------------------------------------
// Pure helpers (source classification, tool arguments, ffprobe and JPEG parsing)
// ---------------------------------------------------------------------------

export type MediaSourceKind = "remote" | "data" | "bundled" | "local" | "unknown";

/** Classifies a media source string the same way image sources are classified. */
export function mediaSourceKind(src: string): MediaSourceKind {
  if (/^https?:\/\//i.test(src)) return "remote";
  if (/^data:(?:audio|video)\//i.test(src)) return "data";
  if (/^\/\$bunfs\//.test(src) || /^[A-Za-z]:\/~BUN\//i.test(src)) return "bundled";
  if (/^file:\/\//i.test(src)) return "local";
  if (/^(\/|\\\\|[A-Za-z]:[\\/])/.test(src)) return "local";
  return "unknown";
}

/** File extension (without dot) for a data:audio/* or data:video/* URL. */
export function mediaDataUrlExtension(url: string): string {
  const match = /^data:([a-z]+)\/([a-z0-9.+-]+)/i.exec(url);
  if (!match) return "bin";
  const type = match[2].toLowerCase();
  const known: Record<string, string> = {
    mpeg: match[1].toLowerCase() === "audio" ? "mp3" : "mpg",
    mp3: "mp3",
    mp4: match[1].toLowerCase() === "audio" ? "m4a" : "mp4",
    "x-m4a": "m4a",
    wav: "wav",
    "x-wav": "wav",
    wave: "wav",
    ogg: "ogg",
    flac: "flac",
    aac: "aac",
    webm: "webm",
    quicktime: "mov",
    "x-matroska": "mkv",
    "x-msvideo": "avi",
  };
  if (known[type]) return known[type];
  const cleaned = type.replace(/^x-/, "").replace(/[^a-z0-9]/g, "");
  return cleaned.slice(0, 5) || "bin";
}

/** Lowercase extension (no dot) of a path/URL; fallback when none is present. */
export function mediaFileExtension(path: string, fallback = "bin"): string {
  const clean = path.split(/[?#]/)[0];
  const match = /\.([A-Za-z0-9]{1,5})$/.exec(clean);
  return match ? match[1].toLowerCase() : fallback;
}

/** Decodes a base64 data:audio/* or data:video/* URL; null for anything else. */
export function mediaDataUrlToBytes(url: string): Uint8Array | null {
  const match = /^data:(?:audio|video)\/[a-z0-9.+-]+(?:;[a-z0-9.+-]+=[a-z0-9.+-]+)*;base64,(.*)$/is.exec(url);
  if (!match) return null;
  try {
    const binary = atob(match[1].replace(/\s+/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** Stable cache file name for a resolved source (length included to avoid stale hits). */
export function mediaCacheName(src: string, byteLength: number, extension: string): string {
  let hash = 2166136261;
  for (let i = 0; i < src.length; i++) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${(hash >>> 0).toString(16)}-${byteLength.toString(16)}.${extension}`;
}

export interface MediaProbeInfo {
  duration: number;
  width?: number;
  height?: number;
  fps?: number;
}

/** Parses a frame-rate string such as "30/1" or "30000/1001". */
export function parseFrameRate(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 && value <= 240 ? value : undefined;
  }
  if (typeof value !== "string") return undefined;
  const match = /^(\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?$/.exec(value.trim());
  if (!match) return undefined;
  const numerator = Number(match[1]);
  const denominator = match[2] !== undefined ? Number(match[2]) : 1;
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return undefined;
  const fps = numerator / denominator;
  return Number.isFinite(fps) && fps > 0 && fps <= 240 ? fps : undefined;
}

/** Extracts duration, video dimensions and frame rate from ffprobe JSON output. */
export function parseFfprobeOutput(text: string): MediaProbeInfo {
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    return { duration: 0 };
  }
  const rawDuration = Number(json?.format?.duration);
  const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0;
  const info: MediaProbeInfo = { duration };
  const streams: any[] = Array.isArray(json?.streams) ? json.streams : [];
  const hasVideo = streams.some((stream) => stream && stream.codec_type === "video");
  const video = streams.find((stream) =>
    stream && stream.codec_type === "video" && (Number(stream.width) > 0 || Number(stream.height) > 0)
  );
  if (hasVideo && video) {
    if (Number(video.width) > 0) info.width = Number(video.width);
    if (Number(video.height) > 0) info.height = Number(video.height);
    const fps = parseFrameRate(video.avg_frame_rate) ?? parseFrameRate(video.r_frame_rate);
    if (fps) info.fps = fps;
  }
  return info;
}

/** ffprobe arguments: duration from the container plus the first video stream. */
export function buildFfprobeArgs(src: string): string[] {
  return [
    "-v", "error",
    "-show_entries", "format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate",
    "-of", "json",
    src,
  ];
}

/** Formats seconds for -ss arguments. */
export function formatSeekSeconds(seconds: number): string {
  return Math.max(0, Number.isFinite(seconds) ? seconds : 0).toFixed(3);
}

/** ffplay arguments for audio playback (no window, exits at end of stream). */
export function buildFfplayArgs(
  src: string,
  options: { startTime?: number; volume?: number; muted?: boolean } = {}
): string[] {
  const volume = options.muted ? 0 : clampMediaVolume(options.volume ?? 1);
  return [
    "-hide_banner",
    "-loglevel", "error",
    "-nodisp",
    "-autoexit",
    "-ss", formatSeekSeconds(options.startTime ?? 0),
    "-volume", String(Math.round(volume * 100)),
    "-i", src,
  ];
}

/** ffmpeg arguments for the real-time MJPEG frame stream used by video playback. */
export function buildVideoStreamArgs(src: string, startTime = 0): string[] {
  return [
    "-hide_banner",
    "-loglevel", "error",
    "-nostdin",
    "-re",
    "-ss", formatSeekSeconds(startTime),
    "-i", src,
    "-an",
    "-f", "image2pipe",
    "-vcodec", "mjpeg",
    "-q:v", "5",
    "pipe:1",
  ];
}

/** ffmpeg arguments for extracting a single JPEG frame at a position. */
export function buildVideoFrameArgs(src: string, atTime = 0): string[] {
  return [
    "-hide_banner",
    "-loglevel", "error",
    "-nostdin",
    "-ss", formatSeekSeconds(atTime),
    "-i", src,
    "-an",
    "-frames:v", "1",
    "-f", "image2pipe",
    "-vcodec", "mjpeg",
    "-q:v", "5",
    "pipe:1",
  ];
}

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (left.length === 0) return right;
  const combined = new Uint8Array(left.length + right.length);
  combined.set(left, 0);
  combined.set(right, left.length);
  return combined;
}

/**
 * Pulls the first complete JPEG out of an accumulating stream buffer.
 * Returns the frame bytes and whatever follows it, or null when more bytes are
 * needed. Uses JPEG marker lengths and skips entropy-coded data (including
 * stuffed 0xFF00 bytes and restart markers) so embedded EXIF thumbnails do not
 * end the frame early.
 */
export function extractJpegFrame(input: Uint8Array): { frame: Uint8Array; rest: Uint8Array } | null {
  let start = -1;
  for (let i = 0; i + 1 < input.length; i++) {
    if (input[i] === 0xff && input[i + 1] === 0xd8) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;

  let i = start + 2;
  while (i + 1 < input.length) {
    if (input[i] !== 0xff) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < input.length && input[j] === 0xff) j++;
    if (j >= input.length) return null;
    const marker = input[j];
    if (marker === 0xd9) {
      const end = j + 1;
      return { frame: input.slice(start, end), rest: input.slice(end) };
    }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i = j + 1;
      continue;
    }
    if (j + 2 >= input.length) return null;
    const length = (input[j + 1] << 8) | input[j + 2];
    if (length < 2) return null;
    if (marker === 0xda) {
      // Entropy-coded scan: find the next real marker (not 0xFF00 or RSTn).
      let k = j + 1 + length;
      let found = -1;
      while (k + 1 < input.length) {
        if (input[k] !== 0xff) {
          k++;
          continue;
        }
        let m = k + 1;
        while (m < input.length && input[m] === 0xff) m++;
        if (m >= input.length) return null;
        const code = input[m];
        if (code === 0x00 || (code >= 0xd0 && code <= 0xd7)) {
          k = m + 1;
          continue;
        }
        found = k;
        break;
      }
      if (found < 0) return null;
      i = found;
      continue;
    }
    // Other marker segments (APPn, DQT, SOF, DHT, ...) carry a 16-bit length
    // that includes the two length bytes.
    i = j + 1 + length;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Source resolution and on-disk cache
// ---------------------------------------------------------------------------

let cacheDirectory: string | undefined;
let cacheCounter = 0;

function getCacheDirectory(): string {
  if (!cacheDirectory) {
    cacheDirectory = join(tmpdir(), "hollow-media-cache");
    mkdirSync(cacheDirectory, { recursive: true });
  }
  return cacheDirectory;
}

function bytesHash(bytes: Uint8Array): string {
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

function writeCacheFile(name: string, bytes: Uint8Array): string {
  const path = join(getCacheDirectory(), name);
  if (existsSync(path)) return path;
  const temp = `${path}.${process.pid}.${++cacheCounter}.tmp`;
  writeFileSync(temp, bytes);
  try {
    renameSync(temp, path);
  } catch {
    if (!existsSync(path)) throw new Error("Unable to store cached media");
  }
  return path;
}

function contentTypeExtension(type: string, src: string): string {
  const head = (type ?? "").split(";")[0].trim().toLowerCase();
  if (head.startsWith("audio/") || head.startsWith("video/")) {
    return mediaDataUrlExtension("data:" + head);
  }
  return mediaFileExtension(src);
}

function checkMediaBytes(bytes: Uint8Array): Uint8Array {
  if (!bytes.length) throw new Error("Media source is empty");
  if (bytes.length > MAX_MEDIA_BYTES) throw new Error("Media source exceeds 512 MB");
  return bytes;
}

/** Resolves a media source to a local file path the FFmpeg tools can open. */
export async function resolveMediaSource(src: string): Promise<string> {
  if (!src) throw new Error("Media source is empty");
  const kind = mediaSourceKind(src);
  if (kind === "data") {
    const bytes = mediaDataUrlToBytes(src);
    if (!bytes) throw new Error("Invalid data URL media source");
    return writeCacheFile(
      mediaCacheName(src, bytes.length, mediaDataUrlExtension(src)),
      checkMediaBytes(bytes)
    );
  }
  if (kind === "bundled") {
    const bytes = checkMediaBytes(new Uint8Array(readFileSync(src)));
    // Include a content hash so rebuilding with different bytes never reuses a stale copy.
    return writeCacheFile(
      mediaCacheName(`${src}#${bytesHash(bytes)}`, bytes.length, mediaFileExtension(src, "bin")),
      bytes
    );
  }
  if (kind === "local") {
    const path = fileUrlToPath(src);
    if (!existsSync(path)) throw new Error(`Media source not found: ${path}`);
    return path;
  }
  if (kind === "remote") {
    const response = await fetch(src, { signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`Media request failed: ${response.status}`);
    const type = response.headers.get("content-type") ?? "";
    if (/^(text\/|image\/)/i.test(type)) throw new Error("Remote resource is not audio or video");
    const bytes = checkMediaBytes(new Uint8Array(await response.arrayBuffer()));
    return writeCacheFile(
      mediaCacheName(src, bytes.length, contentTypeExtension(type, src)),
      bytes
    );
  }
  // Relative paths are resolved against the working directory.
  const path = resolve(src);
  if (!existsSync(path)) throw new Error(`Media source not found: ${path}`);
  return path;
}

// ---------------------------------------------------------------------------
// Processes
// ---------------------------------------------------------------------------

function spawnProcess(args: string[]) {
  return Bun.spawn(args, { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: process.env });
}

type MediaProcess = ReturnType<typeof spawnProcess>;
type MediaTools = { ffprobe: string; ffplay?: string; ffmpeg?: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readStreamText(stream: ReadableStream<Uint8Array>): Promise<string> {
  try {
    return await new Response(stream).text();
  } catch {
    return "";
  }
}

async function readStreamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function probeMedia(ffprobe: string, src: string): Promise<MediaProbeInfo> {
  const child = spawnProcess([ffprobe, ...buildFfprobeArgs(src)]);
  const [stdout, stderr, exitCode] = await Promise.all([
    readStreamText(child.stdout),
    readStreamText(child.stderr),
    child.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(stderr.trim() || `Unable to read media (ffprobe exited with code ${exitCode})`);
  }
  return parseFfprobeOutput(stdout);
}

function requireTools(kind: MediaKind): MediaTools {
  const ffprobe = Bun.which("ffprobe");
  if (kind === "audio") {
    const ffplay = Bun.which("ffplay");
    if (!ffprobe || !ffplay) throw new Error(MEDIA_AUDIO_MISSING_TOOLS_MESSAGE);
    return { ffprobe, ffplay };
  }
  const ffmpeg = Bun.which("ffmpeg");
  if (!ffprobe || !ffmpeg) throw new Error(MEDIA_VIDEO_MISSING_TOOLS_MESSAGE);
  return { ffprobe, ffmpeg };
}

// ---------------------------------------------------------------------------
// Player session
// ---------------------------------------------------------------------------

let playerCounter = 0;

class BunMediaPlayer implements HollowMediaPlayer {
  private options: MediaPlayerOptions;
  private status: MediaStatus;
  private listeners = new Set<(status: MediaStatus) => void>();
  private tools: MediaTools | undefined;
  private sourcePath: string | undefined;
  private ready = false;
  private destroyed = false;
  private wantPlay = false;
  private child: MediaProcess | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private basePosition = 0;
  private baseTime = 0;
  private stallSince: number | undefined = undefined;
  private stillToken = 0;
  private frameDir: string | undefined;
  private frameIndex = 0;

  constructor(options: MediaPlayerOptions) {
    this.options = { ...options };
    this.status = {
      kind: options.kind,
      src: options.src,
      state: "loading",
      position: clampMediaTime(options.startTime ?? 0),
      duration: 0,
      volume: clampMediaVolume(options.volume ?? 1),
      muted: options.muted ?? false,
      loop: options.loop ?? false,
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

  private emit(): void {
    if (this.destroyed) return;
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
    this.stopChild();
    this.ready = false;
    this.wantPlay = false;
    this.stillToken++;
    this.status.state = "error";
    this.status.error = message;
    this.emit();
  }

  private async prepare(): Promise<void> {
    try {
      const tools = requireTools(this.options.kind);
      this.tools = tools;
      const sourcePath = await resolveMediaSource(this.options.src);
      if (this.destroyed) return;
      const info = await probeMedia(tools.ffprobe, sourcePath);
      if (this.destroyed) return;
      this.sourcePath = sourcePath;
      this.status.duration = info.duration;
      if (info.width) this.status.videoWidth = info.width;
      if (info.height) this.status.videoHeight = info.height;
      this.status.position = clampMediaTime(this.status.position, info.duration);
      this.ready = true;

      if (this.options.kind === "video" && !this.wantPlay) {
        await this.loadStillFrame(this.status.position);
        if (this.destroyed || !this.ready) return;
      }
      if (this.wantPlay) {
        this.startPlayback(this.status.position);
      } else if (!this.destroyed) {
        this.status.state = "paused";
        this.emit();
      }
    } catch (error) {
      if (!this.destroyed) this.fail(errorMessage(error));
    }
  }

  // --- playback control -----------------------------------------------------

  play(): void {
    if (this.destroyed || this.status.state === "error") return;
    if (!this.ready) {
      // Still loading: start as soon as preparation finishes.
      this.wantPlay = true;
      return;
    }
    if (this.status.state === "playing") return;
    this.wantPlay = true;
    const from = this.status.state === "ended" ? 0 : this.status.position;
    this.startPlayback(from);
  }

  pause(): void {
    if (this.destroyed) return;
    this.wantPlay = false;
    if (!this.ready) return;
    if (this.status.state !== "playing") return;
    this.status.position = this.currentPosition();
    this.clearTicker();
    this.stopChild();
    this.stillToken++;
    this.status.state = "paused";
    this.emit();
  }

  stop(): void {
    if (this.destroyed) return;
    this.wantPlay = false;
    if (!this.ready) return;
    const wasVideo = this.options.kind === "video";
    this.clearTicker();
    this.stopChild();
    this.stillToken++;
    this.status.position = 0;
    this.status.state = "stopped";
    if (wasVideo) this.status.frame = undefined;
    this.emit();
  }

  seek(seconds: number): void {
    if (this.destroyed || !this.ready) return;
    const target = clampMediaTime(seconds, this.status.duration);
    if (this.status.state === "playing") {
      this.startPlayback(target);
      return;
    }
    this.status.position = target;
    if (this.status.state === "ended" && this.status.duration > 0 && target < this.status.duration) {
      this.status.state = "paused";
    }
    this.emit();
    if (this.options.kind === "video") void this.loadStillFrame(target);
  }

  setVolume(volume: number): void {
    if (this.destroyed) return;
    const next = clampMediaVolume(volume);
    if (next === this.status.volume) return;
    this.status.volume = next;
    this.applyAudioSettings();
    this.emit();
  }

  setMuted(muted: boolean): void {
    if (this.destroyed) return;
    const next = !!muted;
    if (next === this.status.muted) return;
    this.status.muted = next;
    this.applyAudioSettings();
    this.emit();
  }

  setLoop(loop: boolean): void {
    if (this.destroyed) return;
    const next = !!loop;
    if (next === this.status.loop) return;
    this.status.loop = next;
    this.emit();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearTicker();
    this.stillToken++;
    this.stopChild();
    this.cleanupFrames();
    this.listeners.clear();
    this.ready = false;
  }

  // --- internals ------------------------------------------------------------

  private applyAudioSettings(): void {
    // ffplay has no remote-control channel here, so a live audio stream is
    // restarted at the current position to pick up the new volume/mute state.
    if (this.options.kind !== "audio" || this.status.state !== "playing" || !this.ready) return;
    const at = this.currentPosition();
    this.startPlayback(at);
  }

  private startPlayback(from: number): void {
    if (!this.sourcePath || this.destroyed || !this.ready) return;
    this.stillToken++;
    this.stopChild();
    const at = clampMediaTime(from, this.status.duration);
    this.status.position = at;
    this.status.error = undefined;
    this.basePosition = at;
    this.baseTime = Date.now();
    this.stallSince = undefined;
    try {
      if (this.options.kind === "audio") this.startAudio(at);
      else this.startVideo(at);
    } catch (error) {
      this.fail(`Unable to start playback: ${errorMessage(error)}`);
      return;
    }
    this.status.state = "playing";
    this.startTicker();
    this.emit();
  }

  private startAudio(from: number): void {
    const ffplay = this.tools?.ffplay;
    if (!ffplay || !this.sourcePath) throw new Error(MEDIA_AUDIO_MISSING_TOOLS_MESSAGE);
    const child = spawnProcess([
      ffplay,
      ...buildFfplayArgs(this.sourcePath, {
        startTime: from,
        volume: this.status.volume,
        muted: this.status.muted,
      }),
    ]);
    this.child = child;
    this.watchExit(child);
  }

  private startVideo(from: number): void {
    const ffmpeg = this.tools?.ffmpeg;
    if (!ffmpeg || !this.sourcePath) throw new Error(MEDIA_VIDEO_MISSING_TOOLS_MESSAGE);
    this.resetFrames();
    this.status.frame = undefined;
    const child = spawnProcess([ffmpeg, ...buildVideoStreamArgs(this.sourcePath, from)]);
    this.child = child;
    void this.pumpVideo(child);
    this.watchExit(child);
  }

  private watchExit(child: MediaProcess): void {
    const stderrPromise = readStreamText(child.stderr);
    void child.exited.then(async (exitCode) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.destroyed) return;
      this.clearTicker();
      if (this.status.state !== "playing") return;
      const stderr = (await stderrPromise).trim();
      // A new child may have been started (or the player destroyed) while the
      // error stream was being read.
      if (this.destroyed || this.child !== null || this.status.state !== "playing") return;
      if (exitCode !== 0) {
        this.fail(stderr || `Playback process exited with code ${exitCode}`);
        return;
      }
      if (this.status.loop) {
        this.startPlayback(0);
        return;
      }
      const end = this.status.duration > 0 ? this.status.duration : this.currentPosition();
      this.status.position = end;
      this.status.state = "ended";
      this.emit();
    });
  }

  private async pumpVideo(child: MediaProcess): Promise<void> {
    const reader = child.stdout.getReader();
    let pending: Uint8Array = new Uint8Array(0);
    try {
      while (this.child === child) {
        const { done, value } = await reader.read();
        if (done || this.child !== child) break;
        if (value && value.length) pending = concatBytes(pending, value);
        let parsed = extractJpegFrame(pending);
        while (parsed) {
          pending = parsed.rest;
          if (this.child !== child) break;
          this.status.frame = this.writeFrame(parsed.frame);
          this.emit();
          parsed = extractJpegFrame(pending);
        }
      }
    } catch (error) {
      if (this.child === child) this.fail(`Unable to decode video frames: ${errorMessage(error)}`);
    }
  }

  private async loadStillFrame(at: number): Promise<void> {
    const ffmpeg = this.tools?.ffmpeg;
    const ffprobe = this.tools?.ffprobe;
    if (!ffmpeg || !ffprobe || !this.sourcePath || this.destroyed) return;
    const token = ++this.stillToken;
    let child: MediaProcess;
    try {
      child = spawnProcess([ffmpeg, ...buildVideoFrameArgs(this.sourcePath, at)]);
    } catch (error) {
      this.fail(`Unable to start video decoding: ${errorMessage(error)}`);
      return;
    }
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        readStreamBytes(child.stdout),
        readStreamText(child.stderr),
        child.exited,
      ]);
      if (this.destroyed || token !== this.stillToken || this.child !== null) return;
      if (exitCode !== 0) {
        if (stderr.trim()) console.warn("[Hollow] Unable to extract video frame:", stderr.trim());
        return;
      }
      const parsed = extractJpegFrame(stdout);
      if (!parsed) return;
      if (this.destroyed || token !== this.stillToken || this.child !== null) return;
      this.status.frame = this.writeFrame(parsed.frame);
      this.emit();
    } catch {
      // A missing preview frame is not fatal; the next play/seek retries.
    }
  }

  private resetFrames(): void {
    this.cleanupFrames();
    this.frameDir = join(getCacheDirectory(), `frames-${process.pid}-${++playerCounter}`);
    mkdirSync(this.frameDir, { recursive: true });
    this.frameIndex = 0;
  }

  private cleanupFrames(): void {
    if (this.frameDir) {
      try {
        rmSync(this.frameDir, { recursive: true, force: true });
      } catch { /* best-effort cleanup */ }
      this.frameDir = undefined;
    }
  }

  private writeFrame(frame: Uint8Array): string {
    if (!this.frameDir) {
      this.frameDir = join(getCacheDirectory(), `frames-${process.pid}-${++playerCounter}`);
      mkdirSync(this.frameDir, { recursive: true });
    }
    const path = join(this.frameDir, `frame-${++this.frameIndex}.jpg`);
    writeFileSync(path, frame);
    return path;
  }

  private stopChild(): void {
    const child = this.child;
    this.child = null;
    if (child) {
      try {
        child.kill();
      } catch { /* already exited */ }
    }
  }

  private startTicker(): void {
    this.clearTicker();
    this.ticker = setInterval(() => this.updateClock(), TICK_INTERVAL_MS);
  }

  private clearTicker(): void {
    if (this.ticker !== null) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  private currentPosition(): number {
    const pausedFor = this.stallSince !== undefined ? Date.now() - this.stallSince : 0;
    const elapsed = Math.max(0, Date.now() - this.baseTime - pausedFor) / 1000;
    return clampMediaTime(this.basePosition + elapsed, this.status.duration);
  }

  private updateClock(): void {
    if (this.destroyed || this.status.state !== "playing" || !this.ready) {
      this.clearTicker();
      return;
    }
    const rawElapsed = Math.max(0, Date.now() - this.baseTime - (this.stallSince !== undefined ? Date.now() - this.stallSince : 0)) / 1000;
    // Video with no duration metadata: wait a little before the first frame
    // and then let the clock run while frames are arriving.
    if (this.options.kind === "video" && this.status.duration <= 0 && !this.status.frame) {
      if (this.stallSince === undefined) this.stallSince = Date.now();
      else if (Date.now() - this.stallSince > 5000) this.stallSince = undefined;
      return;
    }
    if (this.stallSince !== undefined) {
      // Resume the clock where it stalled (elapsed time already excludes the stall).
      const stalled = Date.now() - this.stallSince;
      this.baseTime += stalled;
      this.stallSince = undefined;
    }
    const position = clampMediaTime(this.basePosition + rawElapsed, this.status.duration);
    if (this.status.duration > 0 && position >= this.status.duration) {
      if (this.status.loop) {
        this.startPlayback(0);
        return;
      }
      this.clearTicker();
      this.stopChild();
      this.status.position = this.status.duration;
      this.status.state = "ended";
      this.emit();
      return;
    }
    this.status.position = position;
    this.emit();
  }
}

/** Creates a Bun-host audio/video playback session (FFmpeg tools required). */
export function createBunMediaPlayer(options: MediaPlayerOptions): HollowMediaPlayer {
  return new BunMediaPlayer(options);
}
