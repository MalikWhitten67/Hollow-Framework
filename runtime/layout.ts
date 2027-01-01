import type { RenderNode } from "./renderer";
import type { TransformInput } from "./transform";
import { measureText } from "./measure";
import { setScrollContainerMetrics, retainScrollContainers, getViewportHeight, getViewportWidth, getScrollY, getScrollContainerY } from "./scroll";
import { isOverlayNode } from "./stacking";
import type { HollowKeyEvent, HollowTextInputEvent } from "./keyboard";
import { setLayoutTree } from "./refs";
import { reportLayoutOverflow } from "./validate";
import { getEffectiveTextScale } from "./a11y-config";

export type CursorType =
  | "default"
  | "pointer"
  | "text"
  | "ns-resize"
  | "ew-resize"
  | "wait"
  | "crosshair";

export interface LayoutStyle {
  width?: number;
  height?: number;
  padding?: number;
  paddingX?: number;
  paddingY?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  margin?: number;
  marginX?: number;
  marginY?: number;
  marginTop?: number;
  marginRight?: number;
  marginBottom?: number;
  marginLeft?: number;
  gap?: number;
  rowGap?: number;
  columnGap?: number;
  background?: string;
  backgroundGradient?: { from: string; to: string; direction?: "vertical" | "horizontal" };
  color?: string;
  fontSize?: number;
  /** CSS font-family stack (inherited). */
  fontFamily?: string;
  /** CSS font-weight (100..900, inherited); keywords normalize to numbers. */
  fontWeight?: number | string;
  flexDirection?: "row" | "column" | "row-reverse" | "column-reverse";
  display?: string;
  visibility?: "visible" | "hidden";
  /** CSS opacity (0..1), applied as a paint-stage alpha multiplier. */
  opacity?: number;
  flex?: "none" | "1" | number;
  alignItems?: "flex-start" | "center" | "flex-end" | "stretch";
  alignSelf?: "auto" | "flex-start" | "center" | "flex-end" | "stretch";
  justifyContent?: "flex-start" | "center" | "flex-end" | "space-between" | "space-around" | "space-evenly";
  textAlign?: "left" | "center" | "right" | "start" | "end";
  /** CSS box-shadow list; parsed at paint time so shadows stay out of layout. */
  boxShadow?: string;
  /** CSS white-space policy for text wrapping. */
  whiteSpace?: "normal" | "nowrap" | "pre" | "pre-wrap" | "pre-line";
  /** CSS text-overflow policy (ellipsis truncates the last visible line). */
  textOverflow?: "clip" | "ellipsis";
  /** Text direction inherited through the style cascade. */
  direction?: "ltr" | "rtl";
  overflow?: "hidden" | "visible" | "auto" | "scroll";
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  aspectRatio?: number;
  boxSizing?: "content-box" | "border-box";
  flexShrink?: number;
  flexBasis?: number | "auto" | "content";
  cursor?: CursorType;
  borderRadius?: number;
  borderWidth?: number;
  borderColor?: string;
  /** CSS object-fit for replaced content (img). */
  objectFit?: string;
  position?: "static" | "relative" | "absolute" | "fixed";
  zIndex?: number;
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
  /** CSS transform list or affine matrix applied at paint time (layout is unaffected). */
  transform?: TransformInput;
  /** CSS transform-origin (keywords, px or %); defaults to the box centre. */
  transformOrigin?: string;
}

export interface LayoutNode {
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  background?: string;
  backgroundGradient?: { from: string; to: string; direction?: "vertical" | "horizontal" };
  color?: string;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: number;
  text?: string;
  selectionStart?: number;
  selectionEnd?: number;
  caretPosition?: number;
  textAlign?: "left" | "center" | "right" | "start" | "end";
  boxShadow?: string;
  whiteSpace?: "normal" | "nowrap" | "pre" | "pre-wrap" | "pre-line";
  textOverflow?: "clip" | "ellipsis";
  direction?: "ltr" | "rtl";
  overflow?: "hidden" | "visible" | "auto" | "scroll";
  visibility?: "visible" | "hidden";
  /** Node opacity (0..1); multiplied into every paint command of the subtree. */
  opacity?: number;
  scrollId?: string;
  contentHeight?: number;
  aspectRatio?: number;
  cursor?: CursorType;
  borderRadius?: number;
  borderWidth?: number;
  borderColor?: string;
  imageSrc?: string;
  /** Normalized image fit mode ("stretch" | "contain" | "cover" | "none" | "center" | "scale-down"). */
  imageFit?: string;
  /** Render path (props.__hollowPath) used by host element ref handles. */
  path?: string;
  /** CSS position (absolute/fixed nodes with zIndex > 0 are painted as overlays). */
  position?: string;
  zIndex?: number;
  /** Paint-stage transform (does not affect layout or hit testing). */
  transform?: TransformInput;
  transformOrigin?: string;
  /** Requested CSS `top` for an overlay; undefined when anchored by bottom only. */
  overlayAnchorTop?: number;
  id?: string;
  focusable?: boolean;
  tabIndex?: number;
  /** Explicit or implicit accessibility metadata (aria-* / role / labels / states). */
  role?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  ariaDescription?: string;
  ariaValueNow?: number;
  ariaValueMin?: number;
  ariaValueMax?: number;
  ariaValueText?: string;
  ariaChecked?: boolean | "mixed";
  ariaSelected?: boolean;
  ariaDisabled?: boolean;
  ariaExpanded?: boolean;
  ariaPressed?: boolean | "mixed";
  ariaRequired?: boolean;
  ariaInvalid?: boolean | "grammar" | "spelling";
  ariaHidden?: boolean;
  ariaLive?: "off" | "polite" | "assertive";
  ariaAtomic?: boolean;
  ariaBusy?: boolean;
  ariaModal?: boolean;
  ariaReadOnly?: boolean;
  ariaMultiline?: boolean;
  ariaLevel?: number;
  ariaHasPopup?: string;
  ariaControls?: string;
  ariaCurrent?: string;
  title?: string;
  placeholder?: string;
  alt?: string;
  htmlFor?: string;
  href?: string;
  inputType?: string;
  /** Whether activation/interaction is disabled (props.disabled or aria-disabled). */
  disabled?: boolean;
  checked?: boolean | "mixed";
  selected?: boolean;
  /** Current control value as text (text inputs, textareas, selects). */
  value?: string;
  onFocus?: () => void;
  onBlur?: () => void;
  onClick?: () => void;
  /** Local x/y inside the node, plus the absolute window coordinates of the pointer. */
  onMouseDown?: (x: number, y: number, absX: number, absY: number) => void;
  /** Local x/y inside the node, plus the absolute window coordinates of the pointer. */
  onMouseMove?: (x: number, y: number, absX: number, absY: number) => void;
  /** Local x/y inside the node, plus absolute window coordinates, for right-click (context menu). */
  onContextMenu?: (x: number, y: number, absX: number, absY: number) => void;
  onMouseUp?: () => void;
  /** Mouse-wheel / trackpad scroll over this node; return true to consume it (gestures). */
  onWheel?: (delta: number, absX: number, absY: number) => boolean | void;
  /** Fired when the pointer enters this node or any descendant (DOM mouseenter/leave semantics). */
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onKeyDown?: (event: HollowKeyEvent) => void;
  onKeyUp?: (event: HollowKeyEvent) => void;
  onTextInput?: (text: string, event: HollowTextInputEvent) => void;
  /** Replaces the whole value (used by assistive-technology ValuePattern set-value actions). */
  onSetValue?: (value: string) => void;
  children: LayoutNode[];
}

const DEFAULT_FONT_SIZE = 16;
const TEXT_LINE_HEIGHT = 1.4;

/** Maps CSS object-fit / resizeMode values to a canonical fit mode (default "stretch"). */
export function normalizeImageFit(value: unknown): string {
  switch (typeof value === "string" ? value.trim().toLowerCase() : "") {
    case "contain": return "contain";
    case "cover": return "cover";
    case "none": return "none";
    case "center": return "center";
    case "scale-down": return "scale-down";
    default: return "stretch";
  }
}

