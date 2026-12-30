import { afterEach, describe, expect, test } from "bun:test";
import { resetComponentInstances } from "../runtime/component";
import { setHollowHost, type HollowNative } from "../runtime/host";
import { setRenderScheduler } from "../runtime/hooks";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import { setMeasureFn } from "../runtime/measure";
import { createNativeRenderer } from "../runtime/native-renderer";
import { createPaintCommands, type PaintCommand } from "../runtime/paint";
import { resetHostRefs } from "../runtime/refs";
import { render } from "../runtime/renderer";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { Image } from "../runtime/components/Image";

setRenderScheduler(() => {});

function installStubHost(cachedImages: Record<string, string> = {}) {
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
    getCachedImagePath: (src) => cachedImages[src],
  });
}

installStubHost();

afterEach(() => {
  resetComponentInstances();
  resetHostRefs();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
  setContentHeight(0);
  setRenderScheduler(() => {});
  installStubHost();
});

function clipsOf(commands: PaintCommand[]) {
  return commands.filter((command): command is Extract<PaintCommand, { type: "clip" }> => command.type === "clip");
}

function child(id: string, type: string, extra: Partial<LayoutNode> = {}): LayoutNode {
  return { type, x: 0, y: 0, width: 20, height: 20, children: [], ...extra };
}

