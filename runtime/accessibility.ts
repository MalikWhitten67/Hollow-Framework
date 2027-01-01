/**
 * Accessibility tree, screen reader announcements, OS accessibility settings
 * and native action bridge.
 *
 * buildAccessibilityTree() derives a semantic tree from the positioned
 * LayoutNode tree (roles, names, states, values, bounds and supported
 * actions). The tree is serialized to a compact record format for the native
 * UIA / AT-SPI bridge, and the bridge can queue actions (focus, invoke,
 * select, toggle, expand, collapse) that pollAccessibilityActions() applies
 * through the normal event handlers.
 */
import type { LayoutNode } from "./layout";
import { activateNodeById, focusNodeById, getFocusedId, setNodeValueById } from "./events";
import {
  areAnnouncementsEnabled,
  getEffectiveTextScale,
  getSystemAccessibility,
  isHighContrast,
  setSystemAccessibility,
  subscribeAccessibilityConfig,
} from "./a11y-config";
import { useEffect, useState } from "./hooks";

export type AccessibilityRole =
  | "alert" | "alertdialog" | "application" | "article" | "banner" | "blockquote"
  | "button" | "caption" | "cell" | "checkbox" | "code" | "columnheader" | "combobox"
  | "complementary" | "contentinfo" | "definition" | "deletion" | "dialog" | "directory"
  | "document" | "emphasis" | "feed" | "figure" | "form" | "generic" | "grid" | "gridcell"
  | "group" | "heading" | "img" | "insertion" | "link" | "list" | "listbox" | "listitem"
  | "log" | "main" | "marquee" | "math" | "menu" | "menubar" | "menuitem"
  | "menuitemcheckbox" | "menuitemradio" | "meter" | "navigation" | "note" | "option"
  | "paragraph" | "progressbar" | "radio" | "radiogroup" | "region" | "row" | "rowgroup"
  | "rowheader" | "scrollbar" | "search" | "searchbox" | "separator" | "slider"
  | "spinbutton" | "status" | "strong" | "subscript" | "superscript" | "switch" | "tab"
  | "table" | "tablist" | "tabpanel" | "term" | "textbox" | "time" | "timer" | "toolbar"
  | "tooltip" | "tree" | "treegrid" | "treeitem";

/** Every WAI-ARIA role accepted by the accessibility tree and audit. */
export const ACCESSIBILITY_ROLES: readonly AccessibilityRole[] = [
  "alert", "alertdialog", "application", "article", "banner", "blockquote", "button",
  "caption", "cell", "checkbox", "code", "columnheader", "combobox", "complementary",
  "contentinfo", "definition", "deletion", "dialog", "directory", "document", "emphasis",
  "feed", "figure", "form", "generic", "grid", "gridcell", "group", "heading", "img",
  "insertion", "link", "list", "listbox", "listitem", "log", "main", "marquee", "math",
  "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "meter", "navigation",
  "note", "option", "paragraph", "progressbar", "radio", "radiogroup", "region", "row",
  "rowgroup", "rowheader", "scrollbar", "search", "searchbox", "separator", "slider",
  "spinbutton", "status", "strong", "subscript", "superscript", "switch", "tab", "table",
  "tablist", "tabpanel", "term", "textbox", "time", "timer", "toolbar", "tooltip", "tree",
  "treegrid", "treeitem",
];
const KNOWN_ROLES = new Set<string>(ACCESSIBILITY_ROLES);

const INPUT_TYPE_ROLES: Record<string, AccessibilityRole> = {
  checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton",
  button: "button", submit: "button", reset: "button", search: "searchbox",
  text: "textbox", email: "textbox", tel: "textbox", url: "textbox", password: "textbox",
};
const TAG_ROLES: Record<string, AccessibilityRole> = {
  button: "button", img: "img", nav: "navigation", main: "main", header: "banner",
  footer: "contentinfo", aside: "complementary", article: "article", section: "region",
  form: "form", ul: "list", ol: "list", li: "listitem", table: "table",
  thead: "rowgroup", tbody: "rowgroup", tfoot: "rowgroup", tr: "row", td: "cell",
  th: "columnheader", dialog: "dialog", progress: "progressbar", meter: "meter",
  fieldset: "group", summary: "button", hr: "separator", menu: "menu",
  textarea: "textbox", select: "combobox", option: "option",
};
const NAME_FROM_CONTENT = new Set<string>([
  "button", "link", "checkbox", "radio", "switch", "option", "menuitem",
  "menuitemcheckbox", "menuitemradio", "tab", "treeitem", "heading", "cell",
  "columnheader", "rowheader", "tooltip", "listitem", "row", "gridcell",
]);
const INVOKE_ROLES = new Set<string>(["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio"]);
const LIVE_ROLES: Record<string, "polite" | "assertive"> = { alert: "assertive", status: "polite", log: "polite" };

