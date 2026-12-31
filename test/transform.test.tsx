import { afterEach, describe, expect, test } from "bun:test";
import { beginRender, setRenderScheduler } from "../runtime/hooks";
import { resetComponentInstances } from "../runtime/component";
import { setHollowHost, type HollowNative } from "../runtime/host";
import { createNativeRenderer } from "../runtime/native-renderer";
import { setMeasureFn } from "../runtime/measure";
import { render } from "../runtime/renderer";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import { createPaintCommands, type PaintCommand } from "../runtime/paint";
import { clearDiagnostics, getDiagnostics } from "../runtime/devtools";
import { blurNodeById, dispatchClick, resetInteractionState } from "../runtime/events";
import { resetHostRefs } from "../runtime/refs";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import {
  identityTransform,
  isIdentityTransform,
  multiplyTransform,
  parseTransform,
  parseTransformOrigin,
  rotateMatrix,
  scaleMatrix,
  skewMatrix,
  transformPoint,
  transformRectBounds,
  translateMatrix,
  type TransformMatrix,
} from "../runtime/transform";

setRenderScheduler(() => {});

function installStubHost(extra: { getCachedImagePath?: (url: string) => string | undefined } = {}) {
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
    getCachedImagePath: extra.getCachedImagePath ?? (() => undefined),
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
  clearDiagnostics();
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

function expectClose(actual: number, expected: number, digits = 6) {
  expect(actual).toBeCloseTo(expected, digits);
}

function expectMatrixClose(actual: TransformMatrix | undefined, expected: TransformMatrix) {
  expect(actual).toBeDefined();
  const matrix = actual as TransformMatrix;
  for (const key of ["a", "b", "c", "d", "e", "f"] as const) {
    expectClose(matrix[key], expected[key]);
  }
}

function pivotMatrix(pivotX: number, pivotY: number, inner: TransformMatrix): TransformMatrix {
  return multiplyTransform(
    translateMatrix(pivotX, pivotY),
    multiplyTransform(inner, translateMatrix(-pivotX, -pivotY)),
  );
}

type RectCommand = Extract<PaintCommand, { type: "rect" }>;

function findRect(commands: PaintCommand[], color: string): RectCommand | undefined {
  return commands.find((command): command is RectCommand =>
    command.type === "rect" && command.color === color
  );
}

function requireRect(commands: PaintCommand[], color: string): RectCommand {
  const rect = findRect(commands, color);
  if (!rect) throw new Error("No rect command with color " + color);
  return rect;
}

describe("transform matrix math", () => {
  test("constructor helpers build the expected affine matrices", () => {
    expect(identityTransform()).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    expect(translateMatrix(10, -5)).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 10, f: -5 });
    expect(translateMatrix(7)).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 7, f: 0 });
    expect(scaleMatrix(2)).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 });
    expect(scaleMatrix(2, 3)).toEqual({ a: 2, b: 0, c: 0, d: 3, e: 0, f: 0 });

    const r90 = rotateMatrix(90);
    expectClose(r90.a, 0);
    expectClose(r90.b, 1);
    expectClose(r90.c, -1);
    expectClose(r90.d, 0);
    const rotated = transformPoint(r90, 1, 0);
    expectClose(rotated.x, 0);
    expectClose(rotated.y, 1);

    const skew = skewMatrix(45);
    expectClose(skew.c, 1);
    expectClose(skew.b, 0);
    const skewY = skewMatrix(0, 45);
    expectClose(skewY.b, 1);
    expectClose(skewY.c, 0);
  });

  test("multiplyTransform applies the right matrix first", () => {
    const matrix = multiplyTransform(translateMatrix(10, 20), scaleMatrix(2));
    const point = transformPoint(matrix, 3, 4);
    expectClose(point.x, 16);
    expectClose(point.y, 28);

    const chained = multiplyTransform(rotateMatrix(90), translateMatrix(5, 0));
    const moved = transformPoint(chained, 0, 0);
    expectClose(moved.x, 0);
    expectClose(moved.y, 5);
  });

  test("identity detection tolerates floating point noise", () => {
    expect(isIdentityTransform(identityTransform())).toBe(true);
    expect(isIdentityTransform(undefined)).toBe(true);
    expect(isIdentityTransform(null)).toBe(true);
    expect(isIdentityTransform({ a: 1 + 1e-9, b: 0, c: -1e-9, d: 1, e: 0, f: 1e-8 })).toBe(true);
    expect(isIdentityTransform({ a: 1, b: 0, c: 0, d: 1, e: 1e-3, f: 0 })).toBe(false);
    expect(isIdentityTransform(scaleMatrix(1.01))).toBe(false);
  });

  test("transformRectBounds returns the axis-aligned bounding box", () => {
    const rotated = transformRectBounds(rotateMatrix(90), 10, 20, 100, 40);
    expectClose(rotated.x, -60);
    expectClose(rotated.y, 10);
    expectClose(rotated.width, 40);
    expectClose(rotated.height, 100);

    const scaled = transformRectBounds(scaleMatrix(2, 0.5), 10, 20, 100, 40);
    expect(scaled).toEqual({ x: 20, y: 10, width: 200, height: 20 });
  });
});