describe("rounded clipping", () => {
  test("clips a rounded image with a temporary rounded clip and clears the clip afterwards", () => {
    installStubHost({ "https://example.com/a.png": "/cache/a.png" });
    const commands = createPaintCommands(
      [{ type: "img", x: 10, y: 20, width: 120, height: 80, imageSrc: "https://example.com/a.png", borderRadius: 16, children: [] }],
      0,
      200,
      0
    );

    expect(commands).toEqual([
      { type: "clip", x: 10, y: 20, width: 120, height: 80, radius: 16 },
      { type: "image", x: 10, y: 20, width: 120, height: 80, path: "/cache/a.png" },
      { type: "clip", x: 0, y: 0, width: 0, height: 0 },
    ]);
  });

  test("clamps the image radius and intersects the temporary clip with the viewport clip", () => {
    installStubHost({ "https://example.com/wide.png": "/cache/wide.png" });
    const commands = createPaintCommands(
      [{ type: "img", x: 120, y: 10, width: 100, height: 60, imageSrc: "https://example.com/wide.png", borderRadius: 100, children: [] }],
      200,
      150,
      0
    );

    expect(clipsOf(commands)).toEqual([
      { type: "clip", x: 0, y: 0, width: 200, height: 150 },
      { type: "clip", x: 120, y: 10, width: 80, height: 60, radius: 30 },
      { type: "clip", x: 0, y: 0, width: 200, height: 150 },
      // createPaintCommands always restores the full-window clip for the scrollbar pass.
      { type: "clip", x: 0, y: 0, width: 200, height: 150 },
    ]);
    const imageIndex = commands.findIndex((command) => command.type === "image");
    expect(imageIndex).toBe(2);
    expect(commands[imageIndex]).toMatchObject({ type: "image", x: 120, y: 10, width: 100, height: 60, path: "/cache/wide.png" });
  });

  test("leaves square images and zero-radius images on the plain rectangular path", () => {
    installStubHost({ "https://example.com/square.png": "/cache/square.png" });
    for (const borderRadius of [undefined, 0]) {
      const commands = createPaintCommands(
        [{ type: "img", x: 20, y: 20, width: 100, height: 60, imageSrc: "https://example.com/square.png", borderRadius, children: [] }],
        300,
        200,
        0
      );
      expect(clipsOf(commands)).toEqual([
        { type: "clip", x: 0, y: 0, width: 300, height: 200 },
        { type: "clip", x: 0, y: 0, width: 300, height: 200 },
      ]);
      expect(commands).toHaveLength(3);
      expect(commands[1]).toMatchObject({ type: "image", x: 20, y: 20, width: 100, height: 60, path: "/cache/square.png" });
      expect(commands[1]).not.toHaveProperty("radius");
    }
  });

  test("rounded overflow containers clip gradients, rectangles, text and child images, then restore the parent clip", () => {
    installStubHost({ "https://example.com/child.png": "/cache/child.png" });
    const container: LayoutNode = {
      type: "box",
      x: 20,
      y: 20,
      width: 160,
      height: 120,
      borderRadius: 24,
      overflow: "hidden",
      background: "#101010",
      children: [
        { type: "box", x: 20, y: 20, width: 160, height: 120, backgroundGradient: { from: "#ff0000", to: "#0000ff", direction: "horizontal" }, children: [] },
        child("solid", "box", { x: 30, y: 30, width: 40, height: 30, background: "#22c55e" }),
        child("label", "p", { x: 30, y: 70, width: 100, height: 24, fontSize: 14, text: "inside", color: "#ffffff" }),
        { type: "img", x: 100, y: 100, width: 80, height: 60, imageSrc: "https://example.com/child.png", children: [] },
      ],
    };
    const commands = createPaintCommands([container], 300, 200, 0);

    expect(commands[0]).toEqual({ type: "clip", x: 0, y: 0, width: 300, height: 200 });
    expect(commands[1]).toMatchObject({ type: "roundrect", x: 20, y: 20, width: 160, height: 120, radius: 24, color: "#101010" });
    expect(clipsOf(commands)).toEqual([
      { type: "clip", x: 0, y: 0, width: 300, height: 200 },
      { type: "clip", x: 20, y: 20, width: 160, height: 120, radius: 24 },
      { type: "clip", x: 0, y: 0, width: 300, height: 200 },
      { type: "clip", x: 0, y: 0, width: 300, height: 200 },
    ]);

    const roundedIndex = commands.findIndex((command) => command.type === "clip" && command.radius === 24);
    const restoreIndex = commands.findIndex((command, index) => index > roundedIndex && command.type === "clip");
    expect(commands[restoreIndex]).toEqual({ type: "clip", x: 0, y: 0, width: 300, height: 200 });
    const clipped = commands.slice(roundedIndex + 1, restoreIndex).map((command) => command.type);
    expect(clipped).toEqual(["gradient", "rect", "text", "image"]);
    expect(commands.slice(roundedIndex + 1, restoreIndex)).toContainEqual(
      expect.objectContaining({ type: "image", path: "/cache/child.png" })
    );
  });

  test("nested rounded containers intersect clips, take the smaller radius, and clamp it to the intersection", () => {
    const outer: LayoutNode = {
      type: "box",
      x: 10,
      y: 10,
      width: 200,
      height: 150,
      borderRadius: 30,
      overflow: "hidden",
      children: [
        {
          type: "box",
          x: 160,
          y: 100,
          width: 100,
          height: 80,
          borderRadius: 40,
          overflow: "hidden",
          children: [child("leaf", "box", { x: 170, y: 110, width: 20, height: 20, background: "#abcdef" })],
        },
      ],
    };
    const commands = createPaintCommands([outer], 0, 300, 0);

    // Outer clip: 10..210 x 10..160, radius 30.
    // Inner box: 160..260 x 100..180, radius 40. Intersection 160..210 x
    // 100..160 (50x60): the smaller radius (30) is clamped to 25.
    expect(clipsOf(commands)).toEqual([
      { type: "clip", x: 10, y: 10, width: 200, height: 150, radius: 30 },
      { type: "clip", x: 160, y: 100, width: 50, height: 60, radius: 25 },
      { type: "clip", x: 10, y: 10, width: 200, height: 150, radius: 30 },
      { type: "clip", x: 0, y: 0, width: 0, height: 0 },
    ]);
    const leaf = commands.find((command) => command.type === "rect");
    expect(leaf).toMatchObject({ x: 170, y: 110, width: 20, height: 20, color: "#abcdef" });
  });

  test("a rounded container intersected with a rectangular parent clip keeps its corner radius", () => {
    const container: LayoutNode = {
      type: "box",
      x: 250,
      y: 20,
      width: 100,
      height: 80,
      borderRadius: 40,
      overflow: "hidden",
      children: [child("inside", "box", { x: 260, y: 30, width: 20, height: 20, background: "#334155" })],
    };
    const commands = createPaintCommands([container], 300, 200, 0);
    expect(clipsOf(commands)).toEqual([
      { type: "clip", x: 0, y: 0, width: 300, height: 200 },
      { type: "clip", x: 250, y: 20, width: 50, height: 80, radius: 25 },
      { type: "clip", x: 0, y: 0, width: 300, height: 200 },
      { type: "clip", x: 0, y: 0, width: 300, height: 200 },
    ]);
  });

  test("transformed clipping containers scale the corner radius of their AABB clip", () => {
    const container: LayoutNode = {
      type: "box",
      x: 50,
      y: 50,
      width: 100,
      height: 50,
      overflow: "hidden",
      borderRadius: 8,
      transform: "scale(2)",
      transformOrigin: "center",
      children: [child("scaled", "box", { x: 60, y: 60, width: 20, height: 20, background: "#123456" })],
    };
    const commands = createPaintCommands([container], 0, 300, 0);

    // scale(2) around (100, 75) gives an AABB of (0, 25, 200, 100); the
    // radius scales by sqrt(|det|) = 2. Clip commands still carry no transform.
    expect(clipsOf(commands)).toEqual([
      { type: "clip", x: 0, y: 25, width: 200, height: 100, radius: 16 },
      { type: "clip", x: 0, y: 0, width: 0, height: 0 },
    ]);
    const scaled = commands.find((command) => command.type === "rect");
    expect(scaled).toBeDefined();
    expect(scaled && scaled.type === "rect" ? scaled.transform : undefined).toMatchObject({ a: 2, d: 2 });
    expect(clipsOf(commands).every((clip) => !("transform" in clip))).toBe(true);
  });

  test("transformed images skip their own rounded clip (axis-aligned clips cannot follow a rotation)", () => {
    installStubHost({ "https://example.com/rotated.png": "/cache/rotated.png" });
    const commands = createPaintCommands(
      [{
        type: "img", x: 20, y: 20, width: 80, height: 60,
        imageSrc: "https://example.com/rotated.png", borderRadius: 12, transform: "rotate(15deg)", children: [],
      }],
      0,
      200,
      0
    );

    expect(clipsOf(commands)).toHaveLength(0);
    expect(commands).toHaveLength(1);
    const image = commands[0];
    expect(image.type).toBe("image");
    expect(image.type === "image" ? image.transform : undefined).toBeDefined();
    expect(image).not.toHaveProperty("radius");
  });

  test("<Image> forwards borderRadius to layout and paints with a rounded clip", () => {
    installStubHost({ "/tmp/photo.png": "/cache/photo.png" });
    const tree = render(<Image src="/tmp/photo.png" width={120} height={80} style={{ borderRadius: 18 }} />);
    const layout = calculateLayout(tree, 300, 0, 0);
    expect(layout[0].borderRadius).toBe(18);

    const commands = createPaintCommands(layout, 300, 200, 0);
    const imageIndex = commands.findIndex((command) => command.type === "image");
    expect(imageIndex).toBeGreaterThan(0);
    expect(commands[imageIndex - 1]).toEqual({ type: "clip", x: 0, y: 0, width: 120, height: 80, radius: 18 });
    expect(commands[imageIndex]).toMatchObject({ type: "image", x: 0, y: 0, width: 120, height: 80, path: "/cache/photo.png" });
    expect(commands[imageIndex + 1]).toEqual({ type: "clip", x: 0, y: 0, width: 300, height: 200 });
  });
});

