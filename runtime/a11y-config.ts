/**
 * Accessibility configuration (leaf module: imports nothing, so layout.ts,
 * paint.ts, events.ts and theme.tsx can all read the effective text scale,
 * high-contrast state and focus-ring settings without creating cycles).
 *
 * Values are app-wide. configureAccessibility() sets explicit choices; the
 * native bridge reports the operating-system preferences through
 * setSystemAccessibility(), and "system" settings resolve against them.
 */

export type TextScaleSetting = "system" | number;
export type HighContrastSetting = "system" | "on" | "off";
export type FocusOrderMode = "dom" | "tree" | "custom";
export type FocusRingStyle = "ring" | "underline" | "none";
export type FocusRingVisibility = "always" | "keyboard" | "never";

export interface FocusRingOptions {
  /** Ring draws an outline around the box; underline draws a bar below it; none disables the built-in ring. */
  style?: FocusRingStyle;
  /** Ring colour; defaults to a blue that reads on light and dark surfaces. */
  color?: string;
  /** Ring thickness in pixels (default 2). */
  width?: number;
  /** Gap between the box edge and the ring in pixels (default 2). */
  offset?: number;
  /** Corner radius; "auto" follows the box's borderRadius (default). */
  radius?: number | "auto";
  /** "always" shows the ring whenever a node has focus; "keyboard" only after keyboard navigation. */
  visible?: FocusRingVisibility;
}

export interface FocusConfig {
  /**
   * Tab order: "dom" (default) visits positive tabIndex values first in
   * ascending tabIndex order, then tabIndex 0 nodes in tree order; "tree"
   * follows pure tree order; "custom" visits orderIds first, then the
   * remaining nodes in tree order.
   */
  order?: FocusOrderMode;
  /** Node ids visited first when order is "custom". */
  orderIds?: string[];
  /** Wrap from the last focusable back to the first (default true). */
  wrap?: boolean;
  /** Focus ring appearance. */
  ring?: FocusRingOptions;
}

export interface AccessibilityConfig {
  /** App text scale: "system" follows the OS text scaling factor; a number multiplies every font size. */
  textScale?: TextScaleSetting;
  /** High contrast: "system" follows the OS setting, "on"/"off" force it. */
  highContrast?: HighContrastSetting;
  focus?: FocusConfig;
  /** Forward announce() calls and live-region changes to the native screen reader bridge (default true). */
  announcements?: boolean;
  /** Run the accessibility audit after every render and report issues as diagnostics (default false). */
  audit?: boolean;
}

export interface SystemAccessibilityState {
  textScale: number;
  highContrast: boolean;
}

export const DEFAULT_FOCUS_RING: Required<FocusRingOptions> = {
  style: "ring",
  color: "#2563eb",
  width: 2,
  offset: 2,
  radius: "auto",
  visible: "always",
};

export const DEFAULT_ACCESSIBILITY_CONFIG: Required<Omit<AccessibilityConfig, "focus">> & { focus: Required<Omit<FocusConfig, "orderIds" | "ring">> & { orderIds: string[]; ring: Required<FocusRingOptions> } } = {
  textScale: "system",
  highContrast: "system",
  focus: {
    order: "dom",
    orderIds: [],
    wrap: true,
    ring: { ...DEFAULT_FOCUS_RING },
  },
  announcements: true,
  audit: false,
};

type Listener = () => void;

let config: AccessibilityConfig = {};
let system: SystemAccessibilityState = { textScale: 1, highContrast: false };
const listeners = new Set<Listener>();

function clampTextScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0.5, Math.min(4, value));
}

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A throwing subscriber must not stop the others or the caller.
    }
  }
}

