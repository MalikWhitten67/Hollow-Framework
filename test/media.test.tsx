import { afterEach, describe, expect, test } from "bun:test";
import { resetComponentInstances } from "../runtime/component";
import { blurNodeById, dispatchClick, dispatchKeyboard, focusNodeById, resetInteractionState } from "../runtime/events";
import { setHollowHost, type HollowMediaPlayer, type MediaPlayerOptions, type MediaStatus } from "../runtime/host";
import { beginRender, commitRender, flushEffects, setRenderScheduler, useState } from "../runtime/hooks";
import type { HollowChild } from "../runtime/jsx-runtime";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import {
  MEDIA_UNSUPPORTED_MESSAGE,
  clampMediaTime,
  clampMediaVolume,
  createInitialMediaStatus,
  createUnsupportedMediaPlayer,
  formatMediaTime,
  openMediaPlayer,
  type MediaPlayerApi,
} from "../runtime/media";
import {
  buildFfplayArgs,
  buildFfprobeArgs,
  buildVideoFrameArgs,
  buildVideoStreamArgs,
  extractJpegFrame,
  formatSeekSeconds,
  mediaCacheName,
  mediaDataUrlExtension,
  mediaDataUrlToBytes,
  mediaFileExtension,
  mediaSourceKind,
  parseFfprobeOutput,
  parseFrameRate,
} from "../runtime/media-bun";
import { setMeasureFn } from "../runtime/measure";
import { createPaintCommands } from "../runtime/paint";
import { resetHostRefs } from "../runtime/refs";
import { render, type RenderNode } from "../runtime/renderer";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { Audio, Video } from "../runtime/api";

setRenderScheduler(() => {});

/** Minimal structurally valid JPEG with an APP0 segment containing fake marker bytes and stuffed entropy data. */
function sampleJpeg(entropy: number[] = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,                         // SOI
    0xff, 0xe0, 0x00, 0x06, 0x41, 0x42, 0xff, 0xd9, // APP0 with 0xFFD9 inside its payload
    0xff, 0xda, 0x00, 0x04, 0x01, 0x02, // SOS header
    ...entropy,                         // entropy-coded scan (stuffing, RST, ...)
    0xff, 0xd9,                         // EOI
  ]);
}

class FakeMediaPlayer implements HollowMediaPlayer {
  options: MediaPlayerOptions;
  private status: MediaStatus;
  private listeners = new Set<(status: MediaStatus) => void>();
  calls: string[] = [];
  destroyed = false;

