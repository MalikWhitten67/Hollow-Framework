import { isTransparentColor, type PaintCommand } from "./paint";
import type { HollowNative } from "./host";
import { reportDiagnostic } from "./devtools";
import { parseMediaFrameId } from "./media-frame";
import { isIdentityTransform } from "./transform";
import { colorToArgb, parseCssColor } from "./shadow";
import { getDefaultFontStack, getDefaultFontWeight } from "./fonts";

/** Must match HOLLOW_COLOR_NONE in Core/hollow.h (-1 as a signed 32-bit int). */
const NO_COLOR = -1;

interface ParsedPaintColor {
  /** Native color: legacy 0xRRGGBB when fully opaque, signed ARGB when translucent. */
  color: number;
  /** Combined alpha byte (0..255) including the command opacity. */
  alpha: number;
}

/**
 * Parses a command color and folds in the command's paint-stage opacity.
 * Opaque colors stay legacy 0xRRGGBB (so existing backends and tests see the
 * same values); translucent colors carry their alpha in the high byte. The
 * native backends treat a zero high byte as legacy opaque, so fully
 * transparent colors are reported through alpha (callers skip them).
 */
function parseColorValue(hex: string, opacity: number = 1): ParsedPaintColor {
  const value = String(hex ?? "").trim().toLowerCase();
  const named: Record<string, string> = {
    transparent: "rgba(0,0,0,0)",
    black: "#000000", white: "#ffffff", gray: "#808080", grey: "#808080",
    red: "#ff0000", green: "#008000", blue: "#0000ff", yellow: "#ffff00",
  };
  const normalized = named[value] ?? value;
  let r = 0, g = 0, b = 0, sourceAlpha = 1;
  const rgba = /^rgba?\(([^)]+)\)$/.exec(normalized);
  if (rgba) {
    const raw = rgba[1].split(/[\s,\/]+/).filter(Boolean);
    const parts = raw.slice(0, 3).map(part => part.endsWith("%")
      ? Math.round(Number.parseFloat(part) * 2.55)
      : Number.parseFloat(part));
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      r = Math.max(0, Math.min(255, parts[0]));
      g = Math.max(0, Math.min(255, parts[1]));
      b = Math.max(0, Math.min(255, parts[2]));
      if (raw.length >= 4) {
        const alphaPart = raw[3];
        const parsedAlpha = alphaPart.endsWith("%") ? Number.parseFloat(alphaPart) / 100 : Number.parseFloat(alphaPart);
        if (Number.isFinite(parsedAlpha)) sourceAlpha = Math.max(0, Math.min(1, parsedAlpha));
      }
    }
  } else {
    const color = normalized.startsWith("#") ? normalized.slice(1) : normalized;
    const expanded = color.length === 3 || color.length === 4 ? color.split("").map(c => c + c).join("") : color;
    const parsed = Number.parseInt(expanded.slice(0, 6), 16);
    if (Number.isFinite(parsed)) {
      r = (parsed >> 16) & 255;
      g = (parsed >> 8) & 255;
      b = parsed & 255;
      if (expanded.length >= 8) {
        const aa = Number.parseInt(expanded.slice(6, 8), 16);
        if (Number.isFinite(aa)) sourceAlpha = aa / 255;
      }
    }
  }
  const alpha = Math.max(0, Math.min(255, Math.round(sourceAlpha * Math.max(0, Math.min(1, opacity)) * 255)));
  const rgb = ((r & 255) << 16) | ((g & 255) << 8) | (b & 255);
  if (alpha >= 255) return { color: rgb >>> 0, alpha: 255 };
  if (alpha <= 0) return { color: rgb >>> 0, alpha: 0 };
  return { color: ((alpha << 24) | rgb) | 0, alpha };
}

/** Fully transparent gradient stops become alpha 1: native zero bytes read as legacy opaque. */
function gradientStopColor(hex: string, opacity: number = 1): number {
  const parsed = parseColorValue(hex, opacity);
  if (parsed.alpha > 0) return parsed.color;
  return ((1 << 24) | (parsed.color & 0xffffff)) | 0;
}

