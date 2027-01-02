import { describe, expect, test } from "bun:test";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import type { RenderNode } from "../runtime/renderer";
import { dispatchClick, resetInteractionState } from "../runtime/events";
import { resetScrollContainers } from "../runtime/scroll";
import { createRng, type Rng } from "./helpers/random";

// Property-based tests: seeded random trees are generated, laid out with the
// real layout engine and checked against an independent reference model,
// plus an independent hit-testing oracle. Failures print the seed so a case
// can be reproduced by changing SEED_BASE to the reported value.

const SEED_BASE = 0x51ad;

type FlowNode = {
  width: number;
  height: number;
  direction: "row" | "column";
  padding: [number, number, number, number]; // top, right, bottom, left
  gap: number;
  children: FlowNode[];
  leaf: boolean;
  id: string;
  overflow?: "hidden" | "visible";
  clickable: boolean;
};

function makeFlowNode(
  rng: Rng,
  depth: number,
  options: { forceWidth?: number; forceHeight?: number; overflow?: "hidden" | "visible"; clickable?: boolean } = {}
): FlowNode {
  const padding: [number, number, number, number] = [
    rng.int(0, 12),
    rng.int(0, 12),
    rng.int(0, 12),
    rng.int(0, 12),
  ];
  const clickable = options.clickable ?? rng.chance(0.7);
  const makeLeaf = (): FlowNode => {
    const width = rng.int(16, 80);
    const height = rng.int(10, 44);
    return {
      width: options.forceWidth ?? width,
      height: options.forceHeight ?? height,
      direction: "row",
      padding: [0, 0, 0, 0],
      gap: 0,
      children: [],
      leaf: true,
      id: "",
      clickable,
    };
  };

  if (depth <= 0 || options.forceWidth !== undefined || options.forceHeight !== undefined) return makeLeaf();

  const direction = rng.chance(0.5) ? "row" : "column";
  const gap = rng.int(0, 8);
  const count = rng.int(1, 4);
  const children: FlowNode[] = [];
  for (let i = 0; i < count; i++) children.push(makeFlowNode(rng, depth - 1, { clickable: rng.chance(0.7) }));

  const innerWidth = direction === "row"
    ? children.reduce((sum, c) => sum + c.width, 0) + gap * (count - 1)
    : Math.max(...children.map((c) => c.width));
  const innerHeight = direction === "row"
    ? Math.max(...children.map((c) => c.height))
    : children.reduce((sum, c) => sum + c.height, 0) + gap * (count - 1);

  return {
    width: padding[1] + padding[3] + innerWidth,
    height: padding[0] + padding[2] + innerHeight,
    direction,
    padding,
    gap,
    children,
    leaf: false,
    id: "",
    clickable,
  };
}

function assignIds(node: FlowNode, counter: { n: number }): void {
  node.id = "n" + counter.n++;
  for (const child of node.children) assignIds(child, counter);
}

function toRenderNode(node: FlowNode, clicks: string[], source: FlowNode = node): RenderNode {
  const style: Record<string, unknown> = node.leaf
    ? { width: node.width, height: node.height }
    : {
        flexDirection: node.direction,
        width: node.width,
        height: node.height,
        paddingTop: node.padding[0],
        paddingRight: node.padding[1],
        paddingBottom: node.padding[2],
        paddingLeft: node.padding[3],
        gap: node.gap,
      };
  if (source.overflow) style.overflow = source.overflow;
  const props: Record<string, unknown> = { id: node.id, style };
  if (node.clickable) props.onClick = () => clicks.push(node.id);
  return {
    type: "box",
    props,
    children: node.children.map((child) => toRenderNode(child, clicks, source)),
  };
}

/** Independent reference layout: computes expected border-box x/y/width/height for every node. */
function referenceLayout(node: FlowNode, x: number, y: number, out: Map<string, { x: number; y: number; w: number; h: number }>): void {
  out.set(node.id, { x, y, w: node.width, h: node.height });
  if (node.leaf) return;
  const [pt, pr, pb, pl] = node.padding;
  let cursorX = x + pl;
  let cursorY = y + pt;
  const innerHeight = node.height - pt - pb;
  const innerWidth = node.width - pl - pr;
  for (const child of node.children) {
    if (node.direction === "row") {
      // Row children sit at the top of the content box (no align-items set).
      referenceLayout(child, cursorX, y + pt, out);
      cursorX += child.width + node.gap;
    } else {
      referenceLayout(child, x + pl, cursorY, out);
      cursorY += child.height + node.gap;
    }
  }
  void innerHeight;
  void innerWidth;
}

