import { afterEach, describe, expect, test } from "bun:test";
import { beginRender, commitRender, setRenderScheduler, useEffect, useState, useRef } from "../runtime/hooks";
import { setHollowHost } from "../runtime/host";
import { setMeasureFn } from "../runtime/measure";
import { render, type RenderNode } from "../runtime/renderer";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import {
  blurNodeById, clearFocusScopes, dispatchClick, dispatchKeyboard, focusFirstInContainer, focusNodeById,
  getFocusedId, getFocusScope, isFocusVisible, popFocusScope, pushFocusScope, resetInteractionState, setFocusVisible,
} from "../runtime/events";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { getLayoutTree, resetHostRefs } from "../runtime/refs";
import { resetComponentInstances } from "../runtime/component";
import { createPaintCommands } from "../runtime/paint";
import { clearDiagnostics, getDiagnostics } from "../runtime/devtools";
import { highContrastTheme } from "../runtime/styling/theme";
import type { HollowInputEvent, HollowKeyEvent } from "../runtime/keyboard";
import {
  A11Y_FLAG,
  ACCESSIBILITY_ROLES,
  Button,
  Calendar,
  Checkbox,
  DateTimePicker,
  Dialog,
  DropdownMenu,
  Label,
  RadioGroup,
  Select,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  TextInput,
  ThemeProvider,
  announce,
  announceLiveRegions,
  areAnnouncementsEnabled,
  auditAccessibility,
  auditFrameIfEnabled,
  buildAccessibilityTree,
  clearAnnouncements,
  configureAccessibility,
  createAccessibilitySnapshot,
  describeAccessibilityTree,
  encodeAccessibilityTree,
  findAccessibilityNode,
  flattenAccessibilityTree,
  formatAccessibilityAudit,
  getAccessibilityConfig,
  getAnnouncements,
  getEffectiveTextScale,
  getFocusConfig,
  getFocusRingOptions,
  getHighContrast,
  getSystemAccessibility,
  getTextScale,
  isAuditEnabled,
  isHighContrast,
  pollAccessibilityActions,
  pollAccessibilitySettings,
  reportAccessibilityAudit,
  resetAccessibilityConfig,
  resetAccessibilityRuntime,
  resetLiveRegions,
  serializeAccessibilityTree,
  setAccessibilityNative,
  setSystemAccessibility,
  subscribeAccessibilityConfig,
  subscribeAnnouncements,
  syncAccessibilityTree,
  useAnnounce,
  useAnnouncements,
  useHighContrast,
  useTextScale,
  useTheme,
} from "../runtime/api";

setRenderScheduler(() => {});

function installStubHost() {
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setHollowHost({
    name: "test",
    platform: "linux",
    initNative: () => { throw new Error("native backend is not available in unit tests"); },
    setTimeout: () => 0,
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
    preloadImage: () => {},
    getCachedImagePath: () => undefined,
  });
}

installStubHost();

afterEach(() => {
  blurNodeById([], undefined);
  resetInteractionState();
  clearFocusScopes();
  resetComponentInstances();
  resetHostRefs();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
  setContentHeight(0);
  setRenderScheduler(() => {});
  setAccessibilityNative(null);
  resetAccessibilityConfig();
  setSystemAccessibility({ textScale: 1, highContrast: false });
  clearAnnouncements();
  resetAccessibilityRuntime();
  resetLiveRegions();
  clearDiagnostics();
  setFocusVisible(true);
  installStubHost();
});

function layoutOf(element: unknown, width = 700): LayoutNode[] {
  beginRender();
  const tree = render(element as never);
  return calculateLayout(tree, width, 0, 0);
}

function rerender(element: unknown, width = 700): LayoutNode[] {
  return layoutOf(element, width);
}

function findLayoutNode(nodes: LayoutNode[], id: string): LayoutNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findLayoutNode(node.children, id);
    if (found) return found;
  }
  return null;
}

function requireLayoutNode(nodes: LayoutNode[], id: string): LayoutNode {
  const node = findLayoutNode(nodes, id);
  if (!node) throw new Error("Layout node not found: " + id);
  return node;
}

function collectTextNodes(nodes: LayoutNode[], out: LayoutNode[] = []): LayoutNode[] {
  for (const node of nodes) {
    if (node.text !== undefined) out.push(node);
    collectTextNodes(node.children, out);
  }
  return out;
}

function keydown(key: string, shiftKey = false): HollowKeyEvent {
  return { type: "keydown", key, keyCode: 0, shiftKey, ctrlKey: false, altKey: false, metaKey: false, repeat: false };
}

function keydownEvent(key: string, shiftKey = false): HollowInputEvent {
  return keydown(key, shiftKey);
}

function clickLayoutNode(nodes: LayoutNode[], id: string): boolean {
  const node = requireLayoutNode(nodes, id);
  return dispatchClick(nodes, node.x + node.width / 2, node.y + node.height / 2);
}

