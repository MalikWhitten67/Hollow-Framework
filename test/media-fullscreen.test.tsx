import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resetComponentInstances } from "../runtime/component";
import {
  blurNodeById,
  dispatchClick,
  dispatchKeyboard,
  dispatchMouseMove,
  focusNodeById,
  resetInteractionState,
  updateInteractionState,
} from "../runtime/events";
import {
  getFullscreenOwner,
  isFullscreen,
  isFullscreenSupported,
  registerFullscreenBackend,
  setFullscreen,
  toggleFullscreen,
} from "../runtime/fullscreen";
import { setHollowHost, type HollowMediaPlayer, type HollowNative, type MediaPlayerOptions, type MediaStatus } from "../runtime/host";
import { beginRender, commitRender, flushEffects, setRenderScheduler } from "../runtime/hooks";
import type { HollowChild } from "../runtime/jsx-runtime";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import { clampMediaTime, clampMediaVolume } from "../runtime/media";
import { setMeasureFn } from "../runtime/measure";
import { createPaintCommands } from "../runtime/paint";
import { resetHostRefs } from "../runtime/refs";
import { render, type RenderNode } from "../runtime/renderer";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { DEFAULT_VIDEO_CONTROL_COLORS, Video, type VideoControlsApi } from "../runtime/api";

setRenderScheduler(() => {});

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

  play(): void { this.calls.push("play"); this.emit({ state: "playing" }); }
  pause(): void { this.calls.push("pause"); this.emit({ state: "paused" }); }
  stop(): void { this.calls.push("stop"); this.emit({ state: "stopped", position: 0 }); }
  seek(seconds: number): void {
    this.calls.push("seek:" + seconds);
    this.emit({ position: clampMediaTime(seconds, this.status.duration) });
  }
  setVolume(volume: number): void { this.calls.push("setVolume:" + volume); this.emit({ volume }); }
  setMuted(muted: boolean): void { this.calls.push("setMuted:" + muted); this.emit({ muted }); }
  setLoop(loop: boolean): void { this.calls.push("setLoop:" + loop); this.emit({ loop }); }
  destroy(): void {
    this.calls.push("destroy");
    this.destroyed = true;
    this.listeners.clear();
  }
}

let created: FakeMediaPlayer[] = [];

function installTestHost() {
  created = [];
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setHollowHost({
    name: "test",
    platform: "linux",
    initNative: () => { throw new Error("native backend is not available in unit tests"); },
    setTimeout: () => 0,
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
    preloadImage: () => {},
    getCachedImagePath: (src) => src,
    createMediaPlayer: (options) => {
      const player = new FakeMediaPlayer(options);
      created.push(player);
      return player;
    },
  });
}

installTestHost();

