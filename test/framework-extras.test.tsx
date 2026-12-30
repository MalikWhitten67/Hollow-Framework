import { afterEach, describe, expect, test } from "bun:test";
import { beginRender, commitRender, flushEffects, setRenderScheduler, useEffect, useImperativeHandle, useRef, useState } from "../runtime/hooks";
import { setHollowHost, type HollowNative } from "../runtime/host";
import { setMeasureFn } from "../runtime/measure";
import { render } from "../runtime/renderer";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import { createPaintCommands } from "../runtime/paint";
import { createNativeRenderer } from "../runtime/native-renderer";
import { darkTheme, lightTheme } from "../runtime/styling/theme";
import { memo } from "../runtime/memo";
import {
  Easing,
  lerp,
  mixColor,
  useAnimatedValue,
} from "../runtime/animation";
import {
  ERROR_OVERLAY_HINT,
  ERROR_OVERLAY_TITLE,
  createErrorOverlayCommands,
  describeError,
  wrapOverlayLines,
} from "../runtime/error-overlay";
import {
  dataUrlExtension,
  dataUrlToBytes,
  fileUrlToPath,
  imageCacheName,
  imageFileExtension,
  imageSourceKind,
} from "../runtime/image-source";
import { Image } from "../runtime/components/Image";
import { ErrorBoundary } from "../runtime/components/ErrorBoundary";
import { Button } from "../runtime/components/primitives";
import { ScrollView, type ScrollHandle } from "../runtime/components/ScrollView";
import { TextArea } from "../runtime/components/TextArea";
import { TextInput, type TextInputHandle } from "../runtime/components/TextInput";
import { blurNodeById, dispatchClick, dispatchKeyboard, getFocusedId } from "../runtime/events";
import type { HollowKeyEvent } from "../runtime/keyboard";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { DateTimePicker } from "../runtime/components/DateTimePicker";
import { Dialog } from "../runtime/components/overlays";
import { forwardRef, resetHostRefs, type HollowNodeHandle } from "../runtime/refs";

// --- Stub host: fake clock + timers, image cache lookup, deterministic text ---
const fakeTimers: { id: number; at: number; callback: () => void }[] = [];
let clock = 1000;
let timerId = 0;

function installStubHost(cachedImages: Record<string, string> = {}) {
  fakeTimers.length = 0;
  clock = 1000;
  timerId = 0;
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setHollowHost({
    name: "test",
    platform: "linux",
    initNative: () => {
      throw new Error("native backend is not available in unit tests");
    },
    setTimeout: (callback, ms) => {
      const id = ++timerId;
      fakeTimers.push({ id, at: clock + ms, callback });
      return id;
    },
    clearTimeout: (id) => {
      const index = fakeTimers.findIndex((timer) => timer.id === id);
      if (index >= 0) fakeTimers.splice(index, 1);
    },
    queueMicrotask: (callback) => callback(),
    now: () => clock,
    preloadImage: () => {},
    getCachedImagePath: (src) => cachedImages[src],
  });
}

/** Moves the fake clock forward, firing due timers in time order. */
function advance(ms: number) {
  const target = clock + ms;
  for (;;) {
    let next = -1;
    for (let i = 0; i < fakeTimers.length; i++) {
      if (fakeTimers[i].at <= target && (next < 0 || fakeTimers[i].at < fakeTimers[next].at)) next = i;
    }
    if (next < 0) break;
    const timer = fakeTimers.splice(next, 1)[0];
    clock = timer.at;
    timer.callback();
  }
  clock = target;
}

setRenderScheduler(() => {});
installStubHost();

