/**
 * Accessibility audit: static checks over a positioned LayoutNode tree that
 * component tests and the dev-time per-frame audit can run without a native
 * backend. Issues are reported through devtools diagnostics (source "a11y").
 */
import type { LayoutNode } from "./layout";
import { getLayoutTree } from "./refs";
import { parseCssColor, type RgbaColor } from "./shadow";
import { reportDiagnostic } from "./devtools";
import { ACCESSIBILITY_ROLES, buildAccessibilityTree, flattenAccessibilityTree, type AccessibilityNode } from "./accessibility";
import { useEffect, useState } from "./hooks";
import { isAuditEnabled } from "./a11y-config";

export type AccessibilityAuditSeverity = "error" | "warning" | "info";

export interface AccessibilityAuditIssue {
  rule: string;
  severity: AccessibilityAuditSeverity;
  message: string;
  id?: string;
  path?: string;
  role?: string;
}

export interface AccessibilityAuditOptions {
  /** Minimum interactive target size in pixels (default 24, WCAG 2.2 AA). */
  minTargetSize?: number;
  /** Check text contrast against the nearest opaque background (default true). */
  contrast?: boolean;
}

export interface AccessibilityAuditResult {
  issues: AccessibilityAuditIssue[];
  errorCount: number;
  warningCount: number;
  ok: boolean;
}

const KNOWN_ROLES = new Set<string>(ACCESSIBILITY_ROLES);
const INTERACTIVE_ROLES = new Set<string>([
  "button", "link", "checkbox", "radio", "switch", "slider", "spinbutton", "textbox",
  "searchbox", "combobox", "listbox", "option", "tab", "menuitem", "menuitemcheckbox",
  "menuitemradio", "treeitem", "scrollbar",
]);
const NATIVE_INTERACTIVE_TAGS = new Set<string>(["button", "a", "input", "select", "textarea", "summary"]);
const NAME_FROM_CONTENT_ROLES = new Set<string>([
  "button", "link", "checkbox", "radio", "switch", "option", "menuitem",
  "menuitemcheckbox", "menuitemradio", "tab", "treeitem",
]);

function indexLayout(nodes: LayoutNode[], out: Map<string, LayoutNode> = new Map()): Map<string, LayoutNode> {
  for (const node of nodes) {
    if (node.id && !out.has(node.id)) out.set(node.id, node);
    indexLayout(node.children, out);
  }
  return out;
}

