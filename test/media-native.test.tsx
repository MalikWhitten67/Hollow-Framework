import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HollowNative, MediaStatus } from "../runtime/host";
import {
  MEDIA_FRAME_SCHEME,
  mediaFrameUrl,
  parseMediaFrameId,
} from "../runtime/media-frame";
import {
  NATIVE_MEDIA_LOAD_ERROR,
  NATIVE_MEDIA_OPEN_ERROR,
  NativeMediaPlayer,
  applyNativeMediaStatus,
  parseNativeMediaStatus,
} from "../runtime/media-native";
import { createNativeRenderer } from "../runtime/native-renderer";
import type { PaintCommand } from "../runtime/paint";
import { translateMatrix } from "../runtime/transform";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(check: () => boolean, label = "condition", timeout = 1500): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error("Timed out waiting for " + label);
    await sleep(10);
  }
}

type MediaCall = unknown[];

function statusJson(patch: Record<string, unknown> = {}): string {
  return JSON.stringify({
    state: "paused",
    position: 0,
    duration: 0,
    volume: 1,
    muted: false,
    loop: false,
    videoWidth: 0,
    videoHeight: 0,
    frame: false,
    ...patch,
  });
}

/**
 * Fake hollow_media_* native layer. Playback control calls are recorded as
 * [name, ...args]; hollow_media_get_status returns whatever status is set.
 */
function makeNative() {
  const calls: MediaCall[] = [];
  let statusValue: string | null = statusJson({ state: "loading" });
  let createResult = 1;
  let nextId = 1;
  const record = (name: string) => (...args: unknown[]) => {
    calls.push([name, ...args]);
  };
  const native = {
    hollow_media_create: (...args: unknown[]) => {
      calls.push(["create", ...args]);
      return createResult ? nextId++ : 0;
    },
    hollow_media_destroy: record("destroy"),
    hollow_media_play: record("play"),
    hollow_media_pause: record("pause"),
    hollow_media_stop: record("stop"),
    hollow_media_seek: record("seek"),
    hollow_media_set_volume: record("set_volume"),
    hollow_media_set_muted: record("set_muted"),
    hollow_media_set_loop: record("set_loop"),
    hollow_media_get_status: (id: number) => {
      calls.push(["get_status", id]);
      return statusValue;
    },
    hollow_media_draw: record("draw"),
  } as unknown as HollowNative;
  return {
    native,
    calls,
    setStatus(value: string | null) { statusValue = value; },
    setCreateResult(value: number) { createResult = value; },
    countGetStatus: () => calls.filter((call) => call[0] === "get_status").length,
    first: (name: string) => calls.find((call) => call[0] === name),
  };
}

function makePlayer(
  native: HollowNative,
  options: Partial<ConstructorParameters<typeof NativeMediaPlayer>[0]> = {},
  resolveSource: (src: string) => Promise<string> = async (src) => "/cache/" + src
) {
  return new NativeMediaPlayer(
    { kind: "audio", src: "tone.wav", ...options },
    async () => native,
    resolveSource
  );
}