function normalizeRing(ring?: FocusRingOptions): Required<FocusRingOptions> {
  const style = ring?.style === "underline" || ring?.style === "none" ? ring.style : "ring";
  const visible = ring?.visible === "keyboard" || ring?.visible === "never" ? ring.visible : "always";
  const width = typeof ring?.width === "number" && Number.isFinite(ring.width) ? Math.max(0, ring.width) : DEFAULT_FOCUS_RING.width;
  const offset = typeof ring?.offset === "number" && Number.isFinite(ring.offset) ? ring.offset : DEFAULT_FOCUS_RING.offset;
  const radius = ring?.radius === undefined ? "auto" : ring.radius === "auto" ? "auto" : Math.max(0, Number.isFinite(ring.radius) ? ring.radius : 0);
  return {
    style,
    color: typeof ring?.color === "string" && ring.color.trim() ? ring.color : DEFAULT_FOCUS_RING.color,
    width,
    offset,
    radius,
    visible,
  };
}

/**
 * Merges accessibility settings into the app-wide configuration. Only the
 * provided keys change; nested focus/ring objects merge over the previous
 * values (pass ring: { style: "none" } to disable the built-in focus ring).
 */
export function configureAccessibility(next: AccessibilityConfig | null | undefined): void {
  if (!next) return;
  const merged: AccessibilityConfig = { ...config };
  if (next.textScale !== undefined) {
    merged.textScale = next.textScale === "system" ? "system" : clampTextScale(next.textScale);
  }
  if (next.highContrast !== undefined) {
    merged.highContrast = next.highContrast === "on" || next.highContrast === "off" ? next.highContrast : "system";
  }
  if (next.announcements !== undefined) merged.announcements = next.announcements !== false;
  if (next.audit !== undefined) merged.audit = next.audit === true;
  if (next.focus !== undefined) {
    const previous = config.focus ?? {};
    const focus: FocusConfig = { ...previous, ...next.focus };
    if (next.focus.ring !== undefined) focus.ring = { ...(previous.ring ?? {}), ...next.focus.ring };
    if (next.focus.orderIds !== undefined) focus.orderIds = [...next.focus.orderIds];
    merged.focus = focus;
  }
  config = merged;
  notify();
}

/** Restores the defaults (system text scale/high contrast, default ring, no audit). */
export function resetAccessibilityConfig(): void {
  config = {};
  notify();
}

/** Returns the explicit app configuration (unresolved "system" values included). */
export function getAccessibilityConfig(): AccessibilityConfig {
  return config;
}

export function subscribeAccessibilityConfig(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Records the latest OS text scale / high contrast values reported by the native bridge. */
export function setSystemAccessibility(next: Partial<SystemAccessibilityState>): boolean {
  const textScale = next.textScale === undefined ? system.textScale : clampTextScale(next.textScale);
  const highContrast = next.highContrast === undefined ? system.highContrast : next.highContrast === true;
  if (textScale === system.textScale && highContrast === system.highContrast) return false;
  system = { textScale, highContrast };
  notify();
  return true;
}

export function getSystemAccessibility(): SystemAccessibilityState {
  return { ...system };
}

/** Effective text scale: the explicit number, or the OS value when textScale is "system". */
export function getEffectiveTextScale(): number {
  const configured = config.textScale;
  return configured === undefined || configured === "system" ? system.textScale : configured;
}

/** Effective high-contrast state after resolving "system" against the OS value. */
export function isHighContrast(): boolean {
  if (config.highContrast === "on") return true;
  if (config.highContrast === "off") return false;
  return system.highContrast;
}

/** Focus configuration with defaults applied. */
export function getFocusConfig(): Required<Omit<FocusConfig, "orderIds" | "ring">> & { orderIds: string[]; ring: Required<FocusRingOptions> } {
  const focus = config.focus ?? {};
  const order = focus.order === "tree" || focus.order === "custom" ? focus.order : "dom";
  return {
    order,
    orderIds: Array.isArray(focus.orderIds) ? [...focus.orderIds] : [],
    wrap: focus.wrap !== false,
    ring: normalizeRing(focus.ring),
  };
}

/** Effective focus ring options with defaults applied. */
export function getFocusRingOptions(): Required<FocusRingOptions> {
  return getFocusConfig().ring;
}

/** Whether announcements should be forwarded to the native bridge. */
export function areAnnouncementsEnabled(): boolean {
  return config.announcements !== false;
}

/** Whether the per-frame accessibility audit is enabled. */
export function isAuditEnabled(): boolean {
  return config.audit === true;
}