// Layout calls style lookups and intrinsic-width measurements many times per
// node (row sizing, flex distribution, alignment). Cache both for the duration
// of one calculateLayout pass; the caches are reset for each new tree.
let styleCache = new WeakMap<RenderNode, LayoutStyle>();
let intrinsicWidthCache = new WeakMap<RenderNode, Map<string, number>>();
let paddingCache = new WeakMap<LayoutStyle, { top: number; right: number; bottom: number; left: number }>();
let marginCache = new WeakMap<LayoutStyle, { top: number; right: number; bottom: number; left: number }>();
let boxExtraCache = new WeakMap<LayoutStyle, { x: number; y: number }>();
let elementChildrenCache = new WeakMap<RenderNode, RenderNode[]>();
let textCache = new WeakMap<RenderNode, string>();

function resetLayoutCaches() {
  styleCache = new WeakMap();
  intrinsicWidthCache = new WeakMap();
  paddingCache = new WeakMap();
  marginCache = new WeakMap();
  boxExtraCache = new WeakMap();
  elementChildrenCache = new WeakMap();
  textCache = new WeakMap();
}

function getStyle(node: RenderNode): LayoutStyle {
  const cached = styleCache.get(node);
  if (cached) return cached;
  // Match JSX conventions: layout props may be passed directly or inside style.
  // Explicit style values win when both forms are supplied.
  const { style, ...directProps } = node.props ?? {};
  const resolved = { ...directProps, ...((style ?? {}) as Record<string, unknown>) } as LayoutStyle;
  styleCache.set(node, resolved);
  return resolved;
}

// Reuse the style we already resolved when a parent lays a child out at an
// allocated width/height, instead of making calculateNode resolve a copy again.
function resizeNode(node: RenderNode, baseStyle: LayoutStyle, sizedStyle: LayoutStyle): RenderNode {
  const sized = {
    ...node,
    props: { ...node.props, style: sizedStyle },
  } as RenderNode;
  styleCache.set(sized, sizedStyle);
  const text = textCache.get(node);
  if (text !== undefined) textCache.set(sized, text);
  const elementChildren = elementChildrenCache.get(node);
  if (elementChildren) elementChildrenCache.set(sized, elementChildren);
  return sized;
}

function isTextLeaf(c: any): boolean {
  if (typeof c === "string" || typeof c === "number") return true;
  if (c && typeof c === "object" && c.type === "text" && c.props?.value !== undefined) {
    return true;
  }
  return false;
}

function getTextContent(node: RenderNode): string {
  const cached = textCache.get(node);
  if (cached !== undefined) return cached;
  const text = node.children
    .map(child => {
      if (typeof child === "string" || typeof child === "number") {
        return String(child);
      }
      if (child && typeof child === "object" && child.type === "text" && child.props?.value !== undefined) {
        return String(child.props.value);
      }
      return getTextContent(child as RenderNode);
    })
    .join("");
  textCache.set(node, text);
  return text;
}

function hasOnlyTextChildren(node: RenderNode): boolean {
  return node.children.length > 0 && node.children.every(isTextLeaf);
}

function getElementChildren(node: RenderNode): RenderNode[] {
  const cached = elementChildrenCache.get(node);
  if (cached) return cached;
  const children: RenderNode[] = [];
  const collect = (items: readonly unknown[]) => {
    for (const child of items) {
      if (typeof child !== "object" || child === null || isTextLeaf(child)) continue;
      const childNode = child as RenderNode;
      const childStyle = getStyle(childNode);
      if (childStyle.display === "none") continue;
      if (childStyle.display === "contents") {
        // display: contents generates no box: its children take part in the
        // parent's layout as if they were direct children (ThemeProvider).
        collect(childNode.children);
        continue;
      }
      children.push(childNode);
    }
  };
  collect(node.children);
  elementChildrenCache.set(node, children);
  return children;
}

/** Text owned directly by a node (string/number children, text leaves, props.text). */
function getOwnText(node: RenderNode): string {
  const parts: string[] = [];
  if (typeof node.props.text === "string") parts.push(node.props.text);
  for (const child of node.children) {
    if (typeof child === "string" || typeof child === "number") {
      parts.push(String(child));
    } else if (child && typeof child === "object" && child.type === "text" && child.props?.value !== undefined) {
      parts.push(String(child.props.value));
    }
  }
  return parts.join("");
}

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const NO_BOX_EXTRA = { x: 0, y: 0 };

function getPadding(style: LayoutStyle) {
  const cached = paddingCache.get(style);
  if (cached) return cached;
  const px = style.paddingX ?? style.padding ?? 0;
  const py = style.paddingY ?? style.padding ?? 0;
  const padding = {
    top: style.paddingTop ?? py,
    right: style.paddingRight ?? px,
    bottom: style.paddingBottom ?? py,
    left: style.paddingLeft ?? px,
  };
  paddingCache.set(style, padding);
  return padding;
}

function getBoxSizingExtra(style: LayoutStyle) {
  const cached = boxExtraCache.get(style);
  if (cached) return cached;
  let extra: { x: number; y: number };
  if (style.boxSizing !== "content-box") {
    extra = NO_BOX_EXTRA;
  } else {
    const padding = getPadding(style);
    const border = Math.max(0, style.borderWidth ?? 0) * 2;
    extra = { x: padding.left + padding.right + border, y: padding.top + padding.bottom + border };
  }
  boxExtraCache.set(style, extra);
  return extra;
}

function getOuterWidth(style: LayoutStyle) {
  if (typeof style.width !== "number") return undefined;
  const extra = getBoxSizingExtra(style);
  return style.width + extra.x;
}

function getOuterMinWidth(style: LayoutStyle) {
  if (style.minWidth === undefined) return 0;
  return style.minWidth + getBoxSizingExtra(style).x;
}

/** Normalizes CSS font-weight keywords/numbers to 100..900; undefined when invalid. */
export function normalizeFontWeight(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.max(100, Math.min(900, Math.round(value))) : undefined;
  }
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  if (!text) return undefined;
  if (text === "normal") return 400;
  if (text === "bold" || text === "bolder") return 700;
  if (text === "lighter") return 300;
  const numeric = Number(text);
  return Number.isFinite(numeric) ? Math.max(100, Math.min(900, Math.round(numeric))) : undefined;
}

function getIntrinsicWidth(
  node: RenderNode,
  inheritedFontSize = 16,
  inheritedFontFamily?: string,
  inheritedFontWeight?: number
): number {
  const textScale = getEffectiveTextScale();
  const cacheKey = `${inheritedFontSize}|${inheritedFontFamily ?? ""}|${inheritedFontWeight ?? ""}|${textScale}`;
  const cachedForNode = intrinsicWidthCache.get(node);
  const cached = cachedForNode?.get(cacheKey);
  if (cached !== undefined) return cached;

  const style = getStyle(node), baseFontSize = style.fontSize ?? inheritedFontSize, fontSize = baseFontSize * textScale, pad = getPadding(style);
  const fontFamily = (typeof style.fontFamily === "string" && style.fontFamily) ? style.fontFamily : inheritedFontFamily;
  const fontWeight = normalizeFontWeight(style.fontWeight) ?? inheritedFontWeight;
  const border = Math.max(0, style.borderWidth ?? 0);
  let result: number;
  if (typeof style.width === "number") {
    const width = getOuterWidth(style)!;
    result = Math.min(getOuterMaxWidth(style), Math.max(getOuterMinWidth(style), width));
  } else if (typeof style.height === "number" && style.aspectRatio && style.aspectRatio > 0) {
    const width = style.height * style.aspectRatio + getBoxSizingExtra(style).x;
    result = Math.min(getOuterMaxWidth(style), Math.max(getOuterMinWidth(style), width));
  } else {
    // Full unwrapped text width: wrapping is computed from the final box
    // width, so intrinsic sizing must not shrink a label to a guessed line.
    const ownText = getOwnText(node);
    const textWidth = ownText ? measureText(ownText, fontSize, fontFamily, fontWeight) : 0;
    // Absolutely/fixed positioned children are out of flow and must not
    // widen their parent's intrinsic width (e.g. an open popup in a row).
    // getElementChildren already skips display:none and flattens display:contents.
    const children = getElementChildren(node).filter((child) => {
      const childPosition = getStyle(child).position;
      return childPosition !== "absolute" && childPosition !== "fixed";
    });
    const flexDir = style.flexDirection ?? (style.display === "flex" || style.display === "inline-flex" ? "row" : style.display === "block" || style.display === "inline" ? "column" : node.type === "row" ? "row" : "column");
    let childWidth = 0;
    if (flexDir === "row" || flexDir === "row-reverse") {
      const gap = style.columnGap ?? style.gap ?? 0;
      childWidth = children.reduce((sum, child) => sum + getIntrinsicWidth(child, baseFontSize, fontFamily, fontWeight), 0) + gap * Math.max(0, children.length - 1);
    } else {
      childWidth = children.reduce((max, child) => Math.max(max, getIntrinsicWidth(child, baseFontSize, fontFamily, fontWeight)), 0);
    }
    const outer = Math.max(textWidth, childWidth) + pad.left + pad.right + border * 2;
    result = Math.min(getOuterMaxWidth(style), Math.max(getOuterMinWidth(style), outer));
  }

  let map = cachedForNode;
  if (!map) {
    map = new Map();
    intrinsicWidthCache.set(node, map);
  }
  map.set(cacheKey, result);
  return result;
}