afterEach(() => {
  blurNodeById([], undefined);
  resetHostRefs();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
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

function clickLayoutNode(nodes: LayoutNode[], id: string): boolean {
  const node = requireLayoutNode(nodes, id);
  return dispatchClick(nodes, node.x + node.width / 2, node.y + node.height / 2);
}

function keydown(key: string): HollowKeyEvent {
  return { type: "keydown", key, keyCode: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false };
}

function isoToday(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function clockNow(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

describe("memo()", () => {
  test("skips re-render when props are shallow-equal and re-renders when they change", () => {
    let childRenders = 0;
    const items = [1, 2, 3];
    const Child = memo(function Child({ label, items: list }: { label: string; items: number[] }) {
      childRenders++;
      return <p>{`${label}:${list.length}`}</p>;
    });

    let label = "same";
    let bump: (() => void) | undefined;
    function Parent() {
      const [count, setCount] = useState(0);
      bump = () => setCount((value) => value + 1);
      return (
        <box>
          <Child label={label} items={items} />
          <p>{String(count)}</p>
        </box>
      );
    }

    beginRender();
    let tree = render(<Parent />);
    expect(childRenders).toBe(1);
    expect(JSON.stringify(tree)).toContain("same:3");

    // Parent re-renders with a fresh props object but identical values.
    bump!();
    beginRender();
    tree = render(<Parent />);
    expect(childRenders).toBe(1);
    expect(JSON.stringify(tree)).toContain("1");

    // A changed prop must re-render the child.
    label = "changed";
    bump!();
    beginRender();
    tree = render(<Parent />);
    expect(childRenders).toBe(2);
    expect(JSON.stringify(tree)).toContain("changed:3");
  });

  test("bails out even when an inline array prop is stable, and custom compare works", () => {
    let renders = 0;
    const Row = memo(
      function Row({ item }: { item: { id: number; name: string } }) {
        renders++;
        return <p>{item.name}</p>;
      },
      (previous, next) => previous.item.id === next.item.id,
    );

    let tick: (() => void) | undefined;
    function List() {
      const [, setValue] = useState(0);
      tick = () => setValue((value) => value + 1);
      // New object, same id: the custom compare says "equal".
      return (
        <box>
          <Row item={{ id: 1, name: "renamed" }} />
        </box>
      );
    }

    beginRender();
    render(<List />);
    expect(renders).toBe(1);

    tick!();
    beginRender();
    const tree = render(<List />);
    expect(renders).toBe(1);
    expect(JSON.stringify(tree)).toContain("renamed");

    // A second component: compare equal -> bail out; compared field changes -> re-render.
    let renders2 = 0;
    let currentItem = { id: 1, name: "first" };
    const Row2 = memo(
      function Row2({ item }: { item: { id: number; name: string } }) {
        renders2++;
        return <p>{item.name}</p>;
      },
      (previous, next) => previous.item.id === next.item.id,
    );
    beginRender();
    render(<box><Row2 item={currentItem} /></box>);
    expect(renders2).toBe(1);
    currentItem = { id: 1, name: "renamed again" };
    beginRender();
    render(<box><Row2 item={currentItem} /></box>);
    expect(renders2).toBe(1);
    currentItem = { id: 2, name: "second" };
    beginRender();
    const tree2 = render(<box><Row2 item={currentItem} /></box>);
    expect(renders2).toBe(2);
    expect(JSON.stringify(tree2)).toContain("second");
  });

  test("a memoized component still re-renders for its own state", () => {
    let renders = 0;
    let setInner: ((value: number) => void) | undefined;
    const Inner = memo(function Inner({ label }: { label: string }) {
      renders++;
      const [value, setValue] = useState(0);
      setInner = setValue;
      return <p>{`${label}:${value}`}</p>;
    });

    beginRender();
    render(<box><Inner label="x" /></box>);
    expect(renders).toBe(1);

    setInner!(7);
    beginRender();
    const tree = render(<box><Inner label="x" /></box>);
    expect(renders).toBe(2);
    expect(JSON.stringify(tree)).toContain("x:7");
  });
});

describe("ErrorBoundary", () => {
  test("catches a throwing descendant and keeps the rest of the tree", () => {
    const caught: unknown[] = [];
    function Broken(): null {
      throw new Error("widget exploded");
    }

    const tree = render(
      <column>
        <p>before</p>
        <ErrorBoundary
          fallback={(error) => <p>{"fallback:" + (error as Error).message}</p>}
          onError={(error) => caught.push(error)}
        >
          <p>inside</p>
          <Broken />
          <p>after broken</p>
        </ErrorBoundary>
        <p>outside</p>
      </column>
    );
    const text = JSON.stringify(tree);
    expect(text).toContain("before");
    expect(text).toContain("fallback:widget exploded");
    expect(text).toContain("outside");
    expect(text).not.toContain("inside");
    expect(text).not.toContain("after broken");
    expect(caught).toHaveLength(1);
    expect((caught[0] as Error).message).toBe("widget exploded");
  });

  test("reset clears the error and remounts children with fresh state", () => {
    let shouldThrow = false;
    let bumpFragile: (() => void) | undefined;
    let resetBoundary: (() => void) | undefined;
    const errors: unknown[] = [];

    function Fragile() {
      const [count, setCount] = useState(0);
      bumpFragile = () => setCount((value) => value + 1);
      if (shouldThrow) throw new Error("fragile failed");
      return <p>{"ok:" + count}</p>;
    }

    function App() {
      return (
        <column>
          <p>shell</p>
          <ErrorBoundary
            onError={(error) => errors.push(error)}
            fallback={(error, reset) => {
              resetBoundary = reset;
              return <p>{"broken:" + (error as Error).message}</p>;
            }}
          >
            <Fragile />
          </ErrorBoundary>
        </column>
      );
    }

    beginRender();
    let tree = render(<App />);
    flushEffects();
    expect(JSON.stringify(tree)).toContain("ok:0");

    bumpFragile!();
    beginRender();
    tree = render(<App />);
    flushEffects();
    expect(JSON.stringify(tree)).toContain("ok:1");

    shouldThrow = true;
    beginRender();
    tree = render(<App />);
    flushEffects();
    expect(JSON.stringify(tree)).toContain("broken:fragile failed");
    expect(JSON.stringify(tree)).toContain("shell");
    expect(JSON.stringify(tree)).not.toContain("ok:");
    expect(errors).toHaveLength(1);

    // A parent re-render leaves the boundary failed; it does not retry children.
    beginRender();
    tree = render(<App />);
    expect(JSON.stringify(tree)).toContain("broken:fragile failed");
    expect(errors).toHaveLength(1);

    // Once the cause is fixed, reset renders the subtree again from scratch.
    shouldThrow = false;
    resetBoundary!();
    beginRender();
    tree = render(<App />);
    flushEffects();
    expect(JSON.stringify(tree)).toContain("ok:0");
    expect(errors).toHaveLength(1);
  });

  test("unmounts the failed subtree and cleans up its effects", () => {
    const log: string[] = [];
    let shouldThrow = false;
    let bump: (() => void) | undefined;

    function Good() {
      const [count, setCount] = useState(0);
      bump = () => setCount((value) => value + 1);
      useEffect(() => {
        log.push("effect:" + count);
        return () => log.push("cleanup:" + count);
      }, [count]);
      if (shouldThrow) throw new Error("Good failed");
      return <p>{"good:" + count}</p>;
    }

    const tree = () => (
      <column>
        <p>shell</p>
        <ErrorBoundary fallback={<p>boundary fallback</p>}>
          <Good />
        </ErrorBoundary>
      </column>
    );

    beginRender();
    render(tree());
    flushEffects();
    expect(log).toEqual(["effect:0"]);

    bump!();
    beginRender();
    render(tree());
    flushEffects();
    expect(log).toEqual(["effect:0", "cleanup:0", "effect:1"]);

    shouldThrow = true;
    beginRender();
    const after = render(tree());
    flushEffects();
    const text = JSON.stringify(after);
    expect(text).toContain("boundary fallback");
    expect(text).toContain("shell");
    expect(text).not.toContain("good:1");
    expect(log).toEqual(["effect:0", "cleanup:0", "effect:1", "cleanup:1"]);
  });

  test("does not run effects for children rendered before a sibling threw", () => {
    const log: string[] = [];
    function Healthy() {
      useEffect(() => {
        log.push("effect");
        return () => log.push("cleanup");
      }, []);
      return <p>healthy body</p>;
    }
    function Broken(): null {
      throw new Error("broken");
    }

    const tree = render(
      <column>
        <ErrorBoundary fallback={<p>recovered</p>}>
          <Healthy />
          <Broken />
        </ErrorBoundary>
        <p>outside boundary</p>
      </column>
    );
    flushEffects();
    expect(log).toEqual([]);
    const text = JSON.stringify(tree);
    expect(text).toContain("recovered");
    expect(text).toContain("outside boundary");
    expect(text).not.toContain("healthy body");
  });

  test("nested boundaries catch locally and a throwing fallback reaches the outer boundary", () => {
    let innerErrors = 0;
    const outerErrors: unknown[] = [];
    function InnerBoom(): null {
      throw new Error("inner boom");
    }

    function Nested({ fallbackThrows }: { fallbackThrows: boolean }) {
      return (
        <column>
          <ErrorBoundary
            fallback={() => {
              if (fallbackThrows) throw new Error("inner boom twice");
              return <p>inner substitute</p>;
            }}
            onError={() => { innerErrors += 1; }}
          >
            <InnerBoom />
          </ErrorBoundary>
          <p>nested sibling</p>
        </column>
      );
    }

    const outer = (fallbackThrows: boolean) => (
      <ErrorBoundary
        fallback={(error) => <p>{"outer:" + (error as Error).message}</p>}
        onError={(error) => outerErrors.push(error)}
      >
        <Nested fallbackThrows={fallbackThrows} />
      </ErrorBoundary>
    );

    let tree = render(outer(false));
    let text = JSON.stringify(tree);
    expect(text).toContain("inner substitute");
    expect(text).toContain("nested sibling");
    expect(text).not.toContain("outer:");
    expect(innerErrors).toBe(1);
    expect(outerErrors).toHaveLength(0);

    // Unmount everything, then let the inner fallback throw. The inner
    // boundary must not catch its own fallback, so the outer one takes it.
    render(null);
    tree = render(outer(true));
    text = JSON.stringify(tree);
    expect(text).toContain("outer:inner boom twice");
    expect(text).not.toContain("inner substitute");
    expect(text).not.toContain("nested sibling");
    expect(innerErrors).toBe(2);
    expect(outerErrors).toHaveLength(1);
  });
});

describe("error overlay", () => {
  test("describeError handles Error objects, strings and plain objects", () => {
    const error = describeError(new TypeError("boom"));
    expect(error.message).toBe("TypeError: boom");
    expect(error.stack).toContain("boom");

    expect(describeError("plain failure").message).toBe("plain failure");
    const object = describeError({ code: 42 });
    expect(object.message).toContain("42");
    expect(object.stack).toContain("42");
  });

  test("paints title, message, stack and hint inside the window", () => {
    const commands = createErrorOverlayCommands(new Error("broken widget"), 640, 360);
    const texts = commands
      .filter((command) => command.type === "text")
      .map((command) => (command as { text: string }).text);
    expect(commands.some((command) => command.type === "rect")).toBe(true);
    expect(texts[0]).toBe(ERROR_OVERLAY_TITLE);
    expect(texts.join(" ")).toContain("broken widget");
    expect(texts.join(" ")).toContain(ERROR_OVERLAY_HINT);
    for (const command of commands) {
      expect(command.y ?? 0).toBeLessThan(360);
      expect(command.x ?? 0).toBeLessThan(640);
    }
    expect(createErrorOverlayCommands(new Error("x"), 0, 0)).toEqual([]);
  });

  test("wrapOverlayLines wraps words and hard-breaks long tokens", () => {
    const long = wrapOverlayLines("a".repeat(200), 100, 12);
    expect(long.length).toBeGreaterThan(3);
    expect(long.join("")).toBe("a".repeat(200));

    const words = wrapOverlayLines("alpha beta gamma delta epsilon zeta", 100, 12);
    expect(words.length).toBeGreaterThan(1);
    expect(words.join(" ").replace(/\s+/g, " ")).toBe("alpha beta gamma delta epsilon zeta");
  });
});

describe("<Image> and image sources", () => {
  test("classifies and decodes image sources", () => {
    expect(imageSourceKind("https://example.com/a.png")).toBe("remote");
    expect(imageSourceKind("http://example.com/a.png")).toBe("remote");
    expect(imageSourceKind("data:image/png;base64,AAAA")).toBe("data");
    expect(imageSourceKind("/$bunfs/root/logo.png")).toBe("bundled");
    expect(imageSourceKind("B:/~BUN/root/logo.png")).toBe("bundled");
    expect(imageSourceKind("file:///home/me/a.png")).toBe("local");
    expect(imageSourceKind("/home/me/a.png")).toBe("local");
    expect(imageSourceKind("C:\\pics\\a.png")).toBe("local");
    expect(imageSourceKind("logo.png")).toBe("unknown");

    expect(fileUrlToPath("file:///home/me/a%20b.png")).toBe("/home/me/a b.png");
    expect(fileUrlToPath("file:///C:/pics/a.png")).toBe("C:/pics/a.png");

    const bytes = dataUrlToBytes("data:image/png;base64,iVBORw0KGgo=");
    expect(bytes).not.toBeNull();
    expect(Array.from(bytes!)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(dataUrlToBytes("data:text/plain;base64,aGk=")).toBeNull();
    expect(dataUrlToBytes("data:image/png,notbase64")).toBeNull();

    expect(dataUrlExtension("data:image/jpeg;base64,AA==")).toBe("jpg");
    expect(dataUrlExtension("data:image/svg+xml;base64,AA==")).toBe("svg");
    expect(imageFileExtension("https://x.com/a.PNG?size=2")).toBe("png");
    expect(imageFileExtension("https://x.com/noext")).toBe("png");
    expect(imageCacheName("x", 10, "png")).toBe(imageCacheName("x", 10, "png"));
    expect(imageCacheName("x", 10, "png")).not.toBe(imageCacheName("y", 10, "png"));
  });

  test("<Image> renders an img that paints an image command once cached", () => {
    installStubHost({ "/tmp/logo.png": "/cache/logo.png" });
    const tree = render(<Image src="/tmp/logo.png" width={200} height={80} alt="Logo" />);
    const node = tree[0];
    expect(node.type).toBe("img");
    expect(node.props.src).toBe("/tmp/logo.png");
    expect(node.props.alt).toBe("Logo");

    const layout = calculateLayout(tree, 400, 0, 0);
    const commands = createPaintCommands(layout, 400, 300, 0);
    const image = commands.find((command) => command.type === "image") as
      | { type: "image"; x: number; y: number; width: number; height: number; path: string }
      | undefined;
    expect(image).toBeDefined();
    expect(image!.path).toBe("/cache/logo.png");
    expect(image!.width).toBe(200);
    expect(image!.height).toBe(80);

    // Uncached sources produce no image command (nothing to draw yet).
    installStubHost({});
    const pendingTree = render(<Image src="/tmp/missing.png" />);
    const pendingLayout = calculateLayout(pendingTree, 400, 0, 0);
    expect(createPaintCommands(pendingLayout, 400, 300, 0).some((command) => command.type === "image")).toBe(false);
  });
});

describe("animation", () => {
  test("easing helpers and color mixing", () => {
    expect(Easing.linear(0.5)).toBe(0.5);
    expect(Easing.easeIn(0.5)).toBeCloseTo(0.25, 6);
    expect(Easing.easeOut(0.5)).toBeCloseTo(0.75, 6);
    expect(Easing.easeInOut(0.25)).toBeCloseTo(0.125, 6);
    expect(Easing.easeInOut(0.75)).toBeCloseTo(0.875, 6);

    expect(lerp(10, 20, 0.25)).toBe(12.5);
    expect(mixColor("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mixColor("#fff", "#000", 1)).toBe("#000000");
    expect(mixColor("#ff0000", "#0000ff", 0)).toBe("#ff0000");
    expect(mixColor("red", "blue", 0.5)).toBe("red");
  });

  test("useAnimatedValue tweens to the target and stops at the end", () => {
    installStubHost();
    const seen: number[] = [];
    let setTarget: ((value: number) => void) | undefined;
    function Box() {
      const [target, setValue] = useState(0);
      setTarget = setValue;
      const value = useAnimatedValue(target, { duration: 100, easing: Easing.linear, frameMs: 25 });
      seen.push(value);
      return <box style={{ width: value }} />;
    }

    beginRender();
    render(<Box />);
    flushEffects();
    expect(seen[seen.length - 1]).toBe(0);

    setTarget!(100);
    beginRender();
    render(<Box />);
    flushEffects();
    // The effect starts the tween and schedules the next frame.
    expect(fakeTimers.length).toBe(1);

    advance(25);
    beginRender();
    render(<Box />);
    expect(seen[seen.length - 1]).toBeCloseTo(25, 5);

    advance(25);
    beginRender();
    render(<Box />);
    expect(seen[seen.length - 1]).toBeCloseTo(50, 5);

    advance(60);
    beginRender();
    render(<Box />);
    expect(seen[seen.length - 1]).toBe(100);
    expect(fakeTimers.length).toBe(0);
  });

  test("cancels pending frames on unmount and jumps instantly for duration 0", () => {
    installStubHost();
    const seen: number[] = [];
    let setSpin: ((value: number) => void) | undefined;
    function Spinner({ target }: { target: number }) {
      const value = useAnimatedValue(target, { duration: 100, frameMs: 20 });
      seen.push(value);
      return <box style={{ width: value }} />;
    }
    let show = true;
    function Root() {
      const [target, setTarget] = useState(0);
      setSpin = setTarget;
      return <box>{show ? <Spinner target={target} /> : null}</box>;
    }

    beginRender();
    render(<Root />);
    flushEffects();
    // Mounted already at its target: no tween, no timers.
    expect(fakeTimers.length).toBe(0);

    setSpin!(50);
    beginRender();
    render(<Root />);
    flushEffects();
    expect(fakeTimers.length).toBe(1);
    advance(20);
    beginRender();
    render(<Root />);
    expect(seen[seen.length - 1]).toBeGreaterThan(0);
    expect(seen[seen.length - 1]).toBeLessThan(50);

    // Unmounting cancels the pending frame.
    show = false;
    beginRender();
    render(<Root />);
    flushEffects();
    expect(fakeTimers.length).toBe(0);

    const instant: number[] = [];
    function Instant() {
      instant.push(useAnimatedValue(10, { duration: 0 }));
      return <box />;
    }
    beginRender();
    render(<Instant />);
    flushEffects();
    instant.push(-1);
    beginRender();
    render(<Instant />);
    flushEffects();
    expect(instant[instant.length - 1]).toBe(10);
    expect(fakeTimers.length).toBe(0);
  });
});


describe("refs and imperative handles", () => {
  test("attaches host refs during commit with a live node handle", () => {
    const seen: Array<HollowNodeHandle | null> = [];
    const tree = render(
      <column>
        <box ref={(node) => seen.push(node)} id="target" focusable tabIndex={0} style={{ width: 120, height: 40 }} />
        <p>after</p>
      </column>
    );
    // Ref callbacks run after layout in the commit phase, not during render.
    expect(seen).toEqual([]);
    calculateLayout(tree, 400);
    commitRender();
    expect(seen).toHaveLength(1);
    const handle = seen[0]!;
    expect(handle.type).toBe("box");
    expect(handle.id).toBe("target");
    expect(handle.path).toBe("root.h.0");
    expect(handle.rect).toEqual({ x: 0, y: 0, width: 120, height: 40 });

    expect(handle.focus()).toBe(true);
    expect(handle.isFocused()).toBe(true);
    expect(getFocusedId()).toBe("target");
    handle.blur();
    expect(handle.isFocused()).toBe(false);
    expect(getFocusedId()).toBe(null);

    // A node without an id cannot be focused (focus tracking is keyed by id).
    let focusableWithoutId: HollowNodeHandle | null = null;
    const plain = render(
      <column>
        <box id="plain" style={{ width: 20, height: 20 }} />
        <box ref={(node) => { if (node) focusableWithoutId = node; }} focusable tabIndex={0} style={{ width: 20, height: 20 }} />
      </column>
    );
    calculateLayout(plain, 200);
    commitRender();
    expect(focusableWithoutId!.id).toBeUndefined();
    expect(focusableWithoutId!.focus()).toBe(false);
  });

  test("reuses host handles and detaches swapped, removed, or unlaid-out nodes", () => {
    const log: string[] = [];
    const refA = (node: HollowNodeHandle | null) => { log.push(node ? `a:${node.id}` : "a:null"); };
    const refB = (node: HollowNodeHandle | null) => { log.push(node ? `b:${node.id}` : "b:null"); };
    const objectRef = { current: null as HollowNodeHandle | null };
    let latest: HollowNodeHandle | null = null;
    const captureA = (node: HollowNodeHandle | null) => { log.push(node ? `a:${node.id}` : "a:null"); latest = node; };

    const renderWith = (nodeRef: any, id: string) => {
      const tree = render(
        <column>
          <box ref={nodeRef} id={id} focusable tabIndex={0} style={{ width: 50, height: 20 }} />
        </column>
      );
      calculateLayout(tree, 300);
      commitRender();
    };

    renderWith(captureA, "one");
    expect(log).toEqual(["a:one"]);
    const handle = latest!;
    expect(handle.id).toBe("one");

    // Same ref at the same path keeps the exact same handle object.
    renderWith(captureA, "two");
    expect(log).toEqual(["a:one"]);
    expect(latest).toBe(handle);
    expect(handle.id).toBe("two");

    // A different ref detaches the old owner before attaching the new one.
    renderWith(refB, "two");
    expect(log).toEqual(["a:one", "a:null", "b:two"]);

    renderWith(objectRef, "three");
    expect(log).toEqual(["a:one", "a:null", "b:two", "b:null"]);
    expect(objectRef.current?.id).toBe("three");
    const objectHandle = objectRef.current!;

    // Removing the element detaches the callback ref and clears the object ref.
    const empty = render(<column />);
    calculateLayout(empty, 300);
    commitRender();
    expect(log).toEqual(["a:one", "a:null", "b:two", "b:null"]);
    expect(objectRef.current).toBeNull();
    expect(objectHandle.rect).toBeNull();
    expect(handle.rect).toBeNull();
  });

  test("forwardRef passes refs to host elements and through memo()", () => {
    const FancyBox = forwardRef<HollowNodeHandle, { id: string; label: string }>((props, ref) => (
      <box ref={ref} id={props.id} focusable tabIndex={0} style={{ width: 90, height: 30 }}>
        <p>{props.label}</p>
      </box>
    ));
    const ref = { current: null as HollowNodeHandle | null };
    const tree = render(<FancyBox ref={ref} id="fancy" label="hi" />);
    expect(ref.current).toBeNull();
    calculateLayout(tree, 300);
    commitRender();
    expect(ref.current?.id).toBe("fancy");
    expect(ref.current?.type).toBe("box");
    expect(ref.current?.focus()).toBe(true);
    expect(ref.current?.isFocused()).toBe(true);
    ref.current?.blur();
    expect(ref.current?.isFocused()).toBe(false);

    const MemoField = memo(forwardRef<HollowNodeHandle, { label: string }>((props, innerRef) => (
      <box ref={innerRef} id="memo-box" focusable tabIndex={0} style={{ width: 70, height: 22 }}>
        <p>{props.label}</p>
      </box>
    )));
    const first = { current: null as HollowNodeHandle | null };
    const second = { current: null as HollowNodeHandle | null };
    let memoTree = render(<MemoField ref={first} label="same" />);
    calculateLayout(memoTree, 300);
    commitRender();
    expect(first.current?.id).toBe("memo-box");

    // Props are unchanged, but a new ref must still be forwarded.
    memoTree = render(<MemoField ref={second} label="same" />);
    calculateLayout(memoTree, 300);
    commitRender();
    expect(first.current).toBeNull();
    expect(second.current?.id).toBe("memo-box");
  });

  test("useImperativeHandle attaches, recreates on deps or ref changes, and detaches on unmount", () => {
    const log: string[] = [];
    const otherLog: string[] = [];
    let bump: ((value: number) => void) | undefined;

    const Counter = forwardRef<{ value: number }, { id: string }>((props, ref) => {
      const [count, setCount] = useState(0);
      bump = setCount;
      useImperativeHandle(ref, () => ({ value: count }), [count]);
      return (
        <box id={props.id} focusable tabIndex={0} style={{ width: 40, height: 20 }}>
          <p>{`count:${count}`}</p>
        </box>
      );
    });

    const onHandle = (handle: { value: number } | null) => {
      log.push(handle ? `attach:${handle.value}` : "detach");
    };
    const onOther = (handle: { value: number } | null) => {
      otherLog.push(handle ? `other:${handle.value}` : "other:null");
    };
    const renderCounter = (ref: (handle: { value: number } | null) => void) => {
      const tree = render(
        <column>
          <Counter id="counter" ref={ref} />
        </column>
      );
      calculateLayout(tree, 200);
      commitRender();
    };

    renderCounter(onHandle);
    expect(log).toEqual(["attach:0"]);

    bump!(1);
    beginRender();
    renderCounter(onHandle);
    expect(log).toEqual(["attach:0", "detach", "attach:1"]);

    // Unchanged deps and ref keep the handle attached without calling create again.
    beginRender();
    renderCounter(onHandle);
    expect(log).toEqual(["attach:0", "detach", "attach:1"]);

    // Swapping the ref detaches the old callback even when deps are unchanged.
    beginRender();
    renderCounter(onOther);
    expect(log).toEqual(["attach:0", "detach", "attach:1", "detach"]);
    expect(otherLog).toEqual(["other:1"]);

    const empty = render(<column />);
    calculateLayout(empty, 200);
    commitRender();
    expect(otherLog).toEqual(["other:1", "other:null"]);
  });

  test("TextInput and TextArea expose imperative focus, selection, and clear handles", () => {
    const inputChanges: string[] = [];
    const areaChanges: string[] = [];
    const inputRef = { current: null as TextInputHandle | null };
    const areaRef = { current: null as TextInputHandle | null };
    const tree = render(
      <column>
        <TextInput ref={inputRef} id="name" value="hello world" onChange={(value) => inputChanges.push(value)} />
        <TextArea ref={areaRef} id="bio" value={"one\ntwo"} onChange={(value) => areaChanges.push(value)} />
      </column>
    );
    expect(inputRef.current).toBeNull();
    expect(areaRef.current).toBeNull();
    calculateLayout(tree, 500);
    commitRender();

    const input = inputRef.current!;
    expect(input.id).toBe("name");
    expect(input.type).toBe("box");
    expect(input.rect).not.toBeNull();
    expect(input.rect!.width).toBeGreaterThan(0);

    expect(input.isFocused()).toBe(false);
    expect(input.focus()).toBe(true);
    expect(input.isFocused()).toBe(true);
    expect(getFocusedId()).toBe("name");
    input.blur();
    expect(input.isFocused()).toBe(false);

    input.selectAll();
    expect(input.getSelection()).toEqual({ start: 0, end: 11 });
    input.setSelection(2, 5);
    expect(input.getSelection()).toEqual({ start: 2, end: 5 });
    input.setSelection(3);
    expect(input.getSelection()).toEqual({ start: 3, end: 3 });
    input.clear();
    expect(inputChanges).toEqual([""]);
    expect(input.getSelection()).toEqual({ start: 0, end: 0 });

    const area = areaRef.current!;
    expect(area.id).toBe("bio");
    area.selectAll();
    expect(area.getSelection()).toEqual({ start: 0, end: 7 });
    area.setSelection(4);
    expect(area.getSelection()).toEqual({ start: 4, end: 4 });
    area.clear();
    expect(areaChanges).toEqual([""]);

    // Unmount detaches both handles and leaves the old handle inert.
    const empty = render(<column />);
    calculateLayout(empty, 500);
    commitRender();
    expect(inputRef.current).toBeNull();
    expect(areaRef.current).toBeNull();
    expect(input.rect).toBeNull();
    expect(input.focus()).toBe(false);
  });

  test("ScrollView ref and scrollRef expose the scroll handle", () => {
    const ref = { current: null as ScrollHandle | null };
    const legacy = { current: null as ScrollHandle | null };
    const rows = Array.from({ length: 10 }, (_, index) => (
      <box key={index} style={{ height: 40, width: 100 }} />
    ));
    const tree = render(
      <ScrollView ref={ref} scrollRef={legacy} id="list" height={100} width={120}>
        {rows}
      </ScrollView>
    );
    calculateLayout(tree, 400);
    commitRender();
    expect(ref.current).not.toBeNull();
    expect(legacy.current).toBe(ref.current);
    const handle = ref.current!;
    expect(handle.getScrollOffset()).toBe(0);
    handle.scrollBy(60);
    expect(handle.getScrollOffset()).toBe(60);
    handle.scrollTo(10000);
    expect(handle.getScrollOffset()).toBe(300); // 10 rows * 40px minus 100px viewport
    handle.scrollTo(-50);
    expect(handle.getScrollOffset()).toBe(0);

    const empty = render(<column />);
    calculateLayout(empty, 400);
    commitRender();
    expect(ref.current).toBeNull();
    expect(legacy.current).toBeNull();
  });

  test("built-in controls forward host refs with focus and rect", () => {
    const button = { current: null as HollowNodeHandle | null };
    const clicks: number[] = [];
    const tree = render(
      <column>
        <Button ref={button} id="go" onClick={() => clicks.push(1)} style={{ width: 120 }}>
          Go
        </Button>
      </column>
    );
    calculateLayout(tree, 300);
    commitRender();
    expect(button.current?.id).toBe("go");
    expect(button.current?.type).toBe("box");
    expect(button.current?.rect?.width).toBeGreaterThan(0);
    expect(button.current?.focus()).toBe(true);
    expect(button.current?.isFocused()).toBe(true);
    button.current?.blur();
    expect(button.current?.isFocused()).toBe(false);
  });
});


describe("DateTimePicker", () => {
  // Component instances are keyed by render path + type name; unmount the
  // previous test's tree so its picker state (open/month) does not leak here.
  afterEach(() => {
    render(<box />);
  });

  test("the open popup floats above later siblings, escapes clipping ancestors, and paints a distinct surface", () => {
    const behindClicks: number[] = [];
    function PickerStackHarness() {
      const [value, setValue] = useState("2026-03-15 09:30");
      return (
        <column>
          <column style={{ width: 220, height: 46, overflow: "hidden" }}>
            <DateTimePicker id="pick" value={value} onChange={setValue} />
          </column>
          <box id="behind" onClick={() => behindClicks.push(1)} style={{ width: 420, height: 420, background: "#123456" }} />
          <text id="pick-value">{value}</text>
        </column>
      );
    }

    beginRender();
    let tree = render(<PickerStackHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "pick-popup")).toBeNull();
    expect(clickLayoutNode(layout, "pick-trigger")).toBe(true);

    beginRender();
    tree = render(<PickerStackHarness />);
    layout = calculateLayout(tree, 500, 0, 0);
    const popup = requireLayoutNode(layout, "pick-popup");
    expect(popup.x).toBe(0);
    expect(popup.y).toBe(64);
    expect(popup.width).toBe(330);
    expect(popup.position).toBe("absolute");
    expect(popup.zIndex).toBe(1200);
    expect(popup.background).toBe("#ffffff");
    expect(popup.borderColor).toBe("#e5e5e5");
    expect(popup.borderWidth).toBe(1);
    expect(popup.borderRadius).toBe(14);
    expect(popup.height).toBeGreaterThan(46); // taller than the clipping wrapper
    // The trigger also steps out of the surrounding input palette, and shows
    // an open state while the popup is visible.
    const trigger = requireLayoutNode(layout, "pick-trigger");
    expect(trigger.background).toBe("#f5f5f5");
    expect(trigger.borderColor).toBe("#a1a1a1");

    // Paint order: the later sibling paints first, then the floating popup on
    // top, including its gradient accent strip.
    const commands = createPaintCommands(layout, 500, 480, 0);
    const behindIndex = commands.findIndex((command) => command.type === "rect" && command.color === "#123456");
    const popupIndex = commands.findIndex(
      (command) =>
        command.type === "roundrect" && command.x === popup.x && command.y === popup.y &&
        command.color === "#ffffff" && command.borderColor === "#e5e5e5" && command.borderWidth === 1
    );
    expect(behindIndex).toBeGreaterThan(-1);
    expect(popupIndex).toBeGreaterThan(behindIndex);
    const accent = commands.find(
      (command) => command.type === "gradient" && command.from === "#171717" && command.to === "#a1a1a1" && command.direction === "horizontal"
    ) as Extract<(typeof commands)[number], { type: "gradient" }> | undefined;
    expect(accent).toBeDefined();
    // The strip sits inside the 16px padding + 1px border of the popup.
    expect(accent!.x).toBe(popup.x + 17);
    expect(accent!.y).toBe(popup.y + 17);
    expect(accent!.height).toBe(3);
    expect(accent!.width).toBe(330 - 32 - 2);

    // Day 7 sits in the last column, past the 220px clipping wrapper and over
    // the later sibling: the popup still wins the click.
    const dayButton = requireLayoutNode(layout, "pick-day-2026-03-07");
    expect(dayButton.x).toBeGreaterThan(220);
    expect(clickLayoutNode(layout, "pick-day-2026-03-07")).toBe(true);
    expect(behindClicks).toEqual([]);

    beginRender();
    tree = render(<PickerStackHarness />);
    layout = calculateLayout(tree, 500, 0, 0);
    // datetime keeps the popup open and preserves the time while the date changes.
    const updatedPopup = requireLayoutNode(layout, "pick-popup");
    expect(requireLayoutNode(layout, "pick-value").text).toBe("2026-03-07 09:30");
    // Clicks on non-interactive popup surface are consumed by the popup.
    expect(dispatchClick(layout, updatedPopup.x + 4, updatedPopup.y + updatedPopup.height - 4)).toBe(true);
    expect(behindClicks).toEqual([]);
  });

  test("date mode: trigger opens and closes, out-of-range days are ignored, picking a day emits and closes", () => {
    const emitted: string[] = [];
    function DateHarness() {
      const [value, setValue] = useState("2026-03-10");
      return (
        <column>
          <DateTimePicker
            id="d"
            mode="date"
            label="Birthday"
            value={value}
            onChange={(next) => { emitted.push(next); setValue(next); }}
            minDate="2026-03-05"
            maxDate="2026-03-20"
          />
          <box id="under" onClick={() => emitted.push("under")} style={{ width: 420, height: 420 }} />
        </column>
      );
    }

    beginRender();
    let tree = render(<DateHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "d-popup")).toBeNull();
    expect(requireLayoutNode(layout, "d-trigger").text).toBe("Calendar");

    // Trigger is keyboard operable: Enter opens, Escape closes.
    expect(clickLayoutNode(layout, "d-trigger")).toBe(true);
    beginRender(); tree = render(<DateHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "d-popup")).not.toBeNull();
    expect(dispatchKeyboard(layout, keydown("Escape"))).toBe(true);
    beginRender(); tree = render(<DateHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "d-popup")).toBeNull();
    expect(getFocusedId()).toBe("d-trigger");
    expect(dispatchKeyboard(layout, keydown("Enter"))).toBe(true);
    beginRender(); tree = render(<DateHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "d-popup")).not.toBeNull();

    // Out-of-range days are inert.
    expect(clickLayoutNode(layout, "d-day-2026-03-04")).toBe(true);
    expect(emitted).toEqual([]);
    beginRender(); tree = render(<DateHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "d-popup")).not.toBeNull();
    expect(clickLayoutNode(layout, "d-day-2026-03-21")).toBe(true);
    expect(emitted).toEqual([]);

    // The range is confined to March 2026, so both month arrows are disabled.
    expect(clickLayoutNode(layout, "d-next")).toBe(true);
    beginRender(); tree = render(<DateHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "d-month").text).toBe("March 2026");
    expect(clickLayoutNode(layout, "d-prev")).toBe(true);
    beginRender(); tree = render(<DateHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "d-month").text).toBe("March 2026");
    expect(clickLayoutNode(layout, "d-day-2026-03-18")).toBe(true);
    expect(emitted).toEqual(["2026-03-18"]);
    beginRender(); tree = render(<DateHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "d-popup")).toBeNull();

    // The selected day is clearly highlighted when reopened.
    expect(clickLayoutNode(layout, "d-trigger")).toBe(true);
    beginRender(); tree = render(<DateHarness />); layout = calculateLayout(tree, 500, 0, 0);
    const selected = requireLayoutNode(layout, "d-day-2026-03-18");
    expect(selected.background).toBe("#171717");
    expect(selected.borderColor).toBe("#171717");
    expect(selected.color).toBe("#fafafa");
    const unselected = requireLayoutNode(layout, "d-day-2026-03-17");
    expect(unselected.background).toBe("#ffffff");
    expect(unselected.textAlign).toBe("center");

    // Today falls outside this picker's March 2026 range, so the shortcut is inert.
    expect(clickLayoutNode(layout, "d-today")).toBe(true);
    expect(emitted).toEqual(["2026-03-18"]);
    beginRender(); tree = render(<DateHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "d-popup")).not.toBeNull();
  });

  test("Today shortcut selects today's date and closes the popup in date mode", () => {
    const emitted: string[] = [];
    const today = isoToday();
    function TodayClickHarness() {
      const [value, setValue] = useState("2020-01-01");
      return (
        <column>
          <DateTimePicker
            id="ty"
            mode="date"
            value={value}
            onChange={(next) => { emitted.push(next); setValue(next); }}
          />
        </column>
      );
    }

    beginRender();
    let tree = render(<TodayClickHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "ty-trigger")).toBe(true);
    beginRender(); tree = render(<TodayClickHarness />); layout = calculateLayout(tree, 500, 0, 0);
    // The calendar opens on the selected value's month, not today's.
    expect(requireLayoutNode(layout, "ty-month").text).toBe("January 2020");
    expect(clickLayoutNode(layout, "ty-today")).toBe(true);
    expect(emitted).toEqual([today]);
    beginRender(); tree = render(<TodayClickHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "ty-popup")).toBeNull();
  });

  test("month arrows respect minDate/maxDate and out-of-range days stay inert in other months", () => {
    const emitted: string[] = [];
    function RangeHarness() {
      const [value, setValue] = useState("2026-03-15");
      return (
        <column>
          <DateTimePicker
            id="r"
            mode="date"
            value={value}
            onChange={(next) => { emitted.push(next); setValue(next); }}
            minDate="2026-02-10"
            maxDate="2026-04-20"
          />
        </column>
      );
    }

    beginRender();
    let tree = render(<RangeHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "r-trigger")).toBe(true);

    // March is inside the range: next moves to April.
    beginRender(); tree = render(<RangeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "r-next")).toBe(true);
    beginRender(); tree = render(<RangeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "r-month").text).toBe("April 2026");

    // April is the last allowed month: next is inert.
    expect(clickLayoutNode(layout, "r-next")).toBe(true);
    beginRender(); tree = render(<RangeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "r-month").text).toBe("April 2026");

    // Days past maxDate are inert in April; days inside the range emit and close.
    expect(clickLayoutNode(layout, "r-day-2026-04-21")).toBe(true);
    expect(emitted).toEqual([]);
    expect(clickLayoutNode(layout, "r-day-2026-04-20")).toBe(true);
    expect(emitted).toEqual(["2026-04-20"]);
    beginRender(); tree = render(<RangeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "r-popup")).toBeNull();

    // Reopen: walk back to February; January is before minDate, so prev stops at February.
    expect(clickLayoutNode(layout, "r-trigger")).toBe(true);
    beginRender(); tree = render(<RangeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "r-month").text).toBe("April 2026");
    expect(clickLayoutNode(layout, "r-prev")).toBe(true);
    beginRender(); tree = render(<RangeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "r-month").text).toBe("March 2026");
    expect(clickLayoutNode(layout, "r-prev")).toBe(true);
    beginRender(); tree = render(<RangeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "r-month").text).toBe("February 2026");
    expect(clickLayoutNode(layout, "r-prev")).toBe(true);
    beginRender(); tree = render(<RangeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "r-month").text).toBe("February 2026");

    // Days before minDate are inert in February.
    expect(clickLayoutNode(layout, "r-day-2026-02-09")).toBe(true);
    expect(emitted).toEqual(["2026-04-20"]);
    expect(clickLayoutNode(layout, "r-day-2026-02-10")).toBe(true);
    expect(emitted).toEqual(["2026-04-20", "2026-02-10"]);
  });

  test("popup flips above its trigger or clamps so it stays inside the visible window", () => {
    let spacerHeight = 700;
    function ViewportHarness() {
      const [value, setValue] = useState("2026-03-15 09:30");
      return (
        <column>
          <box id="vp-spacer" style={{ height: spacerHeight }} />
          <DateTimePicker id="vp" value={value} onChange={setValue} />
          <text id="vp-value">{value}</text>
        </column>
      );
    }

    // A 760px-tall window with a taller scrollable page.
    setViewport(760);
    setContentHeight(2400);
    setScrollY(0);

    beginRender();
    let tree = render(<ViewportHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "vp-trigger")).toBe(true);

    // 1. Trigger near the bottom of the window: the popup opens above the
    //    picker (bottom: 64) instead of running past the window bottom.
    beginRender(); tree = render(<ViewportHarness />); layout = calculateLayout(tree, 500, 0, 0);
    let popup = requireLayoutNode(layout, "vp-popup");
    let trigger = requireLayoutNode(layout, "vp-trigger");
    expect(trigger.y).toBeGreaterThan(700);
    expect(trigger.y).toBeLessThan(720);
    // Flipped above the picker wrapper (which starts at y 700).
    expect(popup.y).toBeLessThan(700);
    expect(popup.y).toBeGreaterThanOrEqual(8);
    expect(popup.y + popup.height).toBeLessThanOrEqual(760 - 8);
    // It stays a floating layer: the later value text still paints below it.
    let commands = createPaintCommands(layout, 500, 760, 0);
    const popupIndex = commands.findIndex(
      (command) => command.type === "roundrect" && command.x === popup.x && command.y === popup.y && command.color === "#ffffff"
    );
    const valueIndex = commands.findIndex((command) => command.type === "text" && command.text === "2026-03-15 09:30");
    expect(valueIndex).toBeGreaterThan(-1);
    expect(popupIndex).toBeGreaterThan(valueIndex);

    // 2. Anchor mid-window: the popup fits neither below nor fully above, so
    //    it is clamped inside the viewport and remains fully painted.
    spacerHeight = 300;
    beginRender(); tree = render(<ViewportHarness />); layout = calculateLayout(tree, 500, 0, 0);
    popup = requireLayoutNode(layout, "vp-popup");
    trigger = requireLayoutNode(layout, "vp-trigger");
    expect(trigger.y).toBeGreaterThan(300);
    expect(trigger.y).toBeLessThan(320);
    expect(popup.y).toBe(760 - 8 - popup.height);
    expect(popup.y).toBeGreaterThanOrEqual(8);
    commands = createPaintCommands(layout, 500, 760, 0);
    expect(
      commands.some((command) => command.type === "roundrect" && command.x === popup.x && command.y === popup.y && command.color === "#ffffff")
    ).toBe(true);

    // 3. Scrolled page (scrollY 1200, anchor at page y 1900 = window y 700):
    //    the popup flips above the anchor and is positioned for the scrolled
    //    viewport, not the top of the page.
    spacerHeight = 1900;
    setScrollY(1200);
    beginRender(); tree = render(<ViewportHarness />); layout = calculateLayout(tree, 500, 0, 0);
    popup = requireLayoutNode(layout, "vp-popup");
    trigger = requireLayoutNode(layout, "vp-trigger");
    expect(trigger.y - 1200).toBeGreaterThan(700);
    expect(trigger.y - 1200).toBeLessThan(720);
    expect(popup.y).toBeLessThan(1900);
    expect(popup.y - 1200).toBeGreaterThanOrEqual(8);
    expect(popup.y + popup.height - 1200).toBeLessThanOrEqual(760 - 8);

    // The popup is interactive at that scroll offset: picking a day updates
    // the value and (in datetime mode) leaves the popup open. Pointer events
    // arrive in window coordinates (page y minus the window scroll).
    const day = requireLayoutNode(layout, "vp-day-2026-03-20");
    expect(dispatchClick(layout, day.x + day.width / 2, day.y + day.height / 2 - 1200)).toBe(true);
    beginRender(); tree = render(<ViewportHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "vp-value").text).toBe("2026-03-20 09:30");
    expect(findLayoutNode(layout, "vp-popup")).not.toBeNull();
    popup = requireLayoutNode(layout, "vp-popup");
    expect(popup.y + popup.height - 1200).toBeLessThanOrEqual(760 - 8);
  });

  test("customization props restyle the trigger, popup, header, weekdays, cells, footer and emitted format", () => {
    const emitted: string[] = [];
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    function CustomHarness() {
      const [value, setValue] = useState("2026-03-15");
      return (
        <column>
          <DateTimePicker
            id="c"
            mode="date"
            value={value}
            onChange={(next) => { emitted.push(next); setValue(next); }}
            triggerLabel="Pick"
            placeholder="Pick a date"
            weekStartsOn={1}
            weekdayLabels={["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]}
            formatMonth={(year, monthIndex) => `${months[monthIndex]} ${year}`}
            formatDate={(year, monthIndex, day) => `${year}/${String(monthIndex + 1).padStart(2, "0")}/${String(day).padStart(2, "0")}`}
            triggerStyle={{ background: "#223344", borderColor: "#556677" }}
            popupStyle={{ left: 12, top: 70, width: 340, background: "#222233", borderColor: "#FF00AA" }}
            headerStyle={{ background: "#1A1A2E" }}
            weekdayStyle={{ background: "#191931" }}
            dayStyle={{ background: "#111111" }}
            selectedDayStyle={{ borderColor: "#00FF00" }}
            footerStyle={{ background: "#151528" }}
          />
        </column>
      );
    }

    beginRender();
    let tree = render(<CustomHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    const trigger = requireLayoutNode(layout, "c-trigger");
    expect(trigger.text).toBe("Pick");
    expect(trigger.background).toBe("#223344");
    expect(trigger.borderColor).toBe("#556677");
    expect(clickLayoutNode(layout, "c-trigger")).toBe(true);

    beginRender(); tree = render(<CustomHarness />); layout = calculateLayout(tree, 500, 0, 0);
    const popup = requireLayoutNode(layout, "c-popup");
    expect(popup.x).toBe(12);
    expect(popup.y).toBe(70);
    expect(popup.width).toBe(340);
    expect(popup.background).toBe("#222233");
    expect(popup.borderColor).toBe("#FF00AA");
    // The popup still floats even though popupStyle changed its look.
    expect(popup.zIndex).toBe(1200);
    expect(popup.borderWidth).toBe(1);
    const commands = createPaintCommands(layout, 500, 560, 0);
    expect(
      commands.some((command) => command.type === "roundrect" && command.x === popup.x && command.y === popup.y && command.color === "#222233" && command.borderColor === "#FF00AA")
    ).toBe(true);

    expect(requireLayoutNode(layout, "c-header").background).toBe("#1A1A2E");
    expect(requireLayoutNode(layout, "c-weekdays").background).toBe("#191931");
    expect(requireLayoutNode(layout, "c-footer").background).toBe("#151528");
    expect(requireLayoutNode(layout, "c-month").text).toBe("Mar 2026");

    // weekStartsOn rotates columns and weekdayLabels to match: March 1, 2026
    // is a Sunday, so it lands in the last column under the Sunday header.
    const weekdaysRow = requireLayoutNode(layout, "c-weekdays");
    expect(weekdaysRow.children.map((child) => child.text)).toEqual([
      "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
    ]);
    const dayOne = requireLayoutNode(layout, "c-day-2026-03-01");
    const sundayHeader = weekdaysRow.children[6];
    expect(dayOne.x + dayOne.width / 2).toBeCloseTo(sundayHeader.x + sundayHeader.width / 2, 5);

    const selectedDay = requireLayoutNode(layout, "c-day-2026-03-15");
    expect(selectedDay.background).toBe("#171717");
    expect(selectedDay.borderColor).toBe("#00FF00");
    const plainDay = requireLayoutNode(layout, "c-day-2026-03-10");
    expect(plainDay.background).toBe("#111111");
    expect(plainDay.borderColor).toBe("#e5e5e5");
    expect(plainDay.textAlign).toBe("center");
    expect(plainDay.width).toBe(38);
    expect(plainDay.height).toBe(36);

    // formatDate controls the emitted value; picking still closes the popup.
    expect(clickLayoutNode(layout, "c-day-2026-03-10")).toBe(true);
    expect(emitted).toEqual(["2026/03/10"]);
    beginRender(); tree = render(<CustomHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "c-popup")).toBeNull();
    // Reopening still recognizes the custom formatted value as the selection.
    expect(clickLayoutNode(layout, "c-trigger")).toBe(true);
    beginRender(); tree = render(<CustomHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "c-day-2026-03-10").background).toBe("#171717");

    // todayStyle overrides the today highlight; an empty value opens on the current month.
    const today = isoToday();
    const todayEmitted: string[] = [];
    function TodayHarness() {
      // Extra wrapper column gives this picker its own render path, so it
      // starts with a fresh month instead of reusing CustomHarness's state.
      return (
        <column>
          <column>
            <DateTimePicker
              id="td"
              mode="date"
              value=""
              onChange={(next) => todayEmitted.push(next)}
              todayStyle={{ borderColor: "#FFAA00" }}
            />
          </column>
        </column>
      );
    }
    beginRender(); tree = render(<TodayHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "td-trigger")).toBe(true);
    beginRender(); tree = render(<TodayHarness />); layout = calculateLayout(tree, 500, 0, 0);
    const todayCell = requireLayoutNode(layout, "td-day-" + today);
    expect(todayCell.background).toBe("#f5f5f5");
    expect(todayCell.color).toBe("#171717");
    expect(todayCell.borderColor).toBe("#FFAA00");
    expect(clickLayoutNode(layout, "td-day-" + today)).toBe(true);
    expect(todayEmitted).toEqual([today]);
  });

  test("time mode uses the trigger and steppers, and Done/Now/Close behave", () => {
    const emitted: string[] = [];
    function TimeHarness() {
      const [value, setValue] = useState("09:30");
      return (
        <column>
          <DateTimePicker
            id="t"
            mode="time"
            value={value}
            onChange={(next) => { emitted.push(next); setValue(next); }}
            minuteStep={15}
          />
        </column>
      );
    }

    beginRender();
    let tree = render(<TimeHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "t-trigger").text).toBe("Time");
    expect(clickLayoutNode(layout, "t-trigger")).toBe(true);
    beginRender(); tree = render(<TimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "t-popup")).not.toBeNull();
    expect(findLayoutNode(layout, "t-prev")).toBeNull();
    expect(findLayoutNode(layout, "t-next")).toBeNull();
    expect(findLayoutNode(layout, "t-today")).toBeNull();
    expect(findLayoutNode(layout, "t-done")).not.toBeNull();
    expect(findLayoutNode(layout, "t-close")).not.toBeNull();
    expect(requireLayoutNode(layout, "t-time").text).toBe("09:30");
    expect(requireLayoutNode(layout, "t-hour").text).toBe("09");
    expect(requireLayoutNode(layout, "t-minute").text).toBe("30");

    expect(clickLayoutNode(layout, "t-minute-up")).toBe(true);
    expect(emitted).toEqual(["09:45"]);
    beginRender(); tree = render(<TimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "t-time").text).toBe("09:45");
    expect(clickLayoutNode(layout, "t-hour-up")).toBe(true);
    beginRender(); tree = render(<TimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "t-hour").text).toBe("10");
    expect(clickLayoutNode(layout, "t-hour-down")).toBe(true);
    beginRender(); tree = render(<TimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "t-hour-down")).toBe(true);
    beginRender(); tree = render(<TimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "t-time").text).toBe("08:45");
    expect(clickLayoutNode(layout, "t-minute-down")).toBe(true);
    beginRender(); tree = render(<TimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "t-time").text).toBe("08:30");

    expect(clickLayoutNode(layout, "t-done")).toBe(true);
    beginRender(); tree = render(<TimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "t-popup")).toBeNull();

    // Now writes the current clock time and dismisses the popup.
    expect(clickLayoutNode(layout, "t-trigger")).toBe(true);
    beginRender(); tree = render(<TimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    const before = clockNow();
    expect(clickLayoutNode(layout, "t-now")).toBe(true);
    const after = clockNow();
    const last = emitted[emitted.length - 1];
    expect(last === before || last === after).toBe(true);
    beginRender(); tree = render(<TimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "t-popup")).toBeNull();

    // Close just dismisses the popup without touching the value.
    expect(clickLayoutNode(layout, "t-trigger")).toBe(true);
    beginRender(); tree = render(<TimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "t-close")).toBe(true);
    beginRender(); tree = render(<TimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "t-popup")).toBeNull();
    expect(emitted[emitted.length - 1]).toBe(last);

    // Steppers clamp at the end of the day instead of rolling past midnight.
    const wrapEmitted: string[] = [];
    function WrapHarness() {
      const [value, setValue] = useState("23:50");
      return (
        <column>
          <column>
            <DateTimePicker
              id="w"
              mode="time"
              value={value}
              onChange={(next) => { wrapEmitted.push(next); setValue(next); }}
              minuteStep={15}
            />
          </column>
        </column>
      );
    }
    beginRender(); tree = render(<WrapHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "w-trigger")).toBe(true);
    beginRender(); tree = render(<WrapHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "w-minute-up")).toBe(true);
    expect(wrapEmitted).toEqual(["23:59"]);
    beginRender(); tree = render(<WrapHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "w-time").text).toBe("23:59");
    expect(clickLayoutNode(layout, "w-hour-down")).toBe(true);
    beginRender(); tree = render(<WrapHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "w-time").text).toBe("22:59");
    expect(clickLayoutNode(layout, "w-minute-down")).toBe(true);
    beginRender(); tree = render(<WrapHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "w-time").text).toBe("22:44");

    // The lower bound clamps at 00:00.
    const floorEmitted: string[] = [];
    function FloorHarness() {
      const [value, setValue] = useState("00:05");
      return (
        <column>
          <DateTimePicker
            id="f"
            mode="time"
            value={value}
            onChange={(next) => { floorEmitted.push(next); setValue(next); }}
            minuteStep={15}
          />
        </column>
      );
    }
    beginRender(); tree = render(<FloorHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "f-trigger")).toBe(true);
    beginRender(); tree = render(<FloorHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "f-minute-down")).toBe(true);
    expect(floorEmitted).toEqual(["00:00"]);
    beginRender(); tree = render(<FloorHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "f-time").text).toBe("00:00");
    expect(clickLayoutNode(layout, "f-hour-down")).toBe(true);
    beginRender(); tree = render(<FloorHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "f-time").text).toBe("00:00");
    expect(floorEmitted).toEqual(["00:00", "00:00"]);
  });

  test("datetime mode keeps its popup open for time edits, preserves time, and Today/Now/Done work", () => {
    const emitted: string[] = [];
    function DateTimeHarness() {
      const [value, setValue] = useState("2026-03-15 09:30");
      return (
        <column>
          <DateTimePicker
            id="dt"
            value={value}
            onChange={(next) => { emitted.push(next); setValue(next); }}
            minuteStep={10}
          />
        </column>
      );
    }

    beginRender();
    let tree = render(<DateTimeHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "dt-trigger").text).toBe("Calendar");
    expect(clickLayoutNode(layout, "dt-trigger")).toBe(true);
    beginRender(); tree = render(<DateTimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "dt-today")).not.toBeNull();
    expect(findLayoutNode(layout, "dt-now")).not.toBeNull();
    expect(findLayoutNode(layout, "dt-done")).not.toBeNull();
    expect(findLayoutNode(layout, "dt-close")).not.toBeNull();
    expect(requireLayoutNode(layout, "dt-time").text).toBe("09:30");

    // Picking a day keeps the popup open and preserves the existing time.
    expect(clickLayoutNode(layout, "dt-day-2026-03-20")).toBe(true);
    expect(emitted).toEqual(["2026-03-20 09:30"]);
    beginRender(); tree = render(<DateTimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "dt-popup")).not.toBeNull();
    expect(requireLayoutNode(layout, "dt-time").text).toBe("09:30");

    // Time steppers apply to the newly picked date.
    expect(clickLayoutNode(layout, "dt-minute-up")).toBe(true);
    expect(emitted[emitted.length - 1]).toBe("2026-03-20 09:40");
    beginRender(); tree = render(<DateTimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "dt-hour-down")).toBe(true);
    expect(emitted[emitted.length - 1]).toBe("2026-03-20 08:40");
    beginRender(); tree = render(<DateTimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "dt-time").text).toBe("08:40");

    // Navigating months and picking a different day keeps the edited time.
    expect(clickLayoutNode(layout, "dt-next")).toBe(true);
    beginRender(); tree = render(<DateTimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "dt-month").text).toBe("April 2026");
    expect(clickLayoutNode(layout, "dt-day-2026-04-02")).toBe(true);
    expect(emitted[emitted.length - 1]).toBe("2026-04-02 08:40");
    beginRender(); tree = render(<DateTimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "dt-month").text).toBe("April 2026");
    expect(requireLayoutNode(layout, "dt-day-2026-04-02").background).toBe("#171717");

    // Today jumps the calendar to today, keeps the chosen time and stays open.
    const today = isoToday();
    expect(clickLayoutNode(layout, "dt-today")).toBe(true);
    expect(emitted[emitted.length - 1]).toBe(`${today} 08:40`);
    beginRender(); tree = render(<DateTimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "dt-popup")).not.toBeNull();
    const now = new Date();
    const monthHeading = new Date(now.getFullYear(), now.getMonth(), 1).toLocaleString("en-US", { month: "long", year: "numeric" });
    expect(requireLayoutNode(layout, "dt-month").text).toBe(monthHeading);
    expect(requireLayoutNode(layout, "dt-day-" + today).background).toBe("#171717");

    // Now sets today's date and the current clock time, then dismisses the popup.
    const before = clockNow();
    expect(clickLayoutNode(layout, "dt-now")).toBe(true);
    const after = clockNow();
    const nowValue = emitted[emitted.length - 1];
    expect(nowValue === `${today} ${before}` || nowValue === `${today} ${after}`).toBe(true);
    beginRender(); tree = render(<DateTimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "dt-popup")).toBeNull();

    // Reopening shows the committed date and time.
    expect(clickLayoutNode(layout, "dt-trigger")).toBe(true);
    beginRender(); tree = render(<DateTimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "dt-time").text).toBe(nowValue.slice(11));

    // Done dismisses the popup without reverting the committed value.
    expect(clickLayoutNode(layout, "dt-done")).toBe(true);
    beginRender(); tree = render(<DateTimeHarness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "dt-popup")).toBeNull();
    expect(emitted[emitted.length - 1]).toBe(nowValue);
  });
});

