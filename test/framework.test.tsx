import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, Fragment } from "../runtime/jsx-runtime";
import {
  beginRender,
  flushEffects,
  setRenderScheduler,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "../runtime/hooks";
import { render } from "../runtime/renderer";
import { calculateLayout, getScrollContentHeight, type LayoutNode } from "../runtime/layout";
import { createPaintCommands } from "../runtime/paint";
import {
  dispatchClick,
  dispatchKeyboard,
  dispatchMouseMove,
  dispatchMouseUp,
  dispatchScrollWheel,
  resetInteractionState,
  updateInteractionState,
} from "../runtime/events";
import { createNativeInputEvent, keyNameFromVirtualKey } from "../runtime/keyboard";
import { nextWordBoundary, previousWordBoundary } from "../runtime/text-edit";
import { computeCursor } from "../runtime/cursor";
import {
  applyScrollDeltaToContainer,
  computeScrollContainerScrollbar,
  computeScrollbar,
  getScrollContainerMax,
  getScrollContainerY,
  resetScrollContainers,
  setContentHeight,
  setScrollContainerMetrics,
  setViewport,
} from "../runtime/scroll";
import {
  handleMouseUp,
  handleNestedScrollbarMouseDown,
  handleNestedScrollbarMouseMove,
} from "../runtime/scroll-drag";
import {
  createWorkspaceFile,
  createWorkspaceFolder,
  readWorkspaceFile,
  scanWorkspace,
  writeWorkspaceFile,
} from "../runtime/workspace";
import AtelierApp from "../examples/atelier/app";
import { Checkbox, Switch } from "../runtime/components/forms";
import { TextInput } from "../runtime/components/TextInput";
import {
  PRODUCTS,
  cartReducer,
  chunkRows,
  computeCartTotals,
  filterAndSortProducts,
  formatMoney,
} from "../examples/atelier/data";

function collectText(nodes: LayoutNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.text) out.push(node.text);
    collectText(node.children, out);
  }
  return out;
}

function countLayoutNodes(nodes: LayoutNode[]): number {
  let count = 0;
  for (const node of nodes) {
    count += 1 + countLayoutNodes(node.children);
  }
  return count;
}

function findNodeById(nodes: LayoutNode[], id: string): LayoutNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findNodeById(node.children, id);
    if (found) return found;
  }
  return null;
}