function collectLayoutNodes(nodes: LayoutNode[], out: LayoutNode[] = []): LayoutNode[] {
  for (const node of nodes) {
    out.push(node);
    collectLayoutNodes(node.children, out);
  }
  return out;
}

function isFiniteRect(node: { x: number; y: number; width: number; height: number }): boolean {
  return (
    Number.isFinite(node.x) &&
    Number.isFinite(node.y) &&
    Number.isFinite(node.width) &&
    Number.isFinite(node.height) &&
    node.width >= 0 &&
    node.height >= 0
  );
}

function clipsOverflow(node: LayoutNode): boolean {
  return node.overflow === "hidden" || node.overflow === "auto" || node.overflow === "scroll";
}

type Clip = { x: number; y: number; w: number; h: number };
function inClip(clip: Clip | undefined, x: number, y: number): boolean {
  return !clip || (x >= clip.x && x < clip.x + clip.w && y >= clip.y && y < clip.y + clip.h);
}
function intersectClip(a: Clip | undefined, b: Clip): Clip {
  if (!a) return b;
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  return { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
}

/** Independent click-target oracle for trees without scroll/overlays/transforms. */
function oracleClickTarget(nodes: LayoutNode[], x: number, y: number): string | null {
  const walk = (node: LayoutNode, clip: Clip | undefined): string | null => {
    if (!inClip(clip, x, y)) return null;
    const own: Clip = { x: node.x, y: node.y, w: node.width, h: node.height };
    const nextClip = clipsOverflow(node) ? intersectClip(clip, own) : clip;
    if (inClip(nextClip, x, y)) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        const hit = walk(node.children[i], nextClip);
        if (hit) return hit;
      }
    }
    if (
      node.onClick &&
      x >= node.x && x < node.x + node.width &&
      y >= node.y && y < node.y + node.height
    ) {
      return node.id ?? null;
    }
    return null;
  };
  for (let i = nodes.length - 1; i >= 0; i--) {
    const hit = walk(nodes[i], undefined);
    if (hit) return hit;
  }
  return null;
}

