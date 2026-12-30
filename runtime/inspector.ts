/**
 * Component and layout inspector.
 *
 * The inspector builds a unified tree of component instances and host elements
 * from the last render output, the component instance store and the layout
 * tree. It powers two things:
 *
 *   1. A window overlay (enabled in dev mode, toggled with F12) that highlights
 *      the node under the pointer, pins a selection on click and paints a
 *      details panel with the component chain, layout rect, style, props and
 *      hook state. While the inspector is open it consumes input so clicks do
 *      not activate app handlers.
 *   2. A programmatic API: buildInspectorSnapshot(), inspectTree() and
 *      findInspectorNodeAt() let tools and tests read the same tree.
 *
 * It is pure TypeScript on top of the existing renderer/layout data: no native
 * ABI changes and no extra paint primitives (opaque rects and text only).
 */
import type { RenderNode } from "./renderer";
import type { LayoutNode } from "./layout";
import type { ComponentInstance, HookSlot, RenderedComponentRecord } from "./component";
import type { PaintCommand } from "./paint";
import type { HollowInputEvent } from "./keyboard";
import type { HollowRect } from "./refs";
import { getComponentInstances, getRenderedComponents } from "./component";
import { getLayoutTree } from "./refs";
import { getScrollY, getScrollContainerY } from "./scroll";
import { measureText } from "./measure";
import { wrapOverlayLines } from "./error-overlay";
import { isOverlayNode } from "./stacking";

/** Key that toggles the inspector overlay in a window created with `inspector: true`. */
export const INSPECTOR_TOGGLE_KEY = "F12";
/** Key that closes the inspector overlay while it is open. */
export const INSPECTOR_CLOSE_KEY = "Escape";

export type InspectorNodeKind = "component" | "host";

export interface InspectorHook {
  /** Hook kind: state, reducer, ref, memo, id, context or imperative. */
  type: string;
  /** Compact printable summary of the hook value. */
  value: string;
}

export interface InspectorNode {
  /** Unique key inside the snapshot: "component:<instance id>" or "host:<render path>". */
  key: string;
  kind: InspectorNodeKind;
  /** Component name for components; host tag ("box", "text", ...) for host nodes. */
  name: string;
  /** Component instance id (components) or host render path (host nodes). */
  path: string;
  /** Enclosing component names, outermost first, ending with the owning component. */
  componentPath: string[];
  id?: string;
  className?: string;
  /** Text content of a text host (the laid-out text). */
  text?: string;
  /** Component instance id (components only). */
  componentId?: string;
  /** Component instance id that rendered this host (host nodes only). */
  ownerComponentId?: string;
  /** Raw props of the component or host element. */
  props?: Record<string, unknown>;
  /** Hook state summary of a component (effect hooks are omitted). */
  hooks?: InspectorHook[];
  /** Box in window coordinates (scroll-adjusted); absent when the node has no layout box. */
  rect?: HollowRect;
  /** Box in document coordinates (layout tree x/y/width/height). */
  layoutRect?: HollowRect;
  /** The live layout node behind a host element. */
  layout?: LayoutNode;
  /** True when the host paints above normal content (absolute/fixed with zIndex > 0). */
  overlay?: boolean;
  zIndex?: number;
  /** True when the host clips overflowing children (hidden/auto/scroll). */
  clips?: boolean;
  visibility?: "visible" | "hidden";
  children: InspectorNode[];
}

export interface InspectorSnapshot {
  roots: InspectorNode[];
  /** Every node in the snapshot, in tree order. */
  nodes: InspectorNode[];
}

export interface InspectorState {
  /** Inspector overlay is open and consuming input. */
  enabled: boolean;
  /** Pinned selection (host node key) or null while only hovering. */
  selectedKey: string | null;
  /** Host node under the pointer (only used while nothing is selected). */
  hoverKey: string | null;
}

export interface InspectorControllerOptions {
  /** Start with the overlay open (default false: F12 opens it). */
  enabled?: boolean;
}

export interface InspectorController {
  readonly state: InspectorState;
  readonly enabled: boolean;
  setEnabled(enabled: boolean): void;
  toggle(): void;
  /** Builds the unified component + layout tree for the current frame. */
  snapshot(): InspectorSnapshot;
  /** Deepest host node under a window-space point, or null. */
  nodeAt(x: number, y: number): InspectorNode | null;
  /** Updates the hover highlight; true when the overlay needs a repaint. */
  handleMouseMove(x: number, y: number, viewportW: number, viewportH: number): boolean;
  /** Selects the node under a click; true when the overlay needs a repaint. */
  handleClick(x: number, y: number, viewportW: number, viewportH: number): boolean;
  /** Handles a key event; true when the inspector consumed it. */
  handleKey(event: HollowInputEvent): boolean;
  /** Paint commands for the overlay (empty while the inspector is closed). */
  paint(viewportW: number, viewportH: number): PaintCommand[];
  /** Clears hover and selection (keeps the open/closed state). */
  reset(): void;
}