afterEach(() => {
  resetComponentInstances();
  try { flushEffects(); } catch { /* cleanups must not mask the test result */ }
  setFullscreen(false);
  registerFullscreenBackend(null);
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

/** Mounts and commits twice so state updates queued by handlers/effects are rendered. */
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

function fakeNative(setCalls: number[], initialFullscreen = 0) {
  let state = initialFullscreen;
  return {
    hollow_is_fullscreen: () => state,
    hollow_set_fullscreen: (value: number) => { setCalls.push(value); state = value ? 1 : 0; return state; },
  } as unknown as HollowNative;
}

describe("fullscreen state store", () => {
  test("tracks the owner and drives the native switch when it changes", () => {
    registerFullscreenBackend(null);
    expect(isFullscreenSupported()).toBe(false);
    expect(isFullscreen()).toBe(false);

    const calls: number[] = [];
    registerFullscreenBackend(fakeNative(calls));
    expect(isFullscreenSupported()).toBe(true);
    expect(isFullscreen()).toBe(false);

    expect(setFullscreen(true, "a")).toBe(true);
    expect(isFullscreen()).toBe(true);
    expect(getFullscreenOwner()).toBe("a");
    expect(calls).toEqual([1]);

    // Re-requesting fullscreen for another owner only moves the owner tag.
    expect(setFullscreen(true, "b")).toBe(true);
    expect(getFullscreenOwner()).toBe("b");
    expect(calls).toEqual([1]);

    expect(toggleFullscreen("b")).toBe(false);
    expect(isFullscreen()).toBe(false);
    expect(getFullscreenOwner()).toBeNull();
    expect(calls).toEqual([1, 0]);

    // A backend without fullscreen still flips the flag for in-window surfaces.
    registerFullscreenBackend({ hollow_is_fullscreen: () => 0 } as unknown as HollowNative);
    expect(isFullscreenSupported()).toBe(false);
    expect(setFullscreen(true, "a")).toBe(true);
    expect(isFullscreen()).toBe(true);
    setFullscreen(false);
    expect(isFullscreen()).toBe(false);
  });
});

describe("<Video> fullscreen", () => {
  test("the fullscreen pill switches the window and expands the video to a fixed viewport overlay", () => {
    installTestHost();
    setViewport(400, 640);
    const calls: number[] = [];
    registerFullscreenBackend(fakeNative(calls));
    const changes: boolean[] = [];
    const app = (
      <box style={{ width: 640, height: 600, flexDirection: "column", background: "#ffffff" }}>
        <box id="page-content" style={{ width: 640, height: 400, background: "#ffffff" }} />
        <Video
          id="fs"
          src="clip.mp4"
          width={320}
          height={180}
          onFullscreenChange={(value) => changes.push(value)}
        />
      </box>
    );
    let tree = mountSettled(app);
    const player = created[0];
    let layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "fs")).toMatchObject({ position: "relative", x: 0, y: 400, width: 320, height: 180, borderRadius: 8, zIndex: undefined });
    expect(requireLayoutNode(layout, "fs-fullscreen").children[0]).toMatchObject({ type: "text", text: "Full" });
    expect(changes).toEqual([]);
    expect(calls).toEqual([]);

    expect(clickNode(layout, "fs-fullscreen")).toBe(true);
    expect(isFullscreen()).toBe(true);
    expect(getFullscreenOwner()).toBe("fs");
    expect(calls).toEqual([1]);

    player.emit({ frame: "hollow-media://1", position: 12 });
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    const root = requireLayoutNode(layout, "fs");
    expect(root).toMatchObject({
      position: "fixed", zIndex: 2000, x: 0, y: 0, width: 640, height: 400,
      borderRadius: 0, overflow: "hidden", background: "#000000",
    });
    expect(requireLayoutNode(layout, "fs-fullscreen").children[0]).toMatchObject({ type: "text", text: "Exit" });
    expect(findLayoutByType([root], "img")).toMatchObject({ imageSrc: "hollow-media://1", width: 640, height: 400 });
    // The seek track spans the fullscreen viewport minus the control padding.
    const seek = requireLayoutNode(layout, "fs-seek");
    expect(seek.width).toBe(624);
    expect(changes).toEqual([true]);
    const commands = createPaintCommands(layout, 640, 400, 0);
    expect(commands).toContainEqual({ type: "image", x: 0, y: 0, width: 640, height: 400, path: "hollow-media://1" });
    // The fullscreen overlay ignores ancestor page scrolling.
    expect(createPaintCommands(layout, 640, 400, 120)).toContainEqual({
      type: "image", x: 0, y: 0, width: 640, height: 400, path: "hollow-media://1",
    });

    // Seeking uses the expanded track width.
    expect(clickNode(layout, "fs-seek", 0.5)).toBe(true);
    expect(player.calls).toContain("seek:30");

    // Escape leaves fullscreen from a focused control.
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(focusNodeById(layout, "fs-fullscreen")).toBe(true);
    expect(dispatchKeyboard(layout, keydown("Escape"))).toBe(true);
    expect(isFullscreen()).toBe(false);
    expect(getFullscreenOwner()).toBeNull();
    expect(calls).toEqual([1, 0]);

    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "fs")).toMatchObject({ position: "relative", x: 0, y: 400, width: 320, height: 180, borderRadius: 8 });
    expect(requireLayoutNode(layout, "fs-fullscreen").children[0]).toMatchObject({ type: "text", text: "Full" });
    expect(changes).toEqual([true, false]);
  });

  test("leaving fullscreen restores layout and unmounting the video exits fullscreen", () => {
    installTestHost();
    setViewport(400, 640);
    const calls: number[] = [];
    registerFullscreenBackend(fakeNative(calls));
    const app = (
      <box style={{ width: 640, height: 400, flexDirection: "column" }}>
        <Video id="bye" src="clip.mp4" width={320} height={180} />
      </box>
    );
    let tree = mountSettled(app);
    let layout = calculateLayout(tree, 640, 0, 0);
    expect(clickNode(layout, "bye-fullscreen")).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "bye")).toMatchObject({ position: "fixed", x: 0, y: 0, width: 640, height: 400 });
    expect(calls).toEqual([1]);

    // Leaving fullscreen programmatically restores the inline layout.
    setFullscreen(false);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "bye")).toMatchObject({ position: "relative", x: 0, y: 0, width: 320, height: 180, borderRadius: 8, zIndex: undefined });
    expect(requireLayoutNode(layout, "bye-fullscreen").children[0]).toMatchObject({ text: "Full" });
    expect(calls).toEqual([1, 0]);

    // Enter again, then render a tree without the video: its cleanup exits fullscreen.
    expect(clickNode(layout, "bye-fullscreen")).toBe(true);
    expect(isFullscreen()).toBe(true);
    expect(calls).toEqual([1, 0, 1]);
    beginRender();
    render(<box id="empty" style={{ width: 640, height: 400 }} />);
    commitRender();
    expect(isFullscreen()).toBe(false);
    expect(getFullscreenOwner()).toBeNull();
    expect(calls).toEqual([1, 0, 1, 0]);
  });

  test("only the video that owns fullscreen becomes the fixed overlay", () => {
    installTestHost();
    setViewport(400, 640);
    const calls: number[] = [];
    registerFullscreenBackend(fakeNative(calls));
    const app = (
      <box style={{ width: 640, height: 400, flexDirection: "column" }}>
        <Video id="first" src="a.mp4" width={320} height={180} />
        <Video id="second" src="b.mp4" width={320} height={180} />
      </box>
    );
    let tree = mountSettled(app);
    let layout = calculateLayout(tree, 640, 0, 0);
    expect(clickNode(layout, "second-fullscreen")).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "second")).toMatchObject({ position: "fixed", x: 0, y: 0, width: 640, height: 400, zIndex: 2000 });
    expect(requireLayoutNode(layout, "first")).toMatchObject({ position: "relative", width: 320, height: 180 });
    expect(requireLayoutNode(layout, "first-fullscreen").children[0]).toMatchObject({ text: "Full" });

    // Another owner taking over swaps which video paints fullscreen.
    setFullscreen(true, "first");
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "first")).toMatchObject({ position: "fixed", width: 640, height: 400 });
    expect(requireLayoutNode(layout, "second")).toMatchObject({ position: "relative", width: 320, height: 180 });
    expect(calls).toEqual([1]);
  });
});