describe("native renderer rounded clips", () => {
  function recordingNative(calls: unknown[][]) {
    const record = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); };
    return {
      hollow_clear_commands: record("clear_commands"),
      hollow_set_clip: record("set_clip"),
      hollow_set_clip_round_rect: record("set_clip_round_rect"),
      hollow_clear_clip: record("clear_clip"),
      hollow_set_transform: record("set_transform"),
      hollow_fill_rect: record("fill_rect"),
      hollow_draw_image_file: record("draw_image_file"),
      hollow_request_redraw: record("request_redraw"),
    } as unknown as HollowNative;
  }

  test("dispatches positive radii to hollow_set_clip_round_rect and everything else to hollow_set_clip", () => {
    const calls: unknown[][] = [];
    const commands = [
      { type: "clip", x: 10, y: 20, width: 100, height: 80, radius: 12.4 },
      { type: "image", x: 10, y: 20, width: 100, height: 80, path: "/cache/a.png" },
      { type: "clip", x: 0, y: 0, width: 0, height: 0 },
      { type: "clip", x: 0, y: 0, width: 50, height: 50, radius: 0.4 },
      { type: "clip", x: 0, y: 0, width: 50, height: 50 },
      { type: "rect", x: 1, y: 2, width: 3, height: 4, color: "#ff0000" },
    ] as PaintCommand[];
    createNativeRenderer(recordingNative(calls)).render(commands, 200, 100);

    expect(calls).toEqual([
      ["clear_commands"],
      ["set_clip", 0, 0, 200, 100],
      ["set_clip_round_rect", 10, 20, 100, 80, 12],
      ["draw_image_file", 10, 20, 100, 80, "/cache/a.png"],
      ["set_clip", 0, 0, 0, 0],
      ["set_clip", 0, 0, 50, 50],
      ["set_clip", 0, 0, 50, 50],
      ["fill_rect", 1, 2, 3, 4, 0xff0000],
      ["clear_clip"],
      ["request_redraw"],
    ]);
  });
});
