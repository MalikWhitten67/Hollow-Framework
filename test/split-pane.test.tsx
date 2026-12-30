import { afterEach, describe, expect, test } from "bun:test";
import { beginRender, commitRender, setRenderScheduler, useState } from "../runtime/hooks";
import { resetComponentInstances } from "../runtime/component";
import { setHollowHost } from "../runtime/host";
import { setMeasureFn } from "../runtime/measure";
import { render, type RenderNode } from "../runtime/renderer";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import {
  blurNodeById,
  dispatchClick,
  dispatchKeyboard,
  dispatchMouseMove,
  dispatchMouseUp,
  focusNodeById,
  getFocusedId,
  resetInteractionState,
  updateInteractionState,
} from "../runtime/events";
import type { HollowKeyEvent } from "../runtime/keyboard";
import { resetHostRefs } from "../runtime/refs";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { SplitPane } from "../runtime/api";

setRenderScheduler(() => {});

function installStubHost() {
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
    getCachedImagePath: () => undefined,
  });
}

installStubHost();

afterEach(() => {
  resetComponentInstances();
  blurNodeById([], undefined);
  resetInteractionState();
  resetHostRefs();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
  setContentHeight(0);
  setRenderScheduler(() => {});
  installStubHost();
});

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

function findRenderNode(nodes: RenderNode[], predicate: (node: RenderNode) => boolean): RenderNode | null {
  for (const child of nodes) {
    if (typeof child === "string" || typeof child === "number") continue;
    if (predicate(child)) return child;
    const found = findRenderNode(child.children as RenderNode[], predicate);
    if (found) return found;
  }
  return null;
}

function requireRenderNode(nodes: RenderNode[], id: string): RenderNode {
  const node = findRenderNode(nodes, (candidate) => candidate.props.id === id);
  if (!node) throw new Error("Render node not found: " + id);
  return node;
}

function keydown(key: string, shiftKey = false): HollowKeyEvent {
  return { type: "keydown", key, keyCode: 0, shiftKey, ctrlKey: false, altKey: false, metaKey: false, repeat: false };
}

function expectClose(actual: number, expected: number) {
  expect(Math.abs(actual - expected)).toBeLessThan(0.05);
}

function pressHandle(nodes: LayoutNode[], id: string): boolean {
  const handle = requireLayoutNode(nodes, id);
  return dispatchClick(nodes, handle.x + handle.width / 2, handle.y + handle.height / 2);
}

