import type { LayoutNode } from "./layout";
import { computeScrollbar, getScrollY, getScrollbarStyle, getScrollContainerY, computeScrollContainerScrollbar } from "./scroll";
import { isThumbActive } from "./scroll-drag";
import { measureText } from "./measure";
import { getCachedImagePath, getImageInfo } from "./images";
import { isOverlayNode } from "./stacking";
import { colorToHex8, parseBoxShadow, parseCssColor, type BoxShadow } from "./shadow";
import { reportDiagnostic } from "./devtools";
import { getFocusedId, isFocusVisible } from "./events";
import { getFocusConfig } from "./a11y-config";
import {
  isIdentityTransform,
  multiplyTransform,
  parseTransform,
  parseTransformOrigin,
  rotateMatrix,
  scaleMatrix,
  transformRectBounds,
  translateMatrix,
  type TransformMatrix,
} from "./transform";
import { getMotionValues, motionNow, type MotionValues } from "./motion";

/**
 * Paint commands are device-independent drawing instructions for the native
 * backends. Commands that draw something may carry an affine `transform`
 * (from CSS `transform` / `transform-origin`); clip commands never do, so
 * clipping always stays axis-aligned in window coordinates. A clip command
 * with a positive `radius` clips to a rounded rectangle (one radius for all
 * four corners).
 */
export type PaintCommand =
  | { type: "rect"; x: number; y: number; width: number; height: number; color: string; transform?: TransformMatrix; opacity?: number }
  | { type: "roundrect"; x: number; y: number; width: number; height: number; color: string; radius: number; borderWidth: number; borderColor: string; transform?: TransformMatrix; opacity?: number }
  | { type: "shadow"; x: number; y: number; width: number; height: number; radius: number; color: string; blur: number; offsetX: number; offsetY: number; spread: number; inset: boolean; transform?: TransformMatrix; opacity?: number }
  | { type: "gradient"; x: number; y: number; width: number; height: number; from: string; to: string; direction: "vertical" | "horizontal"; transform?: TransformMatrix; opacity?: number }
  | { type: "text"; x: number; y: number; text: string; fontSize: number; color: string; maxWidth?: number; fontFamily?: string; fontWeight?: number; transform?: TransformMatrix; opacity?: number }
  | { type: "clip"; x: number; y: number; width: number; height: number; radius?: number }
  | { type: "image"; x: number; y: number; width: number; height: number; path: string; transform?: TransformMatrix; opacity?: number };

/** Active clip rectangle in window paint coordinates, optionally rounded. */
export interface PaintClip {
  x: number;
  y: number;
  w: number;
  h: number;
  radius?: number;
}

const NO_CLIP: PaintClip = { x: 0, y: 0, w: 0, h: 0 };

function clampClipRadius(radius: number, w: number, h: number): number {
  if (!Number.isFinite(radius) || radius <= 0 || w <= 0 || h <= 0) return 0;
  return Math.min(radius, Math.min(w, h) / 2);
}

function makeClip(x: number, y: number, w: number, h: number, radius: number = 0): PaintClip {
  const r = clampClipRadius(radius, w, h);
  return r > 0 ? { x, y, w, h, radius: r } : { x, y, w, h };
}

/**
 * Intersect two axis-aligned clips. When both are rounded the smaller radius
 * wins (conservative); when only one is rounded that radius is kept for the
 * intersection and clamped to the smaller rectangle. A plain rectangular clip
 * has no radius and therefore keeps the rounded clip's corners intact.
 */
function intersectClips(a: PaintClip, b: PaintClip): PaintClip {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  const w = Math.max(0, right - left);
  const h = Math.max(0, bottom - top);
  const ra = a.radius ?? 0;
  const rb = b.radius ?? 0;
  const radius = ra > 0 && rb > 0 ? Math.min(ra, rb) : Math.max(ra, rb);
  return makeClip(left, top, w, h, radius);
}

