import { afterEach, describe, expect, test } from "bun:test";
import { setHollowHost, type HollowNative } from "../runtime/host";
import { setMeasureFn } from "../runtime/measure";
import { beginRender, setRenderScheduler, useState } from "../runtime/hooks";
import { resetComponentInstances } from "../runtime/component";
import { render } from "../runtime/renderer";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import { resetHostRefs } from "../runtime/refs";
import {
  resetScrollContainers,
  setContentHeight,
  setScrollContainerMetrics,
  setScrollContainerY,
  setScrollY,
  setViewport,
} from "../runtime/scroll";
import { resetInteractionState } from "../runtime/events";
import {
  INSPECTOR_CLOSE_KEY,
  INSPECTOR_TOGGLE_KEY,
  buildInspectorSnapshot,
  createInspectorController,
  describeInspectorDetails,
  describeInspectorNode,
  findInspectorNodeAt,
  formatInspectorTree,
  formatInspectorValue,
  inspectTree,
  setInspectorRenderTree,
  type InspectorNode,
  type InspectorSnapshot,
} from "../runtime/inspector";
import { createWindow } from "../runtime/hollow";
import type { HollowKeyEvent, HollowInputEvent } from "../runtime/keyboard";

// --- Stub host + native ABI (no window is created) ---------------------------

let drawn: string[] = [];
let filled: Array<{ x: number; y: number; w: number; h: number; color: number }> = [];
let timerQueue: Array<() => void> = [];
let pendingKeys: Array<{ type: number; keyCode: number; modifiers?: number; repeat?: number; codePoint?: number }> = [];
let pendingClick: { x: number; y: number } | null = null;
let pendingMove: { x: number; y: number } | null = null;
let cursorX = 0;
let cursorY = 0;
let mouseDown = false;

function createStubNative(): HollowNative {
  const stub: Record<string, unknown> = {
    hollow_create_window: () => 1,
    hollow_poll_events: () => 1,
    hollow_get_client_width: () => 400,
    hollow_get_client_height: () => 300,
    hollow_css_begin_tree: () => 0,
    hollow_get_refresh_rate: () => 60,
    hollow_measure_text: (text: string, fontSize: number) => text.length * fontSize * 0.6,
    hollow_draw_text: (_x: number, _y: number, text: string) => {
      drawn.push(String(text));
    },
    hollow_fill_rect: (x: number, y: number, w: number, h: number, color: number) => {
      filled.push({ x, y, w, h, color });
    },
    hollow_has_key_event: () => pendingKeys.length > 0,
    hollow_get_key_event_type: () => pendingKeys[0]?.type ?? 0,
    hollow_get_key_event_key_code: () => pendingKeys[0]?.keyCode ?? 0,
    hollow_get_key_event_modifiers: () => pendingKeys[0]?.modifiers ?? 0,
    hollow_get_key_event_repeat: () => pendingKeys[0]?.repeat ?? 0,
    hollow_get_key_event_codepoint: () => pendingKeys[0]?.codePoint ?? 0,
    hollow_pop_key_event: () => {
      pendingKeys.shift();
    },
    hollow_has_mouse_move: () => pendingMove !== null,
    hollow_clear_mouse_move: () => {
      pendingMove = null;
    },
    hollow_get_mouse_x: () => cursorX,
    hollow_get_mouse_y: () => cursorY,
    hollow_is_mouse_down: () => (mouseDown ? 1 : 0),
    hollow_has_click: () => pendingClick !== null,
    hollow_get_click_x: () => pendingClick?.x ?? 0,
    hollow_get_click_y: () => pendingClick?.y ?? 0,
    hollow_clear_click: () => {
      pendingClick = null;
    },
    hollow_consume_resized: () => 0,
  };
  return new Proxy(stub as unknown as HollowNative, {
    get(target, property) {
      if (typeof property !== "string" || property === "then") return undefined;
      if (property in target) return (target as unknown as Record<string, unknown>)[property];
      return () => 0;
    },
  });
}

function installHost(options: { withNative?: boolean; manualTimers?: boolean } = {}) {
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setHollowHost({
    name: "test",
    platform: "win32",
    initNative: async () => {
      if (!options.withNative) throw new Error("native backend is not available in unit tests");
      return createStubNative();
    },
    setTimeout: (callback: () => void) => {
      if (options.manualTimers) {
        timerQueue.push(callback);
        return timerQueue.length;
      }
      return 0;
    },
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
    preloadImage: () => {},
    getCachedImagePath: () => undefined,
  });
}