describe("property-based layout invariants", () => {
  test("random row/column trees match the reference model and stay inside their parents", () => {
    const rng = createRng(SEED_BASE);
    for (let caseIndex = 0; caseIndex < 80; caseIndex++) {
      const seed = SEED_BASE + caseIndex;
      const caseRng = createRng(seed);
      const root = makeFlowNode(caseRng, 3);
      assignIds(root, { n: 0 });
      // Occasionally reuse the shared rng too, so both generator styles are covered.
      if (rng.chance(0.5)) rng.next();

      const clicks: string[] = [];
      const renderTree = toRenderNode(root, clicks);
      const viewportWidth = root.width + caseRng.int(0, 40);
      const layout = calculateLayout([renderTree], viewportWidth);
      const context = "seed " + seed;

      expect(layout.length).toBe(1);
      const rootNode = layout[0];
      const expected = new Map<string, { x: number; y: number; w: number; h: number }>();
      referenceLayout(root, 0, 0, expected);

      const all = collectLayoutNodes(layout);
      expect(all.length).toBe(expected.size);

      for (const node of all) {
        expect(isFiniteRect(node), context + " finite rect " + node.id).toBe(true);
        const want = expected.get(node.id ?? "");
        expect(want, context + " missing reference for " + node.id).toBeDefined();
        expect(node.x, context + " x of " + node.id).toBeCloseTo(want!.x, 4);
        expect(node.y, context + " y of " + node.id).toBeCloseTo(want!.y, 4);
        expect(node.width, context + " width of " + node.id).toBeCloseTo(want!.w, 4);
        expect(node.height, context + " height of " + node.id).toBeCloseTo(want!.h, 4);
      }

      // Containment + sibling ordering, checked directly on the layout tree.
      const checkContainment = (parent: LayoutNode, fn: FlowNode): void => {
        if (fn.leaf) return;
        const [pt, pr, pb, pl] = fn.padding;
        for (let i = 0; i < parent.children.length; i++) {
          const child = parent.children[i];
          const childFn = fn.children[i];
          expect(child.x, context + " left padding " + child.id).toBeGreaterThanOrEqual(parent.x + pl - 1e-4);
          expect(child.y, context + " top padding " + child.id).toBeGreaterThanOrEqual(parent.y + pt - 1e-4);
          expect(child.x + child.width, context + " right edge " + child.id).toBeLessThanOrEqual(parent.x + parent.width - pr + 1e-4);
          expect(child.y + child.height, context + " bottom edge " + child.id).toBeLessThanOrEqual(parent.y + parent.height - pb + 1e-4);
          if (i > 0) {
            const prev = parent.children[i - 1];
            if (fn.direction === "row") {
              expect(child.x, context + " row order").toBeGreaterThanOrEqual(prev.x + prev.width - 1e-4);
            } else {
              expect(child.y, context + " column order").toBeGreaterThanOrEqual(prev.y + prev.height - 1e-4);
            }
          }
          checkContainment(child, childFn);
        }
      };
      checkContainment(rootNode, root);

      // Layout is deterministic for identical input.
      const again = calculateLayout([toRenderNode(root, [])], viewportWidth);
      const againNodes = collectLayoutNodes(again);
      expect(againNodes.length).toBe(all.length);
      for (let i = 0; i < all.length; i++) {
        expect(againNodes[i].x).toBe(all[i].x);
        expect(againNodes[i].y).toBe(all[i].y);
        expect(againNodes[i].width).toBe(all[i].width);
        expect(againNodes[i].height).toBe(all[i].height);
      }
    }
  });

  test("flex-grow children share the free space and never overlap or overflow the row", () => {
    for (let caseIndex = 0; caseIndex < 60; caseIndex++) {
      const seed = 0x7e11 + caseIndex;
      const rng = createRng(seed);
      const containerWidth = rng.int(200, 900);
      const padding = rng.int(0, 20);
      const gap = rng.int(0, 12);
      const count = rng.int(2, 6);
      const weights = Array.from({ length: count }, () => rng.int(1, 5));
      const fixed = Array.from({ length: count }, () => (rng.chance(0.4) ? rng.int(20, 80) : 0));
      fixed[0] = 0; // at least one growing child so the row always fills its width
      const children: RenderNode[] = weights.map((weight, i) => ({
        type: "box",
        props: {
          style: fixed[i] > 0
            ? { width: fixed[i], height: rng.int(10, 40) }
            : { flex: weight, height: rng.int(10, 40) },
        },
        children: [],
      }));
      const tree: RenderNode = {
        type: "box",
        props: { style: { flexDirection: "row", width: containerWidth, padding, gap } },
        children,
      };
      const [row] = calculateLayout([tree], containerWidth + 50);
      const context = "seed " + seed;
      let used = 0;
      for (let i = 0; i < row.children.length; i++) {
        const child = row.children[i];
        expect(isFiniteRect(child), context).toBe(true);
        expect(child.width, context + " non-negative").toBeGreaterThanOrEqual(0);
        expect(child.x, context + " inside container").toBeGreaterThanOrEqual(row.x + padding - 1e-4);
        expect(child.x + child.width, context + " inside right edge").toBeLessThanOrEqual(row.x + row.width - padding + 1e-4);
        if (i > 0) {
          expect(child.x, context + " no overlap").toBeGreaterThanOrEqual(row.children[i - 1].x + row.children[i - 1].width - 1e-4);
        }
        used += child.width;
      }
      used += gap * (count - 1) + padding * 2;
      expect(used, context + " fills the row width").toBeCloseTo(row.width, 3);
      // Growing children split the free space proportionally to their flex weight.
      const grown = row.children.map((c, i) => ({ width: c.width, weight: weights[i], fixed: fixed[i] })).filter((c) => c.fixed === 0);
      for (const a of grown) {
        for (const b of grown) {
          expect(a.width / a.weight, context + " proportional share").toBeCloseTo(b.width / b.weight, 2);
        }
      }
    }
  });
});