describe("native media frame helpers", () => {
  test("mediaFrameUrl and parseMediaFrameId round-trip valid ids and reject everything else", () => {
    expect(MEDIA_FRAME_SCHEME).toBe("hollow-media://");
    expect(mediaFrameUrl(7)).toBe("hollow-media://7");
    expect(parseMediaFrameId(mediaFrameUrl(7))).toBe(7);
    expect(parseMediaFrameId("hollow-media://12")).toBe(12);
    for (const bad of [
      undefined, null, "", "/tmp/frame.jpg", "C:\\frames\\f1.jpg",
      "hollow-media://", "hollow-media://0", "hollow-media://-3", "hollow-media://abc",
      "hollow-media://1.5", "hollow-media://1/extra", "https://example.com/hollow-media://2",
    ]) {
      expect(parseMediaFrameId(bad)).toBeNull();
    }
  });

  test("parseNativeMediaStatus rejects malformed payloads", () => {
    expect(parseNativeMediaStatus("{not json")).toBeNull();
    expect(parseNativeMediaStatus("null")).toBeNull();
    expect(parseNativeMediaStatus("42")).toBeNull();
    expect(parseNativeMediaStatus(statusJson({ state: "playing" }))).toMatchObject({ state: "playing" });
  });

  test("applyNativeMediaStatus maps fields, clamps values and only publishes frames for videos with dimensions", () => {
    const audio: MediaStatus = {
      kind: "audio", src: "tone.wav", state: "loading", position: 0, duration: 0,
      volume: 1, muted: false, loop: false,
    };
    applyNativeMediaStatus(audio, {
      state: "playing", position: 99, duration: 10, volume: 2, muted: true, loop: true,
      videoWidth: 0, videoHeight: 0, frame: true,
    }, 3);
    expect(audio).toMatchObject({
      state: "playing", position: 10, duration: 10, volume: 1, muted: true, loop: true,
    });
    expect(audio.frame).toBeUndefined();
    expect(audio.error).toBeUndefined();

    const video: MediaStatus = { ...audio, kind: "video", src: "clip.mp4" };
    applyNativeMediaStatus(video, {
      state: "paused", position: -5, duration: 5, volume: 0.5, muted: false, loop: false,
      videoWidth: 960, videoHeight: 540, frame: true,
    }, 4);
    expect(video).toMatchObject({
      state: "paused", position: 0, duration: 5, volume: 0.5,
      videoWidth: 960, videoHeight: 540, frame: "hollow-media://4",
    });

    // A frame flag without decoded dimensions must not publish a surface.
    applyNativeMediaStatus(video, {
      state: "loading", position: 0, duration: 5, volume: 0.5, muted: false, loop: false,
      videoWidth: 0, videoHeight: 0, frame: true,
    }, 4);
    expect(video.frame).toBeUndefined();

    // Unknown states keep the previous state; "error" surfaces the message or a fallback.
    applyNativeMediaStatus(video, { state: "bogus", position: 1, duration: 5, volume: 0.5, videoWidth: 960, videoHeight: 540, frame: true }, 4);
    expect(video.state).toBe("loading");
    expect(video.frame).toBe("hollow-media://4");
    applyNativeMediaStatus(video, { state: "error", position: 1, duration: 5, frame: false, error: "Opening media source failed (0x80070002)." }, 4);
    expect(video.state).toBe("error");
    expect(video.error).toBe("Opening media source failed (0x80070002).");
    expect(video.frame).toBeUndefined();
    applyNativeMediaStatus(video, { state: "error", position: 0, duration: 0 }, 4);
    expect(video.error).toBe(NATIVE_MEDIA_OPEN_ERROR);
    applyNativeMediaStatus(video, { state: "paused", position: 1, duration: 5 }, 4);
    expect(video.error).toBeUndefined();
  });
});