/** Runs the tick callbacks scheduled since the last pump (each tick reschedules one). */
function pumpTick() {
  const due = timerQueue;
  timerQueue = [];
  for (const callback of due) callback();
}

installHost();
setRenderScheduler(() => {});

afterEach(() => {
  resetComponentInstances();
  resetHostRefs();
  resetScrollContainers();
  setContentHeight(0);
  setScrollY(0);
  setViewport(0);
  resetInteractionState();
  setRenderScheduler(() => {});
  setInspectorRenderTree(null);
  drawn = [];
  filled = [];
  timerQueue = [];
  pendingKeys = [];
  pendingClick = null;
  pendingMove = null;
  mouseDown = false;
  cursorX = 0;
  cursorY = 0;
  installHost();
});

function findHost(snapshot: InspectorSnapshot, id: string): InspectorNode {
  const node = snapshot.nodes.find((candidate) => candidate.kind === "host" && candidate.id === id);
  if (!node) throw new Error("host node not found: " + id);
  return node;
}

function findComponent(snapshot: InspectorSnapshot, name: string): InspectorNode {
  const node = snapshot.nodes.find((candidate) => candidate.kind === "component" && candidate.name === name);
  if (!node) throw new Error("component node not found: " + name);
  return node;
}

function keydown(keyCode: number): HollowInputEvent {
  return { type: "keydown", key: keyCode === 0x7B ? INSPECTOR_TOGGLE_KEY : keyCode === 0x1B ? INSPECTOR_CLOSE_KEY : String.fromCharCode(keyCode), keyCode, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false };
}

// --- Snapshot building -------------------------------------------------------

function Badge({ label }: { label: string }) {
  return (
    <box id="badge" padding={4}>
      <text>{label}</text>
    </box>
  );
}

function Card({ title }: { title: string }) {
  const [count] = useState(3);
  return (
    <box id="card" padding={8} gap={4}>
      <text id="title">{title}</text>
      <Badge label={"n=" + count} />
    </box>
  );
}

function SampleApp() {
  return (
    <box id="root" padding={10} gap={6}>
      <Card title="hello" />
      <text id="footer">bye</text>
    </box>
  );
}

