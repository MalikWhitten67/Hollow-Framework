/**
 * Display and monitor information.
 *
 * Backends expose hollow_list_monitors() as a JSON array of
 * {name, x, y, width, height, workX, workY, workWidth, workHeight, scale,
 * primary}; the active window scale factor and refresh rate come from the
 * existing window queries.
 */
import type { HollowNative } from "./host";
import { initNative } from "./native";

export interface MonitorInfo {
  name: string;
  /** Logical-pixel position and size in the virtual desktop. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Work area excluding taskbars/docks, in logical pixels. */
  workX: number;
  workY: number;
  workWidth: number;
  workHeight: number;
  /** Device pixel ratio of the monitor (1 = 96 DPI). */
  scale: number;
  primary: boolean;
}

export interface DisplayInfo {
  monitors: MonitorInfo[];
  primary: MonitorInfo | null;
  /** Scale factor of the window's current monitor. */
  scaleFactor: number;
  /** Refresh rate in Hz (0 when unknown). */
  refreshRate: number;
  width: number;
  height: number;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Parses the native monitor JSON defensively. */
export function parseMonitorList(json: string | null | undefined): MonitorInfo[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    const monitors: MonitorInfo[] = [];
    for (const raw of parsed) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const width = Math.max(0, Math.round(asNumber(item.width, 0)));
      const height = Math.max(0, Math.round(asNumber(item.height, 0)));
      if (width <= 0 || height <= 0) continue;
      const x = Math.round(asNumber(item.x, 0));
      const y = Math.round(asNumber(item.y, 0));
      const scale = asNumber(item.scale, 1) > 0 ? asNumber(item.scale, 1) : 1;
      const entry: MonitorInfo = {
        name: typeof item.name === "string" && item.name ? item.name : "Monitor " + (monitors.length + 1),
        x,
        y,
        width,
        height,
        workX: Math.round(asNumber(item.workX, x)),
        workY: Math.round(asNumber(item.workY, y)),
        workWidth: Math.max(0, Math.round(asNumber(item.workWidth, width))),
        workHeight: Math.max(0, Math.round(asNumber(item.workHeight, height))),
        scale,
        primary: item.primary === true,
      };
      monitors.push(entry);
    }
    return monitors;
  } catch {
    return [];
  }
}

/** Lists connected monitors (primary first when the OS flags one). */
export async function listMonitors(): Promise<MonitorInfo[]> {
  const native = await initNative();
  if (typeof native.hollow_list_monitors !== "function") return [];
  try {
    return parseMonitorList(native.hollow_list_monitors());
  } catch {
    return [];
  }
}

/** Returns the first monitor flagged primary, or the first monitor. */
export function getPrimaryMonitor(monitors: MonitorInfo[]): MonitorInfo | null {
  return monitors.find((monitor) => monitor.primary) ?? monitors[0] ?? null;
}

/** Display scale and refresh rate for the window's current monitor. */
export async function getDisplayScale(): Promise<number> {
  const native = await initNative();
  let scale = 1;
  try {
    if (typeof native.hollow_get_scale_factor === "function") scale = native.hollow_get_scale_factor() || 1;
  } catch { /* keep 1 */ }
  return scale > 0 ? scale : 1;
}

/** Full display snapshot: monitors, primary monitor, scale and refresh rate. */
export async function getDisplays(): Promise<DisplayInfo> {
  const native: HollowNative = await initNative();
  const monitors = await listMonitors();
  const primary = getPrimaryMonitor(monitors);
  let scaleFactor = 1;
  let refreshRate = 0;
  let width = primary?.width ?? 0;
  let height = primary?.height ?? 0;
  try {
    if (typeof native.hollow_get_scale_factor === "function") scaleFactor = native.hollow_get_scale_factor() || 1;
    if (typeof native.hollow_get_refresh_rate === "function") refreshRate = native.hollow_get_refresh_rate() || 0;
    if (!width && typeof native.hollow_get_client_width === "function") width = native.hollow_get_client_width();
    if (!height && typeof native.hollow_get_client_height === "function") height = native.hollow_get_client_height();
  } catch { /* defaults */ }
  return { monitors, primary, scaleFactor: scaleFactor > 0 ? scaleFactor : 1, refreshRate, width, height };
}