export function createNativeRenderer(native: HollowNative) {
  const s = native;

  return {
    render(
      commands: PaintCommand[],
      viewportW: number,
      viewportH: number,
      dirty?: { x: number; y: number; w: number; h: number }
    ) {
      s.hollow_clear_commands();
      if (viewportW > 0 && viewportH > 0) {
        s.hollow_set_clip(0, 0, viewportW, viewportH);
      }

      for (const cmd of commands) {
        // A paint-stage transform applies only to the primitive being drawn;
        // the matrix is reset immediately afterwards so clips, subsequent
        // commands and the scrollbar stay in plain window coordinates.
        const matrix = cmd.type === "clip" ? undefined : cmd.transform;
        const transformed = matrix !== undefined && !isIdentityTransform(matrix);
        if (transformed) {
          s.hollow_set_transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
        }

        const commandOpacity = cmd.type === "clip" ? 1 : (cmd.opacity ?? 1);

        if (cmd.type === "image") {
          const mediaId = parseMediaFrameId(cmd.path);
          if (mediaId !== null) {
            // Native video surface: queue a media draw command for the latest
            // decoded frame. Transforms and alpha are not supported for video surfaces.
            if (!transformed) {
              s.hollow_media_draw(mediaId, Math.round(cmd.x), Math.round(cmd.y), Math.round(cmd.width), Math.round(cmd.height));
            }
          } else {
            // Alpha for file images is smuggled as a control-char suffix; the
            // shared core strips it and stores the alpha byte on the command.
            const imageAlpha = Math.round(Math.max(0.02, Math.min(1, commandOpacity)) * 255);
            const imagePath = commandOpacity < 0.999 ? cmd.path + "\x1F" + String(Math.min(255, Math.max(1, imageAlpha))) : cmd.path;
            s.hollow_draw_image_file(Math.round(cmd.x), Math.round(cmd.y), Math.round(cmd.width), Math.round(cmd.height), imagePath);
          }
        } else if (cmd.type === "clip") {
          const radius = Math.round(cmd.radius ?? 0);
          if (radius > 0) {
            s.hollow_set_clip_round_rect(
              Math.round(cmd.x), Math.round(cmd.y),
              Math.round(cmd.width), Math.round(cmd.height), radius
            );
          } else {
            s.hollow_set_clip(
              Math.round(cmd.x), Math.round(cmd.y),
              Math.round(cmd.width), Math.round(cmd.height)
            );
          }
        } else if (cmd.type === "rect") {
          const fill = parseColorValue(cmd.color, commandOpacity);
          if (fill.alpha > 0) {
            s.hollow_fill_rect(
              Math.round(cmd.x), Math.round(cmd.y),
              Math.round(cmd.width), Math.round(cmd.height),
              fill.color
            );
          }
        } else if (cmd.type === "text") {
          if (typeof cmd.text !== "string") {
            reportDiagnostic("warn", "paint", "Invalid text command: " + String(cmd.text));
            console.warn("Invalid text command:", cmd.text);
          } else {
            const textColor = parseColorValue(cmd.color, commandOpacity);
            if (textColor.alpha > 0) {
              s.hollow_set_font_family(
                cmd.fontFamily ?? getDefaultFontStack(),
                cmd.fontWeight ?? getDefaultFontWeight()
              );
              s.hollow_draw_text(
                Math.round(cmd.x), Math.round(cmd.y), cmd.text,
                Math.round(cmd.fontSize), textColor.color,
                cmd.maxWidth ? Math.round(cmd.maxWidth) : 0
              );
            }
          }
        } else if (cmd.type === "gradient") {
          const from = parseColorValue(cmd.from, commandOpacity);
          const to = parseColorValue(cmd.to, commandOpacity);
          if (from.alpha > 0 || to.alpha > 0) {
            s.hollow_fill_gradient_rect(
              Math.round(cmd.x), Math.round(cmd.y), Math.round(cmd.width), Math.round(cmd.height),
              gradientStopColor(cmd.from, commandOpacity), gradientStopColor(cmd.to, commandOpacity),
              cmd.direction === "vertical" ? 1 : 0
            );
          }
        } else if (cmd.type === "shadow") {
          const rgba = parseCssColor(cmd.color);
          const shadowAlpha = rgba ? Math.round(rgba.a * commandOpacity) : 0;
          if (rgba && shadowAlpha > 0) {
            s.hollow_fill_shadow(
              Math.round(cmd.x), Math.round(cmd.y),
              Math.round(cmd.width), Math.round(cmd.height),
              Math.round(cmd.radius),
              colorToArgb({ ...rgba, a: Math.max(1, Math.min(255, shadowAlpha)) }),
              Math.round(cmd.blur), Math.round(cmd.offsetX), Math.round(cmd.offsetY),
              Math.round(cmd.spread), cmd.inset ? 1 : 0
            );
          }
        } else if (cmd.type === "roundrect") {
          const fill = isTransparentColor(cmd.color) ? null : parseColorValue(cmd.color, commandOpacity);
          const border = cmd.borderWidth > 0 && !isTransparentColor(cmd.borderColor)
            ? parseColorValue(cmd.borderColor, commandOpacity)
            : null;
          const hasFill = !!fill && fill.alpha > 0;
          const hasBorder = !!border && border.alpha > 0;
          if (hasFill || hasBorder) {
            s.hollow_fill_round_rect(
              Math.round(cmd.x), Math.round(cmd.y),
              Math.round(cmd.width), Math.round(cmd.height),
              hasFill ? fill!.color : NO_COLOR,
              Math.round(cmd.radius),
              hasBorder ? Math.round(cmd.borderWidth) : 0,
              hasBorder ? border!.color : NO_COLOR
            );
          }
        }

        if (transformed) {
          s.hollow_set_transform(1, 0, 0, 1, 0, 0);
        }
      }

      if (viewportW > 0 && viewportH > 0) s.hollow_clear_clip();

      if (dirty) {
        s.hollow_request_redraw_rect(
          Math.round(dirty.x), Math.round(dirty.y),
          Math.round(dirty.w), Math.round(dirty.h)
        );
      } else {
        s.hollow_request_redraw();
      }
    },
  };
}