describe("inspector snapshot", () => {
  test("builds a unified component and layout tree with rects, props, hooks and text", () => {
    const tree = render(<SampleApp />);
    calculateLayout(tree, 400, 0, 0);
    const snapshot = inspectTree();

    expect(snapshot.roots.length).toBe(1);
    const app = findComponent(snapshot, "SampleApp");
    expect(snapshot.roots[0]).toBe(app);
    expect(app.componentPath).toEqual(["SampleApp"]);
    expect(app.hooks).toEqual([]);

    // App renders the root host: component -> host, with the owner recorded.
    const root = findHost(snapshot, "root");
    expect(app.children).toContain(root);
    expect(root.componentPath).toEqual(["SampleApp"]);
    expect(root.ownerComponentId).toBe(app.componentId);
    expect(root.rect).toEqual({ x: 0, y: 0, width: 400, height: root.layout!.height });
    expect(root.layoutRect).toEqual(root.rect);

    // Card sits between the root host and its box; footer is the next host sibling.
    expect(root.children.map((child) => child.kind + ":" + child.name)).toEqual([
      "component:Card",
      "host:text",
    ]);
    const card = findComponent(snapshot, "Card");
    expect(card.props).toEqual({ title: "hello" });
    expect(card.hooks).toEqual([{ type: "state", value: "3" }]);
    expect(card.componentPath).toEqual(["SampleApp", "Card"]);

    const cardHost = findHost(snapshot, "card");
    expect(card.children).toEqual([cardHost]);
    expect(cardHost.ownerComponentId).toBe(card.componentId);
    expect(cardHost.componentPath).toEqual(["SampleApp", "Card"]);
    expect(card.rect).toEqual(cardHost.rect);
    expect(card.rect!.x).toBeGreaterThanOrEqual(root.rect!.x + 10);
    expect(card.rect!.y).toBe(root.rect!.y + 10);

    // Host children keep render order: title text then the Badge component.
    expect(cardHost.children.map((child) => child.kind + ":" + child.name)).toEqual([
      "host:text",
      "component:Badge",
    ]);
    const title = findHost(snapshot, "title");
    expect(title.text).toBe("hello");
    expect(title.componentPath).toEqual(["SampleApp", "Card"]);
    const badge = findComponent(snapshot, "Badge");
    expect(badge.props).toEqual({ label: "n=3" });
    expect(badge.componentPath).toEqual(["SampleApp", "Card", "Badge"]);
    const badgeHost = findHost(snapshot, "badge");
    expect(badge.children).toEqual([badgeHost]);
    expect(badge.rect).toEqual(badgeHost.rect);
    expect(badgeHost.clips).toBe(false);

    const footer = findHost(snapshot, "footer");
    expect(footer.text).toBe("bye");
    expect(footer.children).toEqual([]);
    expect(describeInspectorNode(footer)).toBe("SampleApp > text#footer");
  });

  test("formatInspectorTree dumps the component and host tree as indented text", () => {
    const tree = render(<SampleApp />);
    calculateLayout(tree, 400, 0, 0);
    const lines = formatInspectorTree().split("\n");
    expect(lines[0]).toBe("SampleApp");
    expect(lines[1]).toMatch(/^  box#root \d+x\d+$/);
    expect(lines[2]).toBe('    Card title="hello"');
    expect(lines[3]).toMatch(/^      box#card \d+x\d+$/);
    expect(lines[4]).toMatch(/^        text#title \d+x\d+ "hello"$/);
    expect(lines[5]).toBe('        Badge label="n=3"');
    expect(lines[6]).toMatch(/^          box#badge \d+x\d+$/);
    expect(lines[7]).toMatch(/^            text \d+x\d+ "n=3"$/);
    expect(lines[8]).toMatch(/^    text#footer \d+x\d+ "bye"$/);
    expect(lines).toHaveLength(9);

    // An explicit snapshot can be dumped without touching the live registries.
    const snapshot = buildInspectorSnapshot();
    expect(formatInspectorTree(snapshot)).toBe(lines.join("\n"));
  });

  test("window scroll and scrolling containers adjust rects but keep layout rects in page space", () => {
    function Page() {
      return (
        <box id="page" padding={0} width={300}>
          <box id="top" height={100} />
          <box id="mid" height={100} />
        </box>
      );
    }
    setViewport(250);
    setContentHeight(400);
    beginRender();
    const tree = render(<Page />);
    calculateLayout(tree, 300, 0, 0);
    const before = inspectTree();
    expect(findInspectorNodeAt(before, 50, 80)?.id).toBe("top");

    setScrollY(40);
    const snapshot = inspectTree();
    const top = findHost(snapshot, "top");
    expect(top.layoutRect).toEqual({ x: 0, y: 0, width: 300, height: 100 });
    expect(top.rect).toEqual({ x: 0, y: -40, width: 300, height: 100 });
    const mid = findHost(snapshot, "mid");
    expect(mid.layoutRect!.y).toBe(100);
    expect(mid.rect!.y).toBe(60);
    const page = findHost(snapshot, "page");
    expect(page.rect!.y).toBe(-40);
    expect(page.layoutRect!.y).toBe(0);

    // Hit testing uses the scrolled (window-space) rect: the top box now ends
    // at y=60, so y=80 lands on "mid" instead of "top".
    expect(findInspectorNodeAt(snapshot, 50, 20)?.id).toBe("top");
    expect(findInspectorNodeAt(snapshot, 50, 80)?.id).toBe("mid");
    expect(findInspectorNodeAt(snapshot, 50, -50)).toBeNull();

    // A scrolling container shifts its children by its own scroll offset.
    setScrollY(0);
    const containerLayout: LayoutNode[] = [
      {
        type: "box", path: "s", x: 0, y: 0, width: 200, height: 100,
        overflow: "auto", scrollId: "list", contentHeight: 300,
        children: [
          { type: "box", path: "s.h.0", x: 0, y: 0, width: 200, height: 50, children: [] },
          { type: "box", path: "s.h.1", x: 0, y: 150, width: 200, height: 50, children: [] },
        ],
      },
    ];
    const containerRender = [
      {
        type: "box",
        props: { __hollowPath: "s", id: "scroller" },
        children: [
          { type: "box", props: { __hollowPath: "s.h.0", id: "first" }, children: [] },
          { type: "box", props: { __hollowPath: "s.h.1", id: "second" }, children: [] },
        ],
      },
    ];
    setScrollContainerMetrics("list", 300, 100);
    setScrollContainerY("list", 30);
    const scrolled = buildInspectorSnapshot({
      renderTree: containerRender,
      layoutTree: containerLayout,
      instances: [],
      components: [],
    });
    const scroller = findHost(scrolled, "scroller");
    expect(scroller.clips).toBe(true);
    expect(scroller.rect!.y).toBe(0);
    const first = findHost(scrolled, "first");
    expect(first.layoutRect).toEqual({ x: 0, y: 0, width: 200, height: 50 });
    expect(first.rect).toEqual({ x: 0, y: -30, width: 200, height: 50 });
    const second = findHost(scrolled, "second");
    expect(second.layoutRect!.y).toBe(150);
    expect(second.rect!.y).toBe(120);

    const byKey = new Map(scrolled.nodes.map((node) => [node.key, node]));
    const lines = describeInspectorDetails(scroller, byKey);
    expect(lines).toContain("Scroll: 30 of 200 (list)");
  });
});

// --- Details and value formatting -------------------------------------------

describe("inspector details", () => {
  test("details list owner props, hook state, style, text and element info", () => {
    const tree = render(<SampleApp />);
    calculateLayout(tree, 400, 0, 0);
    const snapshot = inspectTree();
    const byKey = new Map(snapshot.nodes.map((node) => [node.key, node]));
    const title = findHost(snapshot, "title");
    const lines = describeInspectorDetails(title, byKey);
    expect(lines[0]).toBe("Component: Card   in SampleApp > Card");
    expect(lines[1]).toBe("Element: <text>  id=title");
    expect(lines.some((line) => line.startsWith("Path: "))).toBe(true);
    expect(lines.some((line) => line.startsWith("Layout: x ") && line.includes("width "))).toBe(true);
    expect(lines).toContain("Text: \"hello\"");
    expect(lines).toContain("Children: 0");
    expect(lines).toContain("Card props: title=\"hello\"");
    expect(lines).toContain("Card state: state=3");
    expect(lines.at(-1)).toContain("F12 or Esc closes");

    const styleLines = describeInspectorDetails(findHost(snapshot, "card"), byKey);
    expect(styleLines.some((line) => line.startsWith("Style: "))).toBe(true);
    expect(styleLines.some((line) => line.startsWith("Props: "))).toBe(true);
    expect(styleLines).toContain("Children: 2");
  });

  test("formats prop and state values safely", () => {
    expect(formatInspectorValue(null)).toBe("null");
    expect(formatInspectorValue(undefined)).toBe("undefined");
    expect(formatInspectorValue("hi")).toBe("\"hi\"");
    expect(formatInspectorValue(42)).toBe("42");
    expect(formatInspectorValue(true)).toBe("true");
    expect(formatInspectorValue(Symbol("x"))).toBe("Symbol(x)");
    expect(formatInspectorValue(function onClick() {})).toBe("fn onClick");
    expect(formatInspectorValue(() => {})).toBe("fn anonymous");
    expect(formatInspectorValue(<box />)).toBe("<element>");
    expect(formatInspectorValue(new Error("boom"))).toBe("Error: boom");
    expect(formatInspectorValue([1, 2, 3, 4, 5])).toBe("[1, 2, 3, 4, ...]");
    expect(formatInspectorValue({ a: 1, b: "x" })).toBe('{a: 1, b: "x"}');
    expect(formatInspectorValue({ a: { b: { c: 1 } } })).toBe("{a: {b: {...}}}");
    const long = "x".repeat(80);
    const truncated = formatInspectorValue(long, 20);
    expect(truncated.length).toBe(20);
    expect(truncated.endsWith("...")).toBe(true);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(formatInspectorValue(circular)).toBe("{self: {self: {...}}}");
  });
});

// --- Hit testing --------------------------------------------------------------

function syntheticHitFixture() {
  const renderTree = [
    {
      type: "box",
      props: { __hollowPath: "r", id: "root" },
      children: [
        {
          type: "box",
          props: { __hollowPath: "r.h.0", id: "clip" },
          children: [
            { type: "box", props: { __hollowPath: "r.h.0.h.0", id: "clipped-child" }, children: [] },
          ],
        },
        { type: "box", props: { __hollowPath: "r.h.1", id: "hidden" }, children: [] },
        { type: "box", props: { __hollowPath: "r.h.2", id: "under" }, children: [] },
        {
          type: "box",
          props: { __hollowPath: "r.h.3", id: "overlay-low" },
          children: [],
        },
        {
          type: "box",
          props: { __hollowPath: "r.h.4", id: "overlay-high" },
          children: [
            { type: "text", props: { __hollowPath: "r.h.4.h.0", id: "overlay-text" }, children: ["tip"] },
          ],
        },
      ],
    },
  ];
  const layoutTree: LayoutNode[] = [
    {
      type: "box", path: "r", id: "root", x: 0, y: 0, width: 400, height: 300,
      children: [
        {
          type: "box", path: "r.h.0", id: "clip", x: 10, y: 10, width: 80, height: 80, overflow: "hidden",
          children: [
            { type: "box", path: "r.h.0.h.0", id: "clipped-child", x: 40, y: 40, width: 100, height: 100, children: [] },
          ],
        },
        { type: "box", path: "r.h.1", id: "hidden", x: 200, y: 10, width: 40, height: 40, visibility: "hidden", children: [] },
        { type: "box", path: "r.h.2", id: "under", x: 100, y: 100, width: 60, height: 60, children: [] },
        {
          type: "box", path: "r.h.3", id: "overlay-low", x: 100, y: 100, width: 50, height: 50,
          position: "absolute", zIndex: 1, children: [],
        },
        {
          type: "box", path: "r.h.4", id: "overlay-high", x: 120, y: 120, width: 50, height: 50,
          position: "absolute", zIndex: 5,
          children: [
            { type: "text", path: "r.h.4.h.0", id: "overlay-text", x: 125, y: 125, width: 20, height: 10, text: "tip", children: [] },
          ],
        },
      ],
    },
  ];
  const snapshot = buildInspectorSnapshot({ renderTree, layoutTree, instances: [], components: [] });
  return { snapshot };
}

describe("inspector hit testing", () => {
  test("clipping ancestors hide children, hidden nodes are skipped and overlays win by z-index", () => {
    const { snapshot } = syntheticHitFixture();
    const hit = (x: number, y: number) => findInspectorNodeAt(snapshot, x, y)?.id ?? null;

    // Inside the clipping box but outside its child.
    expect(hit(20, 20)).toBe("clip");
    // Inside the child's visible (clipped) part.
    expect(hit(60, 60)).toBe("clipped-child");
    // The child extends to 140x140 but is clipped at 90x90: points beyond fall
    // through to the normal sibling underneath ("under" covers 100..160). The
    // overlays cover most of it; (155, 110) is the part left exposed.
    expect(hit(155, 110)).toBe("under");
    expect(hit(155, 110)).not.toBe("clipped-child");
    expect(hit(120, 120)).toBe("overlay-high"); // both overlays cover this point
    // Visibility hidden host is skipped, revealing the root behind it.
    const hidden = findHost(snapshot, "hidden");
    expect(hidden.visibility).toBe("hidden");
    expect(hit(210, 20)).toBe("root");

    // Overlays sit above normal content and sort by z-index (higher wins).
    const low = findHost(snapshot, "overlay-low");
    const high = findHost(snapshot, "overlay-high");
    expect(low.overlay).toBe(true);
    expect(high.overlay).toBe(true);
    expect(hit(105, 105)).toBe("overlay-low");
    expect(hit(121, 121)).toBe("overlay-high");
    expect(hit(126, 127)).toBe("overlay-text");
    expect(hit(148, 148)).toBe("overlay-high"); // both overlays cover this point
    expect(hit(152, 148)).toBe("overlay-high");
    // Overlay children work even when an ancestor clips (overlays ignore clips).
    expect(hit(390, 290)).toBe("root");
    expect(hit(450, 290)).toBeNull();
  });
});

// --- Controller and overlay paint -------------------------------------------

function Demo() {
  return (
    <box id="root" padding={20} gap={10} width={380} background="#ffffff">
      <box id="first" width={120} height={40} background="#e2e8f0" />
      <box id="second" width={120} height={40} background="#e2e8f0" />
      <box id="third" width={120} height={40} background="#e2e8f0" />
    </box>
  );
}

function hasColor(commands: Array<{ type: string; color?: string }>, color: string): boolean {
  return commands.some((command) => command.type === "rect" && command.color === color);
}

function paintTexts(commands: Array<{ type: string; text?: unknown }>): string[] {
  return commands.filter((command) => command.type === "text").map((command) => String(command.text));
}

describe("inspector controller", () => {
  test("F12/Escape toggle, hover and click handle selection, panel clicks are ignored", () => {
    const tree = render(<Demo />);
    calculateLayout(tree, 400, 0, 0);
    const controller = createInspectorController();
    expect(controller.enabled).toBe(false);
    expect(controller.paint(400, 300)).toEqual([]);
    expect(controller.handleKey(keydown(0x41))).toBe(false); // app keys pass through while closed
    expect(controller.handleKey(keydown(0x7B))).toBe(true); // F12 opens
    expect(controller.enabled).toBe(true);

    // Open with nothing hovered: badge only.
    let commands = controller.paint(400, 300);
    expect(commands[0]).toEqual({ type: "clip", x: 0, y: 0, width: 400, height: 300 });
    expect(hasColor(commands, "#1d4ed8")).toBe(true);
    expect(hasColor(commands, "#3b82f6")).toBe(false);
    expect(hasColor(commands, "#f59e0b")).toBe(false);
    expect(paintTexts(commands).some((text) => text.startsWith("Inspector: hover and click a node"))).toBe(true);

    const snapshot = controller.snapshot();
    const first = findHost(snapshot, "first");
    const second = findHost(snapshot, "second");
    const third = findHost(snapshot, "third");
    expect(first.rect).toEqual({ x: 20, y: 20, width: 120, height: 40 });
    expect(second.rect).toEqual({ x: 20, y: 70, width: 120, height: 40 });
    expect(third.rect).toEqual({ x: 20, y: 120, width: 120, height: 40 });
    expect(controller.nodeAt(30, 30)?.id).toBe("first");

    // Hover tracks the node under the pointer and repaints only when it changes.
    expect(controller.handleMouseMove(30, 30, 400, 300)).toBe(true);
    expect(controller.state.hoverKey).toBe(first.key);
    expect(controller.handleMouseMove(35, 35, 400, 300)).toBe(false);
    expect(controller.handleMouseMove(30, 80, 400, 300)).toBe(true);
    expect(controller.state.hoverKey).toBe(second.key);

    commands = controller.paint(400, 300);
    const hoverTexts = paintTexts(commands);
    expect(hasColor(commands, "#3b82f6")).toBe(true);
    expect(hoverTexts).toContain("Demo > box#second  120x40");
    expect(hasColor(commands, "#f59e0b")).toBe(false);

    // Moving off all nodes clears the hover.
    expect(controller.handleMouseMove(300, 250, 400, 300)).toBe(true);
    expect(controller.state.hoverKey).toBeNull();
    expect(controller.handleMouseMove(300, 250, 400, 300)).toBe(false);

    // Click pins the selection and shows the details panel.
    expect(controller.handleClick(30, 30, 400, 300)).toBe(true);
    expect(controller.state.selectedKey).toBe(first.key);
    expect(controller.state.hoverKey).toBe(first.key);
    expect(controller.handleClick(30, 30, 400, 300)).toBe(false); // unchanged selection

    commands = controller.paint(400, 300);
    const selectedTexts = paintTexts(commands);
    expect(hasColor(commands, "#f59e0b")).toBe(true);
    expect(hasColor(commands, "#15161b")).toBe(true); // panel background
    expect(hasColor(commands, "#252936")).toBe(true); // panel header
    expect(selectedTexts).toContain("Demo > box#first  120x40");
    expect(selectedTexts).toContain("Demo > box#first");
    expect(selectedTexts).toContain("Component: Demo");
    expect(selectedTexts).toContain("Element: <box>  id=first");
    expect(selectedTexts).toContain("Children: 0");
    const panelRect = commands
      .filter((command) => command.type === "rect" && command.color === "#15161b")
      .map((command) => command as { x: number; y: number; width: number; height: number })[0];
    expect(panelRect.x).toBe(400 - 320 - 8);
    expect(panelRect.y).toBe(8);
    expect(panelRect.width).toBe(320);

    // Hover is ignored while a selection is pinned.
    expect(controller.handleMouseMove(30, 80, 400, 300)).toBe(false);
    expect(controller.state.hoverKey).toBe(first.key);
    // Clicks inside the details panel do not re-target the selection.
    expect(controller.handleClick(panelRect.x + 10, panelRect.y + 10, 400, 300)).toBe(false);
    expect(controller.state.selectedKey).toBe(first.key);

    // Clicking empty space clears the selection.
    expect(controller.handleClick(300, 250, 400, 300)).toBe(true);
    expect(controller.state.selectedKey).toBeNull();
    commands = controller.paint(400, 300);
    expect(hasColor(commands, "#f59e0b")).toBe(false);
    expect(hasColor(commands, "#15161b")).toBe(false);
    expect(paintTexts(commands).some((text) => text.startsWith("Inspector: hover and click a node"))).toBe(true);

    // Other keys are swallowed while the inspector is open.
    expect(controller.handleKey(keydown(0x41))).toBe(true);
    expect(controller.enabled).toBe(true);
    expect(controller.handleKey({ type: "textinput", text: "a", codePoint: 0x61, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false })).toBe(true);

    // Escape closes and clears; closed inspectors pass keys through again.
    expect(controller.handleKey(keydown(0x1B))).toBe(true);
    expect(controller.enabled).toBe(false);
    expect(controller.state.hoverKey).toBeNull();
    expect(controller.state.selectedKey).toBeNull();
    expect(controller.handleKey(keydown(0x1B))).toBe(false);
    expect(controller.paint(400, 300)).toEqual([]);
  });

  test("stale selections are dropped when the frame changes and reset keeps the open state", () => {
    const tree = render(<Demo />);
    calculateLayout(tree, 400, 0, 0);
    const controller = createInspectorController({ enabled: true });
    expect(controller.enabled).toBe(true);
    const firstKey = controller.nodeAt(30, 30)!.key;
    expect(controller.handleClick(30, 30, 400, 300)).toBe(true);
    expect(controller.state.selectedKey).toBe(firstKey);

    controller.reset();
    expect(controller.enabled).toBe(true);
    expect(controller.state.selectedKey).toBeNull();
    expect(controller.state.hoverKey).toBeNull();

    expect(controller.handleClick(30, 30, 400, 300)).toBe(true);
    controller.paint(400, 300);
    // A new frame without the selected node clears the selection and the panel.
    beginRender();
    const next = render(<box id="other" width={100} height={50} />);
    calculateLayout(next, 400, 0, 0);
    const commands = controller.paint(400, 300);
    expect(controller.state.selectedKey).toBeNull();
    expect(hasColor(commands, "#15161b")).toBe(false);
    expect(controller.handleMouseMove(10, 10, 400, 0)).toBe(true); // zero-height viewport still hit-tests
  });

  test("paint is empty for non-positive viewports and while closed", () => {
    const controller = createInspectorController({ enabled: true });
    expect(controller.paint(0, 300)).toEqual([]);
    expect(controller.paint(400, 0)).toEqual([]);
    controller.setEnabled(false);
    expect(controller.paint(400, 300)).toEqual([]);
  });
});

// --- Window integration ------------------------------------------------------

describe("inspector window integration", () => {
  test("F12 opens the overlay, hover highlights, clicks pin details and are swallowed until Escape", async () => {
    installHost({ withNative: true, manualTimers: true });
    timerQueue = [];
    drawn = [];
    filled = [];
    let clicks = 0;
    let keys = 0;

    function DevApp() {
      const [clickCount, setClickCount] = useState(0);
      const [keyCount, setKeyCount] = useState(0);
      return (
        <box id="root" padding={20} width={360} background="#ffffff">
          <box
            id="target"
            focusable
            tabIndex={0}
            width={140}
            height={60}
            background="#cbd5e1"
            onClick={() => {
              clicks++;
              setClickCount(clicks);
            }}
            onKeyDown={(event: HollowKeyEvent) => {
              if (event.key === "a") {
                keys++;
                setKeyCount(keys);
              }
            }}
          >
            <text id="label">{`c${clickCount}k${keyCount}`}</text>
          </box>
        </box>
      );
    }

    const win = await createWindow(DevApp, { width: 400, height: 300, padding: 0, inspector: true });
    void win.run();

    // Baseline: without the overlay, clicks and keys reach the app.
    pendingClick = { x: 70, y: 50 };
    pumpTick();
    expect(clicks).toBe(1);
    expect(drawn).toContain("c1k0");

    drawn = [];
    pendingKeys = [{ type: 1, keyCode: 0x41 }];
    pumpTick();
    expect(keys).toBe(1);
    expect(drawn).toContain("c1k1");

    // F12 opens the overlay: the badge is painted.
    drawn = [];
    filled = [];
    pendingKeys = [{ type: 1, keyCode: 0x7B }];
    pumpTick();
    expect(clicks).toBe(1);
    expect(keys).toBe(1);
    expect(drawn.some((text) => text.startsWith("Inspector: hover and click a node"))).toBe(true);
    expect(filled.some((rect) => rect.color === 0x1d4ed8)).toBe(true);

    // Hovering the target box draws the hover highlight and label tag.
    drawn = [];
    filled = [];
    cursorX = 70;
    cursorY = 50;
    pendingMove = { x: 70, y: 50 };
    pumpTick();
    expect(drawn.some((text) => text.includes("DevApp > box#target"))).toBe(true);
    expect(filled.some((rect) => rect.color === 0x3b82f6)).toBe(true);
    expect(filled.some((rect) => rect.color === 0xf59e0b)).toBe(false);

    // Clicking pins the selection: details panel shows component, layout and state.
    drawn = [];
    filled = [];
    pendingClick = { x: 70, y: 50 };
    pumpTick();
    expect(clicks).toBe(1); // swallowed: the app's onClick did not run
    expect(drawn.some((text) => text.startsWith("Inspector: DevApp > box#target"))).toBe(true);
    expect(drawn).toContain("Component: DevApp");
    expect(drawn.some((text) => text.startsWith("Layout: x 20  y 20  width 140  height 60"))).toBe(true);
    expect(drawn.some((text) => text.startsWith("DevApp state:"))).toBe(true);
    expect(filled.some((rect) => rect.color === 0x15161b)).toBe(true);
    expect(filled.some((rect) => rect.color === 0x252936)).toBe(true);
    expect(filled.some((rect) => rect.color === 0xf59e0b)).toBe(true);

    // Clicks and keys are swallowed while the inspector is open.
    pendingClick = { x: 70, y: 50 };
    pumpTick();
    expect(clicks).toBe(1);
    pendingKeys = [{ type: 1, keyCode: 0x41 }];
    pumpTick();
    expect(keys).toBe(1);

    // Escape closes the overlay and the app receives input again.
    drawn = [];
    filled = [];
    pendingKeys = [{ type: 1, keyCode: 0x1B }];
    pumpTick();
    expect(clicks).toBe(1);
    expect(keys).toBe(1);
    expect(drawn.some((text) => text.startsWith("Inspector:"))).toBe(false);
    expect(filled.some((rect) => rect.color === 0x15161b)).toBe(false);

    pendingKeys = [{ type: 1, keyCode: 0x41 }];
    pumpTick();
    expect(keys).toBe(2);
    pendingClick = { x: 70, y: 50 };
    pumpTick();
    expect(clicks).toBe(2);
    expect(drawn.at(-1)).toBe("c2k2");

    win.close();
    pumpTick(); // the next tick sees the closed window and does not reschedule
    expect(timerQueue.length).toBe(0);
  });

  test("the inspector stays off unless a window opts in", async () => {
    installHost({ withNative: true, manualTimers: true });
    timerQueue = [];
    drawn = [];
    filled = [];
    let clicks = 0;

    function PlainApp() {
      const [count, setCount] = useState(0);
      return (
        <box id="root" padding={20} width={360}>
          <box
            id="target"
            width={140}
            height={60}
            onClick={() => {
              clicks++;
              setCount(clicks);
            }}
          >
            <text id="label">{`clicks ${count}`}</text>
          </box>
        </box>
      );
    }

    const win = await createWindow(PlainApp, { width: 400, height: 300, padding: 0 });
    void win.run();

    drawn = [];
    filled = [];
    pendingKeys = [{ type: 1, keyCode: 0x7B }];
    pumpTick();
    expect(drawn.some((text) => text.startsWith("Inspector:"))).toBe(false);
    expect(filled.some((rect) => rect.color === 0x1d4ed8)).toBe(false);

    pendingClick = { x: 70, y: 50 };
    pumpTick();
    expect(clicks).toBe(1);
    expect(drawn).toContain("clicks 1");
    win.close();
  });
});
