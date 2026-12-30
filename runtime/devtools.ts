/**
 * Developer debugging tools.
 *
 * Small, dependency-free helpers for diagnosing a running Hollow app:
 *
 *   - Diagnostics: a deduplicated ring buffer of warnings/errors reported by
 *     the runtime (duplicate keys, invalid paint commands, render errors,
 *     error-boundary failures). Read them with getDiagnostics() or print them
 *     with formatDiagnostics() / formatDevToolsReport().
 *   - Frame stats: every rendered frame records render / layout / paint times,
 *     paint command and host node counts, and per-component render counts.
 *     Read them with getDevToolsStats().
 *   - Debug HUD: an optional window overlay (F3 toggles it, enabled with
 *     WindowOptions.devtools, on by default in dev mode) that paints the same
 *     stats in a corner panel. It is non-modal: the app keeps receiving input.
 *
 * Pure TypeScript: no native ABI changes and no paint primitives beyond opaque
 * rects and text, so it works on every backend including the QuickJS host.
 */
import type { PaintCommand } from "./paint";
import type { HollowInputEvent } from "./keyboard";
import { measureText } from "./measure";
import { wrapOverlayLines } from "./error-overlay";

/** Key that toggles the debug HUD in a window created with devtools: true. */
export const DEVTOOLS_TOGGLE_KEY = "F3";
/** Maximum number of distinct diagnostics kept in the ring buffer. */
export const MAX_DIAGNOSTICS = 100;

export type DiagnosticLevel = "info" | "warn" | "error";

export interface DiagnosticEntry {
  level: DiagnosticLevel;
  /** Subsystem that reported it ("render", "paint", "runtime", "boundary"). */
  source: string;
  message: string;
  /** How many times the same level + source + message was reported. */
  count: number;
  /** Date.now() of the most recent report. */
  time: number;
}

// --- Diagnostics ------------------------------------------------------------

let diagnostics: DiagnosticEntry[] = [];

/**
 * Records a diagnostic. Repeats of the same level + source + message bump the
 * existing entry's count (and move it to the end) instead of piling up, so a
 * per-frame problem does not flood the log.
 */
export function reportDiagnostic(level: DiagnosticLevel, source: string, message: string): void {
  const text = String(message);
  const existing = diagnostics.find(
    (entry) => entry.level === level && entry.source === source && entry.message === text
  );
  const now = Date.now();
  if (existing) {
    existing.count += 1;
    existing.time = now;
    diagnostics = diagnostics.filter((entry) => entry !== existing);
    diagnostics.push(existing);
    return;
  }
  diagnostics.push({ level, source, message: text, count: 1, time: now });
  if (diagnostics.length > MAX_DIAGNOSTICS) {
    diagnostics.splice(0, diagnostics.length - MAX_DIAGNOSTICS);
  }
}

/** A copy of the recorded diagnostics, oldest first. */
export function getDiagnostics(): DiagnosticEntry[] {
  return diagnostics.map((entry) => ({ ...entry }));
}

export function clearDiagnostics(): void {
  diagnostics = [];
}

/** Formats diagnostics as text lines: "[level] source (xN): message". */
export function formatDiagnostics(entries: readonly DiagnosticEntry[] = diagnostics): string {
  return entries
    .map((entry) => `[${entry.level}] ${entry.source}${entry.count > 1 ? ` (x${entry.count})` : ""}: ${entry.message}`)
    .join("\n");
}

// --- Frame stats ------------------------------------------------------------

const MAX_FRAME_SAMPLES = 120;

export interface FrameTimings {
  renderMs: number;
  layoutMs: number;
  paintMs: number;
  totalMs: number;
  /** Paint commands submitted for the frame (including overlays). */
  paintCommands: number;
  /** Host elements in the rendered tree. */
  hostNodes: number;
  /** Components whose render function ran for this frame (memo hits excluded). */
  componentRenders: number;
}

export interface ComponentRenderCount {
  name: string;
  count: number;
}

export interface DevToolsAverages {
  renderMs: number;
  layoutMs: number;
  paintMs: number;
  totalMs: number;
  paintCommands: number;
  hostNodes: number;
  componentRenders: number;
}