describe("<Video> control visibility and customization", () => {
  test("autoplay hides controls until hovered or focused", () => {
    installTestHost();
    setViewport(400, 640);
    const app = <Video id="auto" src="clip.mp4" width={320} height={180} autoPlay />;
    let tree = mountSettled(app);
    expect(created[0].options.autoPlay).toBe(true);
    let layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "auto-controls")).toBeNull();
    expect(findLayoutNode(layout, "auto-play")).toBeNull();
    expect(requireLayoutNode(layout, "auto").focusable).toBe(true);

    // Hovering the video reveals the controls.
    expect(updateInteractionState(layout, 40, 40, false)).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "auto-controls")).not.toBeNull();
    const play = requireLayoutNode(layout, "auto-play");
    expect(play).toMatchObject({ background: "#1f1f23", height: 28, borderRadius: 999 });

    // Moving onto a control keeps them visible.
    expect(updateInteractionState(layout, play.x + 4, play.y + 4, false)).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "auto-controls")).not.toBeNull();

    // Leaving the video hides them again.
    expect(updateInteractionState(layout, 600, 300, false)).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "auto-controls")).toBeNull();

    // Focusing the video itself reveals them without hover.
    expect(focusNodeById(layout, "auto")).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "auto-controls")).not.toBeNull();

    // Moving focus onto a control keeps them visible.
    expect(focusNodeById(layout, "auto-play")).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "auto-controls")).not.toBeNull();

    // Blurring the focused control hides them.
    blurNodeById(layout, "auto-play");
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "auto-controls")).toBeNull();

    // Focusing and blurring the video root works the same way.
    expect(focusNodeById(layout, "auto")).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "auto-controls")).not.toBeNull();
    blurNodeById(layout, "auto");
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "auto-controls")).toBeNull();
  });

  test("controls stay visible without autoPlay, or with autoHideControls set explicitly", () => {
    installTestHost();
    setViewport(400, 640);
    // Non-autoplay: visible out of the box.
    let tree = mountSettled(<Video id="idle" src="clip.mp4" width={320} height={180} />);
    let layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "idle-controls")).not.toBeNull();

    // Autoplay with auto-hide turned off keeps the bar visible.
    tree = mountSettled(<Video id="shown" src="clip.mp4" width={320} height={180} autoPlay autoHideControls={false} />);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "shown-controls")).not.toBeNull();

    // Non-autoplay with auto-hide turned on hides the bar until hover.
    tree = mountSettled(<Video id="hidden" src="clip.mp4" width={320} height={180} autoHideControls />);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "hidden-controls")).toBeNull();
    expect(updateInteractionState(layout, 20, 20, false)).toBe(true);
    tree = mountSettled(<Video id="hidden" src="clip.mp4" width={320} height={180} autoHideControls />);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "hidden-controls")).not.toBeNull();
  });

  test("control colors, styles and a custom controls render function reshape the bar", () => {
    installTestHost();
    setViewport(400, 640);
    const app = (
      <Video
        id="styled"
        src="clip.mp4"
        width={400}
        height={240}
        controlColors={{ accent: "#00ff00", button: "#112233", time: "#445566", text: "#abcdef" }}
        controlsStyle={{ height: 84 }}
        buttonsStyle={{ gap: 12 }}
        buttonStyle={{ borderRadius: 4 }}
        progressStyle={{ height: 18 }}
      />
    );
    let tree = mountSettled(app);
    let layout = calculateLayout(tree, 640, 0, 0);
    const controls = requireLayoutNode(layout, "styled-controls");
    expect(controls).toMatchObject({ height: 84, background: undefined });
    const play = requireLayoutNode(layout, "styled-play");
    expect(play).toMatchObject({ height: 28, background: "#112233", borderRadius: 4 });
    expect(play.children[0]).toMatchObject({ type: "text", text: "Play", color: "#abcdef" });
    expect(requireLayoutNode(layout, "styled-time").background).toBe("#445566");
    expect(requireLayoutNode(layout, "styled-seek").height).toBe(18);
    // The seek track shows a red fill and a white knob by default; the fill is
    // colored with the accent override.
    const seek = requireLayoutNode(layout, "styled-seek");
    expect(seek.children.map((child) => child.background)).toEqual(["#52525b", "#00ff00", "#ffffff"]);
    expect(requireLayoutNode(layout, "styled-buttons").children.length).toBe(5);

    // Hover highlights the pill, focus adds a ring, leaving restores the base color.
    expect(updateInteractionState(layout, play.x + 4, play.y + 4, false)).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "styled-play").background).toBe("#3f3f46");
    expect(updateInteractionState(layout, 600, 300, false)).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "styled-play").background).toBe("#112233");
    expect(focusNodeById(layout, "styled-play")).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(requireLayoutNode(layout, "styled-play")).toMatchObject({ borderWidth: 1, borderColor: "#ffffff" });

    // A render function replaces the default bar entirely and receives the live API.
    const seen: VideoControlsApi[] = [];
    const custom = (
      <box style={{ width: 640, height: 400, flexDirection: "column" }}>
        <Video
          id="custom"
          src="clip.mp4"
          width={400}
          height={240}
          controls={(api: VideoControlsApi) => {
            seen.push(api);
            return (
              <box style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 32, flexDirection: "row", gap: 6 }}>
                <box id="my-fullscreen" focusable={true} tabIndex={0} onClick={api.toggleFullscreen} onFocus={api.activeHandlers.onFocus} onBlur={api.activeHandlers.onBlur}>
                  <text>{"MY FS"}</text>
                </box>
                <box id="my-quarter" focusable={true} tabIndex={0} onClick={() => api.seekToRatio(0.25)}>
                  <text>{"25%"}</text>
                </box>
                <box id="my-label">
                  <text>{api.ids.play + "|" + api.colors.accent + "|" + api.trackWidth}</text>
                </box>
              </box>
            );
          }}
        />
      </box>
    );
    // Same position in the tree and same source, so the player instance is reused.
    tree = mountSettled(custom);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "custom-controls")).toBeNull();
    expect(findLayoutNode(layout, "custom-play")).toBeNull();
    expect(findLayoutNode(layout, "my-fullscreen")).not.toBeNull();
    expect(seen[seen.length - 1]).toMatchObject({
      playing: false, loading: false, fullscreen: false, controlsVisible: true, trackWidth: 384,
      colors: DEFAULT_VIDEO_CONTROL_COLORS, ids: { play: "custom-play", seek: "custom-seek", fullscreen: "custom-fullscreen" },
    });
    expect(requireLayoutNode(layout, "my-label").children[0]).toMatchObject({ text: "custom-play|#ff0033|384" });
    const customPlayer = created[created.length - 1];
    expect(clickNode(layout, "my-quarter")).toBe(true);
    expect(customPlayer.calls).toContain("seek:15");
    expect(clickNode(layout, "my-fullscreen")).toBe(true);
    expect(isFullscreen()).toBe(true);
    tree = mountSettled(custom);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(seen[seen.length - 1]).toMatchObject({ fullscreen: true });
    expect(requireLayoutNode(layout, "custom")).toMatchObject({ position: "fixed", width: 640, height: 400 });
  });

  test("custom controls still honor auto-hide", () => {
    installTestHost();
    setViewport(400, 640);
    const app = (
      <Video
        id="custom-auto"
        src="clip.mp4"
        width={320}
        height={180}
        autoPlay
        controls={(api: VideoControlsApi) => (
          <box id="my-bar" focusable={true} tabIndex={0} onFocus={api.activeHandlers.onFocus} onBlur={api.activeHandlers.onBlur}>
            <text>{"CUSTOM"}</text>
          </box>
        )}
      />
    );
    let tree = mountSettled(app);
    let layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "my-bar")).toBeNull();
    expect(updateInteractionState(layout, 40, 40, false)).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(findLayoutNode(layout, "my-bar")).not.toBeNull();
  });
});