function getFlexBasis(style: LayoutStyle, natural: number, axis: "row" | "column", intrinsic = natural) {
  if (typeof style.flexBasis === "number") {
    const extra = getBoxSizingExtra(style);
    return style.flexBasis + (axis === "row" ? extra.x : extra.y);
  }
  if (style.flexBasis === "auto" || style.flexBasis === "content") return intrinsic;
  const flex = Number(style.flex);
  if (Number.isFinite(flex) && flex > 0) return 0;
  return undefined;
}

function getOuterMinHeight(style: LayoutStyle) {
  if (style.minHeight === undefined) return 0;
  return style.minHeight + getBoxSizingExtra(style).y;
}

// CSS flex items default to `min-height: auto`: a column child must not be
// squeezed below the height its own content needs, or text and panels overlap
// when a fixed-height column (e.g. the app root sized to the window) holds more
// content than fits and is supposed to overflow and scroll. Scroll/clipping
// containers and items with an explicit minHeight can shrink to that floor.
const OVERLAY_VIEWPORT_MARGIN = 8;

// Moves an overlay (and its subtree) by a vertical delta.
function shiftNodeY(node: LayoutNode, dy: number): void {
  node.y += dy;
  for (const child of node.children) shiftNodeY(child, dy);
}

// Floating layers (position: absolute/fixed with zIndex > 0) paint in window
// space (layout y minus scroll), so one anchored near the bottom of the window
// would be cut off by the viewport. Keep overlays fully on screen: keep the
// requested spot when it fits, otherwise flip above the anchor, and finally
// clamp inside the viewport (with a small margin). Runs only once the window
// size is known (getViewportHeight() > 0).
function placeOverlayInViewport(
  node: LayoutNode, anchorY: number, anchorTop: number | undefined, containerScroll = 0
): void {
  const viewportH = getViewportHeight();
  if (viewportH <= 0) return;
  // Window scroll and ancestor scroll containers both shift the painted
  // position (paint uses layout y minus those offsets), so compare in screen
  // space: the visible band is always [margin, viewportH - margin].
  const scrollOffset = getScrollY() + containerScroll;
  const viewportTop = OVERLAY_VIEWPORT_MARGIN;
  const viewportBottom = viewportH - OVERLAY_VIEWPORT_MARGIN;
  const screenY = node.y - scrollOffset;
  const anchorScreenY = anchorY - scrollOffset;
  // A layer that already spans the visible band (a full-window backdrop) stays put.
  if (screenY <= viewportTop && screenY + node.height >= viewportBottom) return;
  let y = screenY;
  if (y + node.height > viewportBottom) {
    const above = anchorTop !== undefined ? anchorScreenY - node.height - OVERLAY_VIEWPORT_MARGIN : NaN;
    y = above >= viewportTop ? above : Math.max(viewportTop, viewportBottom - node.height);
  }
  if (y < viewportTop) y = viewportTop;
  const dy = y - screenY;
  if (dy !== 0) shiftNodeY(node, dy);
}

// Bottom of the scrollable page content. Root nodes are sized to the window,
// so a tall page overflows the root box; the window scrollbar must be sized to
// that overflowing content (not just the root's own box) or no scrollbar
// appears and the lower content is unreachable. Floating overlays and content
// inside clipping/scrolling containers stay out of the page extent.
export function getScrollContentHeight(nodes: LayoutNode[]): number {
  let bottom = 0;
  const visit = (node: LayoutNode): number => {
    let max = node.y + node.height;
    if (node.overflow === "auto" || node.overflow === "scroll" || node.overflow === "hidden") return max;
    for (const child of node.children) {
      if (isOverlayNode(child)) continue;
      const childBottom = visit(child);
      if (childBottom > max) max = childBottom;
    }
    return max;
  };
  for (const node of nodes) {
    if (isOverlayNode(node)) continue;
    const nodeBottom = visit(node);
    if (nodeBottom > bottom) bottom = nodeBottom;
  }
  return bottom;
}

// Overlays are clamped only after the whole tree has its final coordinates:
// a relative wrapper is moved to its parent's cursor position after its own
// children were calculated, so clamping during calculateNode would be lost.
function placeOverlaysInViewport(nodes: LayoutNode[], ancestorScroll = 0): void {
  for (const node of nodes) {
    // Matches paint/event collection: an overlay inherits the scroll of every
    // scroll container above it, including the node it is positioned in.
    const scroll = ancestorScroll + (node.scrollId ? getScrollContainerY(node.scrollId) : 0);
    for (const child of node.children) {
      // Fixed overlays live in viewport space and ignore ancestor scroll.
      if (isOverlayNode(child)) {
        placeOverlayInViewport(child, node.y, child.overlayAnchorTop, child.position === "fixed" ? 0 : scroll);
      }
    }
    placeOverlaysInViewport(node.children, scroll);
  }
}

function getColumnShrinkFloor(childStyle: LayoutStyle, naturalHeight: number): number {
  const floor = getOuterMinHeight(childStyle);
  if (childStyle.minHeight !== undefined) return floor;
  const overflow = childStyle.overflow;
  if (overflow === "auto" || overflow === "scroll" || overflow === "hidden") return floor;
  return Math.max(floor, naturalHeight);
}

function getOuterMaxHeight(style: LayoutStyle) {
  if (style.maxHeight === undefined) return Infinity;
  return style.maxHeight + getBoxSizingExtra(style).y;
}

function getOuterMaxWidth(style: LayoutStyle) {
  if (style.maxWidth === undefined) return Infinity;
  return style.maxWidth + getBoxSizingExtra(style).x;
}

export type TextWhiteSpace = "normal" | "nowrap" | "pre" | "pre-wrap" | "pre-line";

/**
 * Greedy word wrapping. Like CSS white-space: normal, words wider than
 * maxWidth stay intact and overflow their line rather than breaking mid-word
 * (text-overflow: ellipsis or the box clip handles the overflow).
 */
function wrapWords(
  text: string,
  maxWidth: number,
  fontSize: number,
  fontFamily?: string,
  fontWeight?: number
): string[] {
  const words = text.split(" ").filter(word => word.length > 0);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (line) {
      const candidate = line + " " + word;
      if (maxWidth <= 0 || measureText(candidate, fontSize, fontFamily, fontWeight) <= maxWidth) {
        line = candidate;
        continue;
      }
      lines.push(line);
      line = "";
    }
    line = word;
  }
  if (line || lines.length === 0) lines.push(line);
  return lines;
}

/** pre-wrap: preserve spaces and wrap at spaces; long words overflow. */
function wrapPreWrap(
  paragraph: string,
  maxWidth: number,
  fontSize: number,
  fontFamily?: string,
  fontWeight?: number
): string[] {
  const lines: string[] = [];
  let line = "";
  const flush = () => {
    lines.push(line.replace(/[ \t]+$/, ""));
    line = "";
  };
  for (const token of paragraph.split(/([ \t]+)/)) {
    if (!token) continue;
    if (/^[ \t]+$/.test(token)) {
      line += token;
      continue;
    }
    if (line && maxWidth > 0 && measureText(line + token, fontSize, fontFamily, fontWeight) > maxWidth) {
      if (line.trim().length > 0) flush();
      else line = "";
    }
    line += token;
  }
  lines.push(line.replace(/[ \t]+$/, ""));
  return lines;
}