export interface DevToolsStats {
  /** Frames rendered since the last resetDevTools(). */
  frames: number;
  /** Timings of the most recent frame, or null before the first render. */
  last: FrameTimings | null;
  /** Averages over the last MAX_FRAME_SAMPLES frames. */
  average: DevToolsAverages;
  maxTotalMs: number;
  /** Component render-function calls since the last resetDevTools(). */
  componentRenders: number;
  /** Render counts per component name, highest first. */
  components: ComponentRenderCount[];
  warnings: number;
  errors: number;
  diagnostics: DiagnosticEntry[];
}

let frameSamples: FrameTimings[] = [];
let totalFrames = 0;
let componentRenders = 0;
const componentCounts = new Map<string, number>();

/** Records timings for one rendered frame (called by the window render loop). */
export function recordFrame(timings: FrameTimings): void {
  frameSamples.push({ ...timings });
  if (frameSamples.length > MAX_FRAME_SAMPLES) frameSamples.shift();
  totalFrames += 1;
}

/** Counts one component render-function call under its component name. */
export function recordComponentRender(name: string): void {
  if (!name) return;
  componentRenders += 1;
  componentCounts.set(name, (componentCounts.get(name) ?? 0) + 1);
}

/** Total component render calls since resetDevTools() (used to diff a frame). */
export function getComponentRenderTotal(): number {
  return componentRenders;
}