describe("parseTransform", () => {
  test("empty, none and matrix objects", () => {
    expect(parseTransform(undefined)).toEqual(identityTransform());
    expect(parseTransform(null)).toEqual(identityTransform());
    expect(parseTransform("")).toEqual(identityTransform());
    expect(parseTransform("   ")).toEqual(identityTransform());
    expect(parseTransform("none")).toEqual(identityTransform());
    expect(parseTransform("NONE")).toEqual(identityTransform());
    expect(parseTransform({ a: 2, b: 0, c: 0, d: 3, e: 4, f: 5 })).toEqual({ a: 2, b: 0, c: 0, d: 3, e: 4, f: 5 });
    expect(parseTransform({ a: Number.NaN, b: 0, c: 0, d: 1, e: 0, f: 0 })).toBeNull();
    expect(parseTransform({ a: Number.POSITIVE_INFINITY, b: 0, c: 0, d: 1, e: 0, f: 0 })).toBeNull();
    expect(parseTransform(42 as unknown as string)).toBeNull();
  });

  test("translate functions accept px and percentages of the node size", () => {
    expect(parseTransform("translate(10px, 20px)")).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 10, f: 20 });
    expect(parseTransform("translate(10px 20px)")).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 10, f: 20 });
    expect(parseTransform("translate(10px)")).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 10, f: 0 });
    expect(parseTransform("translate(50%, 25%)", { width: 200, height: 80 })).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 100, f: 20 });
    expect(parseTransform("translateX(12px)")).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 12, f: 0 });
    expect(parseTransform("translateY(-4px)")).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: -4 });
    expect(parseTransform("translateX(10%)", { width: 50, height: 50 })).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 5, f: 0 });
    expect(parseTransform("translateY(10%)", { width: 50, height: 50 })).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 5 });
    expect(parseTransform("translate(10px, 20%)", { width: 10, height: 100 })).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 10, f: 20 });
    expect(parseTransform("translate(10em)")).toBeNull();
    expect(parseTransform("translate()")).toBeNull();
    expect(parseTransform("translate(1px, 2px, 3px)")).toBeNull();
    expect(parseTransform("translateX(1px, 2px)")).toBeNull();
    expect(parseTransform("translateY()")).toBeNull();
  });

  test("scale functions accept numbers and percentages", () => {
    expect(parseTransform("scale(2)")).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 });
    expect(parseTransform("scale(2, 3)")).toEqual({ a: 2, b: 0, c: 0, d: 3, e: 0, f: 0 });
    expect(parseTransform("scale(50%)")).toEqual({ a: 0.5, b: 0, c: 0, d: 0.5, e: 0, f: 0 });
    expect(parseTransform("scale(200%, 50%)")).toEqual({ a: 2, b: 0, c: 0, d: 0.5, e: 0, f: 0 });
    expect(parseTransform("scaleX(2)")).toEqual({ a: 2, b: 0, c: 0, d: 1, e: 0, f: 0 });
    expect(parseTransform("scaleY(3)")).toEqual({ a: 1, b: 0, c: 0, d: 3, e: 0, f: 0 });
    expect(parseTransform("scale(2px)")).toBeNull();
    expect(parseTransform("scale()")).toBeNull();
    expect(parseTransform("scaleX(1, 2)")).toBeNull();
  });

  test("rotate accepts every CSS angle unit and defaults to degrees", () => {
    const quarter = rotateMatrix(90);
    for (const value of ["rotate(90deg)", "rotate(90)", "rotate(0.25turn)", "rotate(100grad)", "rotate(1.5707963267948966rad)", "Rotate(90DEG)"]) {
      const parsed = parseTransform(value);
      expect(parsed).not.toBeNull();
      for (const key of ["a", "b", "c", "d", "e", "f"] as const) {
        expectClose((parsed as TransformMatrix)[key], quarter[key]);
      }
    }
    expect(parseTransform("rotate(90px)")).toBeNull();
    expect(parseTransform("rotate(90deg, 10deg)")).toBeNull();
    expect(parseTransform("rotate()")).toBeNull();
  });

  test("skew, skewX and skewY", () => {
    const skew = parseTransform("skew(45deg)") as TransformMatrix;
    expectClose(skew.a, 1);
    expectClose(skew.b, 0);
    expectClose(skew.c, 1);
    expectClose(skew.d, 1);
    const both = parseTransform("skew(45deg, -45deg)") as TransformMatrix;
    expectClose(both.c, 1);
    expectClose(both.b, -1);
    const skewX = parseTransform("skewX(45deg)") as TransformMatrix;
    expectClose(skewX.c, 1);
    expectClose(skewX.b, 0);
    const skewY = parseTransform("skewY(45deg)") as TransformMatrix;
    expectClose(skewY.b, 1);
    expectClose(skewY.c, 0);
    expect(parseTransform("skew(45deg, 10deg, 5deg)")).toBeNull();
    expect(parseTransform("skewX(10px)")).toBeNull();
  });

  test("matrix(a, b, c, d, e, f) takes plain numbers only", () => {
    expect(parseTransform("matrix(1, 2, 3, 4, 5, 6)")).toEqual({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 });
    expect(parseTransform("matrix(1 2 3 4 5 6)")).toEqual({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 });
    expect(parseTransform("matrix(-1, 0.5, 0, 1, -10, 2.5)")).toEqual({ a: -1, b: 0.5, c: 0, d: 1, e: -10, f: 2.5 });
    expect(parseTransform("matrix(1, 2, 3, 4, 5)")).toBeNull();
    expect(parseTransform("matrix(1, 2, 3, 4, 5, 6px)")).toBeNull();
    expect(parseTransform("matrix(1, 2, 3, 4, 5, 6, 7)")).toBeNull();
  });

  test("transform lists multiply left to right like CSS", () => {
    // "translateX(20px) scale(2)": the scale applies to the point first.
    const translateThenScale = parseTransform("translateX(20px) scale(2)") as TransformMatrix;
    const p1 = transformPoint(translateThenScale, 5, 0);
    expectClose(p1.x, 30);
    expectClose(p1.y, 0);

    // "scale(2) translateX(20px)": the translation is scaled by the outer scale.
    const scaleThenTranslate = parseTransform("scale(2) translateX(20px)") as TransformMatrix;
    const p2 = transformPoint(scaleThenTranslate, 5, 0);
    expectClose(p2.x, 50);
    expectClose(p2.y, 0);

    // Commas between functions are tolerated.
    const commaSeparated = parseTransform("translateX(5px), scale(2)") as TransformMatrix;
    expectClose(transformPoint(commaSeparated, 0, 0).x, 5);
    expectClose(transformPoint(commaSeparated, 1, 0).x, 7);

    // A full three-function chain.
    const chain = parseTransform("translate(10px, 20px) rotate(90deg) scale(2)") as TransformMatrix;
    // Point (1, 0): scale -> (2, 0), rotate -> (0, 2), translate -> (10, 22).
    const p3 = transformPoint(chain, 1, 0);
    expectClose(p3.x, 10);
    expectClose(p3.y, 22);
  });

  test("invalid values return null", () => {
    for (const value of [
      "rotate(15deg) bogus",
      "rotate(15deg",
      "rotate(15deg))",
      "scale(calc(1 + 1))",
      "matrix(1, 2, 3, 4, 5, 6) extra",
      "10px",
      "rotate()",
      "scale()",
      "wiggle(10deg)",
      "translateX(10px) rotate(15deg) nope(1)",
    ]) {
      expect(parseTransform(value)).toBeNull();
    }
  });
});