function relativeLuminance(color: RgbaColor): number {
  const channel = (value: number) => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

function contrastRatio(a: RgbaColor, b: RgbaColor): number {
  const la = relativeLuminance(a), lb = relativeLuminance(b);
  const lighter = Math.max(la, lb), darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function resolveColor(input: string | undefined, fallback: RgbaColor): RgbaColor | null {
  if (!input) return null;
  const parsed = parseCssColor(input.trim());
  return parsed ?? null;
}

function nearestBackground(node: LayoutNode, ancestors: LayoutNode[]): RgbaColor {
  const candidates: LayoutNode[] = [];
  if (node.background) candidates.push(node);
  for (let i = ancestors.length - 1; i >= 0; i--) candidates.push(ancestors[i]);
  for (const candidate of candidates) {
    const color = resolveColor(candidate.background ?? candidate.backgroundGradient?.from, { r: 0, g: 0, b: 0, a: 255 });
    if (color && color.a >= 250) return color;
  }
  return { r: 255, g: 255, b: 255, a: 255 };
}

function subtreeText(node: LayoutNode): string {
  let text = node.text ?? "";
  for (const child of node.children) text += " " + subtreeText(child);
  return text;
}

function normalize(text: string): string { return text.replace(/\s+/g, " ").trim(); }

/**
 * Runs the accessibility audit rules against a layout tree:
 * interactive-name, interactive-role, interactive-focusable, textbox-label,
 * aria-valid, aria-references, heading-order, duplicate-id, hidden-focusable,
 * small-target, contrast and positive-tabindex.
 */
export function auditAccessibility(
  layout: LayoutNode[],
  options: AccessibilityAuditOptions = {}
): AccessibilityAuditResult {
  const issues: AccessibilityAuditIssue[] = [];
  const add = (issue: AccessibilityAuditIssue) => issues.push(issue);
  const minTarget = typeof options.minTargetSize === "number" && Number.isFinite(options.minTargetSize) ? options.minTargetSize : 24;
  const checkContrast = options.contrast !== false;
  const byId = indexLayout(layout);
  const seenIds = new Set<string>();
  const duplicateReported = new Set<string>();

  // --- Layout walk: ids, roles, clickables, focusability, targets, contrast ---
  const walk = (nodes: LayoutNode[], ancestors: LayoutNode[], hiddenAncestor: boolean) => {
    for (const node of nodes) {
      if (node.visibility === "hidden") continue;
      const labelFor = node.htmlFor;
      const role = (node.role ?? "").trim().toLowerCase();
      const presentation = role === "presentation" || role === "none";
      const hidden = hiddenAncestor || node.ariaHidden === true;
      if (node.id) {
        if (seenIds.has(node.id) && !duplicateReported.has(node.id)) {
          duplicateReported.add(node.id);
          add({ rule: "duplicate-id", severity: "error", message: "Duplicate id \"" + node.id + "\"; ids must be unique", id: node.id, path: node.path });
        }
        seenIds.add(node.id);
      }
      if (role && !KNOWN_ROLES.has(role) && !presentation) {
        add({ rule: "aria-valid", severity: "error", message: "Unknown ARIA role \"" + node.role + "\"", id: node.id, path: node.path, role: node.role });
      }
      for (const [attribute, ids] of [
        ["aria-labelledby", node.ariaLabelledBy],
        ["aria-describedby", node.ariaDescribedBy],
        ["aria-controls", node.ariaControls],
      ] as Array<[string, string | undefined]>) {
        if (!ids) continue;
        for (const ref of ids.split(/\s+/).filter(Boolean)) {
          if (!byId.has(ref)) {
            add({ rule: "aria-references", severity: "error", message: attribute + " references missing id \"" + ref + "\"", id: node.id, path: node.path, role: node.role });
          }
        }
      }
      if (hidden && node.focusable && node.disabled !== true && node.ariaDisabled !== true) {
        add({ rule: "hidden-focusable", severity: "error", message: "Focusable element is hidden from assistive technology", id: node.id, path: node.path, role: node.role });
      }
      if (typeof node.tabIndex === "number" && node.tabIndex > 0 && node.focusable) {
        add({ rule: "positive-tabindex", severity: "warning", message: "Positive tabIndex " + node.tabIndex + " overrides the natural focus order; prefer tree order or configure focus.orderIds", id: node.id, path: node.path, role: node.role });
      }
      const clickable = typeof node.onClick === "function" && !labelFor && !presentation && node.disabled !== true;
      if (clickable) {
        const nativeInteractive = NATIVE_INTERACTIVE_TAGS.has(node.type) || !!role;
        if (!nativeInteractive) {
          add({ rule: "interactive-role", severity: "warning", message: "Clickable <" + node.type + "> has no role; add role=\"button\" (or another control role)", id: node.id, path: node.path });
        }
        if (!node.focusable && !hidden) {
          add({ rule: "interactive-focusable", severity: "error", message: "Clickable element is not keyboard focusable; add focusable and tabIndex={0}", id: node.id, path: node.path, role: node.role });
        }
      }
      if (clickable && !hidden && node.width > 0 && node.height > 0 &&
        (node.width < minTarget - 0.001 || node.height < minTarget - 0.001)) {
        add({ rule: "small-target", severity: "warning", message: "Interactive target is " + Math.round(node.width) + "x" + Math.round(node.height) + "px, smaller than the " + minTarget + "px minimum", id: node.id, path: node.path, role: node.role });
      }
      if (checkContrast && !hidden && node.text && normalize(node.text).length > 0) {
        const foreground = resolveColor(node.color, { r: 0, g: 0, b: 0, a: 255 }) ?? { r: 240, g: 240, b: 245, a: 255 };
        if (foreground.a >= 250) {
          const background = nearestBackground(node, ancestors);
          const ratio = contrastRatio(foreground, background);
          const fontSize = node.fontSize ?? 16;
          const large = fontSize >= 24 || (fontSize >= 18.66 && (node.fontWeight ?? 400) >= 700);
          const required = large ? 3 : 4.5;
          if (ratio + 0.01 < required) {
            add({ rule: "contrast", severity: "warning", message: "Text contrast " + ratio.toFixed(2) + ":1 is below the " + required + ":1 minimum", id: node.id, path: node.path, role: node.role });
          }
        }
      }
      walk(node.children, [...ancestors, node], hidden);
    }
  };
  walk(layout, [], false);

  // --- Semantic tree checks: names, headings ---
  const tree = buildAccessibilityTree(layout);
  const nodes = flattenAccessibilityTree(tree);
  const nodeById = new Map<string, AccessibilityNode>();
  for (const item of nodes) if (item.id && !nodeById.has(item.id)) nodeById.set(item.id, item);

  let previousHeading = 0;
  for (const item of nodes) {
    const role = String(item.role).toLowerCase();
    const interactive = INTERACTIVE_ROLES.has(role) || item.actions.some(action => action === "invoke" || action === "select" || action === "toggle");
    if (interactive && !item.states.hidden && !item.name.trim()) {
      add({ rule: "interactive-name", severity: "error", message: "Interactive " + role + " has no accessible name; add aria-label, aria-labelledby or visible text", id: item.id || undefined, path: item.path, role });
    }
    if ((role === "textbox" || role === "searchbox") && !item.states.hidden) {
      const source = item.id ? byId.get(item.id) : undefined;
      if (source && !source.ariaLabel && !source.ariaLabelledBy && source.placeholder && normalize(item.name) === normalize(source.placeholder)) {
        // Label association is resolved by the tree name algorithm; only flag
        // fields whose name comes from placeholder text alone.
        const labelledNodes: LayoutNode[] = [];
        const findLabels = (list: LayoutNode[]) => {
          for (const candidate of list) {
            if (candidate.htmlFor && candidate.htmlFor === item.id) labelledNodes.push(candidate);
            findLabels(candidate.children);
          }
        };
        findLabels(layout);
        const hasLabelElement = labelledNodes.some(label => normalize(subtreeText(label)).length > 0);
        if (!hasLabelElement) {
          add({ rule: "textbox-label", severity: "warning", message: "Text field uses its placeholder as its only label; add a visible label or aria-label", id: item.id || undefined, path: item.path, role });
        }
      }
    }
    if (role === "heading" && typeof item.level === "number" && item.level > 0) {
      if (previousHeading > 0 && item.level > previousHeading + 1) {
        add({ rule: "heading-order", severity: "warning", message: "Heading level skips from h" + previousHeading + " to h" + item.level, id: item.id || undefined, path: item.path, role });
      }
      previousHeading = item.level;
    }
  }

  const errorCount = issues.filter(issue => issue.severity === "error").length;
  const warningCount = issues.filter(issue => issue.severity === "warning").length;
  return { issues, errorCount, warningCount, ok: errorCount === 0 && warningCount === 0 };
}

/** Formats an audit result as lines, or "No accessibility issues found." when clean. */
export function formatAccessibilityAudit(result: AccessibilityAuditResult): string {
  if (result.issues.length === 0) return "No accessibility issues found.";
  return result.issues.map(issue => {
    const location = issue.id ? " [" + issue.id + "]" : issue.path ? " [" + issue.path + "]" : "";
    return issue.severity + " " + issue.rule + location + ": " + issue.message;
  }).join("\n");
}

/** Runs the audit and reports each issue through the diagnostics ring (source "a11y"). */
export function reportAccessibilityAudit(
  layout: LayoutNode[],
  options: AccessibilityAuditOptions = {}
): AccessibilityAuditResult {
  const result = auditAccessibility(layout, options);
  for (const issue of result.issues) {
    reportDiagnostic(issue.severity === "error" ? "error" : "warn", "a11y", "[" + issue.rule + "]" + (issue.id ? " " + issue.id + ":" : "") + " " + issue.message);
  }
  return result;
}

/**
 * Component-test / dev hook: audits the last committed layout after every
 * render and returns the latest result. The result only changes identity when
 * the formatted report changes, so using it cannot cause a render loop.
 */
export function useAccessibilityAudit(options: AccessibilityAuditOptions = {}): AccessibilityAuditResult | null {
  const [result, setResult] = useState<AccessibilityAuditResult | null>(null);
  useEffect(() => {
    const next = auditAccessibility(getLayoutTree(), options);
    setResult(previous => previous && formatAccessibilityAudit(previous) === formatAccessibilityAudit(next) ? previous : next);
  });
  return result;
}

/** Per-frame audit entry used by the window runtime when config.audit is enabled. */
export function auditFrameIfEnabled(layout: LayoutNode[]): AccessibilityAuditResult | null {
  if (!isAuditEnabled()) return null;
  return reportAccessibilityAudit(layout);
}