/**
 * Applies CSS white-space rules and wraps text to maxWidth:
 * - normal: collapse whitespace (including newlines) to single spaces, wrap
 * - nowrap: collapse whitespace, never wrap
 * - pre: preserve spaces and newlines, never wrap
 * - pre-wrap: preserve spaces and newlines, wrap at spaces
 * - pre-line: collapse spaces, preserve newlines, wrap
 */
export function wrapText(
  text: string,
  maxWidth: number,
  fontSize: number,
  whiteSpace: TextWhiteSpace = "normal",
  fontFamily?: string,
  fontWeight?: number
): string {
  if (!text) return text;
  if (whiteSpace === "pre") return text;
  if (whiteSpace === "nowrap") return text.replace(/\s+/g, " ").trim();
  if (whiteSpace === "normal") {
    const collapsed = text.replace(/\s+/g, " ").trim();
    if (!collapsed) return "";
    if (maxWidth <= 0 || measureText(collapsed, fontSize, fontFamily, fontWeight) <= maxWidth) return collapsed;
    return wrapWords(collapsed, maxWidth, fontSize, fontFamily, fontWeight).join("\n");
  }
  if (whiteSpace === "pre-line") {
    const paragraphs = text.split("\n");
    return paragraphs.map(paragraph => {
      const collapsed = paragraph.replace(/[ \t]+/g, " ").trim();
      if (!collapsed) return "";
      if (maxWidth <= 0 || measureText(collapsed, fontSize, fontFamily, fontWeight) <= maxWidth) return collapsed;
      return wrapWords(collapsed, maxWidth, fontSize, fontFamily, fontWeight).join("\n");
    }).join("\n");
  }
  // pre-wrap
  const paragraphs = text.split("\n");
  return paragraphs.map(paragraph => {
    if (!paragraph) return "";
    if (maxWidth <= 0 || measureText(paragraph, fontSize, fontFamily, fontWeight) <= maxWidth) return paragraph.replace(/[ \t]+$/, "");
    return wrapPreWrap(paragraph, maxWidth, fontSize, fontFamily, fontWeight).join("\n");
  }).join("\n");
}
type InheritedTextAlign = "left" | "center" | "right" | "start" | "end";

function getMargin(style: LayoutStyle) {
  const cached = marginCache.get(style);
  if (cached) return cached;
  const mx = style.marginX ?? style.margin ?? 0;
  const my = style.marginY ?? style.margin ?? 0;
  const margin = {
    top: style.marginTop ?? my,
    right: style.marginRight ?? mx,
    bottom: style.marginBottom ?? my,
    left: style.marginLeft ?? mx,
  };
  marginCache.set(style, margin);
  return margin;
}