describe("<Video> pointer and keyboard shortcuts", () => {
  test("clicking the video toggles playback, dragging the seek bar seeks and keys navigate", () => {
    installTestHost();
    setViewport(400, 640);
    const app = <Video id="keys" src="clip.mp4" width={400} height={240} />;
    let tree = mountSettled(app);
    const player = created[0];
    let layout = calculateLayout(tree, 640, 0, 0);
    const root = requireLayoutNode(layout, "keys");

    // Clicking the video surface toggles play/pause and focuses the root.
    expect(dispatchClick(layout, root.x + 10, root.y + 10)).toBe(true);
    expect(player.calls).toContain("play");
    expect(root.onKeyDown).toBeDefined();
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    // Keyboard toggle + arrow seeking + fullscreen shortcut while the video is focused.
    expect(dispatchKeyboard(layout, keydown(" "))).toBe(true);
    expect(player.calls).toContain("pause");
    expect(dispatchKeyboard(layout, keydown("ArrowRight"))).toBe(true);
    expect(player.calls).toContain("seek:5");
    expect(dispatchKeyboard(layout, keydown("ArrowLeft"))).toBe(true);
    expect(player.calls).toContain("seek:0");
    expect(dispatchKeyboard(layout, keydown("f"))).toBe(true);
    expect(isFullscreen()).toBe(true);
    expect(getFullscreenOwner()).toBe("keys");
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(dispatchKeyboard(layout, keydown("Escape"))).toBe(true);
    expect(isFullscreen()).toBe(false);

    // Seek slider: click/drag + Home/End keys.
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    const seek = requireLayoutNode(layout, "keys-seek");
    expect(clickNode(layout, "keys-seek", 0.5)).toBe(true);
    expect(player.calls).toContain("seek:30");
    dispatchMouseMove(layout, seek.x + seek.width * 0.25, seek.y + 4);
    expect(player.calls).toContain("seek:15");
    expect(focusNodeById(layout, "keys-seek")).toBe(true);
    expect(dispatchKeyboard(layout, keydown("End"))).toBe(true);
    expect(player.calls).toContain("seek:60");
    expect(dispatchKeyboard(layout, keydown("Home"))).toBe(true);
    expect(player.calls.filter((call) => call === "seek:0")).toHaveLength(2);
  });

  test("keyboard activation on pills toggles mute and fullscreen and repeats are ignored", () => {
    installTestHost();
    setViewport(400, 640);
    const app = <Video id="pills" src="clip.mp4" width={400} height={240} />;
    let tree = mountSettled(app);
    let layout = calculateLayout(tree, 640, 0, 0);
    const player = created[0];
    expect(focusNodeById(layout, "pills-mute")).toBe(true);
    expect(dispatchKeyboard(layout, keydown("Enter"))).toBe(true);
    expect(player.calls).toContain("setMuted:true");
    expect(dispatchKeyboard(layout, keydown(" "))).toBe(true);
    expect(player.calls).toContain("setMuted:false");
    expect(dispatchKeyboard(layout, { ...keydown(" "), repeat: true })).toBe(true);
    expect(player.calls.filter((call) => call === "setMuted:true")).toHaveLength(1);

    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(focusNodeById(layout, "pills-fullscreen")).toBe(true);
    expect(dispatchKeyboard(layout, keydown(" "))).toBe(true);
    expect(isFullscreen()).toBe(true);
    tree = mountSettled(app);
    layout = calculateLayout(tree, 640, 0, 0);
    expect(focusNodeById(layout, "pills-fullscreen")).toBe(true);
    expect(dispatchKeyboard(layout, keydown("Enter"))).toBe(true);
    expect(isFullscreen()).toBe(false);
  });
});