function clipCommand(clip: PaintClip): PaintCommand {
  return clip.radius && clip.radius > 0
    ? { type: "clip", x: clip.x, y: clip.y, width: clip.w, height: clip.h, radius: clip.radius }
    : { type: "clip", x: clip.x, y: clip.y, width: clip.w, height: clip.h };
}

const DEFAULT_TEXT_COLOR = "#f0f0f5";
const DEFAULT_BUTTON_COLOR = "#5082ff";
const SELECTION_COLOR = "#4969b8";
const SELECTION_TEXT_COLOR = "#ffffff";

const reportedInvalidTransforms = new Set<string>();

function reportInvalidTransform(value: unknown): void {
  const key = typeof value === "string" ? value : String(value);
  if (reportedInvalidTransforms.has(key)) return;
  reportedInvalidTransforms.add(key);
  reportDiagnostic("warn", "paint", "Invalid transform ignored: " + key);
}

/**
 * True for colors that paint nothing. Native paint has no alpha channel, so
 * anything fully see-through must be skipped or drawn without that layer.
 * The CSS engine normalizes "transparent" to #00000000 (and computed styles
 * can therefore hand us 8-digit hex colors), which without this check used to
 * be read as opaque black.
 */
export function isTransparentColor(color: string | null | undefined): boolean {
  if (!color) return true;
  const value = String(color).trim().toLowerCase();
  if (value === "transparent" || value === "none") return true;
  const hex = /^#([0-9a-f]{3,8})$/.exec(value);
  if (hex) {
    const digits = hex[1];
    if (digits.length === 4) return digits[3] === "0";
    if (digits.length === 8) return digits.slice(6) === "00";
    return false;
  }
  const rgba = /^rgba?\(([^)]+)\)$/.exec(value);
  if (rgba) {
    const parts = rgba[1].split(/[\s,\/]+/).filter(Boolean);
    if (parts.length >= 4) {
      const alpha = parts[3].endsWith("%") ? Number.parseFloat(parts[3]) / 100 : Number.parseFloat(parts[3]);
      return Number.isFinite(alpha) && alpha <= 0;
    }
  }
  return false;
}