  constructor(options: MediaPlayerOptions) {
    this.options = { ...options };
    this.status = {
      kind: options.kind,
      src: options.src,
      state: "paused",
      position: clampMediaTime(options.startTime ?? 0),
      duration: options.kind === "video" ? 60 : 30,
      volume: clampMediaVolume(options.volume ?? 1),
      muted: options.muted ?? false,
      loop: options.loop ?? false,
    };
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  getStatus(): MediaStatus {
    return { ...this.status };
  }

  subscribe(listener: (status: MediaStatus) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(patch: Partial<MediaStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const listener of Array.from(this.listeners)) listener({ ...this.status });
  }

  play(): void {
    this.calls.push("play");
    this.emit({ state: "playing" });
  }

  pause(): void {
    this.calls.push("pause");
    this.emit({ state: "paused" });
  }

  stop(): void {
    this.calls.push("stop");
    this.emit({ state: "stopped", position: 0 });
  }

  seek(seconds: number): void {
    this.calls.push("seek:" + seconds);
    this.emit({ position: clampMediaTime(seconds, this.status.duration) });
  }

  setVolume(volume: number): void {
    this.calls.push("setVolume:" + volume);
    this.emit({ volume });
  }

  setMuted(muted: boolean): void {
    this.calls.push("setMuted:" + muted);
    this.emit({ muted });
  }

  setLoop(loop: boolean): void {
    this.calls.push("setLoop:" + loop);
    this.emit({ loop });
  }

  destroy(): void {
    this.calls.push("destroy");
    this.destroyed = true;
    this.listeners.clear();
  }
}

let created: FakeMediaPlayer[] = [];

function installTestHost(mode: "media" | "none" | "throw" = "media") {
  created = [];
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setHollowHost({
    name: "test",
    platform: "linux",
    initNative: () => {
      throw new Error("native backend is not available in unit tests");
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
    preloadImage: () => {},
    getCachedImagePath: (src) => src,
    createMediaPlayer: mode === "media"
      ? (options) => {
          const player = new FakeMediaPlayer(options);
          created.push(player);
          return player;
        }
      : mode === "throw"
        ? () => { throw new Error("boom"); }
        : undefined,
  });
}

installTestHost();

afterEach(() => {
  resetComponentInstances();
  try { flushEffects(); } catch { /* cleanups from the previous test must not mask its result */ }
  resetHostRefs();
  blurNodeById([], undefined);
  resetInteractionState();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
  setContentHeight(0);
  setRenderScheduler(() => {});
  installTestHost();
});

function mount(element: HollowChild): RenderNode[] {
  beginRender();
  const tree = render(element);
  commitRender();
  return tree;
}

/** Mounts and commits twice so state updates queued by effects are rendered. */
function mountSettled(element: HollowChild): RenderNode[] {
  mount(element);
  return mount(element);
}

function findLayoutNode(nodes: LayoutNode[], id: string): LayoutNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findLayoutNode(node.children, id);
    if (found) return found;
  }
  return null;
}

function requireLayoutNode(nodes: LayoutNode[], id: string): LayoutNode {
  const node = findLayoutNode(nodes, id);
  if (!node) throw new Error("Layout node not found: " + id);
  return node;
}

function findLayoutByType(nodes: LayoutNode[], type: string): LayoutNode | null {
  for (const node of nodes) {
    if (node.type === type) return node;
    const found = findLayoutByType(node.children, type);
    if (found) return found;
  }
  return null;
}

function collectLayoutText(nodes: LayoutNode[]): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.text) out.push(node.text);
    out.push(...collectLayoutText(node.children));
  }
  return out;
}

function clickNode(layout: LayoutNode[], id: string, ratioX = 0.5) {
  const node = requireLayoutNode(layout, id);
  return dispatchClick(layout, node.x + node.width * ratioX, node.y + node.height / 2);
}

function keydown(key: string) {
  return {
    type: "keydown" as const,
    key,
    keyCode: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    repeat: false,
  };
}