// --- Render tree registry ---------------------------------------------------

let lastRenderTree: RenderNode[] = [];
let lastComponentRecords: readonly RenderedComponentRecord[] = [];

/** Records the render output the inspector reads (called by render() and on errors). */
export function setInspectorRenderTree(
  tree: RenderNode[] | null,
  components?: readonly RenderedComponentRecord[],
): void {
  lastRenderTree = tree ?? [];
  lastComponentRecords = components ?? (tree ? lastComponentRecords : []);
}

export function getInspectorRenderTree(): RenderNode[] {
  return lastRenderTree;
}

// --- Snapshot building ------------------------------------------------------

export interface BuildInspectorOptions {
  /** Host tree from render(); defaults to the most recent render(). */
  renderTree?: RenderNode[];
  /** Layout tree; defaults to the current layout tree from refs. */
  layoutTree?: LayoutNode[];
  /** Component instances; defaults to the live instance store. */
  instances?: Iterable<ComponentInstance>;
  /** Component records (including memoized pass-through components); defaults to the last render pass. */
  components?: readonly RenderedComponentRecord[];
}

interface DraftNode {
  node: InspectorNode;
  /** Component base path (instance id without ":Name") or host render path. */
  base: string;
  order: number;
  children: DraftNode[];
}

function isElementLike(value: object): boolean {
  const candidate = value as { type?: unknown; props?: unknown; key?: unknown };
  return "key" in candidate && typeof candidate.props === "object" && candidate.props !== null &&
    (typeof candidate.type === "string" || typeof candidate.type === "function");
}

/** Short printable form of a prop or hook value. */
export function formatInspectorValue(value: unknown, maxLength = 64, depth = 0): string {
  let text: string;
  if (value === null) text = "null";
  else if (value === undefined) text = "undefined";
  else if (typeof value === "string") text = JSON.stringify(value);
  else if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") text = String(value);
  else if (typeof value === "symbol") text = value.toString();
  else if (typeof value === "function") text = "fn " + (value.name || "anonymous");
  else if (typeof value !== "object") text = String(value);
  else if (isElementLike(value)) text = "<element>";
  else if (value instanceof Error) text = value.name + ": " + value.message;
  else if (depth >= 2) text = Array.isArray(value) ? "[" + value.length + " items]" : "{...}";
  else if (Array.isArray(value)) {
    const parts = value.slice(0, 4).map((item) => formatInspectorValue(item, 24, depth + 1));
    text = "[" + parts.join(", ") + (value.length > 4 ? ", ..." : "") + "]";
  } else {
    try {
      const entries = Object.entries(value as Record<string, unknown>);
      const parts = entries.slice(0, 3).map(([key, item]) => key + ": " + formatInspectorValue(item, 24, depth + 1));
      text = "{" + parts.join(", ") + (entries.length > 3 ? ", ..." : "") + "}";
    } catch {
      text = "{...}";
    }
  }
  return text.length > maxLength ? text.slice(0, Math.max(0, maxLength - 3)) + "..." : text;
}

function summarizeHooks(hooks: HookSlot[]): InspectorHook[] {
  const summary: InspectorHook[] = [];
  for (const hook of hooks) {
    if (hook.type === "effect") continue;
    if (hook.type === "ref") {
      const ref = hook.value as { current?: unknown } | null | undefined;
      summary.push({ type: "ref", value: formatInspectorValue(ref?.current, 48) });
      continue;
    }
    summary.push({ type: hook.type, value: formatInspectorValue(hook.value, 64) });
  }
  return summary;
}

function unionRects(a: HollowRect, b: HollowRect): HollowRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * Builds the unified component + layout tree for a frame. Component nodes sit
 * between the host elements they render (derived from the render paths), have
 * a bounding rect computed from their children and carry their props and hook
 * summary; host nodes carry their layout rect, style values and text.
 */