describe("fullscreen ABI declarations", () => {
  const FULLSCREEN_SYMBOLS = ["hollow_set_fullscreen", "hollow_is_fullscreen"];

  test("Core/hollow.h, the Bun FFI schema, the QuickJS bridge and every backend declare both symbols", () => {
    const root = process.cwd();
    const header = readFileSync(join(root, "Core", "hollow.h"), "utf8");
    const schemaSource = readFileSync(join(root, "runtime", "native-bun.ts"), "utf8");
    const schemaBlock = schemaSource.slice(
      schemaSource.indexOf("const SCHEMA = {"),
      schemaSource.indexOf("} as const;", schemaSource.indexOf("const SCHEMA = {")),
    );
    const quickjs = readFileSync(join(root, "Core", "quickjs", "hollow_quickjs.c"), "utf8");
    const sources = [
      join(root, "Core", "win32", "windows.c"),
      join(root, "Core", "linux", "linux.c"),
      join(root, "Core", "android", "android.c"),
      join(root, "test", "quickjs_stub_backend.c"),
    ].map((file) => readFileSync(file, "utf8"));
    for (const symbol of FULLSCREEN_SYMBOLS) {
      expect(new RegExp("HOLLOW_EXPORT[^(]*\\b" + symbol + "\\(").test(header)).toBe(true);
      expect(new RegExp("^\\s+" + symbol + ":", "m").test(schemaBlock)).toBe(true);
      expect(quickjs).toContain('"' + symbol + '"');
      for (const source of sources) {
        expect(new RegExp("HOLLOW_EXPORT[^(]*\\b" + symbol + "\\(").test(source)).toBe(true);
      }
    }
  });
});