describe("property-based event hit testing", () => {
  test("dispatchClick matches the independent hit-testing oracle over random flow trees", () => {
    for (let caseIndex = 0; caseIndex < 60; caseIndex++) {
      resetInteractionState();
      resetScrollContainers();
      const seed = 0x4177 + caseIndex;
      const rng = createRng(seed);
      const root = makeFlowNode(rng, 3, { clickable: true });
      assignIds(root, { n: 0 });
      const clicks: string[] = [];
      const renderTree = toRenderNode(root, clicks);
      const layout = calculateLayout([renderTree], root.width + 30);
      const context = "seed " + seed;

      const points: Array<[number, number]> = [];
      for (const node of collectLayoutNodes(layout)) {
        points.push([node.x + node.width / 2, node.y + node.height / 2]);
        points.push([node.x, node.y]);
        points.push([node.x + node.width - 0.01, node.y + node.height - 0.01]);
        points.push([node.x + 1, node.y + 1]);
      }
      for (let i = 0; i < 30; i++) {
        points.push([rng.int(-20, root.width + 40), rng.int(-20, root.height + 40)]);
        points.push([rng.float(-10, root.width + 20), rng.float(-10, root.height + 20)]);
      }

      for (const [x, y] of points) {
        const expected = oracleClickTarget(layout, x, y);
        clicks.length = 0;
        const handled = dispatchClick(layout, x, y);
        const actual = clicks.length > 0 ? clicks[clicks.length - 1] : null;
        expect(handled, context + " handled at " + x + "," + y).toBe(expected !== null);
        expect(actual, context + " target at " + x + "," + y).toBe(expected);
        expect(clicks.length, context + " single handler at " + x + "," + y).toBe(expected === null ? 0 : 1);
      }
    }
  });

  test("clipped overflow containers hide targets from hit testing while visible ones do not", () => {
    for (let caseIndex = 0; caseIndex < 40; caseIndex++) {
      resetInteractionState();
      resetScrollContainers();
      const seed = 0xc11f + caseIndex;
      const rng = createRng(seed);
      const overflow = rng.chance(0.5) ? "hidden" : "visible";
      const containerWidth = rng.int(30, 120);
      const containerHeight = rng.int(20, 80);
      const childCount = rng.int(2, 5);
      const children: FlowNode[] = [];
      for (let i = 0; i < childCount; i++) {
        const child = makeFlowNode(rng, 0, {
          forceWidth: rng.int(40, 140),
          forceHeight: rng.int(20, 100),
          clickable: true,
        });
        children.push(child);
      }
      const root: FlowNode = {
        width: containerWidth,
        height: containerHeight,
        direction: "row",
        padding: [0, 0, 0, 0],
        gap: 0,
        children,
        leaf: false,
        id: "",
        overflow,
        clickable: rng.chance(0.5),
      };
      assignIds(root, { n: 0 });
      const clicks: string[] = [];
      const layout = calculateLayout([toRenderNode(root, clicks, root)], containerWidth);
      const context = "seed " + seed + " overflow=" + overflow;
      expect(layout[0].overflow).toBe(overflow);

      const points: Array<[number, number]> = [];
      for (const node of collectLayoutNodes(layout)) {
        points.push([node.x + node.width / 2, node.y + node.height / 2]);
        points.push([node.x + node.width - 0.5, node.y + node.height - 0.5]);
      }
      for (let i = 0; i < 40; i++) points.push([rng.int(-10, containerWidth + 120), rng.int(-10, containerHeight + 60)]);

      for (const [x, y] of points) {
        const expected = oracleClickTarget(layout, x, y);
        clicks.length = 0;
        const handled = dispatchClick(layout, x, y);
        const actual = clicks.length > 0 ? clicks[clicks.length - 1] : null;
        expect(handled, context + " at " + x + "," + y).toBe(expected !== null);
        expect(actual, context + " at " + x + "," + y).toBe(expected);
      }
    }
  });

  test("clicking a node's center invokes that node when nothing overlaps it", () => {
    for (let caseIndex = 0; caseIndex < 30; caseIndex++) {
      resetInteractionState();
      resetScrollContainers();
      const seed = 0xce47 + caseIndex;
      const rng = createRng(seed);
      // Single column of fixed-size boxes with gaps: no node overlaps another.
      const heights = Array.from({ length: rng.int(1, 6) }, () => rng.int(10, 50));
      const gap = rng.int(0, 10);
      const clicks: string[] = [];
      const children: RenderNode[] = heights.map((height, i) => ({
        type: "box",
        props: { id: "b" + i, style: { height }, onClick: () => clicks.push("b" + i) },
        children: [],
      }));
      const [column] = calculateLayout(
        [{ type: "box", props: { style: { flexDirection: "column", gap } }, children }],
        300
      );
      for (const child of column.children) {
        clicks.length = 0;
        dispatchClick([column], child.x + child.width / 2, child.y + child.height / 2);
        expect(clicks, "seed " + seed).toEqual([child.id!]);
      }
      // Gap points hit nothing.
      if (gap > 1) {
        clicks.length = 0;
        const first = column.children[0];
        dispatchClick([column], first.x + first.width / 2, first.y + first.height + gap / 2);
        expect(clicks, "seed " + seed + " gap").toEqual([]);
      }
    }
  });
});