export interface AccessibilityState {
  disabled?: boolean;
  selected?: boolean;
  checked?: boolean | "mixed";
  expanded?: boolean;
  pressed?: boolean | "mixed";
  required?: boolean;
  invalid?: boolean | "grammar" | "spelling";
  readOnly?: boolean;
  hidden?: boolean;
  busy?: boolean;
  modal?: boolean;
  current?: string;
  focused?: boolean;
  hasPopup?: string;
}

export interface AccessibilityBounds { x: number; y: number; width: number; height: number }

export interface AccessibilityNode {
  id: string;
  path?: string;
  role: AccessibilityRole | string;
  name: string;
  description?: string;
  value?: string;
  states: AccessibilityState;
  bounds: AccessibilityBounds;
  focusable: boolean;
  tabIndex?: number;
  level?: number;
  min?: number;
  max?: number;
  now?: number;
  live?: "polite" | "assertive";
  atomic?: boolean;
  actions: string[];
  labelledBy?: string;
  describedBy?: string;
  controls?: string;
  children: AccessibilityNode[];
}

export interface AccessibilityTree {
  version: 1;
  root: AccessibilityNode[];
  focusedId: string | null;
  textScale: number;
  highContrast: boolean;
}

export interface BuildAccessibilityTreeOptions {
  focusedId?: string | null;
  textScale?: number;
  highContrast?: boolean;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function subtreeText(node: LayoutNode): string {
  let text = node.text ?? "";
  for (const child of node.children) text += " " + subtreeText(child);
  return text;
}

function indexLayout(nodes: LayoutNode[], out: Map<string, LayoutNode> = new Map()): Map<string, LayoutNode> {
  for (const node of nodes) {
    if (node.id) out.set(node.id, node);
    indexLayout(node.children, out);
  }
  return out;
}

function textOfNode(node: LayoutNode | undefined): string {
  if (!node) return "";
  return collapse(node.ariaLabel ?? subtreeText(node));
}

function implicitRole(node: LayoutNode): string | undefined {
  if (node.role) return node.role.trim().toLowerCase();
  if (node.htmlFor) return undefined;
  if (node.type === "a") return node.href ? "link" : (node.onClick ? "button" : undefined);
  if (/^h[1-6]$/.test(node.type)) return "heading";
  if (node.type === "input") return INPUT_TYPE_ROLES[(node.inputType ?? "text").toLowerCase()] ?? "textbox";
  if (node.type === "button") return "button";
  if (node.type === "textarea") return "textbox";
  if (node.type === "select") return "combobox";
  if (TAG_ROLES[node.type]) return TAG_ROLES[node.type];
  if (node.onClick) return "button";
  if (node.onTextInput) return "textbox";
  return undefined;
}

function hasAriaMetadata(node: LayoutNode): boolean {
  return node.ariaLabel !== undefined || node.ariaLabelledBy !== undefined ||
    node.ariaDescribedBy !== undefined || node.ariaDescription !== undefined ||
    node.ariaLive !== undefined || node.ariaChecked !== undefined ||
    node.ariaSelected !== undefined || node.ariaExpanded !== undefined ||
    node.ariaPressed !== undefined || node.ariaValueNow !== undefined ||
    node.ariaHasPopup !== undefined || node.ariaCurrent !== undefined;
}

function resolveName(node: LayoutNode, role: string, byId: Map<string, LayoutNode>, labels: Map<string, string>): string {
  if (node.ariaLabelledBy) {
    const parts = node.ariaLabelledBy.split(/\s+/).filter(Boolean)
      .map(id => (id === node.id ? "" : textOfNode(byId.get(id))))
      .filter(Boolean);
    if (parts.length > 0) return collapse(parts.join(" "));
  }
  if (node.ariaLabel && node.ariaLabel.trim()) return collapse(node.ariaLabel);
  if (node.id && labels.has(node.id)) return collapse(labels.get(node.id)!);
  if (NAME_FROM_CONTENT.has(role)) {
    const content = collapse(subtreeText(node));
    if (content) return content;
  }
  if (role === "img" && node.alt && node.alt.trim()) return collapse(node.alt);
  if (node.title && node.title.trim()) return collapse(node.title);
  if (role === "img" && node.alt) return collapse(node.alt);
  if ((role === "textbox" || role === "searchbox" || role === "combobox" || role === "spinbutton") &&
    node.placeholder && node.placeholder.trim()) {
    return collapse(node.placeholder);
  }
  return "";
}

function roleActions(node: LayoutNode, role: string): string[] {
  const actions: string[] = [];
  const disabled = node.disabled === true;
  if (node.focusable && !disabled) actions.push("focus");
  if (disabled) return actions;
  const toggleRole = role === "checkbox" || role === "switch" || role === "menuitemcheckbox" || role === "menuitemradio";
  const selectRole = role === "radio" || role === "tab" || role === "option";
  const toggleLike = toggleRole || (!selectRole && node.ariaChecked !== undefined);
  const selectLike = selectRole || (!toggleRole && node.ariaSelected !== undefined);
  if (node.onClick) {
    if (toggleLike) actions.push("toggle");
    else if (selectLike && !INVOKE_ROLES.has(role)) actions.push("select");
    else actions.push("invoke");
  } else if (INVOKE_ROLES.has(role)) {
    actions.push("invoke");
  }
  if (node.ariaExpanded !== undefined) actions.push(node.ariaExpanded ? "collapse" : "expand");
  return [...new Set(actions)];
}

function buildNode(
  node: LayoutNode,
  parentChildren: AccessibilityNode[],
  byId: Map<string, LayoutNode>,
  labels: Map<string, string>,
  focusedId: string | null,
  counter: { count: number }
): void {
  if (counter.count >= 4000) return;
  if (node.visibility === "hidden") return;
  if (node.htmlFor) return;

  let role = implicitRole(node);
  if (role === "presentation" || role === "none") {
    for (const child of node.children) buildNode(child, parentChildren, byId, labels, focusedId, counter);
    return;
  }
  const focusable = node.focusable === true && node.disabled !== true;
  const semantic = role !== undefined || hasAriaMetadata(node) ||
    (focusable && (node.ariaLabel !== undefined || node.ariaLabelledBy !== undefined));
  if (!semantic) {
    for (const child of node.children) buildNode(child, parentChildren, byId, labels, focusedId, counter);
    return;
  }
  if (!role) role = "generic";

  const id = node.id ?? node.path ?? "";
  const name = resolveName(node, role, byId, labels);
  const description = node.ariaDescription && node.ariaDescription.trim()
    ? collapse(node.ariaDescription)
    : node.ariaDescribedBy
      ? collapse(node.ariaDescribedBy.split(/\s+/).filter(Boolean).map(ref => textOfNode(byId.get(ref))).filter(Boolean).join(" ")) || undefined
      : undefined;

  const numericValue = role === "slider" || role === "spinbutton" || role === "progressbar" || role === "meter" || role === "scrollbar";
  let value: string | undefined;
  if (numericValue) {
    value = node.ariaValueText ?? (node.ariaValueNow !== undefined ? String(node.ariaValueNow) : node.value);
  } else if (node.value !== undefined && node.value !== "") {
    value = node.value;
  }

  const states: AccessibilityState = {};
  if (node.disabled === true) states.disabled = true;
  if (node.ariaSelected !== undefined) states.selected = node.ariaSelected;
  if (node.ariaChecked !== undefined) states.checked = node.ariaChecked;
  if (node.ariaExpanded !== undefined) states.expanded = node.ariaExpanded;
  if (node.ariaPressed !== undefined) states.pressed = node.ariaPressed;
  if (node.ariaRequired === true) states.required = true;
  if (node.ariaInvalid !== undefined && node.ariaInvalid !== false) states.invalid = node.ariaInvalid;
  if (node.ariaReadOnly === true) states.readOnly = true;
  if (node.ariaHidden === true) states.hidden = true;
  if (node.ariaBusy === true) states.busy = true;
  if (node.ariaModal === true) states.modal = true;
  if (node.ariaCurrent !== undefined) states.current = node.ariaCurrent;
  if (node.ariaHasPopup !== undefined) states.hasPopup = node.ariaHasPopup;
  if (id && focusedId === id) states.focused = true;

  const headingMatch = /^h([1-6])$/.exec(node.type);
  const level = node.ariaLevel ?? (headingMatch ? Number(headingMatch[1]) : undefined);
  const live = node.ariaLive === "polite" || node.ariaLive === "assertive"
    ? node.ariaLive
    : LIVE_ROLES[role];

  const entry: AccessibilityNode = {
    id,
    path: node.path,
    role,
    name,
    ...(description ? { description } : {}),
    ...(value !== undefined ? { value } : {}),
    states,
    bounds: { x: node.x, y: node.y, width: node.width, height: node.height },
    focusable,
    ...(focusable ? { tabIndex: node.tabIndex ?? 0 } : {}),
    ...(level !== undefined ? { level } : {}),
    ...(node.ariaValueMin !== undefined ? { min: node.ariaValueMin } : {}),
    ...(node.ariaValueMax !== undefined ? { max: node.ariaValueMax } : {}),
    ...(node.ariaValueNow !== undefined ? { now: node.ariaValueNow } : {}),
    ...(live ? { live } : {}),
    ...(node.ariaAtomic !== undefined ? { atomic: node.ariaAtomic } : {}),
    actions: roleActions(node, role),
    ...(node.ariaLabelledBy ? { labelledBy: node.ariaLabelledBy } : {}),
    ...(node.ariaDescribedBy ? { describedBy: node.ariaDescribedBy } : {}),
    ...(node.ariaControls ? { controls: node.ariaControls } : {}),
    children: [],
  };
  counter.count++;
  parentChildren.push(entry);
  for (const child of node.children) buildNode(child, entry.children, byId, labels, focusedId, counter);
}

/** Builds the semantic accessibility tree from a positioned layout tree. */
export function buildAccessibilityTree(
  layout: LayoutNode[],
  options: BuildAccessibilityTreeOptions = {}
): AccessibilityTree {
  const byId = indexLayout(layout);
  const labels = new Map<string, string>();
  const collectLabels = (nodes: LayoutNode[]) => {
    for (const node of nodes) {
      if (node.htmlFor) {
        const text = textOfNode(node);
        if (text && !labels.has(node.htmlFor)) labels.set(node.htmlFor, text);
      }
      collectLabels(node.children);
    }
  };
  collectLabels(layout);
  const focusedId = options.focusedId !== undefined ? options.focusedId : getFocusedId();
  const root: AccessibilityNode[] = [];
  const counter = { count: 0 };
  for (const node of layout) buildNode(node, root, byId, labels, focusedId, counter);
  return {
    version: 1,
    root,
    focusedId: focusedId ?? null,
    textScale: options.textScale ?? getEffectiveTextScale(),
    highContrast: options.highContrast ?? isHighContrast(),
  };
}

/** Flattens the tree (or a list of nodes) in depth-first pre-order. */
export function flattenAccessibilityTree(tree: AccessibilityTree | AccessibilityNode[]): AccessibilityNode[] {
  const out: AccessibilityNode[] = [];
  const visit = (nodes: AccessibilityNode[]) => {
    for (const node of nodes) {
      out.push(node);
      visit(node.children);
    }
  };
  visit(Array.isArray(tree) ? tree : tree.root);
  return out;
}

/** Finds the first node with the given id. */
export function findAccessibilityNode(
  tree: AccessibilityTree | AccessibilityNode[],
  id: string
): AccessibilityNode | null {
  for (const node of flattenAccessibilityTree(tree)) {
    if (node.id === id) return node;
  }
  return null;
}

/** Human-readable indented dump of a tree (also used for `serialize(..., "text")`). */
export function describeAccessibilityTree(tree: AccessibilityTree | AccessibilityNode[]): string {
  const lines: string[] = [];
  const visit = (nodes: AccessibilityNode[], depth: number) => {
    for (const node of nodes) {
      const flags: string[] = [];
      const s = node.states;
      if (s.disabled) flags.push("disabled");
      if (s.selected !== undefined) flags.push(s.selected ? "selected" : "unselected");
      if (s.checked !== undefined) flags.push(s.checked === "mixed" ? "checked=mixed" : s.checked ? "checked" : "unchecked");
      if (s.expanded !== undefined) flags.push(s.expanded ? "expanded" : "collapsed");
      if (s.pressed !== undefined) flags.push(s.pressed === "mixed" ? "pressed=mixed" : s.pressed ? "pressed" : "not-pressed");
      if (s.required) flags.push("required");
      if (s.invalid) flags.push("invalid");
      if (s.readOnly) flags.push("readonly");
      if (s.busy) flags.push("busy");
      if (s.modal) flags.push("modal");
      if (s.current) flags.push("current=" + s.current);
      if (s.focused) flags.push("focused");
      if (node.live) flags.push("live=" + node.live);
      let line = "  ".repeat(depth) + "- " + node.role;
      if (node.name) line += ' "' + node.name + '"';
      if (node.id) line += " [" + node.id + "]";
      if (node.value !== undefined) line += " value=" + JSON.stringify(node.value);
      if (node.level !== undefined) line += " level=" + node.level;
      if (flags.length) line += " (" + flags.join(", ") + ")";
      lines.push(line);
      visit(node.children, depth + 1);
    }
  };
  visit(Array.isArray(tree) ? tree : tree.root, 0);
  return lines.join("\n");
}

// State flag bits shared with the native bridges (Core/common/hollow_core.c and
// the Windows UIA provider parse these flags in the same order).
export const A11Y_FLAG = {
  disabled: 1, selected: 2, checked: 4, mixed: 8, expanded: 16, collapsed: 32,
  required: 64, invalid: 128, readOnly: 256, hidden: 512, busy: 1024, modal: 2048,
  focused: 4096, focusable: 8192, pressed: 16384, pressedMixed: 32768,
  current: 65536, hasPopup: 131072, atomic: 262144,
} as const;

function flattenStates(node: AccessibilityNode): number {
  const s = node.states, f = A11Y_FLAG;
  let flags = 0;
  if (s.disabled) flags |= f.disabled;
  if (s.selected) flags |= f.selected;
  if (s.checked === true) flags |= f.checked;
  else if (s.checked === "mixed") flags |= f.checked | f.mixed;
  if (s.expanded === true) flags |= f.expanded;
  else if (s.expanded === false) flags |= f.collapsed;
  if (s.required) flags |= f.required;
  if (s.invalid) flags |= f.invalid;
  if (s.readOnly) flags |= f.readOnly;
  if (s.hidden) flags |= f.hidden;
  if (s.busy) flags |= f.busy;
  if (s.modal) flags |= f.modal;
  if (s.focused) flags |= f.focused;
  if (node.focusable) flags |= f.focusable;
  if (s.pressed === true) flags |= f.pressed;
  else if (s.pressed === "mixed") flags |= f.pressed | f.pressedMixed;
  if (s.current) flags |= f.current;
  if (s.hasPopup) flags |= f.hasPopup;
  if (node.atomic) flags |= f.atomic;
  return flags;
}

function cleanField(value: string | undefined): string {
  return (value ?? "").replace(/[\r\n\x1f]+/g, " ").trim();
}

/**
 * Encodes the tree in the compact line format understood by the native
 * bridges: a "hollow-a11y-v1" header followed by one record per node with
 * \x1f-separated fields:
 * index, parent, id, role, name, description, value, flags, x, y, width,
 * height, actions, tabIndex, level, min, max, now, live.
 */
export function encodeAccessibilityTree(tree: AccessibilityTree): string {
  const lines: string[] = ["hollow-a11y-v1"];
  let nextIndex = 0;
  const emit = (node: AccessibilityNode, parent: number) => {
    const index = nextIndex++;
    const fields = [
      String(index), String(parent), cleanField(node.id), cleanField(node.role),
      cleanField(node.name), cleanField(node.description), cleanField(node.value),
      String(flattenStates(node)),
      String(Math.round(node.bounds.x)), String(Math.round(node.bounds.y)),
      String(Math.round(node.bounds.width)), String(Math.round(node.bounds.height)),
      node.actions.join(","),
      node.tabIndex !== undefined ? String(node.tabIndex) : "-999",
      node.level !== undefined ? String(node.level) : "-1",
      node.min !== undefined ? String(node.min) : "",
      node.max !== undefined ? String(node.max) : "",
      node.now !== undefined ? String(node.now) : "",
      node.live ?? "",
    ];
    lines.push(fields.join("\x1f"));
    for (const child of node.children) emit(child, index);
  };
  for (const rootNode of tree.root) emit(rootNode, -1);
  return lines.join("\n") + "\n";
}

/** Serializes an accessibility tree as "json", "text" (indented dump) or "native" (bridge record format). */
export function serializeAccessibilityTree(tree: AccessibilityTree, format: "json" | "text" | "native" = "json"): string {
  if (format === "text") return describeAccessibilityTree(tree);
  if (format === "native") return encodeAccessibilityTree(tree);
  return JSON.stringify(tree, null, 2);
}

// ---------------------------------------------------------------------------
// Screen reader announcements
// ---------------------------------------------------------------------------

export type AnnouncementPriority = "polite" | "assertive";

export interface Announcement {
  id: number;
  message: string;
  priority: AnnouncementPriority;
  source: string;
  label?: string;
  time: number;
}

export interface AnnounceOptions {
  priority?: AnnouncementPriority;
  /** Optional origin identifier (for example "toast" or a live region id). */
  source?: string;
  label?: string;
}

export interface AccessibilityNativeBridge {
  /** Sends the encoded "native" tree to the platform accessibility provider. */
  setTree?(encoded: string): void;
  /** Raises a screen reader announcement (polite or assertive). */
  announce?(text: string, priority: AnnouncementPriority): void;
  /** Pops one queued assistive-technology action as JSON (focus/invoke/select/toggle/expand/collapse/setvalue). */
  pollAction?(): string | null;
  /** Reads the OS text scale factor (1 = 100%). */
  getTextScale?(): number;
  /** Reads whether the OS high-contrast setting is on. */
  getHighContrast?(): boolean;
}

let nativeBridge: AccessibilityNativeBridge | null = null;
/** Installs the native bridge (hollow.ts wires the Bun/QuickJS native here; tests can install a fake). */
export function setAccessibilityNative(bridge: AccessibilityNativeBridge | null): void {
  nativeBridge = bridge;
}
export function getAccessibilityNative(): AccessibilityNativeBridge | null { return nativeBridge; }

const MAX_ANNOUNCEMENTS = 50;
let announcements: Announcement[] = [];
let announcementSeq = 0;
const announcementListeners = new Set<() => void>();
let announcementClock = 0;

function nowForAnnouncements(): number {
  const host = (globalThis as { performance?: { now?: () => number } }).performance;
  if (host && typeof host.now === "function") return Math.round(host.now());
  return typeof Date === "function" ? Date.now() - 1700000000000 : ++announcementClock;
}

function notifyAnnouncementListeners(): void {
  for (const listener of [...announcementListeners]) {
    try { listener(); } catch { /* ignore subscriber errors */ }
  }
}

/**
 * Announces a message to screen readers (native bridge) and records it in the
 * shared announcement history (capped at the last 50 entries).
 */
export function announce(message: string, options: AnnounceOptions = {}): Announcement {
  const text = collapse(String(message ?? ""));
  const priority: AnnouncementPriority = options.priority === "assertive" ? "assertive" : "polite";
  const entry: Announcement = {
    id: announcementSeq++,
    message: text,
    priority,
    source: options.source ?? "app",
    ...(options.label ? { label: options.label } : {}),
    time: nowForAnnouncements(),
  };
  announcements = [...announcements.slice(-(MAX_ANNOUNCEMENTS - 1)), entry];
  if (areAnnouncementsEnabled() && text) {
    try { nativeBridge?.announce?.(text, priority); } catch { /* native failures never break the app */ }
  }
  notifyAnnouncementListeners();
  return entry;
}

/** Announcement history, oldest first. */
export function getAnnouncements(): Announcement[] {
  return [...announcements];
}

export function clearAnnouncements(): void {
  if (announcements.length === 0) return;
  announcements = [];
  notifyAnnouncementListeners();
}

export function subscribeAnnouncements(listener: () => void): () => void {
  announcementListeners.add(listener);
  return () => { announcementListeners.delete(listener); };
}

/** Reactive announcement history hook. */
export function useAnnouncements(): Announcement[] {
  const [value, setValue] = useState<Announcement[]>(() => getAnnouncements());
  useEffect(() => {
    setValue(getAnnouncements());
    return subscribeAnnouncements(() => setValue(getAnnouncements()));
  }, []);
  return value;
}

/** Returns the stable announce() function for use in components. */
export function useAnnounce(): typeof announce {
  return announce;
}

// Live regions: aria-live / role="alert"|"status"|"log" text tracked between
// frames; changed text is announced with the region's politeness.
interface LiveRegionState { live: "polite" | "assertive"; atomic: boolean; text: string }
let liveRegions = new Map<string, LiveRegionState>();

function collectLiveRegions(nodes: LayoutNode[], out: Array<{ id: string; live: "polite" | "assertive"; atomic: boolean; text: string }>): void {
  for (const node of nodes) {
    if (node.visibility === "hidden" || node.ariaHidden === true) continue;
    const role = implicitRole(node);
    const live = node.ariaLive === "polite" || node.ariaLive === "assertive"
      ? node.ariaLive
      : (role && LIVE_ROLES[role]) || undefined;
    if (live) {
      const id = node.id ?? node.path ?? "";
      const text = collapse(node.ariaAtomic === false ? (node.text ?? "") : subtreeText(node));
      if (id) out.push({ id, live, atomic: node.ariaAtomic === true, text });
    }
    collectLiveRegions(node.children, out);
  }
}

/**
 * Diffs live-region text against the previous call and announces changed
 * non-empty content. First sightings only record a baseline. Returns the
 * announcements that were made.
 */
export function announceLiveRegions(layout: LayoutNode[]): Announcement[] {
  const found: Array<{ id: string; live: "polite" | "assertive"; atomic: boolean; text: string }> = [];
  collectLiveRegions(layout, found);
  const next = new Map<string, LiveRegionState>();
  const added: Announcement[] = [];
  for (const region of found) {
    next.set(region.id, { live: region.live, atomic: region.atomic, text: region.text });
    const previous = liveRegions.get(region.id);
    if (previous && previous.text !== region.text && region.text) {
      added.push(announce(region.text, { priority: region.live, source: region.id }));
    }
  }
  liveRegions = next;
  return added;
}

/** Clears live-region baselines (tests and window teardown). */
export function resetLiveRegions(): void {
  liveRegions = new Map();
}

// ---------------------------------------------------------------------------
// OS settings
// ---------------------------------------------------------------------------

/** Polls the OS text scale and high contrast settings through the bridge. Returns true on change. */
export function pollAccessibilitySettings(bridge: AccessibilityNativeBridge | null = nativeBridge): boolean {
  if (!bridge) return false;
  let textScale: number | undefined;
  let highContrast: boolean | undefined;
  try {
    const scale = bridge.getTextScale?.();
    if (typeof scale === "number" && Number.isFinite(scale) && scale > 0) textScale = scale;
    const contrast = bridge.getHighContrast?.();
    if (typeof contrast === "boolean") highContrast = contrast;
  } catch { return false; }
  if (textScale === undefined && highContrast === undefined) return false;
  return setSystemAccessibility({
    ...(textScale !== undefined ? { textScale } : {}),
    ...(highContrast !== undefined ? { highContrast } : {}),
  });
}

/** Alias for pollAccessibilitySettings() for callers that want to force a refresh. */
export function refreshAccessibilitySettings(): boolean {
  return pollAccessibilitySettings();
}

/** Effective text scale (app override or OS setting). */
export function getTextScale(): number { return getEffectiveTextScale(); }

/** Effective high-contrast state (app override or OS setting). */
export function getHighContrast(): boolean { return isHighContrast(); }

/** Subscribes to any accessibility setting change (config, OS text scale, high contrast). */
export function subscribeAccessibility(listener: () => void): () => void {
  return subscribeAccessibilityConfig(listener);
}

/** Alias of subscribeAccessibility for ergonomic naming. */
export const onAccessibilityChange = subscribeAccessibility;

function useAccessibilityValue<T>(read: () => T): T {
  const [value, setValue] = useState<T>(read);
  useEffect(() => {
    setValue(read());
    return subscribeAccessibility(() => setValue(read()));
  }, []);
  return value;
}

export function useTextScale(): number { return useAccessibilityValue(getTextScale); }
export function useHighContrast(): boolean { return useAccessibilityValue(getHighContrast); }
export function useSystemAccessibility() { return useAccessibilityValue(getSystemAccessibility); }

// ---------------------------------------------------------------------------
// Native tree sync and action polling
// ---------------------------------------------------------------------------

let lastNativeTree = "";
let lastTree: AccessibilityTree | null = null;

/** Clears the tree-sync cache (tests and window close). */
export function resetAccessibilityRuntime(): void {
  lastNativeTree = "";
  lastTree = null;
}

/**
 * Builds the tree and pushes it to the native bridge when its encoded form
 * changed since the last call. Returns the current tree.
 */
export function syncAccessibilityTree(layout: LayoutNode[], options: BuildAccessibilityTreeOptions = {}): AccessibilityTree {
  const tree = buildAccessibilityTree(layout, options);
  const encoded = encodeAccessibilityTree(tree);
  if (encoded !== lastNativeTree) {
    lastNativeTree = encoded;
    lastTree = tree;
    try { nativeBridge?.setTree?.(encoded); } catch { /* ignore bridge failures */ }
  }
  return tree;
}

/** The last tree pushed by syncAccessibilityTree (or null). */
export function getLastAccessibilityTree(): AccessibilityTree | null { return lastTree; }

export interface AccessibilityAction {
  action: "focus" | "invoke" | "select" | "toggle" | "expand" | "collapse" | "setvalue" | string;
  id: string;
  value?: number | string;
}

/**
 * Drains queued assistive-technology actions from the bridge and applies them
 * to the current layout tree. Returns the actions that were applied.
 */
export function pollAccessibilityActions(
  layout: LayoutNode[],
  bridge: AccessibilityNativeBridge | null = nativeBridge
): AccessibilityAction[] {
  if (!bridge || typeof bridge.pollAction !== "function") return [];
  const applied: AccessibilityAction[] = [];
  for (let i = 0; i < 32; i++) {
    let raw: string | null = null;
    try { raw = bridge.pollAction(); } catch { break; }
    if (!raw) break;
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { continue; }
    if (!parsed || typeof parsed !== "object") continue;
    const action = typeof (parsed as { action?: unknown }).action === "string" ? (parsed as { action: string }).action : "";
    const id = typeof (parsed as { id?: unknown }).id === "string" ? (parsed as { id: string }).id : "";
    if (!action || !id) continue;
    const value = (parsed as { value?: unknown }).value;
    const entry: AccessibilityAction = { action, id, ...(typeof value === "number" || typeof value === "string" ? { value } : {}) };
    if (action === "focus") {
      if (focusNodeById(layout, id)) applied.push(entry);
    } else if (action === "invoke" || action === "select" || action === "toggle" || action === "expand" || action === "collapse") {
      if (activateNodeById(layout, id)) applied.push(entry);
    } else if (action === "setvalue") {
      const next = typeof value === "string" || typeof value === "number" ? String(value) : null;
      if (next !== null && setNodeValueById(layout, id, next)) applied.push(entry);
    }
  }
  return applied;
}

/** Convenience snapshot for component tests: tree, text dump and JSON. */
export function createAccessibilitySnapshot(layout: LayoutNode[], options: BuildAccessibilityTreeOptions = {}) {
  const tree = buildAccessibilityTree(layout, options);
  return {
    tree,
    description: describeAccessibilityTree(tree),
    json: serializeAccessibilityTree(tree, "json"),
  };
}