export function buildInspectorSnapshot(options: BuildInspectorOptions = {}): InspectorSnapshot {
  const renderTree = options.renderTree ?? lastRenderTree;
  const layoutTree = options.layoutTree ?? getLayoutTree();
  const componentRecords = options.components ?? lastComponentRecords;

  // Screen-space y for every laid-out host, mirroring paint.ts/events.ts scroll
  // handling (window scroll plus any scrolling ancestor containers).
  const layoutByPath = new Map<string, LayoutNode>();
  const screenYByPath = new Map<string, number>();
  const walkLayout = (nodes: LayoutNode[], parentScrollY: number): void => {
    for (const node of nodes) {
      const screenY = node.y - parentScrollY;
      if (node.path) {
        layoutByPath.set(node.path, node);
        screenYByPath.set(node.path, screenY);
      }
      const childScrollY = parentScrollY + (node.scrollId ? getScrollContainerY(node.scrollId) : 0);
      walkLayout(node.children, childScrollY);
    }
  };
  walkLayout(layoutTree, getScrollY());

  const drafts: DraftNode[] = [];
  const hostByPath = new Map<string, DraftNode>();
  const componentByBase = new Map<string, DraftNode>();
  let hostOrder = 0;

  const visitRender = (children: (RenderNode | string | number)[]): void => {
    for (const child of children) {
      if (typeof child !== "object" || child === null) continue;
      const renderNode = child as RenderNode;
      const props = renderNode.props ?? {};
      const path = typeof props.__hollowPath === "string" ? props.__hollowPath : "";
      const layoutNode = path ? layoutByPath.get(path) : undefined;
      const screenY = path ? screenYByPath.get(path) : undefined;
      const rect = layoutNode && screenY !== undefined
        ? { x: layoutNode.x, y: screenY, width: layoutNode.width, height: layoutNode.height }
        : undefined;
      const node: InspectorNode = {
        key: "host:" + path,
        kind: "host",
        name: renderNode.type,
        path,
        componentPath: [],
        id: typeof props.id === "string" ? props.id : undefined,
        className: typeof props.className === "string"
          ? props.className
          : typeof props.class === "string" ? props.class : undefined,
        text: layoutNode?.text,
        props,
        rect,
        layoutRect: layoutNode
          ? { x: layoutNode.x, y: layoutNode.y, width: layoutNode.width, height: layoutNode.height }
          : undefined,
        layout: layoutNode,
        overlay: layoutNode ? isOverlayNode(layoutNode) : false,
        zIndex: layoutNode?.zIndex,
        clips: layoutNode
          ? layoutNode.overflow === "hidden" || layoutNode.overflow === "auto" || layoutNode.overflow === "scroll"
          : false,
        visibility: layoutNode?.visibility,
        children: [],
      };
      const draft: DraftNode = { node, base: path, order: hostOrder++, children: [] };
      drafts.push(draft);
      if (path) hostByPath.set(path, draft);
      visitRender(renderNode.children);
    }
  };
  visitRender(renderTree);

  const instanceById = new Map<string, ComponentInstance>();
  for (const instance of options.instances ?? getComponentInstances()) instanceById.set(instance.id, instance);
  const seenComponents = new Set<string>();
  const addComponent = (id: string, fallbackName: string): void => {
    if (!id || seenComponents.has(id)) return;
    seenComponents.add(id);
    const separator = id.lastIndexOf(":");
    const base = separator >= 0 ? id.slice(0, separator) : id;
    const instance = instanceById.get(id);
    const name = (separator >= 0 ? id.slice(separator + 1) : "") || instance?.type.name || fallbackName || "Anonymous";
    const node: InspectorNode = {
      key: "component:" + id,
      kind: "component",
      name,
      path: id,
      componentId: id,
      componentPath: [],
      props: instance?.props,
      hooks: instance ? summarizeHooks(instance.hooks) : undefined,
      children: [],
    };
    const draft: DraftNode = { node, base, order: Number.MAX_SAFE_INTEGER - 1, children: [] };
    drafts.push(draft);
    componentByBase.set(base, draft);
  };
  for (const instance of instanceById.values()) addComponent(instance.id, instance.type.name || "Anonymous");
  for (const record of componentRecords) addComponent(record.id, record.name);

  // Parent lookup from render-path prefixes: ".h" scopes belong to a host
  // element, ".c" scopes to the output of a component (base + ".c"). The
  // deepest matching scope is the direct parent.
  const findParent = (draft: DraftNode): DraftNode | null => {
    const key = draft.base;
    let best: DraftNode | null = null;
    let bestIndex = -1;
    for (let i = 0; i < key.length; i++) {
      if (key[i] !== ".") continue;
      const kind = key[i + 1];
      const after = key[i + 2];
      if ((kind !== "h" && kind !== "c") || (after !== undefined && after !== ".")) continue;
      const prefix = key.slice(0, i);
      if (kind === "h") {
        const host = hostByPath.get(prefix);
        if (host && i > bestIndex) { best = host; bestIndex = i; }
      } else {
        const component = componentByBase.get(prefix);
        if (component && i > bestIndex) { best = component; bestIndex = i; }
      }
    }
    return best;
  };

  const roots: DraftNode[] = [];
  for (const draft of drafts) {
    const parent = findParent(draft);
    if (parent) parent.children.push(draft);
    else roots.push(draft);
  }

  // Siblings follow render order: hosts by pre-order index, components by the
  // first host they (or a descendant component) rendered.
  const computeOrder = (draft: DraftNode): number => {
    if (draft.node.kind === "host") {
      // Hosts keep their pre-order index, but child components still need
      // their order resolved against the hosts they rendered.
      for (const child of draft.children) computeOrder(child);
      return draft.order;
    }
    let min = draft.order;
    for (const child of draft.children) min = Math.min(min, computeOrder(child));
    draft.order = min;
    return min;
  };
  for (const root of roots) computeOrder(root);
  const byOrder = (a: DraftNode, b: DraftNode) => a.order - b.order;
  roots.sort(byOrder);
  const sortChildren = (draft: DraftNode): void => {
    draft.children.sort(byOrder);
    for (const child of draft.children) sortChildren(child);
  };
  for (const root of roots) sortChildren(root);

  const finalize = (draft: DraftNode, ancestorNames: string[], ancestorIds: string[]): InspectorNode => {
    const node = draft.node;
    if (node.kind === "component") {
      const names = [...ancestorNames, node.name];
      const ids = [...ancestorIds, node.path];
      node.componentPath = names;
      node.children = draft.children.map((child) => finalize(child, names, ids));
      let rect: HollowRect | undefined;
      for (const child of node.children) {
        if (!child.rect || child.rect.width <= 0 || child.rect.height <= 0) continue;
        rect = rect ? unionRects(rect, child.rect) : { ...child.rect };
      }
      if (rect) node.rect = rect;
      return node;
    }
    node.componentPath = [...ancestorNames];
    if (ancestorIds.length > 0) node.ownerComponentId = ancestorIds[ancestorIds.length - 1];
    node.children = draft.children.map((child) => finalize(child, ancestorNames, ancestorIds));
    return node;
  };

  const finalRoots = roots.map((root) => finalize(root, [], []));
  const nodes: InspectorNode[] = [];
  const collect = (list: InspectorNode[]): void => {
    for (const node of list) {
      nodes.push(node);
      collect(node.children);
    }
  };
  collect(finalRoots);
  return { roots: finalRoots, nodes };
}