describe("JSX runtime, context, and hooks lifecycle", () => {
  test("propagates context values and restores previous values after Provider", () => {
    const ThemeCtx = createContext("dark");
    const observed: string[] = [];

    function Reader() {
      observed.push(useContext(ThemeCtx));
      return <p>{useContext(ThemeCtx)}</p>;
    }

    function Tree() {
      return (
        <column>
          <Reader />
          <ThemeCtx.Provider value="light">
            <Reader />
            <ThemeCtx.Provider value="solar">
              <Reader />
            </ThemeCtx.Provider>
            <Reader />
          </ThemeCtx.Provider>
          <Reader />
        </column>
      );
    }

    render(<Tree />);
    expect(observed).toEqual(["dark", "light", "solar", "light", "dark"]);
  });

  test("flattens fragments and preserves keyed component state independently", () => {
    const setters: Record<string, (v: number) => void> = {};
    const ids: Record<string, string> = {};

    function Counter({ name }: { name: string }) {
      const [count, setCount] = useState(0);
      const id = useId();
      setters[name] = setCount;
      ids[name] = id;
      return <p>{`${name}:${count}`}</p>;
    }

    const renderList = (names: string[]) =>
      render(
        <Fragment>
          {names.map((name) => (
            <Counter key={name} name={name} />
          ))}
        </Fragment>
      );

    let scheduled = 0;
    setRenderScheduler(() => {
      scheduled++;
    });

    beginRender();
    let tree = renderList(["a", "b"]);
    expect(ids.a).not.toBe(ids.b);
    setters.b(5);
    expect(scheduled).toBe(1);

    // Reorder keys: state must stick to key "b", not slot index.
    tree = renderList(["b", "a"]);
    const texts = tree.map((n) => n.children[0]);
    expect(texts).toEqual(["b:5", "a:0"]);

    // Updating with identical value must bail out without scheduling render.
    setters.b(5);
    expect(scheduled).toBe(1);
    setRenderScheduler(() => {});
  });

  test("keyed reconciliation preserves moved instances and cleans removed instances", () => {
    const setters: Record<string, (v: number) => void> = {};
    const ids: Record<string, string> = {};
    const cleanups: string[] = [];
    function Item({ name }: { name: string }) {
      const [count, setCount] = useState(0);
      ids[name] = useId();
      setters[name] = setCount;
      useEffect(() => () => cleanups.push(name), []);
      return <p>{`${name}:${count}`}</p>;
    }
    const draw = (names: string[]) => render(<box>{names.map(name => <Item key={name} name={name} />)}</box>);
    draw(["a", "b", "c"]);
    flushEffects();
    const originalB = ids.b;
    setters.b(9);
    let tree = draw(["x", "c", "b", "a"]);
    expect(ids.b).toBe(originalB);
    expect(tree[0].children.map(node => typeof node === "object" ? node.children[0] : node)).toEqual(["x:0", "c:0", "b:9", "a:0"]);
    tree = draw(["x", "b"]);
    flushEffects();
    expect(cleanups.sort()).toEqual(["a", "c"]);
    expect(tree[0].children.length).toBe(2);
  });

  test("runs useEffect cleanup on dependency change and component unmount", () => {
    const events: string[] = [];
    let currentDep = 1;
    let mounted = true;

    function Child({ dep }: { dep: number }) {
      useEffect(() => {
        events.push(`mount:${dep}`);
        return () => events.push(`clean:${dep}`);
      }, [dep]);
      return <p>{String(dep)}</p>;
    }

    function Host() {
      return <box>{mounted ? <Child dep={currentDep} /> : null}</box>;
    }

    render(<Host />);
    flushEffects();
    expect(events).toEqual(["mount:1"]);

    // Same dependency should not re-run effect.
    render(<Host />);
    flushEffects();
    expect(events).toEqual(["mount:1"]);

    // Changed dependency cleans up previous and runs new.
    currentDep = 2;
    render(<Host />);
    flushEffects();
    expect(events).toEqual(["mount:1", "clean:1", "mount:2"]);

    // Unmount cleans up final effect.
    mounted = false;
    render(<Host />);
    flushEffects();
    expect(events).toEqual(["mount:1", "clean:1", "mount:2", "clean:2"]);
  });

  test("supports useRef, useMemo, useCallback, and useReducer", () => {
    let computeCount = 0;
    let refSeen = 0;
    let dispatchRef: ((a: "inc" | "reset") => void) | null = null;
    let memoVal = 0;
    let cb1: (() => number) | null = null;
    let cb2: (() => number) | null = null;

    function Demo({ multiplier }: { multiplier: number }) {
      const ref = useRef(0);
      ref.current += 1;
      refSeen = ref.current;
      const [count, dispatch] = useReducer(
        (s: number, a: "inc" | "reset") => (a === "inc" ? s + 1 : 0),
        1
      );
      dispatchRef = dispatch;
      memoVal = useMemo(() => {
        computeCount++;
        return count * multiplier;
      }, [count, multiplier]);
      const cb = useCallback(() => multiplier, [multiplier]);
      if (!cb1) cb1 = cb;
      else cb2 = cb;
      return <p>{String(memoVal)}</p>;
    }

    render(<Demo multiplier={10} />);
    expect(refSeen).toBe(1);
    expect(memoVal).toBe(10);
    expect(computeCount).toBe(1);

    // Same deps keep memo and callback stable.
    render(<Demo multiplier={10} />);
    expect(refSeen).toBe(2);
    expect(computeCount).toBe(1);
    expect(cb2).toBe(cb1);

    // Reducer update invalidates memo.
    dispatchRef?.("inc");
    render(<Demo multiplier={10} />);
    expect(memoVal).toBe(20);
    expect(computeCount).toBe(2);
  });
});

describe("Keyboard normalization and text editing boundaries", () => {
  test("normalizes letters, navigation keys, and function keys", () => {
    expect(keyNameFromVirtualKey(0x41)).toBe("a");
    expect(keyNameFromVirtualKey(0x25)).toBe("ArrowLeft");
    expect(keyNameFromVirtualKey(0x70)).toBe("F1");
    expect(keyNameFromVirtualKey(0x7a)).toBe("F11");
  });

  test("preserves modifier and repeat metadata", () => {
    expect(createNativeInputEvent(1, 0x41, 3, 1, 0)).toMatchObject({
      type: "keydown",
      key: "a",
      shiftKey: true,
      ctrlKey: true,
      repeat: true,
    });
  });

  test("decodes Unicode text input and rejects invalid events", () => {
    expect(createNativeInputEvent(3, 0, 0, 0, 0x1f642)).toMatchObject({
      type: "textinput",
      text: "🙂",
      codePoint: 0x1f642,
    });
    expect(createNativeInputEvent(3, 0, 0, 0, 0x110000)).toBeNull();
    expect(createNativeInputEvent(99, 0, 0, 0, 0)).toBeNull();
  });

  test("computes word boundaries across spaces, punctuation, and Unicode", () => {
    const value = "alpha beta  gamma";
    expect(previousWordBoundary(value, 10)).toBe(6);
    expect(nextWordBoundary(value, 6)).toBe(12);
    expect(previousWordBoundary(value, 0)).toBe(0);
    expect(nextWordBoundary(value, value.length)).toBe(value.length);
    expect(previousWordBoundary("hello, world", 7)).toBe(5);
    expect(nextWordBoundary("café au lait", 0)).toBe(5);
  });
});

