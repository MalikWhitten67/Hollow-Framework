/**
 * Error overlay: what the window shows when rendering the app throws.
 *
 * Before this existed, an exception while rendering left the window blank and
 * the error only went to stderr (which a production Windows exe does not
 * have). The overlay is painted with the same primitives as normal content,
 * does not depend on the app's component tree, and disappears as soon as a
 * later render succeeds (for example after a timer or input event changes the
 * state that caused the error).
 */
import type { PaintCommand } from "./paint";
import { measureText } from "./measure";
import { normalizeStack } from "./stack-trace";

export const ERROR_OVERLAY_TITLE = "Hollow runtime error";
export const ERROR_OVERLAY_HINT = "The window recovers on the next successful render.";

export interface ErrorDetails {
  message: string;
  stack: string;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Turns any thrown value into a message and a readable stack-like block of text. */
export function describeError(error: unknown): ErrorDetails {
  if (error instanceof Error) {
    const name = error.name || "Error";
    const message = error.message ? `${name}: ${error.message}` : name;
    const stack = error.stack
      ? normalizeStack(error.stack, { hideInternalFrames: true })
      : message;
    return { message, stack };
  }
  if (typeof error === "object" && error !== null) {
    let compact = "";
    try {
      compact = JSON.stringify(error) ?? "";
    } catch {
      compact = "";
    }
    const text = safeStringify(error);
    const message = compact || text.replace(/\s+/g, " ").trim();
    return { message: message || "Unknown error", stack: normalizeStack(text, { hideInternalFrames: true }) };
  }
  return { message: String(error), stack: String(error) };
}

/** Word-wraps text to maxWidth using the runtime's text measurement. */
export function wrapOverlayLines(text: string, maxWidth: number, fontSize: number): string[] {
  const lines: string[] = [];
  if (maxWidth <= fontSize) return [text];
  for (const paragraph of text.split("\n")) {
    if (!paragraph.length) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const token of paragraph.split(/(\s+)/)) {
      if (!token) continue;
      const candidate = line + token;
      if (line.trim().length > 0 && measureText(candidate, fontSize) > maxWidth) {
        lines.push(line.replace(/\s+$/, ""));
        line = token.replace(/^\s+/, "");
      } else {
        line = candidate;
      }
      // Hard-break tokens that are wider than a whole line (long URLs, paths).
      while (line.length > 1 && measureText(line, fontSize) > maxWidth) {
        let cut = line.length - 1;
        while (cut > 1 && measureText(line.slice(0, cut), fontSize) > maxWidth) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line.replace(/\s+$/, ""));
  }
  return lines;
}

/**
 * Builds the paint commands for the full-window error screen. Only rects and
 * text are used, so it works on every backend, including the software
 * renderer on Android.
 */
export function createErrorOverlayCommands(error: unknown, width: number, height: number): PaintCommand[] {
  const commands: PaintCommand[] = [];
  if (width <= 0 || height <= 0) return commands;
  const details = describeError(error);

  commands.push({ type: "rect", x: 0, y: 0, width, height, color: "#2a0d10" });
  commands.push({ type: "rect", x: 0, y: 0, width, height: 44, color: "#7f1d1d" });
  commands.push({ type: "text", x: 16, y: 11, text: ERROR_OVERLAY_TITLE, fontSize: 18, color: "#fff5f5", maxWidth: width - 32 });

  const pad = 16;
  const innerWidth = Math.max(80, width - pad * 2);
  let y = 56;
  const bottom = height - 10;

  const messageLines = wrapOverlayLines(details.message, innerWidth, 15);
  for (const line of messageLines) {
    if (y + 20 > bottom) break;
    commands.push({ type: "text", x: pad, y, text: line, fontSize: 15, color: "#ffd7d7", maxWidth: innerWidth });
    y += 21;
  }
  y += 6;

  const stackLines = wrapOverlayLines(details.stack, innerWidth, 12);
  for (const line of stackLines) {
    if (y + 15 > bottom) break;
    commands.push({ type: "text", x: pad, y, text: line, fontSize: 12, color: "#f0b4b4", maxWidth: innerWidth });
    y += 16;
  }

  const hintWidth = measureText(ERROR_OVERLAY_HINT, 12) + 16;
  if (height > 60) {
    commands.push({ type: "rect", x: 0, y: height - 26, width, height: 26, color: "#1c0709" });
    commands.push({
      type: "text",
      x: Math.max(pad, width - hintWidth - pad),
      y: height - 20,
      text: ERROR_OVERLAY_HINT,
      fontSize: 12,
      color: "#d9a3a3",
      maxWidth: width - pad * 2,
    });
  }
  return commands;
}