describe("parseTransformOrigin", () => {
  test("defaults to the centre of the box", () => {
    expect(parseTransformOrigin(undefined, 100, 40)).toEqual({ x: 50, y: 20 });
    expect(parseTransformOrigin("", 100, 40)).toEqual({ x: 50, y: 20 });
    expect(parseTransformOrigin("centre", 100, 40)).toEqual({ x: 50, y: 20 });
    expect(parseTransformOrigin("center", 100, 40)).toEqual({ x: 50, y: 20 });
    expect(parseTransformOrigin("garbage", 100, 40)).toEqual({ x: 50, y: 20 });
    expect(parseTransformOrigin("1px 2px 3px", 100, 40)).toEqual({ x: 50, y: 20 });
  });

  test("keywords, lengths and percentages in flexible order", () => {
    expect(parseTransformOrigin("left top", 100, 40)).toEqual({ x: 0, y: 0 });
    expect(parseTransformOrigin("top left", 100, 40)).toEqual({ x: 0, y: 0 });
    expect(parseTransformOrigin("right bottom", 100, 40)).toEqual({ x: 100, y: 40 });
    expect(parseTransformOrigin("bottom right", 100, 40)).toEqual({ x: 100, y: 40 });
    expect(parseTransformOrigin("left", 100, 40)).toEqual({ x: 0, y: 20 });
    expect(parseTransformOrigin("right", 100, 40)).toEqual({ x: 100, y: 20 });
    expect(parseTransformOrigin("top", 100, 40)).toEqual({ x: 50, y: 0 });
    expect(parseTransformOrigin("bottom", 100, 40)).toEqual({ x: 50, y: 40 });
    expect(parseTransformOrigin("20px 10px", 100, 40)).toEqual({ x: 20, y: 10 });
    expect(parseTransformOrigin("25% 75%", 100, 40)).toEqual({ x: 25, y: 30 });
    expect(parseTransformOrigin("10px", 100, 40)).toEqual({ x: 10, y: 20 });
    expect(parseTransformOrigin("right 10px", 100, 40)).toEqual({ x: 100, y: 10 });
    expect(parseTransformOrigin("10px bottom", 100, 40)).toEqual({ x: 10, y: 40 });
    expect(parseTransformOrigin("center left", 100, 40)).toEqual({ x: 0, y: 20 });
    expect(parseTransformOrigin("50% center", 100, 40)).toEqual({ x: 50, y: 20 });
  });
});