describe("Pointer, focus, Tab navigation, and keyboard routing", () => {
  test("cycles focus with Tab and Shift+Tab honoring tabIndex and negative opt-out", () => {
    const log: string[] = [];
    const makeFocusable = (id: string, tabIndex: number): LayoutNode => ({
      type: "box",
      x: 0,
      y: 0,
      width: 50,
      height: 20,
      id,
      focusable: true,
      tabIndex,
      onFocus: () => log.push(`focus:${id}`),
      onBlur: () => log.push(`blur:${id}`),
      onKeyDown: (e) => log.push(`key:${id}:${e.key}`),
      children: [],
    });
    const nodes: LayoutNode[] = [
      makeFocusable("second", 2),
      makeFocusable("skip", -1),
      makeFocusable("first", 1),
    ];

    expect(
      dispatchKeyboard(nodes, {
        type: "keydown",
        key: "Tab",
        keyCode: 9,
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        repeat: false,
      })
    ).toBe(true);
    expect(log).toEqual(["focus:first"]);

    dispatchKeyboard(nodes, {
      type: "keydown",
      key: "Enter",
      keyCode: 13,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
    });
    expect(log).toEqual(["focus:first", "key:first:Enter"]);

    dispatchKeyboard(nodes, {
      type: "keydown",
      key: "Tab",
      keyCode: 9,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
    });
    expect(log.slice(-2)).toEqual(["blur:first", "focus:second"]);

    dispatchKeyboard(nodes, {
      type: "keydown",
      key: "Tab",
      keyCode: 9,
      shiftKey: true,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
    });
    expect(log.slice(-2)).toEqual(["blur:second", "focus:first"]);
  });

  test("sends local pointer coordinates through focus and drag callbacks", () => {
    const received: string[] = [];
    const node: LayoutNode = {
      type: "box",
      x: 10,
      y: 20,
      width: 100,
      height: 40,
      id: "pointer-test",
      focusable: true,
      tabIndex: 0,
      children: [],
      onMouseDown: (x, y) => received.push(`down:${x},${y}`),
      onMouseMove: (x, y) => received.push(`move:${x},${y}`),
      onMouseUp: () => received.push("up"),
    };
    expect(dispatchClick([node], 25, 35)).toBe(true);
    dispatchMouseMove([node], 31, 42);
    dispatchMouseUp([node]);
    expect(received).toEqual(["down:15,15", "move:21,22", "up"]);
  });
});