/** Convenience wrapper: snapshot of the current frame's component + layout tree. */
export function inspectTree(): InspectorSnapshot {
  return buildInspectorSnapshot();
}

/** Label used for an inspector node in the overlay and panels. */
export function describeInspectorNode(node: InspectorNode): string {
  if (node.kind === "component") return node.name;
  const owner = node.componentPath.length > 0 ? node.componentPath[node.componentPath.length - 1] : "";
  const host = node.name + (node.id ? "#" + node.id : "");
  return owner ? owner + " > " + host : host;
}

/**
 * Indented text dump of a snapshot, handy for logs, bug reports and tests:
 *
 *   SampleApp
 *     box#root 400x120
 *       Card title="hello"
 *         box#card 380x84
 *           text#title "hello"
 */
export function formatInspectorTree(snapshot: InspectorSnapshot = buildInspectorSnapshot()): string {
  const lines: string[] = [];
  const walk = (node: InspectorNode, depth: number): void => {
    const indent = "  ".repeat(depth);
    if (node.kind === "component") {
      const props: string[] = [];
      for (const [key, value] of Object.entries(node.props ?? {})) {
        if (key === "children" || key.startsWith("__")) continue;
        props.push(key + "=" + formatInspectorValue(value, 24));
        if (props.length >= 3) break;
      }
      lines.push(indent + node.name + (props.length > 0 ? " " + props.join(" ") : ""));
    } else {
      const size = node.rect ? " " + Math.round(node.rect.width) + "x" + Math.round(node.rect.height) : "";
      const text = node.text ? ' "' + compactText(node.text, 32) + '"' : "";
      lines.push(indent + node.name + (node.id ? "#" + node.id : "") + size + text);
    }
    for (const child of node.children) walk(child, depth + 1);
  };
  for (const root of snapshot.roots) walk(root, 0);
  return lines.join("\n");
}