describe("SplitPane", () => {
  test("lays out horizontal panes, handle sizing and separator semantics", () => {
    function BasicHarness() {
      return (
        <SplitPane
          id="sp"
          defaultSize={200}
          style={{ width: 600, height: 300 }}
          primary={<box id="nav" />}
          secondary={<box id="main" />}
        />
      );
    }
    const rerender = () => {
      beginRender();
      const tree = render(<BasicHarness />);
      const layout = calculateLayout(tree, 600, 0, 0);
      commitRender();
      return { tree, layout };
    };

    let { tree, layout } = rerender();
    const root = requireLayoutNode(layout, "sp");
    expect(root.width).toBe(600);
    expect(root.height).toBe(300);

    const primary = requireLayoutNode(layout, "sp-primary");
    const handle = requireLayoutNode(layout, "sp-handle");
    const secondary = requireLayoutNode(layout, "sp-secondary");
    expect(primary.x).toBe(0);
    expect(primary.width).toBe(200);
    expect(primary.height).toBe(300);
    expect(handle.x).toBe(200);
    expect(handle.width).toBe(6);
    expect(handle.height).toBe(300);
    expect(handle.focusable).toBe(true);
    expect(handle.tabIndex).toBe(0);
    expect(handle.cursor).toBe("ew-resize");
    expect(requireLayoutNode(layout, "nav").width).toBe(200);
    expect(secondary.x).toBe(206);
    expectClose(secondary.width, 394);
    expect(secondary.height).toBe(300);
    expect(requireLayoutNode(layout, "main").width).toBeGreaterThan(390);

    // Default handle shows the border token; the handle is a focusable
    // separator with value bounds (max leaves the secondary its minimum).
    expect(handle.background).toBe("#e5e5e5");
    ({ tree, layout } = rerender());
    const handleNode = requireRenderNode(tree, "sp-handle");
    expect(handleNode.props.role).toBe("separator");
    expect(handleNode.props["aria-orientation"]).toBe("vertical");
    expect(handleNode.props["aria-label"]).toBe("Resize panes");
    expect(handleNode.props["aria-valuenow"]).toBe(200);
    expect(handleNode.props["aria-valuemin"]).toBe(80);
    expect(handleNode.props["aria-valuemax"]).toBe(514);
    expect(handleNode.props["aria-disabled"]).toBe(false);
  });

  test("drags the handle, clamps to min/max bounds and stops on mouse up", () => {
    const resized: number[] = [];
    function DragHarness() {
      return (
        <SplitPane
          id="sp"
          defaultSize={200}
          style={{ width: 600, height: 300 }}
          onResize={(size) => resized.push(size)}
          primary={<box id="nav" />}
          secondary={<box id="main" />}
        />
      );
    }
    const rerender = () => {
      beginRender();
      const tree = render(<DragHarness />);
      const layout = calculateLayout(tree, 600, 0, 0);
      commitRender();
      return { tree, layout };
    };

    let { layout } = rerender();

    // Pressing the handle focuses it, starts the drag and highlights it.
    expect(pressHandle(layout, "sp-handle")).toBe(true);
    expect(getFocusedId()).toBe("sp-handle");
    ({ layout } = rerender());
    expect(requireLayoutNode(layout, "sp-handle").background).toBe("#171717");

    // Moving the pointer right grows the primary pane by the pointer delta
    // even though the handle itself moved with it.
    dispatchMouseMove(layout, 303, 150);
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "sp-primary").width, 300);
    expectClose(requireLayoutNode(layout, "sp-handle").x, 300);
    expectClose(requireLayoutNode(layout, "sp-secondary").x, 306);
    expectClose(requireLayoutNode(layout, "sp-secondary").width, 294);
    expectClose(requireLayoutNode(layout, "main").width, 294);
    expect(resized).toEqual([300]);

    // Dragging far right stops where the secondary pane reaches its minimum.
    dispatchMouseMove(layout, 900, 150);
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "sp-primary").width, 514);
    expectClose(requireLayoutNode(layout, "sp-secondary").width, 80);
    expect(resized).toEqual([300, 514]);

    // Dragging far left stops at the primary pane's minimum.
    dispatchMouseMove(layout, -400, 150);
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "sp-primary").width, 80);
    expectClose(requireLayoutNode(layout, "sp-handle").x, 80);
    expectClose(requireLayoutNode(layout, "sp-secondary").x, 86);
    expectClose(requireLayoutNode(layout, "sp-secondary").width, 514);
    expect(resized).toEqual([300, 514, 80]);

    // Releasing ends the drag: further movement does nothing, and blurring the
    // handle restores its idle colour.
    dispatchMouseUp(layout);
    dispatchMouseMove(layout, 500, 150);
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "sp-primary").width, 80);
    expect(resized).toEqual([300, 514, 80]);

    blurNodeById(layout, "sp-handle");
    ({ layout } = rerender());
    expect(requireLayoutNode(layout, "sp-handle").background).toBe("#e5e5e5");
  });

  test("supports controlled size, maxSize and ignores no-op resizes", () => {
    const changes: number[] = [];
    function ControlledHarness() {
      const [size, setSize] = useState(260);
      return (
        <SplitPane
          id="c"
          size={size}
          minSize={100}
          maxSize={350}
          style={{ width: 500, height: 200 }}
          onResize={(next) => {
            changes.push(next);
            setSize(next);
          }}
          primary={<box id="c-left" />}
          secondary={<box id="c-right" />}
        />
      );
    }
    const rerender = () => {
      beginRender();
      const tree = render(<ControlledHarness />);
      const layout = calculateLayout(tree, 500, 0, 0);
      commitRender();
      return { tree, layout };
    };

    let { tree, layout } = rerender();
    expectClose(requireLayoutNode(layout, "c-primary").width, 260);
    expectClose(requireLayoutNode(layout, "c-secondary").width, 234);
    let handleNode = requireRenderNode(tree, "c-handle");
    expect(handleNode.props["aria-valuenow"]).toBe(260);
    expect(handleNode.props["aria-valuemin"]).toBe(100);
    // maxSize (350) is tighter than the container limit (500 - 6 - 80 = 414).
    expect(handleNode.props["aria-valuemax"]).toBe(350);

    expect(pressHandle(layout, "c-handle")).toBe(true);
    ({ layout } = rerender());

    // +200 would give 460, clamped to maxSize 350.
    dispatchMouseMove(layout, 263 + 200, 100);
    ({ tree, layout } = rerender());
    expectClose(requireLayoutNode(layout, "c-primary").width, 350);
    expect(changes).toEqual([350]);

    // Further movement past the limit reports nothing new.
    dispatchMouseMove(layout, 263 + 300, 100);
    ({ tree, layout } = rerender());
    expect(changes).toEqual([350]);
    expect(requireRenderNode(tree, "c-handle").props["aria-valuenow"]).toBe(350);

    // Dragging back below minSize clamps to 100.
    dispatchMouseMove(layout, 263 - 300, 100);
    ({ tree, layout } = rerender());
    expectClose(requireLayoutNode(layout, "c-primary").width, 100);
    expect(changes).toEqual([350, 100]);
    expect(requireRenderNode(tree, "c-handle").props["aria-valuenow"]).toBe(100);
    dispatchMouseUp(layout);
  });

  test("resizes with the keyboard and ignores keys on the other axis", () => {
    function KeyboardHarness() {
      return (
        <SplitPane
          id="k"
          defaultSize={240}
          style={{ width: 600, height: 200 }}
          primary={<box id="k-left" />}
          secondary={<box id="k-right" />}
        />
      );
    }
    const rerender = () => {
      beginRender();
      const tree = render(<KeyboardHarness />);
      const layout = calculateLayout(tree, 600, 0, 0);
      commitRender();
      return { tree, layout };
    };

    let { tree, layout } = rerender();
    // Tab reaches the handle through its focusable node.
    expect(focusNodeById(layout, "k-handle")).toBe(true);
    expect(getFocusedId()).toBe("k-handle");

    dispatchKeyboard(layout, keydown("ArrowRight"));
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "k-primary").width, 256);

    dispatchKeyboard(layout, keydown("ArrowRight", true));
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "k-primary").width, 320);

    dispatchKeyboard(layout, keydown("ArrowLeft"));
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "k-primary").width, 304);

    // Arrow keys on the cross axis leave a horizontal split unchanged.
    dispatchKeyboard(layout, keydown("ArrowDown"));
    dispatchKeyboard(layout, keydown("ArrowUp", true));
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "k-primary").width, 304);

    dispatchKeyboard(layout, keydown("Home"));
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "k-primary").width, 80);

    dispatchKeyboard(layout, keydown("End"));
    ({ tree, layout } = rerender());
    expectClose(requireLayoutNode(layout, "k-primary").width, 514);
    expect(requireRenderNode(tree, "k-handle").props["aria-valuenow"]).toBe(514);

    dispatchKeyboard(layout, keydown("ArrowLeft", true));
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "k-primary").width, 514 - 64);
  });

  test("vertical direction stacks panes and resizes along the vertical axis", () => {
    function VerticalHarness() {
      return (
        <SplitPane
          id="v"
          direction="vertical"
          defaultSize={120}
          minSize={60}
          minSecondarySize={70}
          handleSize={8}
          style={{ width: 400, height: 500 }}
          primary={<box id="v-top" />}
          secondary={<box id="v-bottom" />}
        />
      );
    }
    const rerender = () => {
      beginRender();
      const tree = render(<VerticalHarness />);
      const layout = calculateLayout(tree, 400, 0, 0);
      commitRender();
      return { tree, layout };
    };

    let { tree, layout } = rerender();
    const primary = requireLayoutNode(layout, "v-primary");
    const handle = requireLayoutNode(layout, "v-handle");
    const secondary = requireLayoutNode(layout, "v-secondary");
    expect(primary.width).toBe(400);
    expect(primary.height).toBe(120);
    expect(handle.x).toBe(0);
    expect(handle.y).toBe(120);
    expect(handle.width).toBe(400);
    expect(handle.height).toBe(8);
    expect(handle.cursor).toBe("ns-resize");
    expect(secondary.y).toBe(128);
    expect(secondary.width).toBe(400);
    expectClose(secondary.height, 372);

    ({ tree, layout } = rerender());
    const handleNode = requireRenderNode(tree, "v-handle");
    expect(handleNode.props["aria-orientation"]).toBe("horizontal");
    expect(handleNode.props["aria-valuenow"]).toBe(120);
    expect(handleNode.props["aria-valuemin"]).toBe(60);
    // 500 - 8 handle - 70 secondary minimum = 422.
    expect(handleNode.props["aria-valuemax"]).toBe(422);

    // Drag down 100px; the handle sits at y 120..128, centre 124.
    expect(pressHandle(layout, "v-handle")).toBe(true);
    ({ layout } = rerender());
    dispatchMouseMove(layout, 200, 224);
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "v-primary").height, 220);
    expectClose(requireLayoutNode(layout, "v-handle").y, 220);
    expectClose(requireLayoutNode(layout, "v-secondary").y, 228);
    expectClose(requireLayoutNode(layout, "v-secondary").height, 272);

    // Clamp against the secondary minimum, then the primary minimum.
    dispatchMouseMove(layout, 200, 2000);
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "v-primary").height, 422);
    expectClose(requireLayoutNode(layout, "v-secondary").height, 70);
    dispatchMouseMove(layout, 200, -500);
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "v-primary").height, 60);
    dispatchMouseUp(layout);

    // Keyboard arrows follow the vertical axis.
    dispatchKeyboard(layout, keydown("ArrowDown"));
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "v-primary").height, 76);
    dispatchKeyboard(layout, keydown("ArrowUp"));
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "v-primary").height, 60);
  });

  test("nests splits to create three or more resizable regions", () => {
    function NestedHarness() {
      return (
        <SplitPane
          id="outer"
          defaultSize={150}
          style={{ width: 800, height: 400 }}
          primary={<box id="left" />}
          secondary={
            <SplitPane
              id="inner"
              direction="vertical"
              defaultSize={100}
              style={{ flex: 1 }}
              primary={<box id="top" />}
              secondary={<box id="bottom" />}
            />
          }
        />
      );
    }
    const rerender = () => {
      beginRender();
      const tree = render(<NestedHarness />);
      const layout = calculateLayout(tree, 800, 0, 0);
      commitRender();
      return { tree, layout };
    };

    let { layout } = rerender();
    expectClose(requireLayoutNode(layout, "outer-primary").width, 150);
    expectClose(requireLayoutNode(layout, "inner").x, 156);
    expectClose(requireLayoutNode(layout, "inner").width, 644);
    expectClose(requireLayoutNode(layout, "inner").height, 400);
    expectClose(requireLayoutNode(layout, "inner-primary").height, 100);
    expectClose(requireLayoutNode(layout, "inner-primary").width, 644);
    expectClose(requireLayoutNode(layout, "inner-handle").y, 100);
    expectClose(requireLayoutNode(layout, "inner-secondary").y, 106);
    expectClose(requireLayoutNode(layout, "inner-secondary").height, 294);

    // Resizing the outer split reflows the nested vertical split.
    expect(pressHandle(layout, "outer-handle")).toBe(true);
    ({ layout } = rerender());
    dispatchMouseMove(layout, 153 + 200, 200);
    dispatchMouseUp(layout);
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "outer-primary").width, 350);
    expectClose(requireLayoutNode(layout, "inner").x, 356);
    expectClose(requireLayoutNode(layout, "inner").width, 444);
    expectClose(requireLayoutNode(layout, "inner-primary").width, 444);

    // The nested handle drags independently along its own axis.
    expect(pressHandle(layout, "inner-handle")).toBe(true);
    ({ layout } = rerender());
    dispatchMouseMove(layout, 500, 103 + 60);
    dispatchMouseUp(layout);
    ({ layout } = rerender());
    expectClose(requireLayoutNode(layout, "inner-primary").height, 160);
    expectClose(requireLayoutNode(layout, "inner-secondary").y, 166);
    expectClose(requireLayoutNode(layout, "inner-secondary").height, 234);
    // The outer pane keeps the size set by its own handle.
    expectClose(requireLayoutNode(layout, "outer-primary").width, 350);
  });

  test("highlights the handle while hovered", () => {
    function HoverHarness() {
      return (
        <SplitPane
          id="h"
          defaultSize={200}
          style={{ width: 600, height: 200 }}
          primary={<box id="h-left" />}
          secondary={<box id="h-right" />}
        />
      );
    }
    const rerender = () => {
      beginRender();
      const tree = render(<HoverHarness />);
      const layout = calculateLayout(tree, 600, 0, 0);
      commitRender();
      return { tree, layout };
    };

    let { layout } = rerender();
    expect(requireLayoutNode(layout, "h-handle").background).toBe("#e5e5e5");
    expect(updateInteractionState(layout, 203, 100, false)).toBe(true);
    ({ layout } = rerender());
    expect(requireLayoutNode(layout, "h-handle").background).toBe("#737373");
    // Moving off the handle onto a pane clears the hover colour.
    expect(updateInteractionState(layout, 50, 100, false)).toBe(true);
    ({ layout } = rerender());
    expect(requireLayoutNode(layout, "h-handle").background).toBe("#e5e5e5");
  });

  test("disabled split pane ignores pointer and keyboard input", () => {
    function DisabledHarness() {
      return (
        <SplitPane
          id="d"
          disabled
          defaultSize={200}
          handleSize={10}
          handleLabel="Resize sidebar"
          style={{ width: 600, height: 200 }}
          primary={<box id="d-left" />}
          secondary={<box id="d-right" />}
        />
      );
    }
    const rerender = () => {
      beginRender();
      const tree = render(<DisabledHarness />);
      const layout = calculateLayout(tree, 600, 0, 0);
      commitRender();
      return { tree, layout };
    };

    let { tree, layout } = rerender();
    const handle = requireLayoutNode(layout, "d-handle");
    expect(handle.x).toBe(200);
    expect(handle.width).toBe(10);
    expect(handle.focusable).toBe(false);
    expect(handle.cursor).toBeUndefined();
    expect(handle.background).toBe("#e5e5e5");
    expect(requireLayoutNode(layout, "d-secondary").x).toBe(210);
    const handleNode = requireRenderNode(tree, "d-handle");
    expect(handleNode.props.tabIndex).toBeUndefined();
    expect(handleNode.props["aria-disabled"]).toBe(true);
    expect(handleNode.props["aria-label"]).toBe("Resize sidebar");
    expect(handleNode.props.role).toBe("separator");

    // Clicks, drags, hovers and arrow keys all leave the split untouched.
    expect(pressHandle(layout, "d-handle")).toBe(false);
    expect(getFocusedId()).toBeNull();
    dispatchKeyboard(layout, keydown("ArrowRight"));
    expect(updateInteractionState(layout, 205, 100, false)).toBe(true);
    ({ tree, layout } = rerender());
    expectClose(requireLayoutNode(layout, "d-primary").width, 200);
    expect(requireLayoutNode(layout, "d-handle").background).toBe("#e5e5e5");
  });

  test("generates deterministic ids when none are given", () => {
    function AutoIdHarness() {
      return (
        <SplitPane
          defaultSize={120}
          style={{ width: 400, height: 120 }}
          primary={<box id="a-left" />}
          secondary={<box id="a-right" />}
        />
      );
    }
    const rerender = () => {
      beginRender();
      const tree = render(<AutoIdHarness />);
      const layout = calculateLayout(tree, 400, 0, 0);
      commitRender();
      return { tree, layout };
    };

    let { tree, layout } = rerender();
    const separator = findRenderNode(tree, (candidate) => candidate.props.role === "separator");
    expect(separator).not.toBeNull();
    const handleId = separator!.props.id as string;
    const primaryId = handleId.replace(/-handle$/, "-primary");
    const secondaryId = handleId.replace(/-handle$/, "-secondary");
    expect(handleId.startsWith("hollow-")).toBe(true);
    expect(handleId.endsWith("-handle")).toBe(true);
    expect(requireRenderNode(tree, primaryId).props.role).toBeUndefined();
    expect(requireRenderNode(tree, secondaryId).props.role).toBeUndefined();
    expectClose(requireLayoutNode(layout, primaryId).width, 120);
    expectClose(requireLayoutNode(layout, secondaryId).x, 126);

    // The generated handle id is focusable and resizable by keyboard.
    expect(focusNodeById(layout, handleId)).toBe(true);
    dispatchKeyboard(layout, keydown("ArrowRight"));
    ({ tree, layout } = rerender());
    expectClose(requireLayoutNode(layout, primaryId).width, 136);
    expect(requireRenderNode(tree, handleId).props["aria-valuenow"]).toBe(136);
  });
});