describe("NativeMediaPlayer", () => {
  test("opens native audio with resolved sources, polls status and forwards controls", async () => {
    const fake = makeNative();
    const player = makePlayer(fake.native, {
      src: "tone.wav", autoPlay: true, loop: true, muted: true, volume: 0.25, startTime: 1.5,
    });
    const seen: MediaStatus[] = [];
    player.subscribe((status) => seen.push(status));

    await waitUntil(() => fake.first("create") !== undefined, "create");
    expect(fake.first("create")).toEqual(["create", 0, "/cache/tone.wav", 1, 1, 1, 0.25, 1.5]);
    expect(player.getStatus().state).toBe("loading");

    fake.setStatus(statusJson({
      state: "playing", position: 1.9, duration: 12.25, volume: 0.25, muted: true, loop: true,
    }));
    await waitUntil(() => player.getStatus().state === "playing", "playing");
    expect(player.getStatus()).toMatchObject({
      state: "playing", position: 1.9, duration: 12.25, volume: 0.25, muted: true, loop: true,
    });
    expect(player.getStatus().frame).toBeUndefined();
    expect(seen.at(-1)).toMatchObject({ state: "playing", position: 1.9 });

    // Unchanged polls do not re-emit identical snapshots.
    const emitCount = seen.length;
    await sleep(110);
    expect(seen.length).toBe(emitCount);

    player.setVolume(0.5);
    player.setMuted(false);
    player.setLoop(false);
    expect(fake.calls).toContainEqual(["set_volume", 1, 0.5]);
    expect(fake.calls).toContainEqual(["set_muted", 1, 0]);
    expect(fake.calls).toContainEqual(["set_loop", 1, 0]);
    expect(player.getStatus()).toMatchObject({ volume: 0.5, muted: false, loop: false });
    expect(seen.length).toBe(emitCount + 3);

    // Setting the same value again is a no-op.
    player.setVolume(0.5);
    expect(seen.length).toBe(emitCount + 3);

    player.pause();
    player.play();
    player.seek(6);
    player.stop();
    expect(fake.calls).toContainEqual(["pause", 1]);
    expect(fake.calls).toContainEqual(["play", 1]);
    expect(fake.calls).toContainEqual(["seek", 1, 6]);
    expect(fake.calls).toContainEqual(["stop", 1]);
    // Seeking past the known duration clamps to the end.
    player.seek(99);
    expect(fake.calls).toContainEqual(["seek", 1, 12.25]);

    player.destroy();
    expect(fake.calls).toContainEqual(["destroy", 1]);
    player.destroy();
    expect(fake.calls.filter((call) => call[0] === "destroy")).toHaveLength(1);
    const pollsAfterDestroy = fake.countGetStatus();
    await sleep(110);
    expect(fake.countGetStatus()).toBe(pollsAfterDestroy);
  });

  test("video players publish pseudo frame URLs, pause silent autoplay and clear frames on stop", async () => {
    const fake = makeNative();
    const player = makePlayer(fake.native, { kind: "video", src: "clip.mp4" });
    await waitUntil(() => fake.first("create") !== undefined, "create");
    expect(fake.first("create")).toEqual(["create", 1, "/cache/clip.mp4", 0, 0, 0, 1, 0]);
    expect(fake.calls).toContainEqual(["pause", 1]);

    fake.setStatus(statusJson({
      state: "paused", position: 0, duration: 5.055, videoWidth: 960, videoHeight: 540, frame: true,
    }));
    await waitUntil(() => player.getStatus().frame === "hollow-media://1", "preview frame");
    expect(player.getStatus()).toMatchObject({
      state: "paused", duration: 5.055, videoWidth: 960, videoHeight: 540, frame: "hollow-media://1",
    });

    fake.setStatus(statusJson({
      state: "stopped", position: 0, duration: 5.055, videoWidth: 960, videoHeight: 540, frame: false,
    }));
    await waitUntil(() => player.getStatus().state === "stopped", "stopped");
    expect(player.getStatus().frame).toBeUndefined();
    player.destroy();
  });

  test("play()/seek() during loading are folded into the create call", async () => {
    const fake = makeNative();
    let release!: (path: string) => void;
    const gate = new Promise<string>((resolve) => { release = resolve; });
    const player = makePlayer(fake.native, { kind: "audio", src: "late.wav", autoPlay: false, startTime: 0 }, () => gate);
    player.play();
    player.seek(4);
    player.setVolume(0.3);
    player.setMuted(true);
    player.setLoop(true);
    release("/cache/late.wav");
    await waitUntil(() => fake.first("create") !== undefined, "create");
    expect(fake.first("create")).toEqual(["create", 0, "/cache/late.wav", 1, 1, 1, 0.3, 4]);
    // autoPlay is on, so the post-create pause call must not happen.
    expect(fake.calls).not.toContainEqual(["pause", 1]);
    player.destroy();
  });

  test("pausing while loading starts the native player paused", async () => {
    const fake = makeNative();
    let release!: (path: string) => void;
    const gate = new Promise<string>((resolve) => { release = resolve; });
    const player = makePlayer(fake.native, { kind: "video", src: "paused.mp4", autoPlay: true }, () => gate);
    player.pause();
    release("/cache/paused.mp4");
    await waitUntil(() => fake.first("create") !== undefined, "create");
    expect(fake.first("create")).toEqual(["create", 1, "/cache/paused.mp4", 0, 0, 0, 1, 0]);
    expect(fake.calls).toContainEqual(["pause", 1]);
    player.destroy();
  });

  test("ended and error states stop polling; play restarts polling after ended", async () => {
    const fake = makeNative();
    const player = makePlayer(fake.native);
    await waitUntil(() => fake.first("create") !== undefined, "create");

    fake.setStatus(statusJson({ state: "ended", position: 5, duration: 5 }));
    await waitUntil(() => player.getStatus().state === "ended", "ended");
    const pollsAtEnd = fake.countGetStatus();
    await sleep(110);
    expect(fake.countGetStatus()).toBe(pollsAtEnd);

    player.play();
    await waitUntil(() => fake.calls.includes ? fake.countGetStatus() > pollsAtEnd : false, "poll resumed");
    expect(fake.calls).toContainEqual(["play", 1]);
    fake.setStatus(statusJson({ state: "playing", position: 0.1, duration: 5 }));
    await waitUntil(() => player.getStatus().state === "playing", "playing");

    fake.setStatus(statusJson({ state: "error", position: 0.1, duration: 5, error: "Decoder crashed." }));
    await waitUntil(() => player.getStatus().state === "error", "error");
    expect(player.getStatus().error).toBe("Decoder crashed.");
    const pollsAtError = fake.countGetStatus();
    await sleep(110);
    expect(fake.countGetStatus()).toBe(pollsAtError);
    player.play();
    expect(fake.calls.filter((call) => call[0] === "play")).toHaveLength(1);
    player.destroy();
  });

  test("reports errors for native load failure, source failure, create failure and lost status", async () => {
    // Native library failed to load.
    const loadFail = new NativeMediaPlayer(
      { kind: "audio", src: "a.wav" },
      async () => { throw new Error("missing hollow.dll"); },
      async (src) => src
    );
    await waitUntil(() => loadFail.getStatus().state === "error", "load error");
    expect(loadFail.getStatus().error).toBe(NATIVE_MEDIA_LOAD_ERROR + " missing hollow.dll");

    // Source resolution failed (e.g. missing file or failed download).
    const fake = makeNative();
    const sourceFail = makePlayer(fake.native, { src: "missing.wav" }, async () => {
      throw new Error("Media source not found: missing.wav");
    });
    await waitUntil(() => sourceFail.getStatus().state === "error", "source error");
    expect(sourceFail.getStatus().error).toBe("Media source not found: missing.wav");
    expect(fake.first("create")).toBeUndefined();

    // hollow_media_create returned 0.
    const noSlot = makeNative();
    noSlot.setCreateResult(0);
    const createFail = makePlayer(noSlot.native);
    await waitUntil(() => createFail.getStatus().state === "error", "create error");
    expect(createFail.getStatus().error).toBe(NATIVE_MEDIA_OPEN_ERROR);

    // Status disappeared while the player existed.
    const lost = makeNative();
    const lostPlayer = makePlayer(lost.native);
    await waitUntil(() => lost.first("create") !== undefined, "create");
    lost.setStatus(null);
    await waitUntil(() => lostPlayer.getStatus().state === "error", "lost status");
    expect(lostPlayer.getStatus().error).toBe("The native media player is no longer available.");
    // A vanished slot must not be destroyed again.
    lostPlayer.destroy();
    expect(lost.first("destroy")).toBeUndefined();

    // Malformed status JSON is treated like a lost player.
    const garbled = makeNative();
    const garbledPlayer = makePlayer(garbled.native);
    await waitUntil(() => garbled.first("create") !== undefined, "create");
    garbled.setStatus("{broken");
    await waitUntil(() => garbledPlayer.getStatus().state === "error", "garbled status");
    expect(garbledPlayer.getStatus().error).toBe("The native media player is no longer available.");

    loadFail.destroy();
    sourceFail.destroy();
    createFail.destroy();
  });
});