// --- Hit testing ------------------------------------------------------------

interface ClipRect { x: number; y: number; width: number; height: number }

function pointInClip(clip: ClipRect | undefined, x: number, y: number): boolean {
  return !clip || (x >= clip.x && x < clip.x + clip.width && y >= clip.y && y < clip.y + clip.height);
}

function intersectClip(rect: HollowRect, clip: ClipRect | undefined): ClipRect {
  if (!clip) return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  const left = Math.max(clip.x, rect.x);
  const top = Math.max(clip.y, rect.y);
  const right = Math.min(clip.x + clip.width, rect.x + rect.width);
  const bottom = Math.min(clip.y + clip.height, rect.y + rect.height);
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

function nodeContainsPoint(rect: HollowRect, x: number, y: number): boolean {
  return rect.width > 0 && rect.height > 0 &&
    x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

function hitHostNode(node: InspectorNode, x: number, y: number, clip: ClipRect | undefined): InspectorNode | null {
  if (node.kind !== "host" || !node.rect) {
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child.kind === "host" && child.overlay) continue;
      const found = hitHostNode(child, x, y, clip);
      if (found) return found;
    }
    return null;
  }
  if (!pointInClip(clip, x, y)) return null;
  const own = node.rect;
  const nextClip = node.clips ? intersectClip(own, clip) : clip;
  if (pointInClip(nextClip, x, y)) {
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child.kind === "host" && child.overlay) continue;
      const found = hitHostNode(child, x, y, nextClip);
      if (found) return found;
    }
  }
  if (node.visibility !== "hidden" && nodeContainsPoint(own, x, y)) return node;
  return null;
}

/**
 * Deepest host node under a window-space point, mirroring the click/hover hit
 * test in events.ts: overlays are tested first (top z-index first, ignoring
 * ancestor overflow clips), then normal content; clipping ancestors hide their
 * children outside their box.
 */
export function findInspectorNodeAt(snapshot: InspectorSnapshot, x: number, y: number): InspectorNode | null {
  const overlays: Array<{ node: InspectorNode; order: number }> = [];
  const collectOverlays = (list: InspectorNode[]): void => {
    for (const node of list) {
      if (node.kind === "host" && node.overlay) overlays.push({ node, order: overlays.length });
      collectOverlays(node.children);
    }
  };
  collectOverlays(snapshot.roots);
  overlays.sort((a, b) => ((a.node.zIndex ?? 0) - (b.node.zIndex ?? 0)) || (a.order - b.order));
  for (let i = overlays.length - 1; i >= 0; i--) {
    const overlay = overlays[i].node;
    const hit = hitHostNode(overlay, x, y, undefined);
    if (hit) return hit;
    if (overlay.rect && nodeContainsPoint(overlay.rect, x, y)) return overlay;
  }
  for (let i = snapshot.roots.length - 1; i >= 0; i--) {
    const root = snapshot.roots[i];
    if (root.kind === "host" && root.overlay) continue;
    const hit = hitHostNode(root, x, y, undefined);
    if (hit) return hit;
  }
  return null;
}

// --- Overlay painting -------------------------------------------------------

const PANEL_WIDTH = 320;
const PANEL_PADDING = 12;
const PANEL_HEADER_HEIGHT = 30;
const PANEL_BODY_FONT = 12;
const PANEL_LINE_HEIGHT = 16;
const LABEL_FONT = 11;
const LABEL_HEIGHT = 18;
const BADGE_FONT = 11;
const BADGE_HEIGHT = 20;

const ACCENT_HOVER = "#3b82f6";
const ACCENT_SELECTED = "#f59e0b";
const BADGE_COLOR = "#1d4ed8";
const PANEL_BG = "#15161b";
const PANEL_HEADER = "#252936";
const PANEL_BORDER = "#454b5c";
const PANEL_TEXT = "#f3f4f6";
const WHITE = "#ffffff";
const DARK_TEXT = "#1c1917";

function truncateText(text: string, fontSize: number, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (measureText(text, fontSize) <= maxWidth) return text;
  let cut = text.length;
  while (cut > 1 && measureText(text.slice(0, cut) + "...", fontSize) > maxWidth) cut--;
  return cut <= 1 ? text.slice(0, Math.max(0, text.length - 1)) : text.slice(0, cut) + "...";
}

function compactText(text: string, maxLength: number): string {
  const flat = text.replace(/\n/g, "\\n");
  return flat.length > maxLength ? flat.slice(0, Math.max(0, maxLength - 3)) + "..." : flat;
}