function rulesOf(layout: LayoutNode[], options?: Parameters<typeof auditAccessibility>[1]): string[] {
  return auditAccessibility(layout, options).issues.map((issue) => issue.rule);
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

describe("accessibility configuration", () => {
  test("defaults, clamping and effective system settings", () => {
    expect(getAccessibilityConfig()).toEqual({});
    expect(getEffectiveTextScale()).toBe(1);
    expect(isHighContrast()).toBe(false);
    expect(getFocusConfig()).toMatchObject({ order: "dom", orderIds: [], wrap: true });
    expect(getFocusRingOptions()).toEqual({ style: "ring", color: "#2563eb", width: 2, offset: 2, radius: "auto", visible: "always" });
    expect(areAnnouncementsEnabled()).toBe(true);
    expect(isAuditEnabled()).toBe(false);

    configureAccessibility({ textScale: 10 });
    expect(getEffectiveTextScale()).toBe(4);
    configureAccessibility({ textScale: 0.1 });
    expect(getEffectiveTextScale()).toBe(0.5);
    configureAccessibility({ textScale: Number.NaN });
    expect(getEffectiveTextScale()).toBe(1);
    configureAccessibility({ textScale: "system" });

    expect(setSystemAccessibility({ textScale: 1.5 })).toBe(true);
    expect(setSystemAccessibility({ textScale: 1.5 })).toBe(false);
    expect(getEffectiveTextScale()).toBe(1.5);
    expect(getTextScale()).toBe(1.5);
    configureAccessibility({ textScale: 2 });
    expect(getEffectiveTextScale()).toBe(2);
    expect(getSystemAccessibility().textScale).toBe(1.5);
    configureAccessibility({ textScale: "system" });

    expect(setSystemAccessibility({ highContrast: true })).toBe(true);
    expect(isHighContrast()).toBe(true);
    expect(getHighContrast()).toBe(true);
    configureAccessibility({ highContrast: "off" });
    expect(isHighContrast()).toBe(false);
    configureAccessibility({ highContrast: "on" });
    expect(isHighContrast()).toBe(true);
    configureAccessibility({ highContrast: "system" });
    expect(isHighContrast()).toBe(true);
    setSystemAccessibility({ highContrast: false });
    expect(isHighContrast()).toBe(false);
    configureAccessibility({ highContrast: "on" });
    setSystemAccessibility({ highContrast: false });
    expect(isHighContrast()).toBe(true);
  });

  test("merges overrides, normalizes focus options and notifies subscribers", () => {
    let notifications = 0;
    const unsubscribe = subscribeAccessibilityConfig(() => { notifications++; });
    subscribeAccessibilityConfig(() => { throw new Error("subscriber boom"); });

    configureAccessibility({ textScale: 1.5, audit: true, announcements: false });
    expect(notifications).toBe(1);
    expect(isAuditEnabled()).toBe(true);
    expect(areAnnouncementsEnabled()).toBe(false);

    configureAccessibility({
      focus: { order: "custom", orderIds: ["c", "a"], wrap: false, ring: { style: "underline", width: 4, offset: 3, color: "#ff0000" } },
    });
    expect(getFocusConfig()).toEqual({
      order: "custom",
      orderIds: ["c", "a"],
      wrap: false,
      ring: { style: "underline", color: "#ff0000", width: 4, offset: 3, radius: "auto", visible: "always" },
    });
    // Nested ring keys merge over the previous ring; unknown values fall back to defaults.
    configureAccessibility({ focus: { ring: { style: "nope" as never, visible: "sometimes" as never, width: -3, color: "  " } } });
    expect(getFocusRingOptions()).toEqual({ style: "ring", color: "#2563eb", width: 0, offset: 3, radius: "auto", visible: "always" });
    configureAccessibility({ textScale: 2 });
    expect(getFocusConfig().order).toBe("custom");
    expect(getFocusConfig().orderIds).toEqual(["c", "a"]);

    const before = notifications;
    configureAccessibility({ audit: false });
    expect(notifications).toBe(before + 1);

    resetAccessibilityConfig();
    expect(getAccessibilityConfig()).toEqual({});
    expect(getFocusConfig().order).toBe("dom");
    expect(areAnnouncementsEnabled()).toBe(true);
    expect(notifications).toBe(before + 2);

    unsubscribe();
    configureAccessibility({ audit: true });
    expect(notifications).toBe(before + 2);
  });
});

// ---------------------------------------------------------------------------
// Text scaling, high contrast and focus ring
// ---------------------------------------------------------------------------

describe("text scaling and high contrast", () => {
  test("multiplies layout font sizes by the effective text scale", () => {
    function TextHarness() {
      return <column style={{ width: 300 }}><text style={{ fontSize: 20, color: "#000000" }}>Hello</text></column>;
    }
    beginRender();
    const layout = calculateLayout(render(<TextHarness />), 300, 0, 0);
    const base = collectTextNodes(layout).find((node) => node.text === "Hello")!;
    expect(base.fontSize).toBe(20);
    const baseHeight = base.height;

    configureAccessibility({ textScale: 2 });
    beginRender();
    const layoutScaled = calculateLayout(render(<TextHarness />), 300, 0, 0);
    const node = collectTextNodes(layoutScaled).find((n) => n.text === "Hello")!;
    expect(node.fontSize).toBe(40);
    expect(node.height).toBeGreaterThan(baseHeight);

    configureAccessibility({ textScale: "system" });
    setSystemAccessibility({ textScale: 1.5 });
    beginRender();
    const systemLayout = calculateLayout(render(<TextHarness />), 300, 0, 0);
    expect(collectTextNodes(systemLayout).find((n) => n.text === "Hello")!.fontSize).toBe(30);

    configureAccessibility({ textScale: 1.25 });
    beginRender();
    const overrideLayout = calculateLayout(render(<TextHarness />), 300, 0, 0);
    expect(collectTextNodes(overrideLayout).find((n) => n.text === "Hello")!.fontSize).toBe(25);
  });

  test("ThemeProvider and useTheme switch to the high-contrast palette", () => {
    let palette = "";
    function ThemeReader() {
      const theme = useTheme();
      palette = theme.colors.background + "/" + theme.colors.foreground + "/" + theme.colors.ring;
      return <text>{theme.colors.background}</text>;
    }
    layoutOf(<ThemeProvider><ThemeReader /></ThemeProvider>);
    expect(palette).toBe("#ffffff/#0a0a0a/#a1a1a1");

    configureAccessibility({ highContrast: "on" });
    beginRender();
    calculateLayout(render(<ThemeProvider><ThemeReader /></ThemeProvider>), 300, 0, 0);
    expect(palette).toBe(highContrastTheme.colors.background + "/" + highContrastTheme.colors.foreground + "/" + highContrastTheme.colors.ring);
    expect(palette).toBe("#000000/#ffffff/#00e5ff");

    configureAccessibility({ highContrast: "system" });
    setSystemAccessibility({ highContrast: true });
    beginRender();
    calculateLayout(render(<ThemeProvider><ThemeReader /></ThemeProvider>), 300, 0, 0);
    expect(palette).toBe("#000000/#ffffff/#00e5ff");

    let scaled = 0;
    let contrast = false;
    function HookReader() {
      scaled = useTextScale();
      contrast = useHighContrast();
      return <text>{String(scaled)}</text>;
    }
    setSystemAccessibility({ textScale: 1.25 });
    beginRender();
    render(<HookReader />);
    commitRender();
    expect(scaled).toBe(1.25);
    expect(contrast).toBe(true);
  });

  test("paints the focus ring and honours ring style, colour and visibility", () => {
    function TargetHarness() {
      return <column style={{ width: 300, height: 200 }}><box id="target" focusable tabIndex={0} style={{ width: 100, height: 40, background: "#ffffff" }} /></column>;
    }
    const layout = layoutOf(<TargetHarness />);
    expect(createPaintCommands(layout, 300, 200).some((command) => command.type === "roundrect" && (command as any).borderColor === "#2563eb")).toBe(false);

    expect(focusNodeById(layout, "target")).toBe(true);
    const commands = createPaintCommands(layout, 300, 200);
    const ring = commands.find((command) => command.type === "roundrect" && (command as any).borderColor === "#2563eb") as any;
    expect(ring).toBeTruthy();
    expect(ring.borderWidth).toBe(2);
    const target = requireLayoutNode(layout, "target");
    expect(ring.width).toBe(100 + (2 + 2) * 2);
    expect(ring.x).toBe(target.x - 4);

    configureAccessibility({ focus: { ring: { style: "underline", color: "#ff0000", width: 4, offset: 3 } } });
    const underline = createPaintCommands(layout, 300, 200).find((command) => command.type === "rect" && (command as any).color === "#ff0000") as any;
    expect(underline).toBeTruthy();
    expect(underline.height).toBe(4);
    expect(underline.y).toBe(target.y + target.height + 3);

    configureAccessibility({ focus: { ring: { style: "none" } } });
    const none = createPaintCommands(layout, 300, 200);
    expect(none.some((command) => (command as any).borderColor === "#2563eb" || (command as any).borderColor === "#ff0000")).toBe(false);

    configureAccessibility({ focus: { ring: { style: "ring", visible: "keyboard" } } });
    resetAccessibilityConfig();
    configureAccessibility({ focus: { ring: { visible: "keyboard" } } });
    setFocusVisible(false);
    expect(createPaintCommands(layout, 300, 200).some((command) => (command as any).borderColor === "#2563eb")).toBe(false);
    setFocusVisible(true);
    expect(createPaintCommands(layout, 300, 200).some((command) => (command as any).borderColor === "#2563eb")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Accessibility tree
// ---------------------------------------------------------------------------

describe("accessibility tree", () => {
  function TreeHarness() {
    return (
      <column style={{ width: 500, background: "#ffffff" }}>
        <column id="root">
          <Button id="save" onClick={() => {}} aria-describedby="save-help" aria-expanded={false} aria-haspopup="menu">Save</Button>
          <text id="save-help">Writes changes</text>
          <Button id="off" disabled onClick={() => {}}>Disabled</Button>
          <Label htmlFor="email">Email</Label>
          <TextInput id="email" value="ada@example.com" onChange={() => {}} placeholder="you@example.com" />
          <Checkbox id="agree" checked={true} onChange={() => {}}>I agree</Checkbox>
          <Checkbox id="mixed" checked={false} indeterminate onChange={() => {}} aria-label="Partial" />
          <text id="heading" role="heading" aria-level={2} style={{ fontSize: 20 }}>Title</text>
          <box id="vol" role="slider" aria-label="Volume" aria-valuenow={30} aria-valuemin={0} aria-valuemax={100} focusable tabIndex={0} style={{ width: 120, height: 20 }} />
          <row id="radio" role="radio" aria-checked={true} aria-label="Option A" onClick={() => {}} focusable tabIndex={0} style={{ width: 100, height: 24 }} />
          <box id="hidden-vis" style={{ visibility: "hidden" }}><text>Secret</text></box>
          <box id="hidden-aria" aria-hidden="true" role="button" focusable tabIndex={0} style={{ width: 60, height: 24 }}><text>Ghost</text></box>
        </column>
      </column>
    );
  }

  test("builds roles, names, values, states and actions from the layout", () => {
    const layout = layoutOf(<TreeHarness />);
    const tree = buildAccessibilityTree(layout);
    expect(tree.version).toBe(1);
    expect(tree.textScale).toBe(1);
    expect(tree.highContrast).toBe(false);

    const save = findAccessibilityNode(tree, "save")!;
    expect(save.role).toBe("button");
    expect(save.name).toBe("Save");
    expect(save.description).toBe("Writes changes");
    expect(save.actions).toEqual(["focus", "invoke", "expand"]);
    expect(save.states.expanded).toBe(false);
    expect(save.states.hasPopup).toBe("menu");
    expect(save.states.disabled).toBeUndefined();
    expect(save.focusable).toBe(true);
    expect(save.tabIndex).toBe(0);
    expect(save.describedBy).toBe("save-help");

    const off = findAccessibilityNode(tree, "off")!;
    expect(off.name).toBe("Disabled");
    expect(off.states.disabled).toBe(true);
    expect(off.focusable).toBe(false);
    expect(off.actions).toEqual([]);

    const email = findAccessibilityNode(tree, "email")!;
    expect(email.role).toBe("textbox");
    expect(email.name).toBe("Email");
    expect(email.value).toBe("ada@example.com");
    expect(email.actions).toEqual(["focus"]);

    const agree = findAccessibilityNode(tree, "agree")!;
    expect(agree.role).toBe("checkbox");
    expect(agree.name).toBe("I agree");
    expect(agree.states.checked).toBe(true);
    expect(agree.actions).toEqual(["focus", "toggle"]);

    const mixed = findAccessibilityNode(tree, "mixed")!;
    expect(mixed.name).toBe("Partial");
    expect(mixed.states.checked).toBe("mixed");

    const heading = findAccessibilityNode(tree, "heading")!;
    expect(heading.role).toBe("heading");
    expect(heading.name).toBe("Title");
    expect(heading.level).toBe(2);

    const vol = findAccessibilityNode(tree, "vol")!;
    expect(vol.role).toBe("slider");
    expect(vol.name).toBe("Volume");
    expect(vol.value).toBe("30");
    expect(vol.min).toBe(0);
    expect(vol.max).toBe(100);
    expect(vol.now).toBe(30);

    const radio = findAccessibilityNode(tree, "radio")!;
    expect(radio.role).toBe("radio");
    expect(radio.states.checked).toBe(true);
    expect(radio.actions).toEqual(["focus", "select"]);

    const ghost = findAccessibilityNode(tree, "hidden-aria")!;
    expect(ghost.states.hidden).toBe(true);
    expect(ghost.name).toBe("Ghost");
    expect(findAccessibilityNode(tree, "hidden-vis")).toBeNull();
    // The label itself is not exposed as a standalone node; it names the field.
    expect(flattenAccessibilityTree(tree).some((node) => node.name === "Email" && node.role === "textbox")).toBe(true);
  });

  test("exposes aria-labelledby names, descriptions and focused state", () => {
    function LabelledHarness() {
      return (
        <column id="dlg" role="dialog" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-desc" focusable tabIndex={-1} style={{ width: 300 }}>
          <text id="dlg-title" style={{ fontSize: 18 }}>Delete item</text>
          <text id="dlg-desc">This cannot be undone</text>
          <button id="real-btn" onClick={() => {}} style={{ width: 100, height: 30 }}>Confirm</button>
          <a id="real-link" href="https://example.com" style={{ width: 100, height: 30 }}>Docs</a>
        </column>
      );
    }
    const layout = layoutOf(<LabelledHarness />);
    focusNodeById(layout, "dlg");
    const tree = buildAccessibilityTree(layout);
    expect(tree.focusedId).toBe("dlg");
    const dlg = findAccessibilityNode(tree, "dlg")!;
    expect(dlg.role).toBe("dialog");
    expect(dlg.name).toBe("Delete item");
    expect(dlg.description).toBe("This cannot be undone");
    expect(dlg.states).toMatchObject({ modal: true, focused: true });
    expect(dlg.actions).toEqual(["focus"]);
    expect(dlg.labelledBy).toBe("dlg-title");
    expect(dlg.describedBy).toBe("dlg-desc");

    const realButton = findAccessibilityNode(tree, "real-btn")!;
    expect(realButton.role).toBe("button");
    expect(realButton.name).toBe("Confirm");
    expect(realButton.actions).toEqual(["focus", "invoke"]);
    const realLink = findAccessibilityNode(tree, "real-link")!;
    expect(realLink.role).toBe("link");
    expect(realLink.name).toBe("Docs");
    expect(realLink.actions).toEqual(["focus", "invoke"]);
  });

  test("serializes json, text and native encodings with parent indexes", () => {
    const layout = layoutOf(
      <column id="root" role="group" style={{ width: 400 }}>
        <Button id="first" onClick={() => {}}>First</Button>
        <Button id="second" disabled onClick={() => {}}>Second</Button>
      </column>
    );
    const tree = buildAccessibilityTree(layout);
    const nodes = flattenAccessibilityTree(tree);

    const json = JSON.parse(serializeAccessibilityTree(tree, "json"));
    expect(json.version).toBe(1);
    expect(json.root[0].id).toBe("root");

    const text = serializeAccessibilityTree(tree, "text");
    expect(text).toBe(describeAccessibilityTree(tree));
    expect(text).toContain('- button "First" [first]');
    expect(text).toContain('- button "Second" [second] (disabled)');

    const native = encodeAccessibilityTree(tree);
    const lines = native.trimEnd().split("\n");
    expect(lines[0]).toBe("hollow-a11y-v1");
    expect(lines.length).toBe(nodes.length + 1);
    for (const line of lines.slice(1)) expect(line.split("\x1f").length).toBe(19);
    const records = lines.slice(1).map((line) => line.split("\x1f"));
    expect(records[0][1]).toBe("-1");
    const rootIndex = records.findIndex((fields) => fields[2] === "root");
    const first = records.find((fields) => fields[2] === "first")!;
    expect(first[1]).toBe(String(rootIndex));
    expect(first[3]).toBe("button");
    expect(first[4]).toBe("First");
    expect(first[12]).toBe("focus,invoke");
    expect(first[13]).toBe("0");
    const second = records.find((fields) => fields[2] === "second")!;
    expect(Number(second[7]) & A11Y_FLAG.disabled).toBe(A11Y_FLAG.disabled);

    const snapshot = createAccessibilitySnapshot(layout);
    expect(snapshot.description).toContain("button");
    expect(JSON.parse(snapshot.json).root[0].id).toBe("root");
    expect(ACCESSIBILITY_ROLES).toContain("button");
  });
});

// ---------------------------------------------------------------------------
// Announcements and live regions
// ---------------------------------------------------------------------------

describe("announcements", () => {
  test("records announcements, forwards them to the bridge and respects the toggle", () => {
    const forwarded: Array<[string, string]> = [];
    setAccessibilityNative({ announce: (text, priority) => { forwarded.push([text, priority]); } });
    let notifications = 0;
    const unsubscribe = subscribeAnnouncements(() => { notifications++; });

    const entry = announce("  File   saved  ", { priority: "assertive", source: "toast", label: "Save" });
    expect(entry.message).toBe("File saved");
    expect(entry.priority).toBe("assertive");
    expect(entry.source).toBe("toast");
    expect(entry.label).toBe("Save");
    expect(getAnnouncements()).toHaveLength(1);
    expect(forwarded).toEqual([["File saved", "assertive"]]);
    expect(notifications).toBe(1);

    announce("");
    expect(forwarded).toHaveLength(1);
    announce("Saved again");
    expect(forwarded[1]).toEqual(["Saved again", "polite"]);

    configureAccessibility({ announcements: false });
    announce("Quiet");
    expect(forwarded).toHaveLength(2);
    expect(getAnnouncements().map((a) => a.message)).toEqual(["File saved", "", "Saved again", "Quiet"]);

    // Throwing bridges never break the app.
    setAccessibilityNative({ announce: () => { throw new Error("bridge down"); } });
    configureAccessibility({ announcements: true });
    expect(() => announce("Still fine")).not.toThrow();

    unsubscribe();
    const before = notifications;
    clearAnnouncements();
    expect(getAnnouncements()).toHaveLength(0);
    expect(notifications).toBe(before);
  });

  test("announces live-region changes after the first sighting", () => {
    function Status({ text }: { text: string }) {
      return <column id="status" role="status"><text>{text}</text></column>;
    }
    function Alert({ text }: { text: string }) {
      return <column id="alert" role="alert"><text>{text}</text></column>;
    }
    const first = layoutOf(<column><Status text="Loading" /><Alert text="Watch out" /></column>);
    expect(announceLiveRegions(first)).toHaveLength(0);

    const second = rerender(<column><Status text="Done" /><Alert text="Watch out" /></column>);
    const announced = announceLiveRegions(second);
    expect(announced).toHaveLength(1);
    expect(announced[0].message).toBe("Done");
    expect(announced[0].priority).toBe("polite");
    expect(announced[0].source).toBe("status");

    const third = rerender(<column><Status text="Done" /><Alert text="Failure" /></column>);
    const alert = announceLiveRegions(third);
    expect(alert).toHaveLength(1);
    expect(alert[0].message).toBe("Failure");
    expect(alert[0].priority).toBe("assertive");

    resetLiveRegions();
    const fresh = rerender(<column><Status text="Another" /><Alert text="Failure" /></column>);
    expect(announceLiveRegions(fresh)).toHaveLength(0);
  });

  test("useAnnouncements and useAnnounce update components", () => {
    let seen = -1;
    let send: ReturnType<typeof useAnnounce> | null = null;
    function Reader() {
      const list = useAnnouncements();
      seen = list.length;
      send = useAnnounce();
      return <text id="out">{String(list.length)}</text>;
    }
    beginRender();
    render(<Reader />);
    commitRender();
    expect(seen).toBe(0);
    expect(typeof send).toBe("function");

    send!("Hello screen reader", { priority: "polite" });
    beginRender();
    render(<Reader />);
    commitRender();
    expect(seen).toBe(1);
    expect(getAnnouncements()[0].message).toBe("Hello screen reader");
  });
});

// ---------------------------------------------------------------------------
// Native bridge
// ---------------------------------------------------------------------------

describe("native accessibility bridge", () => {
  test("syncAccessibilityTree pushes only changed trees and can be reset", () => {
    const trees: string[] = [];
    setAccessibilityNative({ setTree: (encoded) => { trees.push(encoded); } });
    const layout = layoutOf(<column id="root" style={{ width: 300 }}><Button id="go" onClick={() => {}}>Go</Button></column>);

    const tree = syncAccessibilityTree(layout);
    expect(trees).toHaveLength(1);
    expect(trees[0].startsWith("hollow-a11y-v1\n")).toBe(true);
    expect(tree.root.length).toBeGreaterThan(0);

    syncAccessibilityTree(layout);
    expect(trees).toHaveLength(1);
    expect(getLayoutTree()).toBeTruthy();
    focusNodeById(layout, "go");
    syncAccessibilityTree(layout);
    expect(trees).toHaveLength(2);
    expect(trees[1]).toContain("\x1fgo\x1fbutton\x1fGo\x1f");

    resetAccessibilityRuntime();
    syncAccessibilityTree(layout);
    expect(trees).toHaveLength(3);

    // A throwing bridge is tolerated.
    setAccessibilityNative({ setTree: () => { throw new Error("no provider"); } });
    resetAccessibilityRuntime();
    expect(() => syncAccessibilityTree(layout)).not.toThrow();
  });

  test("pollAccessibilitySettings reads OS text scale and high contrast", () => {
    let scale = 1.5;
    let contrast = true;
    setAccessibilityNative({ getTextScale: () => scale, getHighContrast: () => contrast });
    expect(pollAccessibilitySettings()).toBe(true);
    expect(getSystemAccessibility()).toEqual({ textScale: 1.5, highContrast: true });
    expect(getTextScale()).toBe(1.5);
    expect(getHighContrast()).toBe(true);
    expect(pollAccessibilitySettings()).toBe(false);

    configureAccessibility({ textScale: 2, highContrast: "off" });
    expect(getTextScale()).toBe(2);
    expect(getHighContrast()).toBe(false);

    scale = 0;
    contrast = false;
    expect(pollAccessibilitySettings()).toBe(true);
    expect(getSystemAccessibility()).toEqual({ textScale: 1.5, highContrast: false });
    expect(getTextScale()).toBe(2);

    setAccessibilityNative({ getTextScale: () => 99 });
    expect(pollAccessibilitySettings()).toBe(true);
    expect(getSystemAccessibility().textScale).toBe(4);

    setAccessibilityNative({});
    expect(pollAccessibilitySettings()).toBe(false);
    expect(pollAccessibilitySettings(null)).toBe(false);
  });

  test("pollAccessibilityActions applies focus, activation and set-value actions", () => {
    let clicks = 0;
    let toggled = 0;
    let text = "";
    function ActionsHarness() {
      const [checked, setChecked] = useState(false);
      return (
        <column id="root" style={{ width: 400 }}>
          <box id="focusable" role="button" aria-label="Focusable" focusable tabIndex={0} onClick={() => { clicks++; }} style={{ width: 80, height: 32 }} />
          <row id="toggle" role="checkbox" aria-checked={checked} focusable tabIndex={0} onClick={() => { toggled++; setChecked(!checked); }} style={{ width: 80, height: 32 }}><text>Toggle</text></row>
          <box id="input" role="textbox" focusable tabIndex={0} onSetValue={(value: string) => { text = value; }} style={{ width: 200, height: 32 }} />
          <box id="locked" role="button" aria-label="Locked" disabled focusable tabIndex={-1} onClick={() => { clicks += 100; }} style={{ width: 80, height: 32 }} />
        </column>
      );
    }
    const layout = layoutOf(<ActionsHarness />);
    const queue: Array<string | null> = [
      JSON.stringify({ action: "focus", id: "focusable" }),
      JSON.stringify({ action: "invoke", id: "focusable" }),
      JSON.stringify({ action: "toggle", id: "toggle" }),
      JSON.stringify({ action: "select", id: "toggle" }),
      JSON.stringify({ action: "expand", id: "focusable" }),
      JSON.stringify({ action: "collapse", id: "focusable" }),
      JSON.stringify({ action: "setvalue", id: "input", value: "hello" }),
      JSON.stringify({ action: "setvalue", id: "input", value: 42 }),
      JSON.stringify({ action: "focus", id: "locked" }),
      JSON.stringify({ action: "invoke", id: "locked" }),
      JSON.stringify({ action: "invoke", id: "missing" }),
      "not json",
      JSON.stringify({ id: "focusable" }),
      null,
    ];
    setAccessibilityNative({ pollAction: () => (queue.length ? queue.shift()! : null) });
    const applied = pollAccessibilityActions(layout);
    const actions = applied.map((action) => action.action + ":" + action.id);
    expect(actions).toEqual([
      "focus:focusable", "invoke:focusable", "toggle:toggle", "select:toggle",
      "expand:focusable", "collapse:focusable", "setvalue:input", "setvalue:input",
    ]);
    expect(applied[6].value).toBe("hello");
    expect(applied[7].value).toBe(42);
    expect(getFocusedId()).toBe("focusable");
    expect(clicks).toBe(3);
    expect(toggled).toBe(2);
    expect(text).toBe("42");
    expect(pollAccessibilityActions(layout)).toEqual([]);
    expect(pollAccessibilityActions(layout, null)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Accessibility audit
// ---------------------------------------------------------------------------

describe("accessibility audit", () => {
  test("flags interactive, aria, structure, target, contrast and focus problems", () => {
    function UncleanHarness() {
      return (
        <column style={{ width: 500, background: "#ffffff" }}>
          <box id="bad-click" onClick={() => {}} style={{ width: 120, height: 48 }}><text style={{ color: "#000000" }}>Click me</text></box>
          <box id="unnamed" role="button" focusable tabIndex={0} onClick={() => {}} style={{ width: 60, height: 32 }} />
          <box id="weird" role="bogus" style={{ width: 20, height: 20 }} />
          <box id="ref" role="button" aria-label="Ref" aria-labelledby="missing" focusable tabIndex={0} style={{ width: 60, height: 32 }} />
          <text id="dup" style={{ color: "#000000" }}>One</text>
          <text id="dup" style={{ color: "#000000" }}>Two</text>
          <box id="positive" role="button" aria-label="Positive" focusable tabIndex={2} style={{ width: 60, height: 32 }} />
          <box id="hidden-focus" role="button" aria-label="Hidden" aria-hidden="true" focusable tabIndex={0} style={{ width: 60, height: 32 }} />
          <text id="h2" role="heading" aria-level={2} style={{ color: "#000000", fontSize: 20 }}>Heading</text>
          <text id="h4" role="heading" aria-level={4} style={{ color: "#000000", fontSize: 16 }}>Subheading</text>
          <box id="tiny" role="button" aria-label="Tiny" focusable tabIndex={0} onClick={() => {}} style={{ width: 10, height: 10 }} />
          <text id="dim" style={{ color: "#dddddd", background: "#ffffff", fontSize: 14 }}>Dim text</text>
          <TextInput id="ph" value="" onChange={() => {}} placeholder="Type here" width={200} />
        </column>
      );
    }
    const layout = layoutOf(<UncleanHarness />);
    const result = auditAccessibility(layout);
    const rules = result.issues.map((issue) => issue.rule);
    for (const rule of [
      "interactive-role", "interactive-focusable", "interactive-name", "aria-valid", "aria-references",
      "duplicate-id", "positive-tabindex", "hidden-focusable", "heading-order", "small-target",
      "contrast", "textbox-label",
    ]) {
      expect(rules).toContain(rule);
    }
    expect(result.ok).toBe(false);
    expect(result.errorCount).toBeGreaterThan(0);
    expect(result.warningCount).toBeGreaterThan(0);
    expect(auditAccessibility(layout).issues.filter((issue) => issue.rule === "duplicate-id")).toHaveLength(1);

    const formatted = formatAccessibilityAudit(result);
    expect(formatted).toContain("interactive-role");
    expect(formatted).toContain("[dup]");
    expect(formatted.split("\n").length).toBe(result.issues.length);

    const disabledTarget = layoutOf(
      <column style={{ width: 300, background: "#ffffff" }}>
        <box id="disabled-click" role="button" aria-label="Off" disabled onClick={() => {}} style={{ width: 60, height: 32 }} />
        <text style={{ color: "#777777", fontSize: 14 }}>Grey text</text>
      </column>
    );
    const disabledRules = rulesOf(disabledTarget, { contrast: false });
    expect(disabledRules).not.toContain("interactive-focusable");
    expect(disabledRules).not.toContain("interactive-role");
    expect(disabledRules).not.toContain("small-target");
    expect(disabledRules).not.toContain("contrast");
    // The grey text (#777 on white = 4.48:1) is flagged when contrast checking is on.
    expect(rulesOf(disabledTarget)).toContain("contrast");
  });

  test("passes a clean, labelled tree and formats the empty report", () => {
    function CleanHarness() {
      return (
        <column style={{ width: 500, background: "#ffffff" }}>
          <text role="heading" aria-level={2} style={{ fontSize: 20, color: "#000000" }}>Settings</text>
          <Label htmlFor="name">Display name</Label>
          <TextInput id="name" value="Ada" onChange={() => {}} width={240} />
          <Button id="save-clean" onClick={() => {}} style={{ width: 120, height: 36 }}>Save changes</Button>
          <box id="custom-btn" role="button" aria-label="Custom" focusable tabIndex={0} onClick={() => {}} style={{ width: 80, height: 32, background: "#171717" }} />
        </column>
      );
    }
    const layout = layoutOf(<CleanHarness />);
    const result = auditAccessibility(layout);
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(formatAccessibilityAudit(result)).toBe("No accessibility issues found.");
  });

  test("reports issues as diagnostics and respects the audit config", () => {
    const layout = layoutOf(<column style={{ width: 300 }}><box id="bad" onClick={() => {}} style={{ width: 100, height: 40 }} /></column>);
    expect(auditFrameIfEnabled(layout)).toBeNull();

    configureAccessibility({ audit: true });
    const result = auditFrameIfEnabled(layout);
    expect(result).not.toBeNull();
    expect(result!.issues.length).toBeGreaterThan(0);
    const entries = getDiagnostics().filter((entry) => entry.source === "a11y");
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((entry) => entry.message.includes("[interactive-role]"))).toBe(true);
    expect(entries.some((entry) => entry.level === "error")).toBe(true);

    clearDiagnostics();
    reportAccessibilityAudit(layout);
    expect(getDiagnostics().some((entry) => entry.source === "a11y")).toBe(true);

    configureAccessibility({ audit: false });
    clearDiagnostics();
    expect(auditFrameIfEnabled(layout)).toBeNull();
    expect(getDiagnostics().filter((entry) => entry.source === "a11y")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Focus order, scopes and tabbing
// ---------------------------------------------------------------------------

describe("focus order and focus scopes", () => {
  function OrderHarness() {
    return (
      <column style={{ width: 300 }}>
        <box id="a" role="button" aria-label="A" focusable tabIndex={0} style={{ width: 100, height: 30 }} />
        <box id="b" role="button" aria-label="B" focusable tabIndex={0} style={{ width: 100, height: 30 }} />
        <box id="c" role="button" aria-label="C" focusable tabIndex={0} style={{ width: 100, height: 30 }} />
      </column>
    );
  }
  function pressTab(layout: LayoutNode[], shift = false) {
    dispatchKeyboard(layout, keydownEvent("Tab", shift));
    return getFocusedId();
  }

  test("tab order follows tree order, positive tabIndex, custom orderIds and wrap", () => {
    const layout = layoutOf(<OrderHarness />);
    expect(pressTab(layout)).toBe("a");
    expect(pressTab(layout)).toBe("b");
    expect(pressTab(layout)).toBe("c");
    expect(pressTab(layout)).toBe("a");
    expect(pressTab(layout, true)).toBe("c");

    configureAccessibility({ focus: { wrap: false } });
    focusNodeById(layout, "c");
    expect(pressTab(layout)).toBe("c");
    expect(pressTab(layout, true)).toBe("b");
    focusNodeById(layout, "a");
    expect(pressTab(layout, true)).toBe("a");

    resetAccessibilityConfig();
    configureAccessibility({ focus: { order: "custom", orderIds: ["c", "a"] } });
    focusNodeById(layout, "c");
    expect(pressTab(layout)).toBe("a");
    expect(pressTab(layout)).toBe("b");
    expect(pressTab(layout)).toBe("c");

    resetAccessibilityConfig();
    configureAccessibility({ focus: { order: "tree" } });
    focusNodeById(layout, "a");
    expect(pressTab(layout)).toBe("b");
    expect(pressTab(layout)).toBe("c");

    // "dom" puts positive tabIndex values first in ascending order.
    resetAccessibilityConfig();
    const domLayout = layoutOf(
      <column style={{ width: 300 }}>
        <box id="a" role="button" aria-label="A" focusable tabIndex={2} style={{ width: 100, height: 30 }} />
        <box id="b" role="button" aria-label="B" focusable tabIndex={0} style={{ width: 100, height: 30 }} />
        <box id="c" role="button" aria-label="C" focusable tabIndex={1} style={{ width: 100, height: 30 }} />
      </column>
    );
    focusNodeById(domLayout, "a");
    expect(pressTab(domLayout)).toBe("b");
    expect(pressTab(domLayout)).toBe("c");
    expect(pressTab(domLayout)).toBe("a");
  });

  test("focus scopes confine Tab to a modal container until popped", () => {
    const layout = layoutOf(
      <column style={{ width: 400 }}>
        <box id="outside" role="button" aria-label="Outside" focusable tabIndex={0} style={{ width: 80, height: 30 }} />
        <column id="modal">
          <box id="m1" role="button" aria-label="M1" focusable tabIndex={0} style={{ width: 80, height: 30 }} />
          <box id="m2" role="button" aria-label="M2" focusable tabIndex={0} style={{ width: 80, height: 30 }} />
          <box id="m3" role="button" aria-label="M3" disabled focusable tabIndex={-1} style={{ width: 80, height: 30 }} />
        </column>
        <box id="after" role="button" aria-label="After" focusable tabIndex={0} style={{ width: 80, height: 30 }} />
      </column>
    );
    expect(getFocusScope()).toBeNull();
    pushFocusScope("modal");
    pushFocusScope("modal");
    expect(getFocusScope()).toBe("modal");
    focusNodeById(layout, "outside");
    expect(pressTab(layout)).toBe("m1");
    expect(pressTab(layout)).toBe("m2");
    expect(pressTab(layout)).toBe("m1");
    expect(pressTab(layout, true)).toBe("m2");

    popFocusScope("missing");
    expect(getFocusScope()).toBe("modal");
    popFocusScope("modal");
    expect(getFocusScope()).toBeNull();
    focusNodeById(layout, "m2");
    expect(pressTab(layout)).toBe("after");
    expect(pressTab(layout)).toBe("outside");

    clearFocusScopes();
    pushFocusScope("");
    expect(getFocusScope()).toBeNull();
  });

  test("focusFirstInContainer focuses the first focusable descendant and supports exclusions", () => {
    const layout = layoutOf(
      <column style={{ width: 400 }}>
        <column id="modal">
          <box id="m1" role="button" aria-label="M1" focusable tabIndex={0} style={{ width: 80, height: 30 }} />
          <box id="m2" role="button" aria-label="M2" focusable tabIndex={0} style={{ width: 80, height: 30 }} />
          <box id="m3" role="button" aria-label="M3" disabled focusable tabIndex={-1} style={{ width: 80, height: 30 }} />
        </column>
        <column id="empty"><text>No controls</text></column>
      </column>
    );
    expect(focusFirstInContainer(layout, "missing")).toBe(false);
    expect(focusFirstInContainer(layout, "empty")).toBe(false);
    expect(focusFirstInContainer(layout, null)).toBe(false);
    expect(focusFirstInContainer(layout, "modal")).toBe(true);
    expect(getFocusedId()).toBe("m1");
    focusNodeById(layout, null);
    expect(focusFirstInContainer(layout, "modal", { excludeId: "m1" })).toBe(true);
    expect(getFocusedId()).toBe("m2");
    blurNodeById(layout, "m2");
    expect(getFocusedId()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Component accessibility
// ---------------------------------------------------------------------------

describe("component accessibility", () => {
  test("Button forwards aria attributes and disabled state", () => {
    const layout = layoutOf(
      <column style={{ width: 300 }}>
        <Button id="b1" onClick={() => {}} aria-label="Close dialog" aria-expanded={true} aria-haspopup="menu" aria-controls="menu-panel" aria-pressed={false} aria-current="page">X</Button>
        <Button id="b2" disabled onClick={() => {}}>Off</Button>
      </column>
    );
    const tree = buildAccessibilityTree(layout);
    const b1 = findAccessibilityNode(tree, "b1")!;
    expect(b1.name).toBe("Close dialog");
    expect(b1.states).toMatchObject({ expanded: true, pressed: false, current: "page", hasPopup: "menu" });
    expect(b1.controls).toBe("menu-panel");
    expect(b1.actions).toEqual(["focus", "invoke", "collapse"]);
    const b2 = requireLayoutNode(layout, "b2");
    expect(b2.disabled).toBe(true);
    expect(b2.focusable).toBe(false);
    expect(findAccessibilityNode(tree, "b2")!.states.disabled).toBe(true);
  });

  test("Dialog traps focus, exposes aria ids and restores focus on Escape", () => {
    function DialogHarness() {
      const [open, setOpen] = useState(true);
      return (
        <column style={{ width: 500 }}>
          <Button id="open-dialog" onClick={() => setOpen(true)}>Open</Button>
          <Dialog id="dlg" open={open} onOpenChange={setOpen} title="Delete item" description="This cannot be undone" showCloseButton={false}>
            <Button id="dlg-confirm" onClick={() => {}}>Delete</Button>
          </Dialog>
        </column>
      );
    }
    beginRender();
    let tree = render(<DialogHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    focusNodeById(layout, "open-dialog");
    expect(getFocusedId()).toBe("open-dialog");
    commitRender();
    expect(getFocusScope()).toBe("dlg-panel");
    expect(getFocusedId()).toBe("dlg-confirm");

    const panel = findAccessibilityNode(buildAccessibilityTree(layout), "dlg-panel")!;
    expect(panel.role).toBe("dialog");
    expect(panel.name).toBe("Delete item");
    expect(panel.description).toBe("This cannot be undone");
    expect(panel.states).toMatchObject({ modal: true });
    expect(panel.labelledBy).toBe("dlg-title");
    expect(panel.describedBy).toBe("dlg-description");
    const confirm = findAccessibilityNode(buildAccessibilityTree(layout), "dlg-confirm")!;
    expect(confirm.name).toBe("Delete");

    // Tab stays inside the panel (the only focusable child is the confirm button).
    dispatchKeyboard(layout, keydownEvent("Tab"));
    expect(getFocusedId()).toBe("dlg-confirm");
    dispatchKeyboard(layout, keydownEvent("Tab", true));
    expect(getFocusedId()).toBe("dlg-confirm");

    focusNodeById(getLayoutTree(), "dlg-panel");
    expect(dispatchKeyboard(layout, keydownEvent("Escape"))).toBe(true);
    beginRender();
    tree = render(<DialogHarness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "dlg-panel")).toBeNull();
    expect(getFocusScope()).toBeNull();
    expect(getFocusedId()).toBe("open-dialog");
  });

  test("DropdownMenu supports keyboard opening, roving navigation and focus restore", () => {
    let picks: string[] = [];
    function MenuHarness() {
      return (
        <column style={{ width: 400 }}>
          <DropdownMenu
            id="menu"
            triggerLabel="Actions"
            items={[
              { label: "Rename", onSelect: () => picks.push("rename") },
              { label: "Archive", disabled: true },
              { label: "Delete", onSelect: () => picks.push("delete") },
            ]}
          />
        </column>
      );
    }
    let tree: RenderNode[] = render(<MenuHarness />);
    beginRender();
    tree = render(<MenuHarness />);
    let layout = calculateLayout(tree, 400, 0, 0);
    expect(findLayoutNode(layout, "menu-menu")).toBeNull();
    focusNodeById(layout, "menu-trigger");
    expect(getFocusedId()).toBe("menu-trigger");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));

    beginRender();
    tree = render(<MenuHarness />);
    layout = calculateLayout(tree, 400, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("menu-item-0");

    const treeModel = buildAccessibilityTree(layout);
    const trigger = findAccessibilityNode(treeModel, "menu-trigger")!;
    expect(trigger.states.expanded).toBe(true);
    expect(trigger.states.hasPopup).toBe("menu");
    expect(trigger.controls).toBe("menu-menu");
    const menu = findAccessibilityNode(treeModel, "menu-menu")!;
    expect(menu.role).toBe("menu");
    expect(menu.labelledBy).toBe("menu-trigger");
    expect(findAccessibilityNode(treeModel, "menu-item-0")!.actions).toEqual(["focus", "invoke"]);

    // Disabled items are skipped by arrow navigation.
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("menu-item-2");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("menu-item-0");
    dispatchKeyboard(layout, keydownEvent("End"));
    expect(getFocusedId()).toBe("menu-item-2");
    dispatchKeyboard(layout, keydownEvent("ArrowUp"));
    expect(getFocusedId()).toBe("menu-item-0");
    dispatchKeyboard(layout, keydownEvent("Home"));
    expect(getFocusedId()).toBe("menu-item-0");

    dispatchKeyboard(layout, keydownEvent("Enter"));
    expect(picks).toEqual(["rename"]);
    expect(getFocusedId()).toBe("menu-trigger");
    beginRender();
    tree = render(<MenuHarness />);
    layout = calculateLayout(tree, 400, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "menu-menu")).toBeNull();

    // Escape closes the menu and restores trigger focus.
    focusNodeById(layout, "menu-trigger");
    dispatchKeyboard(layout, keydownEvent("ArrowUp"));
    beginRender();
    tree = render(<MenuHarness />);
    layout = calculateLayout(tree, 400, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("menu-item-2");
    dispatchKeyboard(layout, keydownEvent("Escape"));
    expect(getFocusedId()).toBe("menu-trigger");
  });

  test("RadioGroup uses roving tabindex and arrow selection", () => {
    let selected = "a";
    function RadioHarness() {
      const [value, setValue] = useState("a");
      return (
        <RadioGroup
          id="rg"
          aria-label="Plan"
          value={value}
          options={[{ value: "a", label: "Free" }, { value: "b", label: "Pro" }, { value: "c", label: "Team" }]}
          onChange={(next) => { selected = next; setValue(next); }}
        />
      );
    }
    beginRender();
    let tree = render(<RadioHarness />);
    let layout = calculateLayout(tree, 400, 0, 0);
    const group = findAccessibilityNode(buildAccessibilityTree(layout), "rg")!;
    expect(group.role).toBe("radiogroup");
    expect(group.name).toBe("Plan");
    expect(requireLayoutNode(layout, "rg-option-0").tabIndex).toBe(0);
    expect(requireLayoutNode(layout, "rg-option-1").tabIndex).toBe(-1);
    expect(findAccessibilityNode(buildAccessibilityTree(layout), "rg-option-0")!.states.checked).toBe(true);

    focusNodeById(layout, "rg-option-0");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(selected).toBe("b");
    expect(getFocusedId()).toBe("rg-option-1");
    beginRender();
    tree = render(<RadioHarness />);
    layout = calculateLayout(tree, 400, 0, 0);
    expect(requireLayoutNode(layout, "rg-option-1").tabIndex).toBe(0);
    expect(requireLayoutNode(layout, "rg-option-0").tabIndex).toBe(-1);
    expect(findAccessibilityNode(buildAccessibilityTree(layout), "rg-option-1")!.states.checked).toBe(true);

    dispatchKeyboard(layout, keydownEvent("End"));
    expect(selected).toBe("c");
    expect(getFocusedId()).toBe("rg-option-2");
    dispatchKeyboard(layout, keydownEvent("Home"));
    expect(selected).toBe("a");
    expect(getFocusedId()).toBe("rg-option-0");
    dispatchKeyboard(layout, keydownEvent("ArrowUp"));
    expect(selected).toBe("c");
  });

  test("Select opens from the keyboard, moves through options and restores focus", () => {
    let value = "b";
    let changes: string[] = [];
    function SelectHarness() {
      const [current, setCurrent] = useState("b");
      return (
        <column style={{ width: 400 }}>
          <Select
            id="sel"
            aria-label="Fruit"
            value={current}
            options={[{ value: "a", label: "Apple" }, { value: "b", label: "Banana" }, { value: "c", label: "Cherry" }]}
            onChange={(next) => { value = next; changes.push(next); setCurrent(next); }}
          />
        </column>
      );
    }
    beginRender();
    let tree = render(<SelectHarness />);
    let layout = calculateLayout(tree, 400, 0, 0);
    focusNodeById(layout, "sel");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));

    beginRender();
    tree = render(<SelectHarness />);
    layout = calculateLayout(tree, 400, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("sel-option-b");

    const model = buildAccessibilityTree(layout);
    const combo = findAccessibilityNode(model, "sel")!;
    expect(combo.role).toBe("combobox");
    expect(combo.name).toBe("Fruit");
    expect(combo.states.expanded).toBe(true);
    expect(combo.states.hasPopup).toBe("listbox");
    expect(combo.controls).toBe("sel-popup");
    expect(findAccessibilityNode(model, "sel-popup")!.role).toBe("listbox");
    expect(findAccessibilityNode(model, "sel-option-b")!.states.selected).toBe(true);

    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("sel-option-c");
    dispatchKeyboard(layout, keydownEvent("Home"));
    expect(getFocusedId()).toBe("sel-option-a");
    dispatchKeyboard(layout, keydownEvent("Enter"));
    expect(value).toBe("a");
    expect(changes).toEqual(["a"]);
    expect(getFocusedId()).toBe("sel");

    beginRender();
    tree = render(<SelectHarness />);
    layout = calculateLayout(tree, 400, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "sel-popup")).toBeNull();

    focusNodeById(layout, "sel");
    dispatchKeyboard(layout, keydownEvent("ArrowUp"));
    beginRender();
    tree = render(<SelectHarness />);
    layout = calculateLayout(tree, 400, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("sel-option-a");
    dispatchKeyboard(layout, keydownEvent("Escape"));
    expect(getFocusedId()).toBe("sel");
  });

  test("Tabs use roving tabindex with arrow, Home and End keys and skip disabled tabs", () => {
    function TabsHarness() {
      return (
        <Tabs id="tabs" defaultValue="one">
          <TabsList>
            <TabsTrigger value="one">One</TabsTrigger>
            <TabsTrigger value="two" disabled>Two</TabsTrigger>
            <TabsTrigger value="three">Three</TabsTrigger>
          </TabsList>
          <TabsContent value="one"><text>First panel</text></TabsContent>
          <TabsContent value="two"><text>Second panel</text></TabsContent>
          <TabsContent value="three"><text>Third panel</text></TabsContent>
        </Tabs>
      );
    }
    beginRender();
    let tree = render(<TabsHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "tabs-trigger-one").tabIndex).toBe(0);
    expect(requireLayoutNode(layout, "tabs-trigger-two").disabled).toBe(true);
    expect(requireLayoutNode(layout, "tabs-trigger-three").tabIndex).toBe(-1);

    const before = buildAccessibilityTree(layout);
    const one = findAccessibilityNode(before, "tabs-trigger-one")!;
    expect(one.role).toBe("tab");
    expect(one.name).toBe("One");
    expect(one.states.selected).toBe(true);
    expect(one.controls).toBe("tabs-content-one");
    expect(findAccessibilityNode(before, "tabs-trigger-two")!.states.disabled).toBe(true);

    focusNodeById(layout, "tabs-trigger-one");
    dispatchKeyboard(layout, keydownEvent("ArrowRight"));
    expect(getFocusedId()).toBe("tabs-trigger-three");
    beginRender();
    tree = render(<TabsHarness />);
    layout = calculateLayout(tree, 500, 0, 0);
    const after = buildAccessibilityTree(layout);
    expect(findAccessibilityNode(after, "tabs-trigger-three")!.states.selected).toBe(true);
    expect(findAccessibilityNode(after, "tabs-trigger-one")!.states.selected).toBe(false);
    expect(requireLayoutNode(layout, "tabs-trigger-three").tabIndex).toBe(0);
    expect(requireLayoutNode(layout, "tabs-trigger-one").tabIndex).toBe(-1);

    dispatchKeyboard(layout, keydownEvent("Home"));
    expect(getFocusedId()).toBe("tabs-trigger-one");
    beginRender();
    tree = render(<TabsHarness />);
    layout = calculateLayout(tree, 500, 0, 0);
    expect(findAccessibilityNode(buildAccessibilityTree(layout), "tabs-trigger-one")!.states.selected).toBe(true);

    dispatchKeyboard(layout, keydownEvent("End"));
    expect(getFocusedId()).toBe("tabs-trigger-three");
    dispatchKeyboard(layout, keydownEvent("ArrowLeft"));
    expect(getFocusedId()).toBe("tabs-trigger-one");
    // Enter/Space activates the focused tab.
    dispatchKeyboard(layout, keydownEvent("ArrowRight"));
    beginRender();
    tree = render(<TabsHarness />);
    layout = calculateLayout(tree, 500, 0, 0);
    dispatchKeyboard(layout, keydownEvent("ArrowLeft"));
    beginRender();
    tree = render(<TabsHarness />);
    layout = calculateLayout(tree, 500, 0, 0);
    expect(findAccessibilityNode(buildAccessibilityTree(layout), "tabs-trigger-one")!.states.selected).toBe(true);
  });

  test("Calendar grid exposes roles and moves the focused day across months", () => {
    function CalendarHarness() {
      return <Calendar id="cal" selected="2026-03-31" defaultMonth="2026-03-01" />;
    }
    beginRender();
    let tree = render(<CalendarHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    const model = buildAccessibilityTree(layout);
    expect(findAccessibilityNode(model, "cal-day-2026-03-31")!.role).toBe("gridcell");
    expect(findAccessibilityNode(model, "cal-day-2026-03-31")!.states.selected).toBe(true);
    const grid = flattenAccessibilityTree(model).find((node) => node.role === "grid");
    expect(grid).toBeTruthy();
    expect(grid!.name).toBe("March 2026");
    expect(requireLayoutNode(layout, "cal-day-2026-03-31").tabIndex).toBe(0);
    expect(requireLayoutNode(layout, "cal-day-2026-03-10").tabIndex).toBe(-1);

    focusNodeById(layout, "cal-day-2026-03-31");
    dispatchKeyboard(layout, keydownEvent("ArrowLeft"));
    expect(getFocusedId()).toBe("cal-day-2026-03-30");
    dispatchKeyboard(layout, keydownEvent("ArrowRight"));
    expect(getFocusedId()).toBe("cal-day-2026-03-31");
    dispatchKeyboard(layout, keydownEvent("ArrowUp"));
    expect(getFocusedId()).toBe("cal-day-2026-03-24");
    dispatchKeyboard(layout, keydownEvent("Home"));
    expect(getFocusedId()).toBe("cal-day-2026-03-22");
    dispatchKeyboard(layout, keydownEvent("PageDown"));
    beginRender();
    tree = render(<CalendarHarness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("cal-day-2026-04-22");

    // ArrowRight past the last day of the month changes months and focuses the new day.
    focusNodeById(layout, "cal-day-2026-04-30");
    dispatchKeyboard(layout, keydownEvent("ArrowRight"));
    beginRender();
    tree = render(<CalendarHarness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("cal-day-2026-05-01");
    const may = flattenAccessibilityTree(buildAccessibilityTree(layout)).find((node) => node.role === "grid");
    expect(may!.name).toBe("May 2026");
  });

  test("DateTimePicker popup exposes grid roles, labels and arrow navigation", () => {
    function PickerHarness() {
      const [value, setValue] = useState("2026-03-10T09:30");
      return <DateTimePicker id="dt" mode="date" value={value} onChange={setValue} label="Due date" />;
    }
    beginRender();
    let tree = render(<PickerHarness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    const trigger = findAccessibilityNode(buildAccessibilityTree(layout), "dt-trigger")!;
    expect(trigger.role).toBe("button");
    expect(trigger.name).toBe("Due date");
    expect(trigger.states.expanded).toBe(false);
    expect(trigger.states.hasPopup).toBe("dialog");

    expect(clickLayoutNode(layout, "dt-trigger")).toBe(true);
    beginRender();
    tree = render(<PickerHarness />);
    layout = calculateLayout(tree, 500, 0, 0);
    const model = buildAccessibilityTree(layout);
    expect(findAccessibilityNode(model, "dt-trigger")!.states.expanded).toBe(true);
    const popup = findAccessibilityNode(model, "dt-popup")!;
    expect(popup.role).toBe("dialog");
    expect(popup.name).toBe("Choose date");
    const day = findAccessibilityNode(model, "dt-day-2026-03-10")!;
    expect(day.role).toBe("gridcell");
    expect(day.name).toBe("2026-03-10");
    expect(day.states.selected).toBe(true);
    expect(findAccessibilityNode(model, "dt-prev")!.name).toBe("Previous month");
    expect(findAccessibilityNode(model, "dt-next")!.name).toBe("Next month");

    focusNodeById(layout, "dt-day-2026-03-10");
    dispatchKeyboard(layout, keydownEvent("ArrowRight"));
    expect(getFocusedId()).toBe("dt-day-2026-03-11");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("dt-day-2026-03-18");
    dispatchKeyboard(layout, keydownEvent("Escape"));
    beginRender();
    tree = render(<PickerHarness />);
    layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "dt-popup")).toBeNull();
  });
});