describe("paint-stage transforms", () => {
  test("transforms do not change layout geometry or hit testing", () => {
    let clicks = 0;
    beginRender();
    const tree = render(
      <column style={{ width: 300, height: 200 }}>
        <box
          id="a"
          onClick={() => { clicks += 1; }}
          style={{ width: 100, height: 40, background: "#ff0000", transform: "rotate(90deg)", transformOrigin: "left top" }}
        />
        <box id="b" style={{ width: 100, height: 40, background: "#00ff00" }} />
      </column>,
    );
    const layout = calculateLayout(tree, 300, 0, 0);
    const a = requireLayoutNode(layout, "a");
    const b = requireLayoutNode(layout, "b");

    // Layout ignores the transform: the sibling below is still 40px down.
    expect(a.width).toBe(100);
    expect(a.height).toBe(40);
    expect(b.y).toBe(a.y + 40);
    expect(a.transform).toBe("rotate(90deg)");
    expect(a.transformOrigin).toBe("left top");

    // Clicks at the layout box (unrotated) still hit the node.
    expect(dispatchClick(layout, a.x + a.width / 2, a.y + a.height / 2)).toBe(true);
    expect(clicks).toBe(1);

    const commands = createPaintCommands(layout, 300, 200, 0);
    const rect = requireRect(commands, "#ff0000");
    // Command geometry stays the layout box; the matrix is carried alongside.
    expect(rect.x).toBe(a.x);
    expect(rect.y).toBe(a.y);
    expect(rect.width).toBe(a.width);
    expect(rect.height).toBe(a.height);
    expectMatrixClose(rect.transform, pivotMatrix(a.x, a.y, rotateMatrix(90)));
    // Rotating 90deg clockwise about the top-left corner sends the top-right
    // corner straight down.
    const corner = transformPoint(rect.transform as TransformMatrix, a.x + a.width, a.y);
    expectClose(corner.x, a.x);
    expectClose(corner.y, a.y + a.width);

    // The untransformed sibling carries no transform at all.
    const sibling = requireRect(commands, "#00ff00");
    expect(sibling.transform).toBeUndefined();
  });

  test("transform-origin defaults to the centre and follows the scroll offset", () => {
    beginRender();
    const tree = render(
      <column style={{ width: 300, height: 200 }}>
        <box id="pad" style={{ height: 50, flex: "none" }} />
        <box id="s" style={{ width: 80, height: 40, background: "#123456", transform: "scale(2)", transformOrigin: "right bottom" }} />
        <box id="c" style={{ width: 80, height: 40, background: "#654321", transform: "scale(2)" }} />
      </column>,
    );
    const layout = calculateLayout(tree, 300, 0, 0);
    const s = requireLayoutNode(layout, "s");
    const c = requireLayoutNode(layout, "c");
    const commands = createPaintCommands(layout, 300, 200, 12);

    // Pivot is the bottom-right corner in window paint coordinates (after scroll).
    const sx = s.x + s.width;
    const sy = s.y - 12 + s.height;
    expectMatrixClose(requireRect(commands, "#123456").transform, pivotMatrix(sx, sy, scaleMatrix(2)));
    const sMatrix = requireRect(commands, "#123456").transform as TransformMatrix;
    const fixed = transformPoint(sMatrix, sx, sy);
    expectClose(fixed.x, sx);
    expectClose(fixed.y, sy);

    // Default origin is the centre of the painted box.
    const cx = c.x + c.width / 2;
    const cy = c.y - 12 + c.height / 2;
    expectMatrixClose(requireRect(commands, "#654321").transform, pivotMatrix(cx, cy, scaleMatrix(2)));
  });

  test("children inherit and compose their ancestors' transforms, including text", () => {
    beginRender();
    const tree = render(
      <column style={{ width: 300, height: 200 }}>
        <box id="parent" style={{ width: 120, height: 60, background: "#111111", transform: "translateX(20px)" }}>
          <text id="label" style={{ color: "#ffffff" }}>Hi</text>
          <box id="child" style={{ width: 20, height: 20, background: "#222222", transform: "scale(2)", transformOrigin: "left top" }} />
        </box>
      </column>,
    );
    const layout = calculateLayout(tree, 300, 200, 0);
    const parent = requireLayoutNode(layout, "parent");
    const child = requireLayoutNode(layout, "child");
    const label = requireLayoutNode(layout, "label");
    const commands = createPaintCommands(layout, 300, 200, 0);

    // A pure translation does not depend on the origin pivot.
    expectMatrixClose(requireRect(commands, "#111111").transform, translateMatrix(20, 0));

    // Child: ancestor translation * own scale about its top-left corner.
    const childMatrix = pivotMatrix(child.x, child.y, scaleMatrix(2));
    const expectedChild = multiplyTransform(translateMatrix(20, 0), childMatrix);
    const childRect = requireRect(commands, "#222222");
    expectMatrixClose(childRect.transform, expectedChild);
    // Still laid out at the untransformed size; a point 10px into the box is
    // scaled to 20px before the parent's 20px translation.
    expect(childRect.width).toBe(20);
    const childPoint = transformPoint(childRect.transform as TransformMatrix, child.x + 10, child.y + 10);
    expectClose(childPoint.x, child.x + 20 + 20);
    expectClose(childPoint.y, child.y + 20);

    // Text command carries the parent transform only (it has no own transform).
    const textCommand = commands.find((command) => command.type === "text" && command.text === "Hi");
    expect(textCommand).toBeDefined();
    expectMatrixClose(textCommand && textCommand.type === "text" ? textCommand.transform : undefined, translateMatrix(20, 0));
  });

  test("text nodes apply their own transform around the configured origin", () => {
    beginRender();
    const tree = render(
      <column style={{ width: 300, height: 200 }}>
        <text id="t" style={{ color: "#fefefe", transform: "rotate(90deg)", transformOrigin: "left top" }}>Hi</text>
      </column>,
    );
    const layout = calculateLayout(tree, 300, 200, 0);
    const t = requireLayoutNode(layout, "t");
    const commands = createPaintCommands(layout, 300, 200, 0);
    const textCommand = commands.find((command) => command.type === "text" && command.text === "Hi");
    expect(textCommand).toBeDefined();
    if (!textCommand || textCommand.type !== "text") throw new Error("missing text command");
    expectMatrixClose(textCommand.transform, pivotMatrix(t.x, t.y, rotateMatrix(90)));
  });

  test("image and gradient commands carry the node transform", () => {
    installStubHost({ getCachedImagePath: (url) => (url === "hollow://icon.png" ? "/tmp/icon.png" : undefined) });
    beginRender();
    const tree = render(
      <column style={{ width: 300, height: 200 }}>
        <img id="pic" src="hollow://icon.png" style={{ width: 40, height: 30, transform: "rotate(15deg)" }} />
        <box
          id="grad"
          style={{
            width: 100,
            height: 40,
            backgroundGradient: { from: "#000000", to: "#ffffff", direction: "horizontal" },
            transform: "translateY(4px)",
          }}
        />
      </column>,
    );
    const layout = calculateLayout(tree, 300, 200, 0);
    const pic = requireLayoutNode(layout, "pic");
    const grad = requireLayoutNode(layout, "grad");
    const commands = createPaintCommands(layout, 300, 200, 0);

    const image = commands.find((command) => command.type === "image");
    expect(image).toBeDefined();
    if (!image || image.type !== "image") throw new Error("missing image command");
    expect(image.path).toBe("/tmp/icon.png");
    expect(image.x).toBe(pic.x);
    expect(image.y).toBe(pic.y);
    expect(image.width).toBe(40);
    expect(image.height).toBe(30);
    expectMatrixClose(
      image.transform,
      pivotMatrix(pic.x + 20, pic.y + 15, rotateMatrix(15)),
    );

    const gradient = commands.find((command) => command.type === "gradient");
    expect(gradient).toBeDefined();
    if (!gradient || gradient.type !== "gradient") throw new Error("missing gradient command");
    expect(gradient.direction).toBe("horizontal");
    expect(gradient.x).toBe(grad.x);
    expect(gradient.y).toBe(grad.y);
    expect(gradient.transform).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 4 });
  });

  test("transformed clipping containers use the transformed AABB and cull off-screen subtrees", () => {
    beginRender();
    const tree = render(
      <column style={{ width: 300, height: 200 }}>
        <box
          id="clipbox"
          style={{ width: 100, height: 50, overflow: "hidden", background: "#101010", transform: "scale(2)", transformOrigin: "left top" }}
        >
          <box id="inner" style={{ width: 40, height: 20, background: "#202020", transform: "translateX(5px)" }} />
        </box>
        <box
          id="far"
          style={{ width: 100, height: 50, overflow: "hidden", background: "#303030", transform: "translateY(1000px)" }}
        >
          <box id="hidden-child" style={{ width: 40, height: 20, background: "#404040" }} />
        </box>
      </column>,
    );
    const layout = calculateLayout(tree, 300, 0, 0);
    const clipbox = requireLayoutNode(layout, "clipbox");
    const inner = requireLayoutNode(layout, "inner");
    const commands = createPaintCommands(layout, 300, 200, 0);

    // The container clip is emitted for the scaled bounding box (0,0,200,100)
    // and clip commands themselves are never transformed.
    const clips = commands.filter((command) => command.type === "clip");
    const containerClip = clips.find((command) => command.type === "clip" && command.x === clipbox.x && command.width === 200);
    expect(containerClip).toBeDefined();
    if (!containerClip || containerClip.type !== "clip") throw new Error("missing container clip");
    expect(containerClip.x).toBe(clipbox.x);
    expect(containerClip.y).toBe(clipbox.y);
    expect(containerClip.height).toBe(100);
    expect((containerClip as { transform?: unknown }).transform).toBeUndefined();
    for (const clip of clips) {
      expect((clip as { transform?: unknown }).transform).toBeUndefined();
    }

    // Inner box: scale(2) from the container * translateX(5) on the child.
    expectMatrixClose(
      requireRect(commands, "#202020").transform,
      multiplyTransform(scaleMatrix(2), translateMatrix(5, 0)),
    );
    expect(requireRect(commands, "#202020").x).toBe(inner.x);

    // The translated-off-screen container and its child are culled.
    expect(findRect(commands, "#303030")).toBeUndefined();
    expect(findRect(commands, "#404040")).toBeUndefined();
  });

  test("floating overlays inherit ancestor transforms and compose their own", () => {
    beginRender();
    const tree = render(
      <column style={{ width: 300, height: 200 }}>
        <box id="anchor" style={{ width: 150, height: 80, background: "#505050", transform: "translateX(30px)" }}>
          <box
            id="pop"
            style={{
              position: "absolute",
              top: 10,
              left: 10,
              width: 40,
              height: 20,
              background: "#abcdef",
              zIndex: 5,
              transform: "scale(2)",
              transformOrigin: "left top",
            }}
          />
        </box>
      </column>,
    );
    const layout = calculateLayout(tree, 300, 0, 0);
    const pop = requireLayoutNode(layout, "pop");
    const commands = createPaintCommands(layout, 300, 200, 0);

    const anchorRect = requireRect(commands, "#505050");
    const popRect = requireRect(commands, "#abcdef");
    // Overlay paints after normal content.
    expect(commands.indexOf(popRect)).toBeGreaterThan(commands.indexOf(anchorRect));

    const expected = multiplyTransform(translateMatrix(30, 0), pivotMatrix(pop.x, pop.y, scaleMatrix(2)));
    expectMatrixClose(popRect.transform, expected);
    const origin = transformPoint(popRect.transform as TransformMatrix, pop.x, pop.y);
    expectClose(origin.x, pop.x + 30);
    expectClose(origin.y, pop.y);
    const corner = transformPoint(popRect.transform as TransformMatrix, pop.x + 10, pop.y + 10);
    expectClose(corner.x, pop.x + 30 + 20);
    expectClose(corner.y, pop.y + 20);
  });

  test("invalid transforms are ignored, still paint untransformed and report one diagnostic per value", () => {
    beginRender();
    const tree = render(
      <column style={{ width: 200, height: 100 }}>
        <box id="bad" style={{ width: 50, height: 20, background: "#aa0000", transform: "spin(45deg)" }} />
        <box id="bad2" style={{ width: 50, height: 20, background: "#bb0000", transform: "spin(45deg)" }} />
        <box id="bad3" style={{ width: 50, height: 20, background: "#cc0000", transform: { a: Number.NaN, b: 0, c: 0, d: 1, e: 0, f: 0 } }} />
        <box id="identity" style={{ width: 50, height: 20, background: "#dd0000", transform: "translate(0px, 0%)" }} />
        <box id="good" style={{ width: 50, height: 20, background: "#ee0000", transform: "translate(5px, 5px)" }} />
      </column>,
    );
    const layout = calculateLayout(tree, 200, 0, 0);
    const commands = createPaintCommands(layout, 200, 100, 0);
    // Painting again does not repeat the diagnostics for the same values.
    createPaintCommands(layout, 200, 100, 0);

    for (const color of ["#aa0000", "#bb0000", "#cc0000"]) {
      const rect = requireRect(commands, color);
      expect(rect.transform).toBeUndefined();
    }
    expect(requireRect(commands, "#dd0000").transform).toBeUndefined();
    expect(requireRect(commands, "#ee0000").transform).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 5, f: 5 });

    const diagnostics = getDiagnostics().filter((entry) => entry.source === "paint");
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[0]).toMatchObject({ level: "warn", source: "paint", message: "Invalid transform ignored: spin(45deg)", count: 1 });
    expect(diagnostics[1]).toMatchObject({ level: "warn", source: "paint", message: "Invalid transform ignored: [object Object]", count: 1 });
  });

  test("identity and empty transforms leave commands unmarked", () => {
    beginRender();
    const tree = render(
      <column style={{ width: 200, height: 100 }}>
        <box id="none" style={{ width: 50, height: 20, background: "#010101", transform: "none" }} />
        <box id="empty" style={{ width: 50, height: 20, background: "#020202", transform: "" }} />
        <box id="plain" style={{ width: 50, height: 20, background: "#030303" }} />
      </column>,
    );
    const layout = calculateLayout(tree, 200, 0, 0);
    const commands = createPaintCommands(layout, 200, 100, 0);
    for (const color of ["#010101", "#020202", "#030303"]) {
      expect(requireRect(commands, color).transform).toBeUndefined();
    }
    expect(getDiagnostics().filter((entry) => entry.source === "paint")).toHaveLength(0);
  });
});