/** Render counts per component name, highest first (ties by name). */
export function getComponentRenderCounts(): ComponentRenderCount[] {
  return Array.from(componentCounts, ([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function averageOf(samples: readonly FrameTimings[]): DevToolsAverages {
  const empty: DevToolsAverages = {
    renderMs: 0, layoutMs: 0, paintMs: 0, totalMs: 0, paintCommands: 0, hostNodes: 0, componentRenders: 0,
  };
  if (samples.length === 0) return empty;
  for (const sample of samples) {
    empty.renderMs += sample.renderMs;
    empty.layoutMs += sample.layoutMs;
    empty.paintMs += sample.paintMs;
    empty.totalMs += sample.totalMs;
    empty.paintCommands += sample.paintCommands;
    empty.hostNodes += sample.hostNodes;
    empty.componentRenders += sample.componentRenders;
  }
  const n = samples.length;
  return {
    renderMs: empty.renderMs / n,
    layoutMs: empty.layoutMs / n,
    paintMs: empty.paintMs / n,
    totalMs: empty.totalMs / n,
    paintCommands: empty.paintCommands / n,
    hostNodes: empty.hostNodes / n,
    componentRenders: empty.componentRenders / n,
  };
}

/** Current profiling and diagnostics snapshot. */
export function getDevToolsStats(): DevToolsStats {
  let maxTotalMs = 0;
  for (const sample of frameSamples) {
    if (sample.totalMs > maxTotalMs) maxTotalMs = sample.totalMs;
  }
  let warnings = 0;
  let errors = 0;
  for (const entry of diagnostics) {
    if (entry.level === "warn") warnings += entry.count;
    else if (entry.level === "error") errors += entry.count;
  }
  const lastSample = frameSamples.length > 0 ? frameSamples[frameSamples.length - 1] : null;
  return {
    frames: totalFrames,
    last: lastSample ? { ...lastSample } : null,
    average: averageOf(frameSamples),
    maxTotalMs,
    componentRenders,
    components: getComponentRenderCounts(),
    warnings,
    errors,
    diagnostics: getDiagnostics(),
  };
}

/** Clears frame samples and component render counts (diagnostics are kept). */
export function resetDevTools(): void {
  frameSamples = [];
  totalFrames = 0;
  componentRenders = 0;
  componentCounts.clear();
}

function formatMs(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0.00";
  return value >= 10 ? value.toFixed(1) : value.toFixed(2);
}

function compact(value: string, maxLength: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > maxLength ? flat.slice(0, Math.max(0, maxLength - 3)) + "..." : flat;
}

/** Text report of the current stats and diagnostics, for logs or bug reports. */
export function formatDevToolsReport(stats: DevToolsStats = getDevToolsStats()): string {
  const lines: string[] = ["Hollow devtools report"];
  lines.push(`frames: ${stats.frames} (samples: last ${MAX_FRAME_SAMPLES})`);
  if (stats.last) {
    const last = stats.last;
    lines.push(
      `last: render ${formatMs(last.renderMs)} ms, layout ${formatMs(last.layoutMs)} ms, paint ${formatMs(last.paintMs)} ms, total ${formatMs(last.totalMs)} ms`
    );
    lines.push(
      `last: ${last.paintCommands} paint commands, ${last.hostNodes} host nodes, ${last.componentRenders} component renders`
    );
  } else {
    lines.push("last: (no frames rendered yet)");
  }
  const avg = stats.average;
  lines.push(
    `average: render ${formatMs(avg.renderMs)} ms, layout ${formatMs(avg.layoutMs)} ms, paint ${formatMs(avg.paintMs)} ms, total ${formatMs(avg.totalMs)} ms, max ${formatMs(stats.maxTotalMs)} ms`
  );
  const top = stats.components.slice(0, 6).map((entry) => `${entry.name} ${entry.count}`).join(", ");
  lines.push(`components: ${stats.componentRenders} renders${top ? ` (top: ${top})` : ""}`);
  lines.push(`diagnostics: ${stats.errors} errors, ${stats.warnings} warnings`);
  for (const entry of stats.diagnostics.slice(-10)) {
    lines.push(
      `  [${entry.level}] ${entry.source}${entry.count > 1 ? ` (x${entry.count})` : ""}: ${entry.message}`
    );
  }
  return lines.join("\n");
}

// --- Debug HUD --------------------------------------------------------------

const HUD_MAX_WIDTH = 520;
const HUD_PADDING = 10;
const HUD_HEADER_HEIGHT = 22;
const HUD_FONT = 11;
const HUD_TITLE_FONT = 12;
const HUD_LINE_HEIGHT = 15;
const HUD_TITLE = "Hollow devtools";
const HUD_BG = "#0f172a";
const HUD_HEADER = "#1e293b";
const HUD_BORDER = "#475569";
const HUD_TEXT = "#e2e8f0";
const HUD_WARN = "#fbbf24";
const HUD_ERROR = "#f87171";
const HUD_WHITE = "#ffffff";

/** Text lines shown in the debug HUD (wrapped to the panel width when painted). */
export function describeDevToolsLines(stats: DevToolsStats = getDevToolsStats()): string[] {
  const lines: string[] = [];
  const last = stats.last;
  if (last) {
    lines.push(
      `frame ${stats.frames}  render ${formatMs(last.renderMs)} ms  layout ${formatMs(last.layoutMs)} ms  paint ${formatMs(last.paintMs)} ms  total ${formatMs(last.totalMs)} ms`
    );
    lines.push(
      `avg ${formatMs(stats.average.totalMs)} ms  max ${formatMs(stats.maxTotalMs)} ms  commands ${last.paintCommands}  hosts ${last.hostNodes}`
    );
  } else {
    lines.push("no frames rendered yet");
  }
  const top = stats.components.slice(0, 4).map((entry) => `${entry.name} ${entry.count}`).join(", ");
  lines.push(`components: ${stats.componentRenders} renders${top ? `  top: ${top}` : ""}`);
  lines.push(`diagnostics: ${stats.errors} errors, ${stats.warnings} warnings`);
  const recent = stats.diagnostics.slice(-5);
  if (recent.length === 0) {
    lines.push("no diagnostics reported");
  } else {
    for (const entry of recent) {
      lines.push(`[${entry.level}] ${entry.source}${entry.count > 1 ? ` (x${entry.count})` : ""}: ${entry.message}`);
    }
  }
  lines.push(`${DEVTOOLS_TOGGLE_KEY} toggles this HUD  |  F12 inspector (dev mode)`);
  return lines;
}

function truncateText(text: string, fontSize: number, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (measureText(text, fontSize) <= maxWidth) return text;
  let cut = text.length;
  while (cut > 1 && measureText(text.slice(0, cut) + "...", fontSize) > maxWidth) cut--;
  return cut <= 1 ? "" : text.slice(0, cut) + "...";
}

export interface DebugOverlayController {
  readonly enabled: boolean;
  setEnabled(enabled: boolean): void;
  toggle(): void;
  /** Handles a key event; true when the HUD consumed it (only F3 toggles). */
  handleKey(event: HollowInputEvent): boolean;
  /** Paint commands for the HUD (empty while it is closed). */
  paint(viewportW: number, viewportH: number): PaintCommand[];
}

/**
 * Non-modal debug HUD: F3 opens/closes it and every other key still reaches
 * the app, so timings can be watched while using the app normally.
 */
export function createDebugOverlayController(options: { enabled?: boolean } = {}): DebugOverlayController {
  let enabled = options.enabled === true;
  const controller: DebugOverlayController = {
    get enabled() {
      return enabled;
    },
    setEnabled(next: boolean) {
      enabled = next;
    },
    toggle() {
      enabled = !enabled;
    },
    handleKey(event: HollowInputEvent) {
      if (event.type === "keydown" && event.key === DEVTOOLS_TOGGLE_KEY) {
        enabled = !enabled;
        return true;
      }
      return false;
    },
    paint(viewportW: number, viewportH: number) {
      if (!enabled || viewportW <= 0 || viewportH <= 0) return [];
      const stats = getDevToolsStats();
      const panelWidth = Math.min(HUD_MAX_WIDTH, Math.max(160, viewportW - 16));
      const innerWidth = panelWidth - HUD_PADDING * 2;
      const sourceLines = describeDevToolsLines(stats);
      const wrapped: Array<{ text: string; color: string }> = [];
      for (let i = 0; i < sourceLines.length; i++) {
        const line = sourceLines[i];
        // Diagnostic lines are tinted by level; everything else uses body text.
        const color = line.startsWith("[error]") ? HUD_ERROR
          : line.startsWith("[warn]") ? HUD_WARN
          : line.startsWith(DEVTOOLS_TOGGLE_KEY + " toggles") ? HUD_WARN
          : HUD_TEXT;
        for (const part of wrapOverlayLines(line, innerWidth, HUD_FONT)) wrapped.push({ text: part, color });
      }
      const maxPanelHeight = viewportH - 16;
      const maxLines = Math.max(0, Math.floor((maxPanelHeight - HUD_HEADER_HEIGHT - 8 - 6) / HUD_LINE_HEIGHT));
      const shown = wrapped.slice(0, maxLines);
      // No room for any body lines: collapse the panel to its header so it
      // still fits inside a short viewport.
      const panelHeight = shown.length === 0
        ? HUD_HEADER_HEIGHT
        : HUD_HEADER_HEIGHT + 8 + shown.length * HUD_LINE_HEIGHT + 6;
      const panelX = 8;
      // Bottom-left corner with an 8 px margin; clamp so a short viewport never
      // pushes the panel past the edge.
      const panelY = Math.max(8, Math.min(viewportH - panelHeight - 8, viewportH - panelHeight));

      const commands: PaintCommand[] = [];
      commands.push({ type: "clip", x: 0, y: 0, width: viewportW, height: viewportH });
      commands.push({ type: "rect", x: panelX, y: panelY, width: panelWidth, height: panelHeight, color: HUD_BG });
      commands.push({ type: "rect", x: panelX, y: panelY, width: panelWidth, height: HUD_HEADER_HEIGHT, color: HUD_HEADER });
      commands.push({ type: "rect", x: panelX, y: panelY, width: panelWidth, height: 1, color: HUD_BORDER });
      commands.push({ type: "rect", x: panelX, y: panelY + panelHeight - 1, width: panelWidth, height: 1, color: HUD_BORDER });
      commands.push({ type: "rect", x: panelX, y: panelY, width: 1, height: panelHeight, color: HUD_BORDER });
      commands.push({ type: "rect", x: panelX + panelWidth - 1, y: panelY, width: 1, height: panelHeight, color: HUD_BORDER });
      commands.push({
        type: "text", x: panelX + HUD_PADDING, y: panelY + 5,
        text: truncateText(`${HUD_TITLE}  frames ${stats.frames}`, HUD_TITLE_FONT, innerWidth),
        fontSize: HUD_TITLE_FONT, color: HUD_WHITE, maxWidth: innerWidth,
      });
      const bodyStart = panelY + HUD_HEADER_HEIGHT + 8;
      for (let i = 0; i < shown.length; i++) {
        const lineY = bodyStart + i * HUD_LINE_HEIGHT;
        if (lineY + HUD_FONT > panelY + panelHeight - 2) break;
        commands.push({
          type: "text", x: panelX + HUD_PADDING, y: lineY, text: shown[i].text,
          fontSize: HUD_FONT, color: shown[i].color, maxWidth: innerWidth,
        });
      }
      return commands;
    },
  };
  return controller;
}