/** Moves a laid-out node and its descendants in place (for flex justification/alignment). */
function translateNode(node: LayoutNode, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  node.x += dx;
  node.y += dy;
  for (const child of node.children) translateNode(child, dx, dy);
}
function rawProp(props: Record<string, unknown>, camel: string, kebab?: string): unknown {
  if (props[camel] !== undefined) return props[camel];
  return kebab !== undefined ? props[kebab] : undefined;
}
function propString(props: Record<string, unknown>, camel: string, kebab?: string): string | undefined {
  const value = rawProp(props, camel, kebab);
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}
function propBool(props: Record<string, unknown>, camel: string, kebab?: string): boolean | undefined {
  const value = rawProp(props, camel, kebab);
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "") return true;
  if (value === "false") return false;
  return undefined;
}
function propTriState(props: Record<string, unknown>, camel: string, kebab?: string): boolean | "mixed" | undefined {
  const value = rawProp(props, camel, kebab);
  if (value === "mixed") return "mixed";
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}
function propNumber(props: Record<string, unknown>, camel: string, kebab?: string): number | undefined {
  const value = rawProp(props, camel, kebab);
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function calculateNode(
  node: RenderNode,
  x: number,
  y: number,
  availableWidth: number,
  inheritedFontSize: number,
  inheritedColor: string | undefined,
  inheritedCursor: CursorType | undefined,
  inheritedDirection: "ltr" | "rtl" = "ltr",
  inheritedWhiteSpace: TextWhiteSpace | undefined = undefined,
  inheritedTextAlign: InheritedTextAlign | undefined = undefined,
  inheritedFontFamily?: string,
  inheritedFontWeight?: number
): LayoutNode {
  const style = getStyle(node);
  const pad = getPadding(style);
  const mar = getMargin(style);

  // Font sizes inherit as unscaled values; the OS/app text scale multiplies
  // only the effective size so nesting never compounds the factor.
  const baseFontSize = style.fontSize ?? inheritedFontSize;
  const textScale = getEffectiveTextScale();
  const fontSize = baseFontSize * textScale;
  const color = style.color ?? inheritedColor;
  const cursor = style.cursor ?? inheritedCursor;
  const fontFamily = typeof style.fontFamily === "string" && style.fontFamily
    ? style.fontFamily
    : inheritedFontFamily;
  const fontWeight = normalizeFontWeight(style.fontWeight) ?? inheritedFontWeight;
  // direction / white-space / text-align inherit from the parent. "start" and
  // "end" resolve to a physical side against this node's effective direction;
  // children inherit the unresolved keyword so each resolves against its own.
  const textDirection: "ltr" | "rtl" = style.direction === "rtl" ? "rtl" : style.direction === "ltr" ? "ltr" : inheritedDirection;
  const isRtl = textDirection === "rtl";
  const whiteSpace: TextWhiteSpace = style.whiteSpace ?? inheritedWhiteSpace ?? "normal";
  const rawTextAlign = style.textAlign ?? inheritedTextAlign ?? "start";
  const textAlign = rawTextAlign === "start"
    ? (isRtl ? "right" : "left")
    : rawTextAlign === "end"
      ? (isRtl ? "left" : "right")
      : rawTextAlign;
  const overflow = style.overflow ?? "visible";

  const rawFlex = style.flexDirection ?? (style.display === "flex" || style.display === "inline-flex" || node.type === "row" ? "row" : "column");
  const isColumn = rawFlex === "column" || rawFlex === "column-reverse";
  const direction = isColumn ? "column" : "row";
  const gap = isColumn ? (style.rowGap ?? style.gap ?? 0) : (style.columnGap ?? style.gap ?? 0);
  const alignItems = style.alignItems ?? "flex-start";
  const justifyContent = style.justifyContent ?? "flex-start";

  const text =
    hasOnlyTextChildren(node) ||
    node.type === "p" ||
    node.type === "span" ||
    node.type === "h1"
      ? getTextContent(node)
      : undefined;
  const isText = text !== undefined && text.length > 0;

  const allElementChildren = getElementChildren(node);
  // Positioned children are taken out of normal flow and painted after their
  // siblings. This is what makes overlays (dialogs, menus, popovers) cover the
  // app instead of consuming space at the bottom of a column.
  const elementChildren = allElementChildren.filter(child => {
    const position = getStyle(child).position;
    return position !== "absolute" && position !== "fixed";
  });
  const positionedChildren = allElementChildren.filter(child => {
    const position = getStyle(child).position;
    return position === "absolute" || position === "fixed";
  });

  // Determine box width (excluding margins; margins applied around box).
  let boxWidth: number;
  if (typeof style.width === "number") {
    boxWidth = getOuterWidth(style)!;
  } else if (style.position === "absolute" || style.position === "fixed") {
    boxWidth = availableWidth;
  } else if (style.flex === "none") {
    if (isText) {
      boxWidth = measureText(text!, fontSize, fontFamily, fontWeight) + pad.left + pad.right;
    } else if (direction === "row") {
      let total = pad.left + pad.right + gap * Math.max(0, elementChildren.length - 1);
      for (const child of elementChildren) {
        const cStyle = getStyle(child);
        const cMar = getMargin(cStyle);
        if (typeof cStyle.width === "number") {
          total += cStyle.width + cMar.left + cMar.right;
        } else if (cStyle.flex === "none") {
          const childText =
            hasOnlyTextChildren(child) || child.type === "p" || child.type === "span" || child.type === "h1"
              ? getTextContent(child)
              : "";
          const cpad = getPadding(cStyle);
          total += measureText(childText, (cStyle.fontSize ?? baseFontSize) * textScale,
            (typeof cStyle.fontFamily === "string" && cStyle.fontFamily) ? cStyle.fontFamily : fontFamily,
            normalizeFontWeight(cStyle.fontWeight) ?? fontWeight
          ) + cpad.left + cpad.right + cMar.left + cMar.right;
        } else {
          // Text/component children inside a content-sized row contribute their
          // measured intrinsic width instead of a fixed guess, so the box width
          // matches the width the parent row used to place it.
          total += getIntrinsicWidth(child, baseFontSize, fontFamily, fontWeight) + cMar.left + cMar.right;
        }
      }
      boxWidth = total;
    } else {
      boxWidth = availableWidth;
    }
  } else {
    boxWidth = availableWidth;
  }

  if (style.width === undefined && typeof style.height === "number" && style.aspectRatio && style.aspectRatio > 0) {
    boxWidth = style.height * style.aspectRatio + getBoxSizingExtra(style).x;
  }
  boxWidth = Math.max(boxWidth, getOuterMinWidth(style));
  boxWidth = Math.min(boxWidth, getOuterMaxWidth(style));

  // Box content rect (x,y here is the box's outer top-left; margins are outside)
  const boxX = x;
  const boxY = y;
  const border = Math.max(0, style.borderWidth ?? 0);
  const contentX = boxX + pad.left + border;
  const contentY = boxY + pad.top + border;
  const contentWidth = Math.max(0, boxWidth - pad.left - pad.right - border * 2);

  const children: LayoutNode[] = [];
  let contentHeight = 0;

  if (isColumn) {
    // column-reverse lays the same items out bottom-to-top: reverse the
    // authored order and mirror justify-content so flex-start stays at the
    // (bottom) main-axis start.
    const columnChildren = rawFlex === "column-reverse" ? [...elementChildren].reverse() : elementChildren;
    const columnJustify = rawFlex === "column-reverse"
      ? justifyContent === "flex-start" ? "flex-end" : justifyContent === "flex-end" ? "flex-start" : justifyContent
      : justifyContent;
    const natural: LayoutNode[] = [];
    const childMargins = columnChildren.map(child => getMargin(getStyle(child)));
    for (let i = 0; i < columnChildren.length; i++) {
      const child = columnChildren[i];
      const m = childMargins[i];
      natural.push(calculateNode(
        child, contentX + m.left, contentY + m.top,
        contentWidth - m.left - m.right, baseFontSize, color, cursor,
        textDirection, whiteSpace, rawTextAlign,
        fontFamily, fontWeight
      ));
    }

    const flexWeights = columnChildren.map(child => {
      const value = getStyle(child).flex;
      if (value === undefined || value === "none") return 0;
      const weight = Number(value);
      return Number.isFinite(weight) && weight > 0 ? weight : 0;
    });
    const totalFlex = flexWeights.reduce((sum, value) => sum + value, 0);
    const flexBases = columnChildren.map((child,i)=>getFlexBasis(getStyle(child),natural[i].height,"column") ?? natural[i].height);
    const fixedHeight = natural.reduce((sum, child, i) => {
      const m = childMargins[i];
      return sum + m.top + flexBases[i] + m.bottom;
    }, 0) + gap * Math.max(0, natural.length - 1);
    const availableMain = typeof style.height === "number"
      ? Math.max(0, style.height - (style.boxSizing === "content-box" ? 0 : pad.top + pad.bottom + border * 2))
      : null;
    const allocatedHeights = [...flexBases];
    if (availableMain !== null) {
      let freeSpace = availableMain - fixedHeight;
      if (freeSpace > 0 && totalFlex > 0) {
        for (let i=0;i<allocatedHeights.length;i++) allocatedHeights[i] += freeSpace * flexWeights[i] / totalFlex;
      } else if (freeSpace < 0) {
        let overflowAmount = -freeSpace;
        const shrinkFloors = columnChildren.map((child, i) =>
          getColumnShrinkFloor(getStyle(child), natural[i].height)
        );
        const shrinkFactor = (childStyle: LayoutStyle) => Math.max(0, childStyle.flexShrink ?? 1);
        const shrinkWeights = columnChildren.map((child, i) =>
          allocatedHeights[i] > shrinkFloors[i] ? allocatedHeights[i] * shrinkFactor(getStyle(child)) : 0
        );
        while (overflowAmount > 0.01) {
          const totalShrink = shrinkWeights.reduce((sum, value) => sum + value, 0);
          if (totalShrink <= 0) break;
          let removed = 0;
          for (let i = 0; i < allocatedHeights.length; i++) {
            if (shrinkWeights[i] <= 0) continue;
            const reduction = Math.min(allocatedHeights[i] - shrinkFloors[i], overflowAmount * shrinkWeights[i] / totalShrink);
            allocatedHeights[i] -= reduction;
            removed += reduction;
            shrinkWeights[i] = allocatedHeights[i] > shrinkFloors[i]
              ? allocatedHeights[i] * shrinkFactor(getStyle(columnChildren[i]))
              : 0;
          }
          if (removed <= 0.001) break;
          overflowAmount -= removed;
        }
      }
    }


    let cursorY = contentY;
    const laidOut: LayoutNode[] = [];
    for (let i = 0; i < columnChildren.length; i++) {
      const child = columnChildren[i];
      const m = childMargins[i];
      const childY = cursorY + m.top;
      let layoutChild = natural[i];
      const childStyle = getStyle(child);
      if (availableMain !== null && (flexWeights[i] > 0 || childStyle.flexBasis !== undefined || Math.abs(allocatedHeights[i]-natural[i].height)>0.01)) {
        const allocated = allocatedHeights[i];
        const targetHeight = Math.max(0, allocated - getBoxSizingExtra(childStyle).y);
        if (typeof childStyle.height === "number" && Math.abs(targetHeight - childStyle.height) < 0.001) {
          translateNode(natural[i], 0, childY - natural[i].y);
          layoutChild = natural[i];
        } else {
          const sizedChild = resizeNode(child, childStyle, { ...childStyle, height: targetHeight });
          layoutChild = calculateNode(
            sizedChild, contentX + m.left, childY,
            Math.max(0, contentWidth - m.left - m.right), baseFontSize, color, cursor,
            textDirection, whiteSpace, rawTextAlign,
            fontFamily, fontWeight
          );
        }
      } else {
        translateNode(natural[i], 0, childY - natural[i].y);
        layoutChild = natural[i];
      }
      laidOut.push(layoutChild);
      cursorY += m.top + layoutChild.height + m.bottom + gap;
    }

    const childrenSpan = laidOut.length > 0 ? cursorY - contentY - gap : 0;
    contentHeight = availableMain !== null
      ? Math.max(availableMain, childrenSpan)
      : childrenSpan;

    if (availableMain !== null && childrenSpan < availableMain) {
      const freeY = availableMain - childrenSpan;
      if (columnJustify === "center") {
        const offsetY = freeY / 2;
        for (const l of laidOut) translateNode(l, 0, offsetY);
      } else if (columnJustify === "flex-end") {
        for (const l of laidOut) translateNode(l, 0, freeY);
      } else if (columnJustify === "space-between" && laidOut.length > 1) {
        const extra = freeY / (laidOut.length - 1);
        for (let i = 1; i < laidOut.length; i++) translateNode(laidOut[i], 0, extra * i);
      } else if (columnJustify === "space-around" && laidOut.length > 0) {
        const step = freeY / laidOut.length;
        for (let i = 0; i < laidOut.length; i++) translateNode(laidOut[i], 0, step * (i + 0.5));
      } else if (columnJustify === "space-evenly" && laidOut.length > 0) {
        const step = freeY / (laidOut.length + 1);
        for (let i = 0; i < laidOut.length; i++) translateNode(laidOut[i], 0, step * (i + 1));
      }
    }

    for (let i = 0; i < laidOut.length; i++) {
      const l = laidOut[i];
      const cStyle = getStyle(columnChildren[i]);
      const align =
        cStyle.alignSelf && cStyle.alignSelf !== "auto"
          ? cStyle.alignSelf
          : alignItems;
      // The column cross axis is horizontal, so in RTL flex-start is the
      // right edge and flex-end the left.
      const effectiveAlign = isRtl && align === "flex-start"
        ? "flex-end"
        : isRtl && align === "flex-end" ? "flex-start" : align;

      if (effectiveAlign === "center") {
        const targetX = contentX + (contentWidth - l.width) / 2;
        translateNode(l, targetX - l.x, 0);
      } else if (effectiveAlign === "flex-end") {
        const targetX = contentX + contentWidth - l.width;
        translateNode(l, targetX - l.x, 0);
      }
    }


    children.push(...laidOut);
  } else {      // Row layout
    const count = elementChildren.length;
    const totalGap = gap * Math.max(0, count - 1);

    const margins = elementChildren.map(child => getMargin(getStyle(child)));

    // Only explicitly assigned flex values participate in flex growth.
    const flexWeights = elementChildren.map(child => {
      const value = getStyle(child).flex;

      if (value === undefined || value === "none") return 0;

      const weight = Number(value);
      return Number.isFinite(weight) && weight > 0 ? weight : 0;
    });

    // Resolve intrinsic and fixed widths before distributing flex space.
    const fixedWidths = elementChildren.map((child, i) => {
      const cStyle = getStyle(child);
      const cPad = getPadding(cStyle);
      const intrinsicWidth = getIntrinsicWidth(child, baseFontSize, fontFamily, fontWeight);
      const basis = getFlexBasis(cStyle,intrinsicWidth,"row",intrinsicWidth);
      if (basis !== undefined) return Math.min(getOuterMaxWidth(cStyle),Math.max(getOuterMinWidth(cStyle),basis));
      if (typeof cStyle.width === "number") {
        return Math.min(getOuterMaxWidth(cStyle), Math.max(getOuterMinWidth(cStyle), getOuterWidth(cStyle)!));
      }
      const childText =
        hasOnlyTextChildren(child) ||
        child.type === "p" ||
        child.type === "span" ||
        child.type === "h1"
          ? getTextContent(child)
          : "";
      if (childText) {
        // Include the border so bordered text boxes (e.g. outline buttons) get
        // their full width and the label does not wrap by a couple of pixels.
        const cBorder = Math.max(0, cStyle.borderWidth ?? 0);
        return measureText(childText, (cStyle.fontSize ?? baseFontSize) * textScale,
          (typeof cStyle.fontFamily === "string" && cStyle.fontFamily) ? cStyle.fontFamily : fontFamily,
          normalizeFontWeight(cStyle.fontWeight) ?? fontWeight
        ) + cPad.left + cPad.right + cBorder * 2;
      }
      // Rows and other container children fall back to their intrinsic width
      // (a fixed 100px used to squeeze nested rows such as Dialog footers).
      return flexWeights[i] > 0 ? 0 : intrinsicWidth;
    });

    const marginTotal = margins.reduce(
      (sum, m) => sum + m.left + m.right, 0
    );

    const fixedTotal = fixedWidths.reduce<number>(
      (sum, width) => sum + (width ?? 0), 0
    );

    const totalFlex = flexWeights.reduce((sum, weight) => sum + weight, 0);

    const remaining = Math.max(
      0,
      contentWidth - totalGap - marginTotal - fixedTotal
    );

    const flexUnit = totalFlex > 0 ? remaining / totalFlex : 0;

    const widths = fixedWidths.map((width, i) =>
      flexWeights[i] > 0 ? (width ?? 0) + flexUnit * flexWeights[i] : (width ?? 100)
    );

    // Shrink fixed/intrinsic children when a row is wider than its available
    // content box. Keep each child above its declared minWidth and distribute
    // the deficit proportionally to flex-shrink * base width.
    const initialUsedWidth =
      widths.reduce((sum, width) => sum + width, 0) +
      marginTotal + totalGap;
    let overflow = Math.max(0, initialUsedWidth - contentWidth);
    const shrinkable = elementChildren.map((child, i) => {
      const childStyle = getStyle(child);
      const shrink = childStyle.flexShrink === undefined ? 1 : Math.max(0, childStyle.flexShrink);
      const min = getOuterMinWidth(childStyle);
      return widths[i] > min ? Math.max(0, widths[i]) * shrink : 0;
    });
    while (overflow > 0.01) {
      const totalShrink = shrinkable.reduce((sum, weight) => sum + weight, 0);
      if (totalShrink <= 0) break;
      let removed = 0;
      for (let i = 0; i < widths.length; i++) {
        if (shrinkable[i] <= 0) continue;
        const reduction = Math.min(
          widths[i] - getOuterMinWidth(getStyle(elementChildren[i])),
          overflow * shrinkable[i] / totalShrink
        );
        widths[i] -= reduction;
        removed += reduction;
        const remainingWidth = Math.max(0, widths[i] - getOuterMinWidth(getStyle(elementChildren[i])));
        const childShrink = getStyle(elementChildren[i]).flexShrink;
        const shrinkFactor = childShrink === undefined ? 1 : Math.max(0, childShrink);
        shrinkable[i] = remainingWidth > 0 ? Math.max(0, widths[i]) * shrinkFactor : 0;
      }
      if (removed <= 0.01) break;
      overflow -= removed;
    }

    const usedWidth =
      widths.reduce((sum, width) => sum + width, 0) +
      marginTotal +
      totalGap;

    const freeSpace = Math.max(0, contentWidth - usedWidth);

    // Main-axis alignment
    let startOffset = 0;
    let actualGap = gap;

    if (totalFlex === 0) {
      if (justifyContent === "center") {
        startOffset = freeSpace / 2;
      } else if (justifyContent === "flex-end") {
        startOffset = freeSpace;
      } else if (justifyContent === "space-between" && count > 1) {
        actualGap += freeSpace / (count - 1);
      } else if (justifyContent === "space-around" && count > 0) {
        const padSpace = freeSpace / count;
        startOffset = padSpace / 2;
        actualGap += padSpace;
      } else if (justifyContent === "space-evenly" && count > 0) {
        const padSpace = freeSpace / (count + 1);
        startOffset = padSpace;
        actualGap += padSpace;
      }
    }

    // The row main axis starts on the right for row-reverse in LTR and for
    // plain row in RTL (logical start = right). startOffset/freeSpace are
    // measured from that main-axis start, so justify-content stays logical.
    const mainStartAtRight = (rawFlex === "row-reverse") !== isRtl;
    let cursorX = mainStartAtRight ? contentX + contentWidth - startOffset : contentX + startOffset;
    const laidOut: LayoutNode[] = [];
    let maxHeight = 0;

    for (let i = 0; i < count; i++) {
      const child = elementChildren[i];
      const cStyle = getStyle(child);
      const cMar = margins[i];
      const childWidth = widths[i];

      const childX = mainStartAtRight
        ? cursorX - cMar.right - childWidth
        : cursorX + cMar.left;
      const childY = contentY + cMar.top;

      const targetWidth = Math.max(0, childWidth - getBoxSizingExtra(cStyle).x);
      const nodeForLayout = cStyle.width === targetWidth
        ? child
        : resizeNode(child, cStyle, { ...cStyle, width: targetWidth });
      const layoutChild = calculateNode(
        nodeForLayout,
        childX,
        childY,
        childWidth,
        baseFontSize,
        color,
        cursor,
        textDirection, whiteSpace, rawTextAlign,
        fontFamily, fontWeight
      );

      laidOut.push(layoutChild);

      cursorX += mainStartAtRight
        ? -(cMar.left + childWidth + cMar.right + actualGap)
        : (cMar.left + childWidth + cMar.right + actualGap);

      maxHeight = Math.max(
        maxHeight,
        cMar.top + layoutChild.height + cMar.bottom
      );
    }

    // Cross-axis alignment
    const rowHeight = typeof style.height === "number"
      ? Math.max(0, style.height - (style.boxSizing === "content-box" ? 0 : pad.top + pad.bottom + border * 2))
      : maxHeight;

       for (let i = 0; i < laidOut.length; i++) {
      const child = laidOut[i];
      const cStyle = getStyle(elementChildren[i]);
      const cMar = margins[i];
      const align =
        cStyle.alignSelf && cStyle.alignSelf !== "auto"
          ? cStyle.alignSelf
          : alignItems;

      if (align === "center") {
        const targetY = contentY + (rowHeight - child.height) / 2;
        translateNode(child, 0, targetY - child.y);
      } else if (align === "flex-end") {
        const targetY = contentY + rowHeight - child.height - cMar.bottom;
        translateNode(child, 0, targetY - child.y);
      } else if (align === "stretch" && cStyle.height === undefined) {
        const stretchHeight = Math.max(0, rowHeight - cMar.top - cMar.bottom);
        const targetHeight = Math.max(0, stretchHeight - getBoxSizingExtra(cStyle).y);
        const sizedChild = resizeNode(elementChildren[i], cStyle, { ...cStyle, height: targetHeight });
        const stretched = calculateNode(
          sizedChild,
          child.x,
          contentY + cMar.top,
          child.width,
          baseFontSize,
          color,
          cursor,
          textDirection, whiteSpace, rawTextAlign,
          fontFamily, fontWeight
        );
        laidOut[i] = stretched;
      }
    }


    contentHeight = maxHeight;
    children.push(...laidOut);
  }

  const displayText = isText ? wrapText(text!, Math.max(1, contentWidth), fontSize, whiteSpace, fontFamily, fontWeight) : text;
  const textHeight = isText ? displayText!.split("\n").length * fontSize * TEXT_LINE_HEIGHT : 0;

  let boxHeight =
    node.type === "img"
      ? (typeof style.height === "number" ? style.height : 120)
      : typeof style.height === "number"
        ? style.height
        : isText && children.length === 0
          ? textHeight + pad.top + pad.bottom + border * 2
          : contentHeight + pad.top + pad.bottom + border * 2;
  const heightExtra = style.boxSizing === "content-box" ? pad.top + pad.bottom + border * 2 : 0;
  if (style.height === undefined && style.aspectRatio && style.aspectRatio > 0) {
    const ratioWidth = style.boxSizing === "content-box" ? Math.max(0, boxWidth - getBoxSizingExtra(style).x) : boxWidth;
    boxHeight = ratioWidth / style.aspectRatio + heightExtra;
  }
  if (style.height !== undefined && style.boxSizing === "content-box") boxHeight += heightExtra;
  boxHeight = Math.max(boxHeight, getOuterMinHeight(style));
  boxHeight = Math.min(boxHeight, getOuterMaxHeight(style));

  for (const child of positionedChildren) {
    let childStyle = getStyle(child);
    // position: fixed is relative to the window viewport when its size is
    // known (a fullscreen video overlay); otherwise it falls back to absolute.
    const viewportW = getViewportWidth();
    const viewportH = getViewportHeight();
    const fixed = childStyle.position === "fixed" && viewportW > 0;
    const originX = fixed ? 0 : boxX;
    const originY = fixed ? 0 : boxY;
    const containingW = fixed ? viewportW : boxWidth;
    const containingH = fixed ? (viewportH > 0 ? viewportH : boxHeight) : boxHeight;
    const left = typeof childStyle.left === "number" ? childStyle.left : undefined;
    const right = typeof childStyle.right === "number" ? childStyle.right : undefined;
    const top = typeof childStyle.top === "number" ? childStyle.top : undefined;
    const bottom = typeof childStyle.bottom === "number" ? childStyle.bottom : undefined;
    const width = childStyle.width === undefined && left !== undefined && right !== undefined
      ? Math.max(0, containingW - left - right) : undefined;
    const height = childStyle.height === undefined && top !== undefined && bottom !== undefined
      ? Math.max(0, containingH - top - bottom) : undefined;
    if (width !== undefined || height !== undefined) {
      childStyle = { ...childStyle, ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) };
    }
    const positioned = calculateNode(
      resizeNode(child, getStyle(child), childStyle),
      originX + (left ?? (right !== undefined ? containingW - right - (width ?? childStyle.width ?? 0) : 0)),
      originY + (top ?? (bottom !== undefined ? containingH - bottom - (height ?? childStyle.height ?? 0) : 0)),
      width ?? containingW, baseFontSize, color, cursor,
      textDirection, whiteSpace, rawTextAlign,
      fontFamily, fontWeight
    );
    if (
      top === undefined && bottom !== undefined && height === undefined &&
      typeof childStyle.height !== "number" && positioned.height > 0
    ) {
      // CSS `bottom` anchors an auto-height box by its bottom edge; the first
      // pass placed its top edge there, so lift it by its laid-out height.
      shiftNodeY(positioned, -positioned.height);
    }
    if (isOverlayNode(positioned)) positioned.overlayAnchorTop = top;
    children.push(positioned);
  }

  const nodeProps = node.props ?? {};
  const role = propString(nodeProps, "role");
  const ariaLabel = propString(nodeProps, "ariaLabel", "aria-label");
  const ariaLabelledBy = propString(nodeProps, "ariaLabelledBy", "aria-labelledby");
  const ariaDescribedBy = propString(nodeProps, "ariaDescribedBy", "aria-describedby");
  const ariaDescription = propString(nodeProps, "ariaDescription", "aria-description");
  const ariaValueNow = propNumber(nodeProps, "ariaValueNow", "aria-valuenow");
  const ariaValueMin = propNumber(nodeProps, "ariaValueMin", "aria-valuemin");
  const ariaValueMax = propNumber(nodeProps, "ariaValueMax", "aria-valuemax");
  const ariaValueText = propString(nodeProps, "ariaValueText", "aria-valuetext");
  const ariaChecked = propTriState(nodeProps, "ariaChecked", "aria-checked");
  const ariaSelected = propBool(nodeProps, "ariaSelected", "aria-selected");
  const ariaDisabled = propBool(nodeProps, "ariaDisabled", "aria-disabled");
  const ariaExpanded = propBool(nodeProps, "ariaExpanded", "aria-expanded");
  const ariaPressed = propTriState(nodeProps, "ariaPressed", "aria-pressed");
  const ariaRequired = propBool(nodeProps, "ariaRequired", "aria-required");
  const rawInvalid = rawProp(nodeProps, "ariaInvalid", "aria-invalid");
  const ariaInvalid: boolean | "grammar" | "spelling" | undefined =
    rawInvalid === "grammar" || rawInvalid === "spelling" ? rawInvalid
      : rawInvalid === true || rawInvalid === "true" || rawInvalid === "" ? true
        : rawInvalid === false || rawInvalid === "false" ? false : undefined;
  const ariaHidden = propBool(nodeProps, "ariaHidden", "aria-hidden");
  const rawLive = propString(nodeProps, "ariaLive", "aria-live");
  const ariaLive = rawLive === "polite" || rawLive === "assertive" || rawLive === "off" ? rawLive : undefined;
  const ariaAtomic = propBool(nodeProps, "ariaAtomic", "aria-atomic");
  const ariaBusy = propBool(nodeProps, "ariaBusy", "aria-busy");
  const ariaModal = propBool(nodeProps, "ariaModal", "aria-modal");
  const ariaReadOnly = propBool(nodeProps, "ariaReadOnly", "aria-readonly");
  const ariaMultiline = propBool(nodeProps, "ariaMultiline", "aria-multiline");
  const ariaLevel = propNumber(nodeProps, "ariaLevel", "aria-level");
  const ariaHasPopup = propString(nodeProps, "ariaHasPopup", "aria-haspopup");
  const ariaControls = propString(nodeProps, "ariaControls", "aria-controls");
  const rawCurrent = rawProp(nodeProps, "ariaCurrent", "aria-current");
  const ariaCurrent = typeof rawCurrent === "boolean" ? (rawCurrent ? "true" : undefined) : propString(nodeProps, "ariaCurrent", "aria-current");
  const rawValue = nodeProps.value;
  const value = typeof rawValue === "string" ? rawValue : typeof rawValue === "number" && Number.isFinite(rawValue) ? String(rawValue) : undefined;
  const disabled = propBool(nodeProps, "disabled") === true || ariaDisabled === true;
  const checked = propTriState(nodeProps, "checked") ?? ariaChecked;
  const selected = propBool(nodeProps, "selected") ?? ariaSelected;
  const nativeControl = node.type === "button" || node.type === "input" || node.type === "select" || node.type === "textarea" || node.type === "summary" || (node.type === "a" && typeof nodeProps.href === "string");

  return {
    type: node.type,
    x: boxX,
    y: boxY,
    width: node.type === "img" && typeof style.width !== "number" ? 160 : boxWidth,
    height: boxHeight,
    background: style.background,
    backgroundGradient: style.backgroundGradient,
    color,
    fontSize,
    fontFamily,
    fontWeight,
    text: isText ? displayText : undefined,
    selectionStart: typeof node.props.selectionStart === "number" ? node.props.selectionStart : undefined,
    selectionEnd: typeof node.props.selectionEnd === "number" ? node.props.selectionEnd : undefined,
    caretPosition: typeof node.props.caretPosition === "number" ? node.props.caretPosition : undefined,
    textAlign,
    boxShadow: style.boxShadow,
    whiteSpace,
    textOverflow: style.textOverflow,
    direction: textDirection,
    overflow,
    visibility: style.visibility,
    opacity: typeof style.opacity === "number" && Number.isFinite(style.opacity)
      ? Math.max(0, Math.min(1, style.opacity))
      : undefined,
    scrollId: typeof node.props.__scrollId === "string" ? node.props.__scrollId : undefined,
    contentHeight: contentHeight + pad.top + pad.bottom + border * 2,
    aspectRatio: style.aspectRatio,
    cursor,
    borderRadius: style.borderRadius,
    borderWidth: style.borderWidth,
    borderColor: style.borderColor,
    imageSrc: node.type === "img" && typeof node.props.src === "string" ? node.props.src : undefined,
    imageFit: node.type === "img" ? normalizeImageFit(style.objectFit ?? node.props.objectFit ?? node.props.resizeMode) : undefined,
    path: typeof node.props.__hollowPath === "string" ? node.props.__hollowPath : undefined,
    position: style.position,
    zIndex: typeof style.zIndex === "number" ? style.zIndex : undefined,
    transform: style.transform,
    transformOrigin: style.transformOrigin,
    id: typeof node.props.id === "string" ? node.props.id : undefined,
    focusable: node.props.focusable === true || (node.props.focusable !== false && disabled !== true && (typeof node.props.tabIndex === "number" || nativeControl)),
    tabIndex: typeof node.props.tabIndex === "number" ? node.props.tabIndex : 0,
    role,
    ariaLabel,
    ariaLabelledBy,
    ariaDescribedBy,
    ariaDescription,
    ariaValueNow,
    ariaValueMin,
    ariaValueMax,
    ariaValueText,
    ariaChecked,
    ariaSelected,
    ariaDisabled,
    ariaExpanded,
    ariaPressed,
    ariaRequired,
    ariaInvalid,
    ariaHidden,
    ariaLive,
    ariaAtomic,
    ariaBusy,
    ariaModal,
    ariaReadOnly,
    ariaMultiline,
    ariaLevel,
    ariaHasPopup,
    ariaControls,
    ariaCurrent,
    title: propString(nodeProps, "title"),
    placeholder: propString(nodeProps, "placeholder"),
    alt: propString(nodeProps, "alt"),
    htmlFor: propString(nodeProps, "htmlFor", "for"),
    href: propString(nodeProps, "href"),
    inputType: propString(nodeProps, "inputType") ?? propString(nodeProps, "type"),
    disabled,
    checked,
    selected,
    value,
    onFocus: typeof node.props.onFocus === "function" ? (node.props.onFocus as () => void) : undefined,
    onBlur: typeof node.props.onBlur === "function" ? (node.props.onBlur as () => void) : undefined,
    onClick:
      typeof node.props.onClick === "function"
        ? (node.props.onClick as () => void)
        : undefined,
    onMouseDown: typeof node.props.onMouseDown === "function" ? (node.props.onMouseDown as (x: number, y: number, absX: number, absY: number) => void) : undefined,
    onContextMenu: typeof node.props.onContextMenu === "function" ? (node.props.onContextMenu as (x: number, y: number, absX: number, absY: number) => void) : undefined,
    onMouseMove: typeof node.props.onMouseMove === "function" ? (node.props.onMouseMove as (x: number, y: number, absX: number, absY: number) => void) : undefined,
    onMouseUp: typeof node.props.onMouseUp === "function" ? (node.props.onMouseUp as () => void) : undefined,
    onWheel: typeof node.props.onWheel === "function" ? (node.props.onWheel as (delta: number, absX: number, absY: number) => boolean | void) : undefined,
    onMouseEnter: typeof node.props.onMouseEnter === "function" ? (node.props.onMouseEnter as () => void) : undefined,
    onMouseLeave: typeof node.props.onMouseLeave === "function" ? (node.props.onMouseLeave as () => void) : undefined,
    onKeyDown:
      typeof node.props.onKeyDown === "function"
        ? (node.props.onKeyDown as (event: HollowKeyEvent) => void)
        : undefined,
    onKeyUp:
      typeof node.props.onKeyUp === "function"
        ? (node.props.onKeyUp as (event: HollowKeyEvent) => void)
        : undefined,
    onTextInput:
      typeof node.props.onTextInput === "function"
        ? (node.props.onTextInput as (text: string, event: HollowTextInputEvent) => void)
        : undefined,
    onSetValue:
      typeof node.props.onSetValue === "function"
        ? (node.props.onSetValue as (value: string) => void)
        : undefined,
    children,
  };
}