function clampOpacity(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * Paint-stage motion matrix for a node: translate(x, y) plus rotate/scale
 * around the node's transform-origin, in window paint coordinates. Undefined
 * when every motion value is at its default.
 */
function motionNodeTransform(node: LayoutNode, scrollY: number, motion: MotionValues | null): TransformMatrix | undefined {
  if (!motion) return undefined;
  const { x, y, scale, scaleX, scaleY, rotate } = motion;
  if (x === 0 && y === 0 && scale === 1 && scaleX === 1 && scaleY === 1 && rotate === 0) return undefined;
  const origin = parseTransformOrigin(node.transformOrigin, node.width, node.height);
  const pivotX = node.x + origin.x;
  const pivotY = node.y - scrollY + origin.y;
  const linear = multiplyTransform(rotateMatrix(rotate), scaleMatrix(scale * scaleX, scale * scaleY));
  return multiplyTransform(
    translateMatrix(pivotX, pivotY),
    multiplyTransform(translateMatrix(x, y), multiplyTransform(linear, translateMatrix(-pivotX, -pivotY)))
  );
}

/**
 * Own paint matrix for a node: the parsed local transform pivoted around the
 * node's transform-origin, expressed in window paint coordinates (after
 * subtracting the scroll offset that moves the node up), with any paint-stage
 * motion values applied on top in window space. Undefined when the node has
 * no (or an invalid/identity) transform and no motion values.
 */
function ownNodeTransform(node: LayoutNode, scrollY: number, motion: MotionValues | null = null): TransformMatrix | undefined {
  const motionMatrix = motionNodeTransform(node, scrollY, motion);
  let own: TransformMatrix | undefined;
  const value = node.transform;
  if (value !== undefined && value !== null && value !== "") {
    const parsed = parseTransform(value, { width: node.width, height: node.height });
    if (parsed === null) {
      reportInvalidTransform(value);
    } else if (!isIdentityTransform(parsed)) {
      const origin = parseTransformOrigin(node.transformOrigin, node.width, node.height);
      const pivotX = node.x + origin.x;
      const pivotY = node.y - scrollY + origin.y;
      own = multiplyTransform(
        translateMatrix(pivotX, pivotY),
        multiplyTransform(parsed, translateMatrix(-pivotX, -pivotY))
      );
    }
  }
  if (motionMatrix && own) return multiplyTransform(motionMatrix, own);
  return motionMatrix ?? own;
}

/**
 * Shortens a line to fit maxWidth, ending with "..." when content is cut. The
 * bitmap text font is ASCII, so three dots stand in for the CSS ellipsis.
 */
function ellipsizeLine(
  line: string,
  maxWidth: number,
  fontSize: number,
  force = false,
  fontFamily?: string,
  fontWeight?: number
): string {
  const dots = "...";
  const dotsWidth = measureText(dots, fontSize, fontFamily, fontWeight);
  if (maxWidth <= 0) return line;
  const lineWidth = measureText(line, fontSize, fontFamily, fontWeight);
  if (!force && lineWidth <= maxWidth) return line;
  if (dotsWidth > maxWidth) return "";
  // force (height clamp) adds the ellipsis even when the last visible line
  // would fit horizontally, because later lines are hidden.
  if (lineWidth + dotsWidth <= maxWidth) return line + dots;
  let low = 0;
  let high = line.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measureText(line.slice(0, mid), fontSize, fontFamily, fontWeight) + dotsWidth <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return line.slice(0, low).trimEnd() + dots;
}

function paintText(
  node: LayoutNode,
  commands: PaintCommand[],
  y: number,
  transform?: TransformMatrix,
  opacity: number = 1
): void {
  const text = node.text ?? "";
  if (!text.length) return;
  const tf: { transform?: TransformMatrix; opacity?: number } = {};
  if (transform) tf.transform = transform;
  if (opacity < 0.999) tf.opacity = opacity;

  const fontSize = node.fontSize ?? 16;
  const fontFamily = node.fontFamily;
  const fontWeight = node.fontWeight;
  // Keep the command shape unchanged when no font was inherited.
  const font: { fontFamily?: string; fontWeight?: number } = {};
  if (fontFamily) font.fontFamily = fontFamily;
  if (fontWeight) font.fontWeight = fontWeight;
  const lineHeight = fontSize * 1.4;
  const firstLineY = y + (node.height - lineHeight) / 2;
  // text-overflow: ellipsis clips lines wider than the box (and lines that do
  // not fit the box height) to an ellipsis; other values leave lines intact.
  const rawLines = text.split("\n");
  let lines = rawLines;
  if (node.textOverflow === "ellipsis") {
    const maxVisible = Math.max(1, Math.floor((node.height + 1) / lineHeight));
    const overflowLines = rawLines.length > maxVisible;
    const visible = overflowLines ? rawLines.slice(0, maxVisible) : rawLines;
    const width = node.width;
    lines = visible.map((line, index) => {
      if (width > 0 && measureText(line, fontSize, fontFamily, fontWeight) > width) {
        return ellipsizeLine(line, width, fontSize, false, fontFamily, fontWeight);
      }
      if (overflowLines && index === visible.length - 1) {
        return ellipsizeLine(line, width, fontSize, true, fontFamily, fontWeight);
      }
      return line;
    });
  }
  const selectionStart = node.selectionStart;
  const selectionEnd = node.selectionEnd;
  const hasSelection = selectionStart !== undefined &&
    selectionEnd !== undefined && selectionEnd > selectionStart;
  const start = hasSelection ? Math.max(0, Math.min(text.length, selectionStart)) : 0;
  const end = hasSelection ? Math.max(start, Math.min(text.length, selectionEnd)) : 0;
  const caret = node.caretPosition === undefined
    ? undefined
    : Math.max(0, Math.min(text.length, node.caretPosition));
  const normalColor = node.color ?? DEFAULT_TEXT_COLOR;

  let offset = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    const lineStart = offset;
    const lineEnd = lineStart + line.length;
    const lineY = firstLineY + lineIndex * lineHeight;
    let textX = node.x;

    if (node.textAlign === "center") {
      textX += Math.max(0, (node.width - measureText(line, fontSize, fontFamily, fontWeight)) / 2);
    } else if (node.textAlign === "right") {
      textX += Math.max(0, node.width - measureText(line, fontSize, fontFamily, fontWeight));
    }

    const selectionLineStart = Math.max(lineStart, start);
    const selectionLineEnd = Math.min(lineEnd, end);
    const hasLineSelection = hasSelection && selectionLineEnd > selectionLineStart;
    const includesNewline = hasSelection && lineIndex < lines.length - 1 &&
      end > lineEnd && start <= lineEnd;

    if (hasLineSelection) {
      const localStart = Math.min(selectionLineStart - lineStart, line.length);
      const localEnd = Math.min(selectionLineEnd - lineStart, line.length);
      const before = line.slice(0, localStart);
      const selected = line.slice(localStart, Math.max(localStart, localEnd));
      const after = line.slice(Math.max(localStart, localEnd));
      const beforeWidth = measureText(before, fontSize, fontFamily, fontWeight);
      const selectedWidth = measureText(selected, fontSize, fontFamily, fontWeight);
      commands.push({
        type: "rect",
        x: textX + beforeWidth,
        y: lineY - Math.max(1, fontSize * 0.12),
        width: Math.max(1, selectedWidth + (includesNewline ? Math.max(3, fontSize * 0.25) : 0)),
        height: lineHeight,
        color: SELECTION_COLOR,
        ...tf,
      });
      if (before) commands.push({ type: "text", x: textX, y: lineY, text: before, fontSize, color: normalColor, ...font, ...tf });
      if (selected) commands.push({ type: "text", x: textX + beforeWidth, y: lineY, text: selected, fontSize, color: SELECTION_TEXT_COLOR, ...font, ...tf });
      if (after) commands.push({ type: "text", x: textX + beforeWidth + selectedWidth, y: lineY, text: after, fontSize, color: normalColor, ...font, ...tf });
    } else {
      if (line) {
        commands.push({
          type: "text",
          x: textX,
          y: lineY,
          text: line,
          fontSize,
          color: normalColor,
          maxWidth: node.width,
          ...font,
          ...tf,
        });
      }
      if (includesNewline) {
        const lineWidth = measureText(line, fontSize, fontFamily, fontWeight);
        commands.push({
          type: "rect",
          x: textX + lineWidth,
          y: lineY - Math.max(1, fontSize * 0.12),
          width: Math.max(3, fontSize * 0.25),
          height: lineHeight,
          color: SELECTION_COLOR,
          ...tf,
        });
      }
    }

    if (!hasSelection && caret !== undefined && caret >= lineStart && caret <= lineEnd) {
      const localCaret = caret - lineStart;
      const caretX = textX + measureText(line.slice(0, localCaret), fontSize, fontFamily, fontWeight);
      commands.push({
        type: "rect",
        x: caretX,
        y: lineY - 1,
        width: 1,
        height: lineHeight + 2,
        color: normalColor,
        ...tf,
      });
    }

    offset = lineEnd + 1;
  }
}