/** Text lines shown in the details panel for a selected host node. */
export function describeInspectorDetails(
  node: InspectorNode,
  byKey: Map<string, InspectorNode>,
  scrollOffsetOf?: (layout: LayoutNode) => number,
): string[] {
  const lines: string[] = [];
  const ownerName = node.componentPath.length > 0 ? node.componentPath[node.componentPath.length - 1] : "(none)";
  const chain = node.componentPath.length > 1 ? "   in " + node.componentPath.join(" > ") : "";
  lines.push("Component: " + ownerName + chain);
  lines.push(
    "Element: <" + node.name + ">" +
    (node.id ? "  id=" + node.id : "") +
    (node.className ? "  class=" + node.className : ""),
  );
  lines.push("Path: " + (node.path || "(none)"));
  if (node.rect) {
    lines.push(
      "Layout: x " + Math.round(node.rect.x) + "  y " + Math.round(node.rect.y) +
      "  width " + Math.round(node.rect.width) + "  height " + Math.round(node.rect.height),
    );
    if (node.layoutRect && Math.round(node.layoutRect.y) !== Math.round(node.rect.y)) {
      lines.push("Page y: " + Math.round(node.layoutRect.y) + " (before scrolling)");
    }
  } else {
    lines.push("Layout: no box in this frame");
  }
  const layout = node.layout;
  if (layout) {
    const parts: string[] = [];
    if (layout.background) parts.push("background " + layout.background);
    if (layout.backgroundGradient) parts.push("gradient " + layout.backgroundGradient.from + " -> " + layout.backgroundGradient.to);
    if (layout.color) parts.push("color " + layout.color);
    if (layout.fontSize !== undefined) parts.push("font " + layout.fontSize);
    if (layout.textAlign) parts.push("align " + layout.textAlign);
    if (layout.borderRadius) parts.push("radius " + layout.borderRadius);
    if (layout.borderWidth) parts.push("border " + layout.borderWidth + (layout.borderColor ? " " + layout.borderColor : ""));
    if (layout.overflow && layout.overflow !== "visible") parts.push("overflow " + layout.overflow);
    if (layout.position && layout.position !== "static") {
      parts.push("position " + layout.position + (layout.zIndex !== undefined ? " z-index " + layout.zIndex : ""));
    }
    if (layout.visibility === "hidden") parts.push("visibility hidden");
    if (layout.cursor) parts.push("cursor " + layout.cursor);
    if (parts.length > 0) lines.push("Style: " + parts.join(", "));
    if (layout.scrollId) {
      const offset = Math.round((scrollOffsetOf ?? ((l) => getScrollContainerY(l.scrollId!)))(layout));
      const max = Math.round(Math.max(0, (layout.contentHeight ?? layout.height) - layout.height));
      lines.push("Scroll: " + offset + " of " + max + " (" + layout.scrollId + ")");
    }
  }
  if (node.text) lines.push('Text: "' + compactText(node.text, 120) + '"');
  const props = node.props ?? {};
  const propParts: string[] = [];
  for (const [key, value] of Object.entries(props)) {
    if (key === "children" || key === "style" || key === "id" || key === "class" || key === "className" || key.startsWith("__")) continue;
    if (typeof value === "function") {
      if (key.startsWith("on")) propParts.push(key + "()");
      continue;
    }
    propParts.push(key + "=" + formatInspectorValue(value, 44));
    if (propParts.length >= 6) break;
  }
  if (propParts.length > 0) lines.push("Props: " + propParts.join("  "));
  lines.push("Children: " + node.children.length);
  const owner = node.ownerComponentId ? byKey.get("component:" + node.ownerComponentId) : undefined;
  if (owner) {
    if (owner.props) {
      const ownerProps: string[] = [];
      for (const [key, value] of Object.entries(owner.props)) {
        if (key === "children" || key.startsWith("__")) continue;
        if (typeof value === "function") {
          if (key.startsWith("on")) ownerProps.push(key + "()");
          continue;
        }
        ownerProps.push(key + "=" + formatInspectorValue(value, 40));
        if (ownerProps.length >= 5) break;
      }
      if (ownerProps.length > 0) lines.push(ownerName + " props: " + ownerProps.join("  "));
    }
    if (owner.hooks && owner.hooks.length > 0) {
      const hookParts = owner.hooks.slice(0, 6).map((hook) => hook.type + "=" + hook.value);
      if (owner.hooks.length > 6) hookParts.push("+" + (owner.hooks.length - 6) + " more");
      lines.push(ownerName + " state: " + hookParts.join("  "));
    }
  }
  lines.push("F12 or Esc closes  |  click another node to inspect it");
  return lines;
}