describe("Layout, paint, scroll, and cursor pipeline", () => {
  test("shrinks row children respecting minWidth", () => {
    const nodes = calculateLayout(
      [
        {
          type: "row",
          props: { style: { flexDirection: "row", width: 300, gap: 8 } },
          children: [
            { type: "box", props: { style: { width: 220, minWidth: 160 } }, children: [] },
            { type: "box", props: { style: { width: 220, minWidth: 100 } }, children: [] },
          ],
        },
      ],
      300
    );
    expect(nodes[0].children[0].width).toBe(160);
    expect(nodes[0].children[1].width).toBe(132);
  });

  test("supports CSS display flex, display none, and visibility hidden with visible child", () => {
    const nodes = calculateLayout(
      [
        {
          type: "box",
          props: { style: { display: "flex", width: 200, gap: 10 } },
          children: [
            { type: "box", props: { style: { width: 50, display: "none" } }, children: [] },
            {
              type: "box",
              props: { style: { width: 50, visibility: "hidden", background: "#ff0000" } },
              children: [
                {
                  type: "p",
                  props: { style: { visibility: "visible", color: "#ffffff" } },
                  children: ["visible"],
                },
              ],
            },
            { type: "box", props: { style: { width: 50 } }, children: [] },
          ],
        },
      ],
      200
    );
    expect(nodes[0].children).toHaveLength(2);
    expect(nodes[0].children[0].x).toBe(0);
    expect(nodes[0].children[1].x).toBe(60);

    const commands = createPaintCommands(nodes, 200, 200, 0);
    expect(commands.some((c) => c.type === "rect" && c.color === "#ff0000")).toBe(false);
    expect(commands.some((c) => c.type === "text" && c.text === "visible")).toBe(true);
  });

  test("applies content-box, border-box, min/max, aspect-ratio, and flex-basis", () => {
    const boxes = calculateLayout(
      [
        {
          type: "column",
          props: { style: { width: 300 } },
          children: [
            { type: "box", props: { style: { width: 100, height: 40, padding: 10, borderWidth: 2, boxSizing: "content-box" } }, children: [] },
            { type: "box", props: { style: { width: 100, height: 40, padding: 10, borderWidth: 2, boxSizing: "border-box" } }, children: [] },
            { type: "box", props: { style: { width: 150, maxWidth: 100, aspectRatio: 2, minHeight: 60 } }, children: [] },
          ],
        },
      ],
      300
    );
    expect(boxes[0].children[0].width).toBe(124);
    expect(boxes[0].children[0].height).toBe(64);
    expect(boxes[0].children[1].width).toBe(100);
    expect(boxes[0].children[1].height).toBe(40);
    expect(boxes[0].children[2].width).toBe(100);
    expect(boxes[0].children[2].height).toBe(60);

    const row = calculateLayout(
      [
        {
          type: "row",
          props: { style: { width: 300 } },
          children: [
            { type: "box", props: { style: { flex: 1, flexBasis: 100 } }, children: [] },
            { type: "box", props: { style: { flex: 2, flexBasis: 50 } }, children: [] },
          ],
        },
      ],
      300
    );
    expect(row[0].children[0].width).toBe(150);
    expect(row[0].children[1].width).toBe(150);

    // Regression: cross-axis and main-axis alignment must translate descendants alongside their parent.
    const aligned = calculateLayout(
      [
        {
          type: "row",
          props: { style: { width: 200, height: 80, alignItems: "center" } },
          children: [
            {
              type: "box",
              props: { style: { width: 100, height: 20 } },
              children: [{ type: "p", props: { style: { fontSize: 12 } }, children: ["centered"] }],
            },
          ],
        },
      ],
      200
    );
    expect(aligned[0].children[0].y).toBe(30);
    expect(aligned[0].children[0].children[0].y).toBe(30);

    const colCentered = calculateLayout(
      [
        {
          type: "box",
          props: { style: { width: 180, height: 44, justifyContent: "center", alignItems: "center" } },
          children: [{ type: "p", props: { style: { fontSize: 14, height: 20 } }, children: ["Place Order"] }],
        },
      ],
      180
    );
    expect(colCentered[0].children[0].y).toBe(12);

    // Regression: Switch thumb must move horizontally right when checked=true,
    // and the Checkbox indicator must center its checkmark and use the primary fill.
    const switchOn = calculateLayout(render(<Switch checked onChange={() => {}}>On</Switch>), 200);
    const trackOn = switchOn[0].children[0];
    const thumbOn = trackOn.children[0];
    expect(thumbOn.x).toBeGreaterThan(trackOn.x + 10);

    const switchOff = calculateLayout(render(<Switch checked={false} onChange={() => {}}>Off</Switch>), 200);
    const trackOff = switchOff[0].children[0];
    const thumbOff = trackOff.children[0];
    expect(thumbOff.x).toBe(trackOff.x + 3);

    const cb = calculateLayout(render(<Checkbox checked onChange={() => {}}>Ok</Checkbox>), 200);
    const indicator = cb[0].children[0];
    const mark = indicator.children[0];
    expect(indicator.background).toBe("#171717");
    expect(mark.x + mark.width / 2).toBe(indicator.x + indicator.width / 2);
    expect(mark.y + mark.height / 2).toBe(indicator.y + indicator.height / 2);

    // CSS parity: rowGap/columnGap, space-around/space-evenly, and borderWidth without borderRadius
    const gappedCol = calculateLayout(
      [
        {
          type: "column",
          props: { style: { width: 100, rowGap: 14 } },
          children: [
            { type: "box", props: { style: { height: 20 } }, children: [] },
            { type: "box", props: { style: { height: 20 } }, children: [] },
          ],
        },
      ],
      100
    );
    expect(gappedCol[0].children[1].y).toBe(34);

    const evenly = calculateLayout(
      [
        {
          type: "row",
          props: { style: { width: 160, justifyContent: "space-evenly" } },
          children: [
            { type: "box", props: { style: { width: 20, height: 20 } }, children: [] },
            { type: "box", props: { style: { width: 20, height: 20 } }, children: [] },
          ],
        },
      ],
      160
    );
    expect(evenly[0].children[0].x).toBe(40);
    expect(evenly[0].children[1].x).toBe(100);

    const borderedSquare = createPaintCommands(
      [
        {
          type: "box",
          x: 0,
          y: 0,
          width: 80,
          height: 30,
          background: "#ffffff",
          borderWidth: 2,
          borderColor: "#007185",
          children: [],
        },
      ],
      100,
      100,
      0
    );
    expect(borderedSquare.some((c) => c.type === "roundrect" && c.borderWidth === 2 && c.borderColor === "#007185")).toBe(true);

    // Regression: focused empty TextInput must expose caret at position 0.
    const renderInput = () =>
      calculateLayout(
        render(<TextInput id="empty-search" value="" onChange={() => {}} placeholder="Search..." />),
        300
      );
    const inputBefore = renderInput();
    expect(inputBefore[0].children[0].caretPosition).toBeUndefined();
    dispatchClick(inputBefore, 10, 10);
    const inputFocused = renderInput();
    expect(inputFocused[0].children[0].caretPosition).toBe(0);
  });

  test("handles nested independent scroll containers, wheel chaining, drag, and paint clipping", () => {
    resetScrollContainers();
    const layoutNodes = calculateLayout(
      [
        {
          type: "column",
          props: { id: "outer-list", style: { height: 50, overflow: "auto" } },
          children: Array.from({ length: 5 }, (_, i) => ({
            type: "box",
            props: { id: `item-${i}`, style: { height: 30 } },
            children: [],
          })),
        },
      ],
      200
    );
    expect(layoutNodes[0].scrollId).toBe("hollow-scroll:outer-list");
    expect(getScrollContainerMax(layoutNodes[0].scrollId!)).toBeGreaterThan(0);

    resetScrollContainers();
    setScrollContainerMetrics("outer", 500, 100);
    setScrollContainerMetrics("inner", 250, 100);
    let clicked = 0;
    const nested: LayoutNode[] = [
      {
        type: "box",
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        overflow: "auto",
        scrollId: "outer",
        contentHeight: 500,
        children: [
          {
            type: "box",
            x: 0,
            y: 0,
            width: 120,
            height: 60,
            overflow: "auto",
            scrollId: "inner",
            contentHeight: 250,
            children: [
              { type: "p", x: 0, y: 60, width: 100, height: 20, onClick: () => clicked++, children: [] },
            ],
          },
        ],
      },
    ];
    expect(dispatchScrollWheel(nested, 10, 10, -1)).toBe(true);
    expect(getScrollContainerY("inner")).toBe(48);
    expect(getScrollContainerY("outer")).toBe(0);
    expect(dispatchClick(nested, 10, 15)).toBe(true);
    expect(clicked).toBe(1);
    expect(applyScrollDeltaToContainer("inner", -20)).toBe(true);
    expect(getScrollContainerY("inner")).toBe(150);
    expect(dispatchScrollWheel(nested, 10, 10, -1)).toBe(true);
    expect(getScrollContainerY("outer")).toBe(48);

    const thumb = computeScrollContainerScrollbar("outer", 0, 0, 200, 100);
    expect(handleNestedScrollbarMouseDown(nested, thumb.thumbX + 1, thumb.thumbY + 1)).toBe(true);
    expect(handleNestedScrollbarMouseMove(thumb.thumbY + 24)).toBe(true);
    expect(getScrollContainerY("outer")).toBeGreaterThan(48);
    handleMouseUp();
  });

  test("emits roundrect border, gradient, selection, and multiline paint commands", () => {
    const nodes: LayoutNode[] = [
      {
        type: "card",
        x: 0,
        y: 0,
        width: 240,
        height: 100,
        backgroundGradient: { from: "#1e273d", to: "#121723", direction: "horizontal" },
        children: [],
      },
      {
        type: "box",
        x: 10,
        y: 120,
        width: 120,
        height: 40,
        background: "#151b26",
        borderRadius: 10,
        borderWidth: 1,
        borderColor: "#ff6b4a",
        children: [],
      },
      {
        type: "p",
        x: 10,
        y: 180,
        width: 300,
        height: 24,
        fontSize: 14,
        text: "atelier shop\nline two",
        selectionStart: 0,
        selectionEnd: 7,
        children: [],
      },
    ];
    const commands = createPaintCommands(nodes, 400, 300, 0);
    expect(commands.some((c) => c.type === "gradient" && c.direction === "horizontal")).toBe(true);
    expect(commands.some((c) => c.type === "roundrect" && c.borderColor === "#ff6b4a")).toBe(true);
    expect(commands.some((c) => c.type === "rect" && c.color === "#4969b8")).toBe(true);
    expect(commands.some((c) => c.type === "text" && c.text === "atelier" && c.color === "#ffffff")).toBe(true);
    expect(commands.some((c) => c.type === "text" && c.text === "line two")).toBe(true);

    setViewport(300);
    setContentHeight(1200);
    const sb = computeScrollbar(500, 300);
    expect(computeCursor([], sb.thumbX + 2, sb.thumbY + Math.floor(sb.thumbH / 2), 500, 300)).toBe("ns-resize");
    expect(computeCursor([], 50, 50, 500, 300)).toBe("default");
  });
});