export function calculateLayout(
  nodes: RenderNode[],
  width: number,
  startX = 0,
  startY = 0
): LayoutNode[] {
  resetLayoutCaches();
  let scrollIndex = 0;
  const assignScrollIds = (items: RenderNode[]) => {
    for (const item of items) {
      const style = getStyle(item);
      if (style.overflow === "auto" || style.overflow === "scroll") {
        const stableId = typeof item.props.id === "string" ? item.props.id
          : typeof item.props.__hollowPath === "string" ? item.props.__hollowPath : String(scrollIndex);
        item.props.__scrollId = "hollow-scroll:" + stableId;
        scrollIndex++;
      }
      assignScrollIds(item.children.filter((child): child is RenderNode => typeof child === "object" && child !== null));
    }
  };
  assignScrollIds(nodes);
  const result: LayoutNode[] = [];
  let cursorY = startY;
  // Root-level display:contents wrappers (e.g. a ThemeProvider at the top of
  // the tree) contribute their children directly; display:none roots are skipped.
  const rootNodes: RenderNode[] = [];
  const collectRoots = (items: RenderNode[]) => {
    for (const item of items) {
      const itemStyle = getStyle(item);
      if (itemStyle.display === "none") continue;
      if (itemStyle.display === "contents") {
        collectRoots(item.children.filter(
          (child): child is RenderNode => typeof child === "object" && child !== null && !isTextLeaf(child)
        ));
        continue;
      }
      rootNodes.push(item);
    }
  };
  collectRoots(nodes);
  for (const node of rootNodes) {
    const layout = calculateNode(
      node, startX, cursorY, width, DEFAULT_FONT_SIZE, undefined, undefined
    );
    result.push(layout);
    cursorY += layout.height;
  }
  placeOverlaysInViewport(result);
  reportLayoutOverflow(result);
  const activeScrollIds = new Set<string>();
  const registerScrollContainers = (items: LayoutNode[]) => {
    for (const item of items) {
      if (item.scrollId) {
        activeScrollIds.add(item.scrollId);
        setScrollContainerMetrics(item.scrollId, item.contentHeight ?? item.height, item.height);
      }
      registerScrollContainers(item.children);
    }
  };
  registerScrollContainers(result);
  retainScrollContainers(activeScrollIds);
  setLayoutTree(result);
  return result;
}