describe("Dialog backdrop", () => {
  test("paints a translucent overlay scrim through native ARGB paint", () => {
    beginRender();
    const tree = render(
      <Dialog open title="About">
        <text>Body</text>
      </Dialog>
    );
    const layout = calculateLayout(tree, 500, 0, 0);
    // The scrim token is translucent black; native paint carries ARGB, so the
    // backdrop dims the window instead of hiding it behind an opaque sheet.
    expect(lightTheme.colors.overlay).toBe("rgba(0, 0, 0, 0.5)");
    expect(darkTheme.colors.overlay).toBe("rgba(0, 0, 0, 0.5)");
    expect(layout[0].background).toBe("rgba(0, 0, 0, 0.5)");
    const commands = createPaintCommands(layout, 500, 760, 0);
    const scrimIndex = commands.findIndex(
      (command) => command.type === "rect" && command.color === "rgba(0, 0, 0, 0.5)" && command.width === 500
    );
    const panelIndex = commands.findIndex(
      (command) => command.type === "roundrect" && command.color === "#ffffff"
    );
    expect(scrimIndex).toBeGreaterThan(-1);
    expect(panelIndex).toBeGreaterThan(scrimIndex);

    const calls: unknown[][] = [];
    const native = new Proxy({}, {
      get: (_target, name) => (...args: unknown[]) => { calls.push([String(name), ...args]); },
    }) as unknown as HollowNative;
    createNativeRenderer(native).render(commands, 500, 760);
    const scrimCall = calls.find(
      (call) => call[0] === "hollow_fill_rect" && call[5] === ((0x80 << 24) | 0)
    );
    expect(scrimCall).toBeDefined();
    expect(scrimCall!.slice(1, 5)).toEqual([0, 0, 500, scrimCall![4]]);
  });
});