describe("media helpers", () => {
  test("classify sources, decode data URLs and name cache files", () => {
    expect(mediaSourceKind("https://example.com/a.mp4")).toBe("remote");
    expect(mediaSourceKind("data:audio/wav;base64,AAAA")).toBe("data");
    expect(mediaSourceKind("data:video/mp4;base64,AAAA")).toBe("data");
    expect(mediaSourceKind("data:image/png;base64,AAAA")).toBe("unknown");
    expect(mediaSourceKind("/$bunfs/root/tone.wav")).toBe("bundled");
    expect(mediaSourceKind("C:/~BUN/root/clip.mp4")).toBe("bundled");
    expect(mediaSourceKind("file:///C:/media/clip.mp4")).toBe("local");
    expect(mediaSourceKind("C:\\media\\clip.mp4")).toBe("local");
    expect(mediaSourceKind("clips/intro.mp4")).toBe("unknown");

    expect(mediaDataUrlExtension("data:audio/mpeg;base64,AA==")).toBe("mp3");
    expect(mediaDataUrlExtension("data:audio/x-wav;base64,AA==")).toBe("wav");
    expect(mediaDataUrlExtension("data:video/mp4;base64,AA==")).toBe("mp4");
    expect(mediaDataUrlExtension("data:video/quicktime;base64,AA==")).toBe("mov");
    expect(mediaDataUrlExtension("data:audio/ogg;codecs=opus;base64,AA==")).toBe("ogg");

    expect(mediaFileExtension("https://example.com/clip.MP4?token=1")).toBe("mp4");
    expect(mediaFileExtension("https://example.com/stream", "bin")).toBe("bin");

    const bytes = mediaDataUrlToBytes("data:audio/wav;base64," + btoa("RIFF1234"));
    expect(bytes).not.toBeNull();
    expect(new TextDecoder().decode(bytes!)).toBe("RIFF1234");
    expect(mediaDataUrlToBytes("data:image/png;base64,AAAA")).toBeNull();
    expect(mediaDataUrlToBytes("data:audio/wav;base64,@@@")).toBeNull();

    expect(mediaCacheName("a.mp3", 12, "mp3")).toBe(mediaCacheName("a.mp3", 12, "mp3"));
    expect(mediaCacheName("a.mp3", 12, "mp3")).not.toBe(mediaCacheName("b.mp3", 12, "mp3"));
    expect(mediaCacheName("a.mp3", 12, "mp3")).toEndWith("-c.mp3");
  });

  test("parse frame rates and ffprobe JSON", () => {
    expect(parseFrameRate("30/1")).toBe(30);
    expect(parseFrameRate("30000/1001")).toBeCloseTo(29.97, 2);
    expect(parseFrameRate("25")).toBe(25);
    expect(parseFrameRate("0/1")).toBeUndefined();
    expect(parseFrameRate("30/0")).toBeUndefined();
    expect(parseFrameRate("fast")).toBeUndefined();
    expect(parseFrameRate(1000)).toBeUndefined();

    const video = parseFfprobeOutput(JSON.stringify({
      format: { duration: "12.345" },
      streams: [
        { codec_type: "audio", width: 0, height: 0 },
        { codec_type: "video", width: 1280, height: 720, avg_frame_rate: "24000/1001", r_frame_rate: "24/1" },
      ],
    }));
    expect(video.duration).toBeCloseTo(12.345, 3);
    expect(video.width).toBe(1280);
    expect(video.height).toBe(720);
    expect(video.fps).toBeCloseTo(23.976, 2);

    const fallbackFps = parseFfprobeOutput(JSON.stringify({
      format: { duration: "N/A" },
      streams: [{ codec_type: "video", width: 640, height: 360, avg_frame_rate: "0/0", r_frame_rate: "25/1" }],
    }));
    expect(fallbackFps).toEqual({ duration: 0, width: 640, height: 360, fps: 25 });

    expect(parseFfprobeOutput(JSON.stringify({ format: { duration: "5" }, streams: [{ codec_type: "audio" }] }))).toEqual({ duration: 5 });
    expect(parseFfprobeOutput("not json")).toEqual({ duration: 0 });
  });

  test("build ffprobe/ffplay/ffmpeg arguments", () => {
    expect(buildFfprobeArgs("clip.mp4")).toContain("format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate");
    expect(buildFfprobeArgs("clip.mp4")[buildFfprobeArgs("clip.mp4").length - 1]).toBe("clip.mp4");
    expect(formatSeekSeconds(1.23456)).toBe("1.235");
    expect(formatSeekSeconds(-4)).toBe("0.000");
    expect(formatSeekSeconds(Number.NaN)).toBe("0.000");

    expect(buildFfplayArgs("tone.wav", { startTime: 2.5, volume: 0.4 })).toEqual([
      "-hide_banner", "-loglevel", "error", "-nodisp", "-autoexit",
      "-ss", "2.500", "-volume", "40", "-i", "tone.wav",
    ]);
    expect(buildFfplayArgs("tone.wav", { volume: 0.4, muted: true })).toContain("0");
    expect(buildFfplayArgs("tone.wav", { volume: 7 })).toContain("100");

    const stream = buildVideoStreamArgs("clip.mp4", 3);
    expect(stream).toContain("-re");
    expect(stream.slice(stream.indexOf("-ss"), stream.indexOf("-ss") + 2)).toEqual(["-ss", "3.000"]);
    expect(stream.slice(-5)).toEqual(["-vcodec", "mjpeg", "-q:v", "5", "pipe:1"]);
    expect(buildVideoStreamArgs("clip.mp4")).toContain("pipe:1");

    const still = buildVideoFrameArgs("clip.mp4", 4);
    expect(still).not.toContain("-re");
    expect(still.slice(still.indexOf("-frames:v"), still.indexOf("-frames:v") + 2)).toEqual(["-frames:v", "1"]);
    expect(still[still.length - 1]).toBe("pipe:1");
  });

  test("extract complete JPEG frames from a chunked stream with marker-like payload bytes", () => {
    const first = sampleJpeg();
    const second = sampleJpeg([0x77, 0xff, 0x00, 0x88]);
    const stream = new Uint8Array([0x00, 0x11, ...first, ...second]);

    const partial = extractJpegFrame(stream.slice(0, stream.length - 3));
    expect(partial).not.toBeNull();
    expect(Array.from(partial!.frame)).toEqual(Array.from(first));

    const leftover = new Uint8Array([...partial!.rest, ...stream.slice(stream.length - 3)]);
    const next = extractJpegFrame(leftover);
    expect(next).not.toBeNull();
    expect(Array.from(next!.frame)).toEqual(Array.from(second));
    expect(next!.rest.length).toBe(0);

    expect(extractJpegFrame(new Uint8Array([0x01, 0x02, 0x03]))).toBeNull();
    expect(extractJpegFrame(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toBeNull();
  });

  test("clamp media values, format times and create initial status", () => {
    expect(clampMediaVolume(-1)).toBe(0);
    expect(clampMediaVolume(0.25)).toBe(0.25);
    expect(clampMediaVolume(4)).toBe(1);
    expect(clampMediaVolume(Number.NaN)).toBe(1);

    expect(clampMediaTime(-3, 10)).toBe(0);
    expect(clampMediaTime(12, 10)).toBe(10);
    expect(clampMediaTime(12, 0)).toBe(12);
    expect(clampMediaTime(Number.POSITIVE_INFINITY, 10)).toBe(0);

    expect(formatMediaTime(0)).toBe("0:00");
    expect(formatMediaTime(65.9)).toBe("1:05");
    expect(formatMediaTime(3600)).toBe("1:00:00");
    expect(formatMediaTime(3725)).toBe("1:02:05");
    expect(formatMediaTime(-4)).toBe("0:00");

    expect(createInitialMediaStatus({ kind: "video", src: "a.mp4", startTime: 4, volume: 3, muted: true, loop: true })).toEqual({
      kind: "video", src: "a.mp4", state: "idle", position: 4, duration: 0, volume: 1, muted: true, loop: true,
    });
  });
});

describe("media host fallback", () => {
  test("reports unsupported hosts and wraps factory errors without throwing", () => {
    installTestHost("none");
    const unsupported = openMediaPlayer({ kind: "audio", src: "tone.mp3" });
    expect(unsupported.getStatus()).toMatchObject({
      kind: "audio", src: "tone.mp3", state: "error", error: MEDIA_UNSUPPORTED_MESSAGE,
    });
    const seen: MediaStatus[] = [];
    const unsubscribe = unsupported.subscribe((status) => seen.push(status));
    expect(() => {
      unsupported.play();
      unsupported.pause();
      unsupported.stop();
      unsupported.seek(2);
      unsupported.setVolume(0.5);
      unsupported.setMuted(true);
      unsupported.setLoop(true);
    }).not.toThrow();
    unsubscribe();
    unsupported.destroy();
    expect(seen).toEqual([]);

    installTestHost("throw");
    const failed = openMediaPlayer({ kind: "video", src: "clip.mp4" });
    expect(failed.getStatus().state).toBe("error");
    expect(failed.getStatus().error).toBe("Unable to start media playback: boom");

    const custom = createUnsupportedMediaPlayer({ kind: "video", src: "x.mp4" }, "No video here");
    expect(custom.getStatus().error).toBe("No video here");
    expect(custom.getStatus().state).toBe("error");
  });
});

describe("useMediaPlayer and <Audio>", () => {
  test("forwards controls, normalizes status, fires callbacks and deduplicates errors", () => {
    installTestHost("media");
    const events: string[] = [];
    let api: MediaPlayerApi | null = null;

    function Harness() {
      const [src] = useState("a.mp3");
      const [volume, setVolume] = useState(0.5);
      const [loop] = useState(false);
      return (
        <column>
          <Audio
            src={src}
            volume={volume}
            loop={loop}
            onPlay={(status) => events.push("play:" + status.state)}
            onPause={(status) => events.push("pause:" + status.state)}
            onEnded={(status) => events.push("ended:" + status.state)}
            onError={(status) => events.push("error:" + status.error)}
            onStateChange={(status) => events.push("state:" + status.state)}
            onTimeUpdate={(status) => events.push("time:" + status.state)}
          >
            {(player) => {
              api = player;
              return (
                <text id="audio-state">
                  {player.status.state + "|" + player.status.position.toFixed(2) + "|" + player.status.volume.toFixed(2) + "|" + String(player.status.muted) + "|" + String(player.status.loop)}
                </text>
              );
            }}
          </Audio>
          <button onClick={() => setVolume(0.8)}>volume</button>
        </column>
      );
    }

    const app = <Harness />;
    mountSettled(app);
    expect(created).toHaveLength(1);
    const player = created[0];
    expect(player.options).toMatchObject({ kind: "audio", src: "a.mp3", autoPlay: false, loop: false, volume: 0.5 });

    const layout = (tree: RenderNode[]) => calculateLayout(tree, 500, 0, 0);
    let tree = mountSettled(app);
    expect(requireLayoutNode(layout(tree), "audio-state").text).toBe("paused|0.00|0.50|false|false");

    events.length = 0;
    player.calls.length = 0;
    api!.play();
    expect(player.calls).toEqual(["play"]);
    expect(events).toEqual(["state:playing", "play:playing", "time:playing"]);
    tree = mountSettled(app);
    expect(requireLayoutNode(layout(tree), "audio-state").text).toBe("playing|0.00|0.50|false|false");

    events.length = 0;
    player.emit({ position: 12.25, duration: 30 });
    expect(events).toEqual(["time:playing"]);
    tree = mountSettled(app);
    expect(requireLayoutNode(layout(tree), "audio-state").text).toBe("playing|12.25|0.50|false|false");

    api!.seek(7.5);
    expect(player.calls).toContain("seek:7.5");
    tree = mountSettled(app);
    expect(requireLayoutNode(layout(tree), "audio-state").text).toContain("|7.50|");

    api!.seekBy(2.5);
    expect(player.calls).toContain("seek:10");

    events.length = 0;
    api!.togglePlay();
    expect(player.calls).toContain("pause");
    expect(events).toEqual(["state:paused", "pause:paused", "time:paused"]);
    tree = mountSettled(app);
    expect(requireLayoutNode(layout(tree), "audio-state").text).toStartWith("paused|");
    api!.togglePlay();
    expect(player.calls.filter((call) => call === "play")).toHaveLength(2);

    api!.setVolume(2);
    expect(player.calls).toContain("setVolume:2");
    tree = mountSettled(app);
    expect(requireLayoutNode(layout(tree), "audio-state").text).toContain("|1.00|");

    api!.setMuted(true);
    tree = mountSettled(app);
    expect(requireLayoutNode(layout(tree), "audio-state").text).toContain("|true|");
    api!.toggleMute();
    expect(player.calls).toContain("setMuted:false");
    tree = mountSettled(app);
    expect(requireLayoutNode(layout(tree), "audio-state").text).toContain("|false|");

    api!.setLoop(true);
    expect(player.calls).toContain("setLoop:true");
    tree = mountSettled(app);
    expect(requireLayoutNode(layout(tree), "audio-state").text).toEndWith("|true");

    events.length = 0;
    player.emit({ state: "error", error: "decode failed" });
    expect(events).toEqual(["state:error", "error:decode failed", "time:error"]);
    events.length = 0;
    player.emit({ state: "error", error: "decode failed" });
    expect(events).toEqual(["time:error"]);

    events.length = 0;
    player.emit({ state: "ended", error: undefined, position: 30 });
    expect(events).toEqual(["state:ended", "ended:ended", "time:ended"]);

    // Changing a mutable prop syncs through the host player without recreating it.
    api = null;
    const button = tree[0].children.find((child) => typeof child === "object" && child.type === "button") as RenderNode;
    const setVolume = button.props.onClick as () => void;
    setVolume();
    tree = mountSettled(app);
    expect(created).toHaveLength(1);
    expect(player.calls).toContain("setVolume:0.8");
    expect(requireLayoutNode(layout(tree), "audio-state").text).toContain("|0.80|");
  });

  test("destroys the old player on source change and cleans up on unmount", () => {
    installTestHost("media");
    let setSrc: (value: string) => void = () => {};
    let setVolume: (value: number) => void = () => {};
    let setLoop: (value: boolean) => void = () => {};
    let setVisible: (value: boolean) => void = () => {};

    function Harness() {
      const [src, updateSrc] = useState("a.mp3");
      const [volume, updateVolume] = useState(0.5);
      const [loop, updateLoop] = useState(false);
      const [visible, updateVisible] = useState(true);
      setSrc = updateSrc;
      setVolume = updateVolume;
      setLoop = updateLoop;
      setVisible = updateVisible;
      return (
        <column>
          {visible ? <Audio src={src} volume={volume} loop={loop} /> : <text id="gone">gone</text>}
        </column>
      );
    }

    const app = <Harness />;
    mountSettled(app);
    expect(created).toHaveLength(1);
    const first = created[0];
    expect(first.listenerCount).toBe(1);
    first.calls.length = 0;

    setVolume(0.8);
    mountSettled(app);
    expect(created).toHaveLength(1);
    expect(first.destroyed).toBe(false);
    expect(first.calls).toContain("setVolume:0.8");

    setLoop(true);
    mountSettled(app);
    expect(created).toHaveLength(1);
    expect(first.calls).toContain("setLoop:true");
    first.emit({ loop: true });

    setSrc("b.mp3");
    const tree = mountSettled(app);
    expect(created).toHaveLength(2);
    const second = created[1];
    expect(first.destroyed).toBe(true);
    expect(first.listenerCount).toBe(0);
    expect(second.destroyed).toBe(false);
    expect(second.listenerCount).toBe(1);
    expect(second.options).toMatchObject({ kind: "audio", src: "b.mp3", volume: 0.8, loop: true });
    expect(collectLayoutText(calculateLayout(tree, 400, 0, 0)).join(" ")).not.toContain("gone");

    setVisible(false);
    const unmounted = mountSettled(app);
    expect(second.destroyed).toBe(true);
    expect(second.listenerCount).toBe(0);
    expect(collectLayoutText(calculateLayout(unmounted, 400, 0, 0))).toContain("gone");
    expect(created).toHaveLength(2);
  });

  test("applies autoPlay and startTime when the player is created", () => {
    installTestHost("media");
    const events: string[] = [];
    let api: MediaPlayerApi | null = null;
    const app = (
      <Audio
        src="auto.mp3"
        autoPlay={true}
        startTime={5}
        onPlay={(status) => events.push("play:" + status.state + ":" + status.position)}
      >
        {(player) => {
          api = player;
          return <text id="auto-state">{player.status.state + ":" + player.status.position}</text>;
        }}
      </Audio>
    );
    const tree = mountSettled(app);
    expect(created).toHaveLength(1);
    const player = created[0];
    expect(player.options).toMatchObject({ kind: "audio", src: "auto.mp3", autoPlay: true, startTime: 5 });
    expect(player.calls).toContain("play");
    expect(events).toContain("play:playing:5");
    expect(requireLayoutNode(calculateLayout(tree, 300, 0, 0), "auto-state").text).toBe("playing:5");
    expect(api!.status.state).toBe("playing");
    expect(api!.status.duration).toBe(30);
  });

  test("headless <Audio> renders nothing but still runs the player", () => {
    installTestHost("media");
    const tree = mountSettled(<Audio src="tone.mp3" />);
    expect(tree).toEqual([]);
    expect(created).toHaveLength(1);
    expect(created[0].options.src).toBe("tone.mp3");
    expect(created[0].listenerCount).toBe(1);
    const nullChild = mountSettled(<Audio src="tone.mp3">{(player) => (player ? null : null)}</Audio>);
    expect(nullChild).toEqual([]);
    expect(created).toHaveLength(1);
  });
});

describe("<Video>", () => {
  test("renders poster, controls, time and paints decoded frames and errors", () => {
    installTestHost("media");
    const events: string[] = [];
    const app = (
      <Video
        id="player"
        src="clip.mp4"
        width={320}
        height={180}
        poster="/poster.png"
        onPlay={(status) => events.push("play:" + status.state)}
        onError={(status) => events.push("error:" + status.error)}
      />
    );
    let tree = mountSettled(app);
    expect(created).toHaveLength(1);
    const player = created[0];
    expect(player.options).toMatchObject({ kind: "video", src: "clip.mp4", autoPlay: false, loop: false });

    let layout = calculateLayout(tree, 640, 0, 0);
    const root = requireLayoutNode(layout, "player");
    expect(root).toMatchObject({ x: 0, y: 0, width: 320, height: 180, background: "#000000", borderRadius: 8, overflow: "hidden" });
    expect(findLayoutByType([root], "img")).toMatchObject({ imageSrc: "/poster.png", width: 320, height: 180 });
    expect(collectLayoutText([root])).toContain("Play");
    expect(collectLayoutText([root])).toContain("0:00 / 1:00");
    expect(collectLayoutText([root])).toContain("Mute");
    expect(findLayoutByType([root], "img")!.children).toHaveLength(0);

    const commands = createPaintCommands(layout, 640, 400, 0);
    expect(commands).toContainEqual({ type: "image", x: 0, y: 0, width: 320, height: 180, path: "/poster.png" });

    events.length = 0;
    player.emit({ frame: "/cache/frames/frame-1.jpg", position: 3.5 });
    expect(events).toEqual([]);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    const withFrame = requireLayoutNode(layout, "player");
    expect(findLayoutByType([withFrame], "img")).toMatchObject({ imageSrc: "/cache/frames/frame-1.jpg" });
    expect(collectLayoutText([withFrame])).toContain("0:03 / 1:00");
    expect(createPaintCommands(layout, 640, 400, 0)).toContainEqual({
      type: "image", x: 0, y: 0, width: 320, height: 180, path: "/cache/frames/frame-1.jpg",
    });

    player.emit({ state: "error", error: "decoder exploded" });
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(collectLayoutText(layout)).toContain("decoder exploded");
    expect(events).toContain("error:decoder exploded");
  });

  test("shows loading/placeholder text when no frame exists and hides controls when requested", () => {
    installTestHost("media");
    let tree = mountSettled(<Video id="plain" src="clip.mp4" width={200} height={120} controls={false} />);
    let layout = calculateLayout(tree, 400, 0, 0);
    expect(collectLayoutText([requireLayoutNode(layout, "plain")])).toContain("No video frame");
    expect(findLayoutNode(layout, "plain-play")).toBeNull();
    expect(findLayoutNode(layout, "plain-controls")).toBeNull();
    expect(findLayoutByType(layout, "img")).toBeNull();

    created[0].emit({ state: "loading" });
    tree = mountSettled(<Video id="plain" src="clip.mp4" width={200} height={120} controls={false} />);
    layout = calculateLayout(tree, 400, 0, 0);
    expect(collectLayoutText([requireLayoutNode(layout, "plain")])).toContain("Loading video...");

    tree = mountSettled(<Video id="controls" src="clip.mp4" width={200} height={120} />);
    layout = calculateLayout(tree, 400, 0, 0);
    expect(findLayoutNode(layout, "controls-controls")).not.toBeNull();
    expect(findLayoutNode(layout, "controls-play")).not.toBeNull();
    expect(findLayoutNode(layout, "controls-mute")).not.toBeNull();
    expect(findLayoutNode(layout, "controls-seek")).not.toBeNull();
  });

  test("play/pause, mute, seek clicks and keyboard seeking drive the player", () => {
    installTestHost("media");
    const app = <Video id="movie" src="clip.mp4" width={400} height={240} />;
    let tree = mountSettled(app);
    const player = created[0];
    let layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "movie-play").children[0]).toMatchObject({ type: "text", text: "Play" });

    expect(clickNode(layout, "movie-play")).toBe(true);
    expect(player.calls).toContain("play");
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "movie-play").children[0]).toMatchObject({ type: "text", text: "Pause" });

    // The seek track spans the video width minus the control padding (400 - 16 = 384 px).
    const seek = requireLayoutNode(layout, "movie-seek");
    expect(seek.width).toBe(384);
    expect(clickNode(layout, "movie-seek", 0.5)).toBe(true);
    expect(player.calls).toContain("seek:30");
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(collectLayoutText([requireLayoutNode(layout, "movie-controls")])).toContain("0:30 / 1:00");

    expect(clickNode(layout, "movie-mute")).toBe(true);
    expect(player.calls).toContain("setMuted:true");
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "movie-mute").children[0]).toMatchObject({ type: "text", text: "Unmute" });
    expect(clickNode(layout, "movie-mute")).toBe(true);
    expect(player.calls).toContain("setMuted:false");

    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(focusNodeById(layout, "movie-seek")).toBe(true);
    expect(dispatchKeyboard(layout, keydown("ArrowRight"))).toBe(true);
    expect(player.calls).toContain("seek:35");
    expect(dispatchKeyboard(layout, keydown("ArrowLeft"))).toBe(true);
    // seekBy reads the live player position (35 after the first key), so it lands at 30.
    expect(player.calls).toContain("seek:30");
    expect(player.calls.filter((call) => call === "seek:30")).toHaveLength(2);

    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(clickNode(layout, "movie-play")).toBe(true);
    expect(player.calls).toContain("pause");
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "movie-play").children[0]).toMatchObject({ type: "text", text: "Play" });

    // Keyboard activation on the focused play button toggles playback too.
    expect(focusNodeById(layout, "movie-play")).toBe(true);
    expect(dispatchKeyboard(layout, keydown(" "))).toBe(true);
    expect(player.calls.filter((call) => call === "play")).toHaveLength(2);
  });

  test("renders native hollow-media pseudo frames as img commands and clears them on stop", () => {
    installTestHost("media");
    const app = <Video id="native" src="clip.mp4" width={320} height={180} />;
    let tree = mountSettled(app);
    const player = created[0];
    player.emit({ state: "paused", frame: "hollow-media://4", videoWidth: 960, videoHeight: 540 });
    tree = mountSettled(app);
    let layout = calculateLayout(tree, 640, 400, 0);
    expect(findLayoutByType(layout, "img")).toMatchObject({ imageSrc: "hollow-media://4" });
    const images = createPaintCommands(layout, 640, 400, 0).filter((cmd) => cmd.type === "image");
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ type: "image", width: 320, height: 180, path: "hollow-media://4" });
    expect(collectLayoutText([requireLayoutNode(layout, "native")]).join(" ")).not.toContain("No video frame");
    expect(collectLayoutText([requireLayoutNode(layout, "native-controls")]).join(" ")).toContain("Play");

    player.emit({ state: "stopped", position: 0, frame: undefined });
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 400, 0);
    expect(findLayoutByType(layout, "img")).toBeNull();
    expect(collectLayoutText([requireLayoutNode(layout, "native")]).join(" ")).toContain("Stopped");
  });
});