describe("native renderer media surfaces", () => {
  function recordingNative(calls: unknown[][]) {
    const record = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); };
    return {
      hollow_clear_commands: record("clear_commands"),
      hollow_set_clip: record("set_clip"),
      hollow_set_clip_round_rect: record("set_clip_round_rect"),
      hollow_clear_clip: record("clear_clip"),
      hollow_set_transform: record("set_transform"),
      hollow_fill_rect: record("fill_rect"),
      hollow_fill_gradient_rect: record("fill_gradient_rect"),
      hollow_fill_round_rect: record("fill_round_rect"),
      hollow_draw_image_file: record("draw_image_file"),
      hollow_draw_text: record("draw_text"),
      hollow_set_font_family: record("set_font_family"),
      hollow_media_draw: record("media_draw"),
      hollow_request_redraw: record("request_redraw"),
      hollow_request_redraw_rect: record("request_redraw_rect"),
    } as unknown as HollowNative;
  }

  test("hollow-media pseudo images queue hollow_media_draw instead of drawing a file", () => {
    const calls: unknown[][] = [];
    const commands = [
      { type: "image", x: 10.4, y: 20.6, width: 320, height: 180, path: "hollow-media://7" },
      { type: "image", x: 0, y: 0, width: 20, height: 10, path: "/tmp/a.png" },
    ] as PaintCommand[];
    createNativeRenderer(recordingNative(calls)).render(commands, 640, 360);
    expect(calls).toEqual([
      ["clear_commands"],
      ["set_clip", 0, 0, 640, 360],
      ["media_draw", 7, 10, 21, 320, 180],
      ["draw_image_file", 0, 0, 20, 10, "/tmp/a.png"],
      ["clear_clip"],
      ["request_redraw"],
    ]);
  });

  test("transformed media surfaces are skipped while ordinary transformed images still draw", () => {
    const calls: unknown[][] = [];
    const tf = translateMatrix(10, 20);
    const commands = [
      { type: "image", x: 0, y: 0, width: 320, height: 180, path: "hollow-media://9", transform: tf },
      { type: "image", x: 1, y: 2, width: 20, height: 10, path: "/tmp/b.png", transform: tf },
    ] as PaintCommand[];
    createNativeRenderer(recordingNative(calls)).render(commands, 640, 360);
    expect(calls.filter((call) => call[0] === "media_draw")).toEqual([]);
    expect(calls).toContainEqual(["draw_image_file", 1, 2, 20, 10, "/tmp/b.png"]);
    // Each transformed surface is bracketed set/reset, including the skipped
    // native media surface, so the matrix never leaks into later commands.
    expect(calls.filter((call) => call[0] === "set_transform")).toHaveLength(4);
    const resets = calls.filter((call) =>
      call[0] === "set_transform" && call[1] === 1 && call[2] === 0 && call[3] === 0 &&
      call[4] === 1 && call[5] === 0 && call[6] === 0
    );
    expect(resets).toHaveLength(2);
  });
});