describe("Native workspace filesystem", () => {
  test("reads, writes, creates, lists, and enforces path safety", async () => {
    const root = await mkdtemp(join(tmpdir(), "hollow-ws-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src", "main.ts"), "export const v = 1;");
      expect(await readWorkspaceFile(root, "src/main.ts")).toBe("export const v = 1;");
      await writeWorkspaceFile(root, "src/main.ts", "export const v = 2;");
      expect(await readFile(join(root, "src", "main.ts"), "utf8")).toBe("export const v = 2;");

      await createWorkspaceFile(root, "src/App.tsx");
      await createWorkspaceFolder(root, "src/components");
      const entries = await scanWorkspace(root);
      expect(entries.some((e) => e.path === "src/App.tsx" && e.kind === "file")).toBe(true);
      expect(entries.some((e) => e.path === "src/components" && e.kind === "folder")).toBe(true);

      await expect(readWorkspaceFile(root, "../escape.txt")).rejects.toThrow("escapes");
      await expect(createWorkspaceFile(root, "src/App.tsx")).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("Atelier shopping storefront logic and E2E render test", () => {
  test("formats money, chunks grid rows, and filters/sorts products accurately", () => {
    expect(formatMoney(1289)).toBe("$1,289");
    expect(formatMoney(-20.5)).toBe("-$20.50");
    expect(chunkRows([1, 2, 3, 4, 5], 3)).toEqual([[1, 2, 3], [4, 5]]);

    const audio = filterAndSortProducts(PRODUCTS, {
      category: "Audio",
      query: "",
      inStockOnly: true,
      priceRange: "all",
      sort: "price-asc",
    });
    expect(audio.length).toBe(3);
    expect(audio[0].price).toBeLessThanOrEqual(audio[1].price);

    const bySku = filterAndSortProducts(PRODUCTS, {
      category: "All",
      query: "ATL-KB-075",
      inStockOnly: false,
      priceRange: "all",
      sort: "featured",
    });
    expect(bySku.map((p) => p.id)).toEqual(["kova-75"]);

    const inStockOnly = filterAndSortProducts(PRODUCTS, {
      category: "Deskware",
      query: "",
      inStockOnly: true,
      priceRange: "all",
      sort: "featured",
    });
    expect(inStockOnly.every((p) => p.stock > 0)).toBe(true);
  });

  test("cartReducer and computeCartTotals handle promos, shipping, gift wrap, and tax", () => {
    let state = cartReducer(
      { items: [], shippingMethod: "standard", promoCode: null, giftWrap: false },
      { type: "ADD", productId: "kova-75", colorwayId: "obsidian", quantity: 1 }
    );
    state = cartReducer(state, {
      type: "ADD",
      productId: "kova-75",
      colorwayId: "obsidian",
      quantity: 1,
    });
    expect(state.items).toHaveLength(1);
    expect(state.items[0].quantity).toBe(2);

    state = cartReducer(state, { type: "SET_SHIPPING", method: "express" });
    state = cartReducer(state, { type: "SET_GIFT_WRAP", enabled: true });
    state = cartReducer(state, { type: "SET_PROMO", code: "HOLLOW20" });
    const withDiscount = computeCartTotals(state.items, state.shippingMethod, state.promoCode, state.giftWrap);
    expect(withDiscount.subtotal).toBe(578);
    expect(withDiscount.discount).toBe(115.6);
    expect(withDiscount.shippingCost).toBe(18);
    expect(withDiscount.giftWrapCost).toBe(12);
    expect(withDiscount.total).toBeCloseTo(578 - 115.6 + 12 + 18 + (578 - 115.6 + 12) * 0.085, 2);

    const freeShip = computeCartTotals(state.items, "overnight", "FREESHIP", false);
    expect(freeShip.shippingCost).toBe(0);

    // WELCOME10 minSubtotal guard ($100)
    const belowMin = computeCartTotals(
      [{ key: "kiln-mug:espresso", productId: "kiln-mug", colorwayId: "espresso", quantity: 1 }],
      "standard",
      "WELCOME10",
      false
    );
    expect(belowMin.discount).toBe(0);
    expect(belowMin.appliedPromo).toBeNull();

    // Setting qty to 0 removes item
    state = cartReducer(state, { type: "SET_QTY", key: "kova-75:obsidian", quantity: 0 });
    expect(state.items).toHaveLength(0);
  });

  test("renders, lays out, and paints AtelierApp cleanly within native CSS node limits", () => {
    resetScrollContainers();
    let rerender = false;
    setRenderScheduler(() => {
      rerender = true;
    });

    const renderFrame = () => {
      const tree = render(<AtelierApp />);
      if (tree.length === 1) {
        const rootStyle = (tree[0].props.style ?? {}) as Record<string, unknown>;
        tree[0].props = { ...tree[0].props, style: { ...rootStyle, height: 800 } };
      }
      const layout = calculateLayout(tree, 1240, 0, 0);
      const commands = createPaintCommands(layout, 1240, 800, 0);
      return { layout, commands };
    };

    const shopFrame = renderFrame();
    const totalNodes = countLayoutNodes(shopFrame.layout);
    expect(totalNodes).toBeGreaterThan(100);
    expect(totalNodes).toBeLessThan(2048); // Native hollow_css.c CSS_MAX_NODES limit
    expect(shopFrame.commands.some((c) => c.type === "gradient")).toBe(true);
    const mainScrollShop = findNodeById(shopFrame.layout, "main-scroll");
    expect(mainScrollShop).not.toBeNull();
    expect(getScrollContainerMax(mainScrollShop!.scrollId!)).toBeGreaterThan(0);

    const allShopText = collectText(shopFrame.layout);
    expect(allShopText).toContain("atelier");
    for (const product of PRODUCTS) {
      expect(allShopText).toContain(product.name);
    }

    // Navigate to Cart view through real hit-testing dispatchClick
    const cartButton = findNodeById(shopFrame.layout, "nav-cart");
    expect(cartButton).not.toBeNull();
    expect(dispatchClick(shopFrame.layout, cartButton!.x + 10, cartButton!.y + 10)).toBe(true);
    expect(rerender).toBe(true);

    const cartFrame = renderFrame();
    const cartText = collectText(cartFrame.layout);
    expect(cartText).toContain("Shopping Bag and Checkout");
    expect(findNodeById(cartFrame.layout, "cart-items-scroll")).not.toBeNull();
    const mainScrollCart = findNodeById(cartFrame.layout, "main-scroll");
    expect(mainScrollCart).not.toBeNull();
    expect(getScrollContainerMax(mainScrollCart!.scrollId!)).toBeGreaterThan(0);

    // Navigate to QA Lab view
    const qaButton = findNodeById(cartFrame.layout, "nav-qa");
    expect(qaButton).not.toBeNull();
    dispatchClick(cartFrame.layout, qaButton!.x + 10, qaButton!.y + 10);

    const qaFrame = renderFrame();
    const qaText = collectText(qaFrame.layout);
    expect(qaText).toContain("Hollow Framework QA Lab");
    expect(findNodeById(qaFrame.layout, "qa-nested-scroll")).not.toBeNull();
    expect(findNodeById(qaFrame.layout, "qa-key-probe")).not.toBeNull();
    expect(countLayoutNodes(qaFrame.layout)).toBeLessThan(2048);

    setRenderScheduler(() => {});
  });
});
describe("Window scroll content extent", () => {
  test("sizes the page scroll to overflowing flow children of a window-height root", () => {
    beginRender();
    const tree = render(
      <column style={{ height: 400 }}>
        <box style={{ height: 300 }} />
        <box style={{ height: 300 }} />
        <column style={{ position: "absolute", top: 10, left: 0, width: 100, height: 900, zIndex: 1200 }} />
        <column style={{ height: 500, overflow: "hidden", flexShrink: 0 }}>
          <box style={{ height: 2000 }} />
        </column>
      </column>
    );
    const layout = calculateLayout(tree, 400, 0, 0);
    // The root box is pinned to the window height, ...
    expect(layout[0].height).toBe(400);
    // ... but its flow children reach 300 + 300 + 500 = 1100. The floating
    // overlay (top 10 + height 900) and the clipped 2000px content inside the
    // overflow:hidden box do not stretch the page.
    expect(getScrollContentHeight(layout)).toBe(1100);
  });

  test("never reports less than the root box itself", () => {
    beginRender();
    const tree = render(
      <column style={{ height: 600 }}>
        <box style={{ height: 100 }} />
      </column>
    );
    const layout = calculateLayout(tree, 400, 0, 0);
    expect(getScrollContentHeight(layout)).toBe(600);
  });
});

describe("Window scroll painting", () => {
  function scrolledPage() {
    beginRender();
    const tree = render(
      <column style={{ height: 400, background: "#090E19" }}>
        <box style={{ height: 500, background: "#112233" }} />
        <box style={{ height: 300, background: "#445566" }} />
      </column>
    );
    return calculateLayout(tree, 400, 0, 0);
  }

  test("fills the viewport with the root background while the page scrolls", () => {
    const layout = scrolledPage();
    for (const scrollY of [100, 400, 700]) {
      const commands = createPaintCommands(layout, 400, 400, scrollY);
      // The canvas rect comes first, before any content clip, so neither the
      // trailing band nor the scrollbar gutter falls back to the clear color.
      expect(commands[0]).toMatchObject({
        type: "rect", x: 0, y: 0, width: 400, height: 400, color: "#090E19",
      });
    }
  });

  test("keeps painting overflowing children of a root that has scrolled out of the window", () => {
    const layout = scrolledPage();
    // scrollY 700: the pinned 400px root spans page y 0..400 and is entirely
    // above the window, but the second box (page y 500..800) is still on screen.
    const commands = createPaintCommands(layout, 400, 400, 700);
    expect(
      commands.some(
        (command) =>
          command.type === "rect" && command.color === "#445566" && command.y === -200 && command.height === 300
      )
    ).toBe(true);
    // The first box (page y 0..500) is fully above the window and stays culled.
    expect(commands.some((command) => command.type === "rect" && command.color === "#112233")).toBe(false);

    // Past the whole page (the last box ends at page y 800): the canvas
    // background still fills the window instead of leaving the native clear
    // color showing through.
    const past = createPaintCommands(layout, 400, 400, 800);
    expect(past[0]).toMatchObject({ type: "rect", color: "#090E19", y: 0, height: 400 });
    expect(past.some((command) => command.type === "rect" && command.color === "#445566")).toBe(false);
  });
});

describe("Hover enter and leave events", () => {
  test("fires enter outermost-first, leave innermost-first, and ignores moves inside the same region", () => {
    const log: string[] = [];
    const tree = render(
      <column style={{ width: 200 }}>
        <box
          id="outer"
          onMouseEnter={() => log.push("enter:outer")}
          onMouseLeave={() => log.push("leave:outer")}
          style={{ width: 200, height: 100 }}
        >
          <box
            id="inner"
            onMouseEnter={() => log.push("enter:inner")}
            onMouseLeave={() => log.push("leave:inner")}
            style={{ width: 100, height: 40 }}
          />
        </box>
      </column>
    );
    const layout = calculateLayout(tree, 200, 0, 0);
    resetInteractionState();
    // Enter the outer region only.
    updateInteractionState(layout, 150, 80, false);
    expect(log).toEqual(["enter:outer"]);
    // Move into the nested inner region: only the new node receives enter.
    updateInteractionState(layout, 50, 20, false);
    expect(log).toEqual(["enter:outer", "enter:inner"]);
    // Move back to the outer region: inner leaves, outer stays hovered.
    updateInteractionState(layout, 150, 80, false);
    expect(log).toEqual(["enter:outer", "enter:inner", "leave:inner"]);
    // Leave everything: outer leaves.
    updateInteractionState(layout, 190, 190, false);
    expect(log).toEqual(["enter:outer", "enter:inner", "leave:inner", "leave:outer"]);
    // A second move across empty space changes nothing and fires nothing.
    expect(updateInteractionState(layout, 190, 190, false)).toBe(false);
    expect(log).toHaveLength(4);
    resetInteractionState();
  });
});