function paintNode(
  node: LayoutNode,
  commands: PaintCommand[],
  scrollY: number,
  viewportH: number,
  clip?: PaintClip,
  parentTransform?: TransformMatrix,
  parentOpacity: number = 1,
  now: number = motionNow()
): void {
  // Paint-stage motion (opacity/transform) is sampled once per pass; node
  // opacity and inherited ancestor opacity multiply into every command below.
  const motion = getMotionValues(node.path, now);
  const opacity = clampOpacity(parentOpacity * (node.opacity ?? 1) * (motion?.opacity ?? 1));
  if (opacity <= 0.001) return;
  const y = node.y - scrollY;
  const clipsChildren = node.overflow === "hidden" || node.overflow === "auto" || node.overflow === "scroll";

  // The node's own transform is pivoted around its transform-origin, then
  // composed with every ancestor transform. Children inherit the composed
  // matrix so nested transforms multiply like nested DOM elements.
  const own = ownNodeTransform(node, scrollY, motion);
  const combined = own
    ? (parentTransform ? multiplyTransform(parentTransform, own) : own)
    : parentTransform;
  const transform = combined && !isIdentityTransform(combined) ? combined : undefined;
  const tf: { transform?: TransformMatrix; opacity?: number } = {};
  if (transform) tf.transform = transform;
  if (opacity < 0.999) tf.opacity = opacity;

  // With a transform the painted box is no longer its layout box: culling and
  // the container clip use the transformed bounding box instead. The native
  // backends still apply the clip before the matrix, so a rotated container
  // clips its children to this axis-aligned box (with its corner radius
  // scaled by the transform's area factor as an approximation).
  const bounds = transform
    ? transformRectBounds(transform, node.x, y, node.width, node.height)
    : { x: node.x, y, width: node.width, height: node.height };
  const top = bounds.y;
  const bottom = top + bounds.height;
  const determinant = transform ? transform.a * transform.d - transform.b * transform.c : 1;
  const radiusScale = transform ? Math.sqrt(Math.abs(determinant)) : 1;

  // A clipping container hides its children outside its own box, so an empty
  // or off-screen clip rectangle culls the whole subtree. A non-clipping box
  // must NOT cull its children, though: its own box can scroll out of the
  // window while overflowing children (e.g. the pinned app root, sized to the
  // window height, with a taller page inside) are still on screen.
  let nextClip = clip;
  if (clipsChildren) {
    const ownClip = makeClip(bounds.x, bounds.y, bounds.width, bounds.height, (node.borderRadius ?? 0) * radiusScale);
    nextClip = clip ? intersectClips(clip, ownClip) : ownClip;
    if (nextClip.w <= 0 || nextClip.h <= 0) return;
    if (nextClip.y >= viewportH || nextClip.y + nextClip.h <= 0) return;
  }

  const effectiveClip = clip ?? { x: 0, y: 0, w: 99999, h: viewportH };
  const visible = bottom > 0 && top < viewportH &&
    bottom >= effectiveClip.y && top <= effectiveClip.y + effectiveClip.h;

  // CSS paints outer shadows behind the box and inset shadows above the
  // background/border but below the element's content. The first authored
  // shadow is on top, so emit each group in reverse order.
  const currentColor = parseCssColor(node.color ?? DEFAULT_TEXT_COLOR) ?? { r: 0, g: 0, b: 0, a: 255 };
  const boxShadows = visible && node.visibility !== "hidden"
    ? parseBoxShadow(node.boxShadow, currentColor)
    : [];
  const shadowCommand = (shadow: BoxShadow): PaintCommand => ({
    type: "shadow",
    x: node.x, y, width: node.width, height: node.height,
    radius: node.borderRadius ?? 0,
    color: colorToHex8(shadow.color),
    blur: shadow.blur, offsetX: shadow.offsetX, offsetY: shadow.offsetY,
    spread: shadow.spread, inset: shadow.inset, ...tf,
  });
  for (let i = boxShadows.length - 1; i >= 0; i--) {
    if (!boxShadows[i].inset) commands.push(shadowCommand(boxShadows[i]));
  }

  if (visible && node.visibility !== "hidden" && node.type === "img" && node.imageSrc) {
    const path = getCachedImagePath(node.imageSrc);
    if (path) {
      const imageRadius = clampClipRadius(node.borderRadius ?? 0, node.width, node.height);
      const fit = node.imageFit ?? "stretch";
      const info = fit === "stretch" ? null : getImageInfo(path);
      let drawX = node.x, drawY = y, drawW = node.width, drawH = node.height;
      let cropToBox = false;
      if (info && info.width > 0 && info.height > 0 && fit !== "stretch") {
        let scale = 1;
        if (fit === "contain") scale = Math.min(node.width / info.width, node.height / info.height);
        else if (fit === "cover") scale = Math.max(node.width / info.width, node.height / info.height);
        else if (fit === "scale-down") scale = Math.min(1, node.width / info.width, node.height / info.height);
        // "none" and "center" keep the intrinsic size.
        drawW = info.width * scale;
        drawH = info.height * scale;
        drawX = node.x + (node.width - drawW) / 2;
        drawY = y + (node.height - drawH) / 2;
        cropToBox = fit === "cover" || drawX < node.x || drawY < y || drawX + drawW > node.x + node.width || drawY + drawH > y + node.height;
      }
      const image: PaintCommand = { type: "image", x: drawX, y: drawY, width: drawW, height: drawH, path, ...tf };
      if ((imageRadius > 0 || cropToBox) && !transform) {
        // Rounded/cropped images use a temporary clip intersected with the
        // surrounding clip, then restore that surrounding clip (or clear the
        // clip when there is none, e.g. command lists painted without a
        // viewport clip). A transformed image skips its own rounded clip:
        // clips are axis-aligned, so an unrotated rounded box would cut a
        // rotated image incorrectly. An ancestor rounded clip still applies.
        const ownImageClip = makeClip(node.x, y, node.width, node.height, cropToBox ? imageRadius : imageRadius);
        const imageClip = clip ? intersectClips(clip, ownImageClip) : ownImageClip;
        if (imageClip.w > 0 && imageClip.h > 0) {
          commands.push(clipCommand(imageClip));
          commands.push(image);
          commands.push(clipCommand(clip ?? NO_CLIP));
        }
      } else {
        commands.push(image);
      }
    }
  }

  if (visible && node.visibility !== "hidden" && node.backgroundGradient) {
    commands.push({ type: "gradient", x: node.x, y, width: node.width, height: node.height, from: node.backgroundGradient.from, to: node.backgroundGradient.to, direction: node.backgroundGradient.direction ?? "vertical", ...tf });
  } else if (visible && node.visibility !== "hidden") {
    // Fill and border are independent: transparent fills must not paint black,
    // transparent borders must not paint black outlines, and a rounded box
    // with only a border (outline badge, today/focused day, ring) still needs
    // a roundrect command. The native renderer maps transparent fill/border
    // to its no-paint sentinel.
    const hasFill = !isTransparentColor(node.background);
    const borderWidth = node.borderWidth ?? 0;
    const hasBorder = borderWidth > 0 && !isTransparentColor(node.borderColor);
    if (hasFill || hasBorder) {
      const radius = node.borderRadius ?? 0;
      if (radius > 0 || hasBorder) {
        commands.push({
          type: "roundrect", x: node.x, y, width: node.width, height: node.height,
          color: hasFill ? node.background! : "transparent", radius,
          borderWidth: hasBorder ? borderWidth : 0,
          borderColor: hasBorder ? node.borderColor! : "transparent",
          ...tf,
        });
      } else {
        commands.push({ type: "rect", x: node.x, y, width: node.width, height: node.height, color: node.background!, ...tf });
      }
    }
  }

  if (visible && node.visibility !== "hidden" && node.type === "button" && !node.background) {
    commands.push({ type: "rect", x: node.x, y, width: node.width, height: node.height, color: DEFAULT_BUTTON_COLOR, ...tf });
  }

  for (let i = boxShadows.length - 1; i >= 0; i--) {
    if (boxShadows[i].inset) commands.push(shadowCommand(boxShadows[i]));
  }

  if (visible && node.visibility !== "hidden" && node.text !== undefined) paintText(node, commands, y, transform, opacity);

  if (clipsChildren && nextClip) {
    commands.push(clipCommand(nextClip));
  }
  const childScrollY = scrollY + (node.scrollId ? getScrollContainerY(node.scrollId) : 0);
  // Overlay children are painted in the root overlay pass after all normal
  // content, so skip them here to keep one consistent stacking order.
  for (const child of node.children) {
    if (!isOverlayNode(child)) paintNode(child, commands, childScrollY, viewportH, nextClip, transform, opacity, now);
  }
  if (visible && node.scrollId && (node.overflow === "auto" || node.overflow === "scroll")) {
    const localScrollbar = computeScrollContainerScrollbar(node.scrollId, node.x, y, node.width, node.height, node.overflow === "scroll");
    if (localScrollbar.visible) {
      const colors = getScrollbarStyle();
      commands.push({ type: "rect", x: localScrollbar.trackX, y: localScrollbar.trackY, width: localScrollbar.trackW, height: localScrollbar.trackH, color: colors.trackColor, ...tf });
      commands.push({ type: "rect", x: localScrollbar.thumbX, y: localScrollbar.thumbY, width: localScrollbar.thumbW, height: localScrollbar.thumbH, color: isThumbActive() ? colors.thumbHoverColor : colors.thumbColor, ...tf });
    }
  }
  if (clipsChildren) {
    // Always restore: without a parent clip this clears the clip for whatever
    // is painted after the container (a zero-sized clip means "no clip").
    commands.push(clipCommand(clip ?? NO_CLIP));
  }

  // Central focus ring: painted last so it sits above the node's own content
  // (and above the node's overflow clip), configurable per app through
  // configureAccessibility({ focus: { ring: ... } }).
  if (visible && node.visibility !== "hidden" && node.id && node.id === getFocusedId()) {
    const ring = getFocusConfig().ring;
    if (ring.style !== "none" && ring.width > 0 &&
      (ring.visible === "always" || (ring.visible === "keyboard" && isFocusVisible()))) {
      if (ring.style === "underline") {
        commands.push({
          type: "rect", x: node.x, y: y + node.height + ring.offset,
          width: node.width, height: ring.width, color: ring.color, ...tf,
        });
      } else {
        const grow = ring.offset + ring.width;
        const baseRadius = ring.radius === "auto" ? (node.borderRadius ?? 0) : ring.radius;
        commands.push({
          type: "roundrect", x: node.x - grow, y: y - grow,
          width: node.width + grow * 2, height: node.height + grow * 2,
          color: "transparent", radius: baseRadius > 0 ? baseRadius + grow : grow,
          borderWidth: ring.width, borderColor: ring.color, ...tf,
        });
      }
    }
  }
}