describe("native media ABI declarations", () => {
  const MEDIA_SYMBOLS = [
    "hollow_media_create", "hollow_media_destroy", "hollow_media_play", "hollow_media_pause",
    "hollow_media_stop", "hollow_media_seek", "hollow_media_set_volume", "hollow_media_set_muted",
    "hollow_media_set_loop", "hollow_media_get_status", "hollow_media_draw",
  ];

  test("Core/hollow.h, the Bun FFI schema and the QuickJS bridge declare every media symbol", () => {
    const root = process.cwd();
    const header = readFileSync(join(root, "Core", "hollow.h"), "utf8");
    const schemaSource = readFileSync(join(root, "runtime", "native-bun.ts"), "utf8");
    const quickjs = readFileSync(join(root, "Core", "quickjs", "hollow_quickjs.c"), "utf8");
    const schemaBlock = schemaSource.slice(
      schemaSource.indexOf("const SCHEMA = {"),
      schemaSource.indexOf("} as const;", schemaSource.indexOf("const SCHEMA = {"))
    );
    for (const symbol of MEDIA_SYMBOLS) {
      expect(header).toContain("HOLLOW_EXPORT");
      expect(new RegExp("HOLLOW_EXPORT[^(]*\\b" + symbol + "\\(").test(header)).toBe(true);
      expect(new RegExp("^\\s+" + symbol + ":", "m").test(schemaBlock)).toBe(true);
      expect(quickjs).toContain('"' + symbol + '"');
    }
  });
});