describe("native renderer transform bracket", () => {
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
      hollow_request_redraw: record("request_redraw"),
      hollow_request_redraw_rect: record("request_redraw_rect"),
    } as unknown as HollowNative;
  }

  const RESET = ["set_transform", 1, 0, 0, 1, 0, 0];

  test("each transformed drawing command is bracketed with set/reset, clips are never transformed", () => {
    const calls: unknown[][] = [];
    const tf = translateMatrix(10, 20);
    const commands = [
      { type: "roundrect", x: 0, y: 0, width: 40, height: 20, color: "transparent", radius: 6, borderWidth: 1, borderColor: "#e5e5e5", transform: tf },
      // Fully transparent roundrect: nothing drawn, but the matrix is still reset.
      { type: "roundrect", x: 0, y: 0, width: 10, height: 10, color: "transparent", radius: 2, borderWidth: 0, borderColor: "transparent", transform: tf },
      // Untransformed command between transformed ones.
      { type: "rect", x: 1, y: 2, width: 3, height: 4, color: "#ff0000" },
      // Explicit identity matrix: no set_transform at all.
      { type: "rect", x: 5, y: 6, width: 7, height: 8, color: "#00ff00", transform: identityTransform() },
      // A stray transform property on a clip command is ignored.
      { type: "clip", x: 0, y: 0, width: 100, height: 50, transform: tf },
      { type: "rect", x: 9, y: 9, width: 10, height: 10, color: "#0000ff", transform: translateMatrix(5, 0) },
    ] as PaintCommand[];
    createNativeRenderer(recordingNative(calls)).render(commands, 200, 100);
    expect(calls).toEqual([
      ["clear_commands"],
      ["set_clip", 0, 0, 200, 100],
      ["set_transform", 1, 0, 0, 1, 10, 20],
      ["fill_round_rect", 0, 0, 40, 20, -1, 6, 1, 0xe5e5e5],
      RESET,
      ["set_transform", 1, 0, 0, 1, 10, 20],
      RESET,
      ["fill_rect", 1, 2, 3, 4, 0xff0000],
      ["fill_rect", 5, 6, 7, 8, 0x00ff00],
      ["set_clip", 0, 0, 100, 50],
      ["set_transform", 1, 0, 0, 1, 5, 0],
      ["fill_rect", 9, 9, 10, 10, 0x0000ff],
      RESET,
      ["clear_clip"],
      ["request_redraw"],
    ]);
  });

  test("text, gradient and image commands carry the transform, and invalid text still resets it", () => {
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      const calls: unknown[][] = [];
      clearDiagnostics();
      const r = rotateMatrix(90);
      const set = ["set_transform", r.a, r.b, r.c, r.d, r.e, r.f];
      const commands = [
        { type: "text", x: 0, y: 0, text: "Hi", fontSize: 12, color: "#ffffff", transform: r },
        { type: "text", x: 0, y: 0, text: 42 as unknown as string, fontSize: 12, color: "#ffffff", transform: r },
        { type: "gradient", x: 0, y: 0, width: 20, height: 10, from: "#000000", to: "#ffffff", direction: "horizontal", transform: r },
        { type: "image", x: 0, y: 0, width: 20, height: 10, path: "/tmp/a.png", transform: r },
      ] as PaintCommand[];
      createNativeRenderer(recordingNative(calls)).render(commands, 200, 100);
      expect(calls).toEqual([
        ["clear_commands"],
        ["set_clip", 0, 0, 200, 100],
        set,
        ["set_font_family", "", 400],
        ["draw_text", 0, 0, "Hi", 12, 0xffffff, 0],
        RESET,
        set,
        RESET,
        set,
        ["fill_gradient_rect", 0, 0, 20, 10, 0x000000, 0xffffff, 0],
        RESET,
        set,
        ["draw_image_file", 0, 0, 20, 10, "/tmp/a.png"],
        RESET,
        ["clear_clip"],
        ["request_redraw"],
      ]);
      const diagnostics = getDiagnostics().filter((entry) => entry.source === "paint");
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({ level: "warn", source: "paint", message: "Invalid text command: 42" });
    } finally {
      console.warn = originalWarn;
    }
  });
});