export function createPaintCommands(
  nodes: LayoutNode[],
  viewportW: number = 0,
  viewportH: number = 0,
  scrollY: number = getScrollY()
): PaintCommand[] {
  const commands: PaintCommand[] = [];
  const now = motionNow();
  const scrollbar = viewportW > 0 && viewportH > 0
    ? computeScrollbar(viewportW, viewportH)
    : undefined;

  // The root's background acts as the window canvas: the app root is pinned
  // to the window height and scrolls with the page, so painting only its box
  // would leave the trailing band (or the whole window once scrollY passes
  // the root height) unpainted, showing the native clear color. Fill the
  // whole viewport, including the scrollbar gutter, before the content clip.
  if (viewportW > 0 && viewportH > 0) {
    for (const node of nodes) {
      if (isOverlayNode(node) || node.visibility === "hidden") continue;
      if ((node.borderRadius ?? 0) > 0 || (node.borderWidth ?? 0) > 0) continue;
      const rootMotion = getMotionValues(node.path, now);
      const rootOpacity = clampOpacity((node.opacity ?? 1) * (rootMotion?.opacity ?? 1));
      if (rootOpacity <= 0.001) continue;
      const rootTf = rootOpacity < 0.999 ? { opacity: rootOpacity } : {};
      if (node.backgroundGradient) {
        commands.push({
          type: "gradient", x: 0, y: 0, width: viewportW, height: viewportH,
          from: node.backgroundGradient.from, to: node.backgroundGradient.to,
          direction: node.backgroundGradient.direction ?? "vertical", ...rootTf,
        });
        break;
      }
      if (!isTransparentColor(node.background)) {
        commands.push({ type: "rect", x: 0, y: 0, width: viewportW, height: viewportH, color: node.background!, ...rootTf });
        break;
      }
    }
  }

  // Reserve the scrollbar gutter so content cannot paint underneath it.
  const contentRight = scrollbar?.visible
    ? Math.max(0, scrollbar.trackX - getScrollbarStyle().inset)
    : viewportW;
  if (viewportW > 0 && viewportH > 0) {
    commands.push({ type: "clip", x: 0, y: 0, width: contentRight, height: viewportH });
  }

  const contentClip = viewportW > 0 && viewportH > 0
    ? { x: 0, y: 0, w: contentRight, h: viewportH }
    : undefined;
  for (const node of nodes) {
    if (!isOverlayNode(node)) paintNode(node, commands, scrollY, viewportH, contentClip, undefined, 1, now);
  }

  // Floating layers (positioned + zIndex > 0): collect across the whole tree
  // and paint in z-index order, ignoring ancestor overflow clips but keeping
  // the viewport clip. Stable order keeps equal z-index layers in tree order.
  // Ancestor transforms and opacity still apply to a floating layer, as in CSS.
  const overlays: Array<{ node: LayoutNode; scrollY: number; transform?: TransformMatrix; opacity: number; order: number }> = [];
  const collectOverlays = (items: LayoutNode[], parentScrollY: number, parentOpacity: number, parentTransform?: TransformMatrix) => {
    for (const item of items) {
      const motion = getMotionValues(item.path, now);
      const own = ownNodeTransform(item, parentScrollY, motion);
      const combined = own
        ? (parentTransform ? multiplyTransform(parentTransform, own) : own)
        : parentTransform;
      const effective = combined && !isIdentityTransform(combined) ? combined : undefined;
      // Fixed layers are anchored to the viewport, so ancestor page scroll does not move them.
      const baseScrollY = item.position === "fixed" ? 0 : parentScrollY;
      if (isOverlayNode(item)) {
        overlays.push({ node: item, scrollY: baseScrollY, transform: parentTransform, opacity: parentOpacity, order: overlays.length });
      }
      const childOpacity = clampOpacity(parentOpacity * (item.opacity ?? 1) * (motion?.opacity ?? 1));
      const childScrollY = baseScrollY + (item.scrollId ? getScrollContainerY(item.scrollId) : 0);
      collectOverlays(item.children, childScrollY, childOpacity, effective);
    }
  };
  collectOverlays(nodes, scrollY, 1);
  overlays.sort((a, b) => ((a.node.zIndex ?? 0) - (b.node.zIndex ?? 0)) || (a.order - b.order));
  for (const overlay of overlays) {
    paintNode(overlay.node, commands, overlay.scrollY, viewportH, contentClip, overlay.transform, overlay.opacity, now);
  }

  if (viewportW > 0 && viewportH > 0) {
    // Restore the full window clip before drawing the scrollbar itself.
    commands.push({ type: "clip", x: 0, y: 0, width: viewportW, height: viewportH });
    const sb = scrollbar!;
    if (sb.visible) {
      const s = getScrollbarStyle();
      commands.push({ type: "rect", x: sb.trackX, y: sb.trackY, width: sb.trackW, height: sb.trackH, color: s.trackColor });
      commands.push({
        type: "rect", x: sb.thumbX, y: sb.thumbY, width: sb.thumbW, height: sb.thumbH,
        color: isThumbActive() ? s.thumbHoverColor : s.thumbColor,
      });
    }
  }
  return commands;
}