// --- Controller -------------------------------------------------------------

export function createInspectorController(options: InspectorControllerOptions = {}): InspectorController {
  const state: InspectorState = { enabled: options.enabled === true, selectedKey: null, hoverKey: null };
  let lastPanelRect: HollowRect | null = null;

  const inside = (rect: HollowRect | null, x: number, y: number): boolean =>
    !!rect && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;

  const clear = (): void => {
    state.selectedKey = null;
    state.hoverKey = null;
    lastPanelRect = null;
  };

  const controller: InspectorController = {
    state,
    get enabled() {
      return state.enabled;
    },
    setEnabled(enabled: boolean) {
      if (state.enabled === enabled) return;
      state.enabled = enabled;
      clear();
    },
    toggle() {
      controller.setEnabled(!state.enabled);
    },
    snapshot() {
      return buildInspectorSnapshot();
    },
    nodeAt(x: number, y: number) {
      return findInspectorNodeAt(buildInspectorSnapshot(), x, y);
    },
    handleMouseMove(x: number, y: number, _viewportW: number, _viewportH: number) {
      if (!state.enabled) return false;
      if (state.selectedKey !== null) return false; // selection is pinned until another click or close
      if (inside(lastPanelRect, x, y)) return false;
      const before = state.hoverKey;
      const hit = findInspectorNodeAt(buildInspectorSnapshot(), x, y);
      state.hoverKey = hit ? hit.key : null;
      return state.hoverKey !== before;
    },
    handleClick(x: number, y: number, _viewportW: number, _viewportH: number) {
      if (!state.enabled) return false;
      if (inside(lastPanelRect, x, y)) return false; // clicks on the details panel do not re-target
      const hit = findInspectorNodeAt(buildInspectorSnapshot(), x, y);
      const nextKey = hit ? hit.key : null;
      const changed = nextKey !== state.selectedKey;
      state.selectedKey = nextKey;
      if (hit) state.hoverKey = hit.key;
      return changed;
    },
    handleKey(event: HollowInputEvent) {
      if (event.type === "keydown" && event.key === INSPECTOR_TOGGLE_KEY) {
        controller.toggle();
        return true;
      }
      if (!state.enabled) return false;
      if (event.type === "keydown" && event.key === INSPECTOR_CLOSE_KEY) {
        controller.setEnabled(false);
        return true;
      }
      return true; // swallow app input while the inspector is open
    },
    paint(viewportW: number, viewportH: number) {
      if (!state.enabled || viewportW <= 0 || viewportH <= 0) {
        lastPanelRect = null;
        return [];
      }
      const snapshot = buildInspectorSnapshot();
      const byKey = new Map<string, InspectorNode>();
      for (const node of snapshot.nodes) byKey.set(node.key, node);
      if (state.selectedKey && !byKey.has(state.selectedKey)) state.selectedKey = null;
      if (state.hoverKey && !byKey.has(state.hoverKey)) state.hoverKey = null;
      const selected = state.selectedKey !== null;
      const target = selected ? byKey.get(state.selectedKey!) ?? null : state.hoverKey ? byKey.get(state.hoverKey) ?? null : null;

      const commands: PaintCommand[] = [];
      commands.push({ type: "clip", x: 0, y: 0, width: viewportW, height: viewportH });

      // Mode badge: makes it obvious the inspector is open and consuming input.
      const badgeSource = selected && target
        ? "Inspector: " + describeInspectorNode(target)
        : "Inspector: hover and click a node  (F12 / Esc closes)";
      const badgeText = truncateText(badgeSource, BADGE_FONT, Math.max(20, viewportW - 32));
      const badgeWidth = Math.min(viewportW - 16, measureText(badgeText, BADGE_FONT) + 16);
      commands.push({ type: "rect", x: 8, y: 8, width: badgeWidth, height: BADGE_HEIGHT, color: BADGE_COLOR });
      commands.push({ type: "text", x: 16, y: 12, text: badgeText, fontSize: BADGE_FONT, color: WHITE, maxWidth: badgeWidth - 8 });

      // Hover / selection highlight box and its label tag.
      if (target?.rect) {
        const rect = target.rect;
        const accent = selected ? ACCENT_SELECTED : ACCENT_HOVER;
        const thickness = 2;
        const visible = rect.x + rect.width > 0 && rect.y + rect.height > 0 && rect.x < viewportW && rect.y < viewportH;
        if (visible) {
          commands.push({ type: "rect", x: rect.x - thickness, y: rect.y - thickness, width: rect.width + thickness * 2, height: thickness, color: accent });
          commands.push({ type: "rect", x: rect.x - thickness, y: rect.y + rect.height, width: rect.width + thickness * 2, height: thickness, color: accent });
          commands.push({ type: "rect", x: rect.x - thickness, y: rect.y, width: thickness, height: rect.height, color: accent });
          commands.push({ type: "rect", x: rect.x + rect.width, y: rect.y, width: thickness, height: rect.height, color: accent });

          const size = Math.round(rect.width) + "x" + Math.round(rect.height);
          const label = truncateText(describeInspectorNode(target) + "  " + size, LABEL_FONT, Math.max(20, viewportW - 24));
          const labelWidth = Math.min(viewportW - 8, measureText(label, LABEL_FONT) + 12);
          const labelX = Math.max(4, Math.min(rect.x, viewportW - labelWidth - 4));
          let labelY = rect.y - LABEL_HEIGHT - 3;
          if (labelY < 4) labelY = rect.y + 3;
          labelY = Math.max(4, Math.min(labelY, viewportH - LABEL_HEIGHT - 4));
          commands.push({ type: "rect", x: labelX, y: labelY, width: labelWidth, height: LABEL_HEIGHT, color: accent });
          commands.push({
            type: "text", x: labelX + 6, y: labelY + 3, text: label,
            fontSize: LABEL_FONT, color: selected ? DARK_TEXT : WHITE, maxWidth: labelWidth - 10,
          });
        }
      }

      // Details panel for the pinned selection.
      lastPanelRect = null;
      if (selected && target) {
        const details = describeInspectorDetails(target, byKey);
        const panelWidth = Math.min(PANEL_WIDTH, Math.max(140, viewportW - 16));
        const panelX = viewportW - panelWidth - 8;
        const panelY = 8;
        const innerWidth = panelWidth - PANEL_PADDING * 2;
        const wrapped: string[] = [];
        for (const line of details) {
          for (const part of wrapOverlayLines(line, innerWidth, PANEL_BODY_FONT)) wrapped.push(part);
        }
        const maxPanelHeight = viewportH - 16;
        const maxLines = Math.max(0, Math.floor((maxPanelHeight - PANEL_HEADER_HEIGHT - 8 - 6) / PANEL_LINE_HEIGHT));
        const shown = wrapped.slice(0, maxLines);
        const panelHeight = Math.max(PANEL_HEADER_HEIGHT, PANEL_HEADER_HEIGHT + 8 + shown.length * PANEL_LINE_HEIGHT + 6);
        lastPanelRect = { x: panelX, y: panelY, width: panelWidth, height: panelHeight };

        commands.push({ type: "rect", x: panelX, y: panelY, width: panelWidth, height: panelHeight, color: PANEL_BG });
        commands.push({ type: "rect", x: panelX, y: panelY, width: panelWidth, height: PANEL_HEADER_HEIGHT, color: PANEL_HEADER });
        commands.push({ type: "rect", x: panelX, y: panelY, width: panelWidth, height: 1, color: PANEL_BORDER });
        commands.push({ type: "rect", x: panelX, y: panelY + panelHeight - 1, width: panelWidth, height: 1, color: PANEL_BORDER });
        commands.push({ type: "rect", x: panelX, y: panelY, width: 1, height: panelHeight, color: PANEL_BORDER });
        commands.push({ type: "rect", x: panelX + panelWidth - 1, y: panelY, width: 1, height: panelHeight, color: PANEL_BORDER });
        const title = truncateText(describeInspectorNode(target), 13, panelWidth - 20);
        commands.push({ type: "text", x: panelX + 10, y: panelY + 8, text: title, fontSize: 13, color: WHITE, maxWidth: panelWidth - 20 });

        const bodyStart = panelY + PANEL_HEADER_HEIGHT + 8;
        for (let i = 0; i < shown.length; i++) {
          const lineY = bodyStart + i * PANEL_LINE_HEIGHT;
          if (lineY + PANEL_BODY_FONT > panelY + panelHeight - 2) break;
          commands.push({
            type: "text", x: panelX + PANEL_PADDING, y: lineY, text: shown[i],
            fontSize: PANEL_BODY_FONT, color: PANEL_TEXT, maxWidth: innerWidth,
          });
        }
      }
      return commands;
    },
    reset() {
      clear();
    },
  };
  return controller;
}
