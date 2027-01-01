import { afterEach, describe, expect, test } from "bun:test";
import { beginRender, commitRender, setRenderScheduler, useState } from "../runtime/hooks";
import { setHollowHost } from "../runtime/host";
import { setMeasureFn } from "../runtime/measure";
import { render, type RenderNode } from "../runtime/renderer";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import {
  blurNodeById, clearFocusScopes, dispatchClick, dispatchContextMenu, dispatchKeyboard,
  focusNodeById, getFocusedId, getFocusScope, resetInteractionState,
} from "../runtime/events";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { getLayoutTree, resetHostRefs } from "../runtime/refs";
import { resetComponentInstances } from "../runtime/component";
import { clearDiagnostics } from "../runtime/devtools";
import { setFocusVisible } from "../runtime/events";
import type { HollowInputEvent, HollowKeyEvent } from "../runtime/keyboard";
import {
  AlertDialog,
  Button,
  ContextMenu,
  Dialog,
  DropdownMenu,
  Menubar,
  Popover,
  buildAccessibilityTree,
  findAccessibilityNode,
  flattenAccessibilityTree,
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
  clearDiagnostics();
  setFocusVisible(true);
  installStubHost();
});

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

function keydownEvent(key: string, shiftKey = false): HollowInputEvent {
  const event: HollowKeyEvent = {
    type: "keydown", key, keyCode: 0, shiftKey, ctrlKey: false, altKey: false, metaKey: false, repeat: false,
  };
  return event;
}

function clickLayoutNode(nodes: LayoutNode[], id: string): boolean {
  const node = requireLayoutNode(nodes, id);
  return dispatchClick(nodes, node.x + node.width / 2, node.y + node.height / 2);
}

// ---------------------------------------------------------------------------
// AlertDialog
// ---------------------------------------------------------------------------

describe("AlertDialog", () => {
  test("uses alertdialog semantics, focuses Cancel and routes cancel/confirm", () => {
    let cancelled = 0;
    let confirmed = 0;
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <column style={{ width: 500 }}>
          <Button id="alert-open" onClick={() => setOpen(true)}>Delete workspace</Button>
          <AlertDialog
            id="alert"
            open={open}
            onOpenChange={setOpen}
            title="Delete workspace?"
            description="This cannot be undone."
            confirmLabel="Delete"
            destructive
            onCancel={() => { cancelled++; }}
            onConfirm={() => { confirmed++; }}
          >
            <text>All projects will be removed.</text>
          </AlertDialog>
        </column>
      );
    }
    let tree: RenderNode[] = render(<Harness />);
    beginRender();
    tree = render(<Harness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "alert-panel")).toBeNull();

    focusNodeById(layout, "alert-open");
    expect(clickLayoutNode(layout, "alert-open")).toBe(true);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();

    expect(findLayoutNode(layout, "alert-panel")).not.toBeNull();
    expect(findLayoutNode(layout, "alert-close")).toBeNull();
    expect(getFocusScope()).toBe("alert-panel");
    expect(getFocusedId()).toBe("alert-cancel");

    let model = buildAccessibilityTree(layout);
    const panel = findAccessibilityNode(model, "alert-panel")!;
    expect(panel.role).toBe("alertdialog");
    expect(panel.name).toBe("Delete workspace?");
    expect(panel.description).toBe("This cannot be undone.");
    expect(panel.states.modal).toBe(true);
    expect(findAccessibilityNode(model, "alert-cancel")!.name).toBe("Cancel");
    expect(findAccessibilityNode(model, "alert-confirm")!.name).toBe("Delete");

    // The backdrop does not dismiss an alert dialog.
    setViewport(400, 500);
    dispatchClick(layout, 460, 370);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "alert-panel")).not.toBeNull();
    setViewport(0);

    // Escape on the focused Cancel button dismisses and restores focus.
    focusNodeById(layout, "alert-cancel");
    expect(dispatchKeyboard(layout, keydownEvent("Escape"))).toBe(true);
    expect(cancelled).toBe(1);
    expect(confirmed).toBe(0);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "alert-panel")).toBeNull();
    expect(getFocusScope()).toBeNull();
    expect(getFocusedId()).toBe("alert-open");

    // Reopen and confirm.
    focusNodeById(layout, "alert-open");
    clickLayoutNode(layout, "alert-open");
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("alert-cancel");
    expect(clickLayoutNode(layout, "alert-confirm")).toBe(true);
    expect(confirmed).toBe(1);
    expect(cancelled).toBe(1);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "alert-panel")).toBeNull();
    expect(getFocusedId()).toBe("alert-open");
  });

  test("single-action alerts focus Confirm and confirmDisabled blocks confirmation", () => {
    let confirmed = 0;
    function Harness() {
      return (
        <column style={{ width: 500 }}>
          <AlertDialog
            id="ack"
            open
            title="Saved"
            showCancel={false}
            confirmLabel="OK"
            confirmDisabled={false}
            onConfirm={() => { confirmed++; }}
          >
            <text>Changes are stored.</text>
          </AlertDialog>
        </column>
      );
    }
    let tree: RenderNode[] = render(<Harness />);
    beginRender();
    tree = render(<Harness />);
    const layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "ack-cancel")).toBeNull();
    expect(getFocusedId()).toBe("ack-confirm");
    expect(getFocusScope()).toBe("ack-panel");

    let blocked = 0;
    function BlockedHarness() {
      return (
        <column style={{ width: 500 }}>
          <AlertDialog
            id="blocked"
            open
            title="Delete branch"
            confirmLabel="Delete"
            confirmDisabled
            onConfirm={() => { blocked++; }}
          />
        </column>
      );
    }
    beginRender();
    tree = render(<BlockedHarness />);
    const blockedLayout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("blocked-cancel");
    expect(clickLayoutNode(blockedLayout, "blocked-confirm")).toBe(true);
    expect(blocked).toBe(0);
    expect(findLayoutNode(blockedLayout, "blocked-panel")).not.toBeNull();
    expect(confirmed).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Dialog options
// ---------------------------------------------------------------------------

describe("Dialog options", () => {
  test("closeOnEscape can be disabled and initialFocus picks a custom target", () => {
    let closed = 0;
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <column style={{ width: 500 }}>
          <Button id="dlg-opener" onClick={() => setOpen(true)}>Open</Button>
          <Dialog
            id="dlg"
            open={open}
            onOpenChange={setOpen}
            onClose={() => { closed++; }}
            title="Settings"
            closeOnEscape={false}
            initialFocus="dlg-field"
            footer={<Button id="dlg-save" onClick={() => setOpen(false)}>Save</Button>}
          >
            <Button id="dlg-other">Other</Button>
            <Button id="dlg-field">Field</Button>
          </Dialog>
        </column>
      );
    }
    let tree: RenderNode[] = render(<Harness />);
    beginRender();
    tree = render(<Harness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(getFocusScope()).toBe("dlg-panel");
    expect(getFocusedId()).toBe("dlg-field");

    // Escape on the panel is ignored while closeOnEscape is false.
    focusNodeById(getLayoutTree(), "dlg-panel");
    dispatchKeyboard(layout, keydownEvent("Escape"));
    expect(closed).toBe(0);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "dlg-panel")).not.toBeNull();

    // The close button still closes and reports onClose.
    expect(clickLayoutNode(layout, "dlg-close")).toBe(true);
    expect(closed).toBe(1);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "dlg-panel")).toBeNull();
    expect(getFocusScope()).toBeNull();
  });

  test("role can be changed to alertdialog", () => {
    function Harness() {
      return (
        <column style={{ width: 500 }}>
          <Dialog id="custom" open title="Heads up" role="alertdialog" showCloseButton={false}>
            <text>Body</text>
          </Dialog>
        </column>
      );
    }
    let tree: RenderNode[] = render(<Harness />);
    beginRender();
    tree = render(<Harness />);
    const layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    const panel = findAccessibilityNode(buildAccessibilityTree(layout), "custom-panel")!;
    expect(panel.role).toBe("alertdialog");
    expect(panel.states.modal).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// ContextMenu
// ---------------------------------------------------------------------------

describe("ContextMenu", () => {
  test("opens at the pointer, skips non-items and restores focus", () => {
    const picks: string[] = [];
    const toggles: boolean[] = [];
    function Harness() {
      const [showGrid, setShowGrid] = useState(false);
      return (
        <column style={{ width: 600 }}>
          <Button id="ctx-before" onClick={() => {}}>Before</Button>
          <ContextMenu
            id="ctx"
            width={180}
            style={{ height: 80, width: 220 }}
            items={[
              { kind: "label", label: "View" },
              { label: "Refresh", onSelect: () => picks.push("refresh") },
              { label: "Disabled", disabled: true },
              { kind: "separator" },
              {
                label: "Show grid",
                kind: "checkbox",
                checked: showGrid,
                onSelect: () => picks.push("grid"),
                onCheckedChange: (next) => { setShowGrid(next); toggles.push(next); },
              },
              { label: "Compact", kind: "radio", checked: true },
              { label: "Comfortable", kind: "radio", checked: false },
            ]}
          >
            <text>Right-click area</text>
          </ContextMenu>
        </column>
      );
    }
    let tree: RenderNode[] = render(<Harness />);
    beginRender();
    tree = render(<Harness />);
    let layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "ctx-menu")).toBeNull();
    focusNodeById(layout, "ctx-before");

    const target = requireLayoutNode(layout, "ctx-target");
    expect(dispatchContextMenu(layout, target.x + 30, target.y + 20)).toBe(true);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("ctx-item-1");

    let panel = requireLayoutNode(layout, "ctx-menu");
    expect(panel.x).toBe(target.x + 30);
    expect(panel.y).toBe(target.y + 20);

    let model = buildAccessibilityTree(layout);
    expect(findAccessibilityNode(model, "ctx-menu")!.role).toBe("menu");
    const checkbox = findAccessibilityNode(model, "ctx-item-4")!;
    expect(checkbox.role).toBe("menuitemcheckbox");
    expect(checkbox.states.checked).toBe(false);
    expect(checkbox.name).toBe("Show grid");
    const radio = findAccessibilityNode(model, "ctx-item-5")!;
    expect(radio.role).toBe("menuitemradio");
    expect(radio.states.checked).toBe(true);
    expect(findAccessibilityNode(model, "ctx-item-6")!.states.checked).toBe(false);
    expect(findAccessibilityNode(model, "ctx-item-2")!.states.disabled).toBe(true);
    expect(findAccessibilityNode(model, "ctx-item-0")).toBeNull();

    // Disabled entries and separators are skipped by keyboard navigation.
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("ctx-item-4");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("ctx-item-5");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("ctx-item-6");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("ctx-item-1");
    dispatchKeyboard(layout, keydownEvent("End"));
    expect(getFocusedId()).toBe("ctx-item-6");
    dispatchKeyboard(layout, keydownEvent("Home"));
    expect(getFocusedId()).toBe("ctx-item-1");
    dispatchKeyboard(layout, keydownEvent("ArrowUp"));
    expect(getFocusedId()).toBe("ctx-item-6");

    // A disabled entry is inert even when clicked.
    clickLayoutNode(layout, "ctx-item-2");
    expect(picks).toEqual([]);

    // Choosing the checkbox toggles it, closes the menu and restores focus.
    dispatchKeyboard(layout, keydownEvent("Home"));
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("ctx-item-4");
    dispatchKeyboard(layout, keydownEvent("Enter"));
    expect(toggles).toEqual([true]);
    expect(picks).toEqual(["grid"]);
    expect(getFocusedId()).toBe("ctx-before");
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "ctx-menu")).toBeNull();

    // Reopening shows the toggled state.
    const target2 = requireLayoutNode(layout, "ctx-target");
    dispatchContextMenu(layout, target2.x + 30, target2.y + 20);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findAccessibilityNode(buildAccessibilityTree(layout), "ctx-item-4")!.states.checked).toBe(true);
    expect(getFocusedId()).toBe("ctx-item-1");

    // Escape closes and restores focus to the previously focused control.
    focusNodeById(layout, "ctx-item-1");
    dispatchKeyboard(layout, keydownEvent("Escape"));
    expect(getFocusedId()).toBe("ctx-before");
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "ctx-menu")).toBeNull();

    // Clicking the full-window backdrop dismisses the menu.
    setViewport(400, 600);
    const target3 = requireLayoutNode(layout, "ctx-target");
    dispatchContextMenu(layout, target3.x + 30, target3.y + 20);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "ctx-menu")).not.toBeNull();
    expect(dispatchClick(layout, 590, 390)).toBe(true);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "ctx-menu")).toBeNull();
    expect(getFocusedId()).toBe("ctx-before");
    setViewport(0);

    // Right-clicks outside any target are ignored.
    expect(dispatchContextMenu(layout, 590, 390)).toBe(false);
  });

  test("dispatchContextMenu reports local and window coordinates to the handler", () => {
    const calls: Array<{ lx: number; ly: number; ax: number; ay: number }> = [];
    function Harness() {
      return (
        <column style={{ width: 400, padding: 10 }}>
          <box id="plain" style={{ height: 30 }} />
          <box
            id="ctx-area"
            onContextMenu={(lx: number, ly: number, ax: number, ay: number) => calls.push({ lx, ly, ax, ay })}
            style={{ position: "relative", height: 60, width: 160 }}
          />
        </column>
      );
    }
    let tree: RenderNode[] = render(<Harness />);
    beginRender();
    tree = render(<Harness />);
    const layout = calculateLayout(tree, 400, 0, 0);
    const plain = requireLayoutNode(layout, "plain");
    expect(dispatchContextMenu(layout, plain.x + 5, plain.y + 5)).toBe(false);
    const area = requireLayoutNode(layout, "ctx-area");
    expect(dispatchContextMenu(layout, area.x + 25, area.y + 18)).toBe(true);
    expect(calls).toEqual([{ lx: 25, ly: 18, ax: area.x + 25, ay: area.y + 18 }]);
  });
});

// ---------------------------------------------------------------------------
// Menubar
// ---------------------------------------------------------------------------

describe("Menubar", () => {
  test("exposes menubar semantics and keyboard navigation across menus", () => {
    const picks: string[] = [];
    const log: string[] = [];
    const toggles: boolean[] = [];
    function Harness() {
      const [wrap, setWrap] = useState(false);
      return (
        <column style={{ width: 600, height: 300 }}>
          <Menubar
            id="mb"
            onSelect={(_item, menuIndex, itemIndex) => log.push(`${menuIndex}:${itemIndex}`)}
            menus={[
              {
                label: "File",
                items: [
                  { kind: "label", label: "Document" },
                  { label: "New", shortcut: "Ctrl+N", onSelect: () => picks.push("new") },
                  { label: "Open", disabled: true },
                  { kind: "separator" },
                  {
                    label: "Word wrap",
                    kind: "checkbox",
                    checked: wrap,
                    onSelect: () => picks.push("wrap"),
                    onCheckedChange: (next) => { setWrap(next); toggles.push(next); },
                  },
                  { label: "Quit", onSelect: () => picks.push("quit") },
                ],
              },
              {
                label: "Edit",
                items: [
                  { label: "Cut", onSelect: () => picks.push("cut") },
                  { label: "Copy", onSelect: () => picks.push("copy") },
                  { label: "Paste", disabled: true },
                ],
              },
              { label: "Help", disabled: true, items: [{ label: "About" }] },
            ]}
          />
        </column>
      );
    }
    let tree: RenderNode[] = render(<Harness />);
    beginRender();
    tree = render(<Harness />);
    let layout = calculateLayout(tree, 600, 0, 0);
    commitRender();

    let model = buildAccessibilityTree(layout);
    expect(flattenAccessibilityTree(model).some((node) => node.role === "menubar")).toBe(true);
    let fileTrigger = findAccessibilityNode(model, "mb-trigger-0")!;
    expect(fileTrigger.role).toBe("menuitem");
    expect(fileTrigger.name).toBe("File");
    expect(fileTrigger.states.hasPopup).toBe("menu");
    expect(fileTrigger.states.expanded).toBe(false);
    const helpTrigger = findAccessibilityNode(model, "mb-trigger-2")!;
    expect(helpTrigger.states.disabled).toBe(true);
    expect(helpTrigger.focusable).toBe(false);
    expect(findLayoutNode(layout, "mb-menu-0")).toBeNull();

    // ArrowLeft/ArrowRight move between triggers when all menus are closed,
    // skipping disabled menus and wrapping at the ends.
    focusNodeById(layout, "mb-trigger-0");
    dispatchKeyboard(layout, keydownEvent("ArrowRight"));
    expect(getFocusedId()).toBe("mb-trigger-1");
    dispatchKeyboard(layout, keydownEvent("ArrowRight"));
    expect(getFocusedId()).toBe("mb-trigger-0");
    dispatchKeyboard(layout, keydownEvent("ArrowLeft"));
    expect(getFocusedId()).toBe("mb-trigger-1");

    // ArrowDown opens the menu and focuses its first actionable entry.
    focusNodeById(layout, "mb-trigger-0");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("mb-menu-0-item-1");
    model = buildAccessibilityTree(layout);
    fileTrigger = findAccessibilityNode(model, "mb-trigger-0")!;
    expect(fileTrigger.states.expanded).toBe(true);
    expect(fileTrigger.controls).toBe("mb-menu-0");
    const fileMenu = findAccessibilityNode(model, "mb-menu-0")!;
    expect(fileMenu.role).toBe("menu");
    expect(fileMenu.labelledBy).toBe("mb-trigger-0");
    expect(findAccessibilityNode(model, "mb-menu-0-item-2")!.states.disabled).toBe(true);

    // ArrowDown skips the disabled entry and separator.
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("mb-menu-0-item-4");
    expect(findAccessibilityNode(buildAccessibilityTree(layout), "mb-menu-0-item-4")!.states.checked).toBe(false);

    // ArrowRight switches to the next open menu and enters its first item.
    dispatchKeyboard(layout, keydownEvent("ArrowRight"));
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "mb-menu-0")).toBeNull();
    expect(findLayoutNode(layout, "mb-menu-1")).not.toBeNull();
    expect(getFocusedId()).toBe("mb-menu-1-item-0");

    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("mb-menu-1-item-1");
    dispatchKeyboard(layout, keydownEvent("Enter"));
    expect(picks).toEqual(["copy"]);
    expect(log).toEqual(["1:1"]);
    expect(getFocusedId()).toBe("mb-trigger-1");
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "mb-menu-1")).toBeNull();

    // ArrowUp opens a menu at its last actionable entry; choosing the checkbox
    // toggles it, closes the menu and focuses the owning trigger.
    focusNodeById(layout, "mb-trigger-0");
    dispatchKeyboard(layout, keydownEvent("ArrowUp"));
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("mb-menu-0-item-5");
    dispatchKeyboard(layout, keydownEvent("ArrowUp"));
    expect(getFocusedId()).toBe("mb-menu-0-item-4");
    dispatchKeyboard(layout, keydownEvent("Enter"));
    expect(toggles).toEqual([true]);
    expect(picks).toContain("wrap");
    expect(log[log.length - 1]).toBe("0:4");
    expect(getFocusedId()).toBe("mb-trigger-0");
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "mb-menu-0")).toBeNull();

    // Reopen to check the persisted checkbox state, then close with Escape.
    focusNodeById(layout, "mb-trigger-0");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findAccessibilityNode(buildAccessibilityTree(layout), "mb-menu-0-item-4")!.states.checked).toBe(true);
    dispatchKeyboard(layout, keydownEvent("Escape"));
    expect(getFocusedId()).toBe("mb-trigger-0");
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "mb-menu-0")).toBeNull();

    // Enter opens the focused trigger; clicking outside dismisses via backdrop.
    setViewport(400, 600);
    focusNodeById(layout, "mb-trigger-1");
    dispatchKeyboard(layout, keydownEvent("Enter"));
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "mb-menu-1")).not.toBeNull();
    expect(getFocusedId()).toBe("mb-menu-1-item-0");
    expect(dispatchClick(layout, 590, 380)).toBe(true);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 600, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "mb-menu-1")).toBeNull();
    expect(getFocusedId()).toBe("mb-trigger-1");
    setViewport(0);
  });
});

// ---------------------------------------------------------------------------
// Popover
// ---------------------------------------------------------------------------

describe("Popover", () => {
  test("toggles from a cloned trigger, positions below and closes from content or backdrop", () => {
    const changes: boolean[] = [];
    function Harness() {
      return (
        <column style={{ width: 500, padding: 10 }}>
          <Popover
            id="pop"
            label="Filters"
            trigger={<Button id="pop-btn">Filters</Button>}
            onOpenChange={(next) => changes.push(next)}
          >
            {(close) => (
              <column style={{ flexDirection: "column", gap: 6 }}>
                <text>Status: all</text>
                <Button id="pop-close" onClick={close}>Done</Button>
              </column>
            )}
          </Popover>
        </column>
      );
    }
    let tree: RenderNode[] = render(<Harness />);
    beginRender();
    tree = render(<Harness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "pop-content")).toBeNull();
    const trigger = requireLayoutNode(layout, "pop-btn");
    let model = buildAccessibilityTree(layout);
    expect(findAccessibilityNode(model, "pop-btn")!.states.expanded).toBe(false);

    expect(clickLayoutNode(layout, "pop-btn")).toBe(true);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(changes).toEqual([true]);
    const content = requireLayoutNode(layout, "pop-content");
    expect(content.y).toBe(trigger.y + trigger.height + 8);
    expect(content.x).toBe(trigger.x);
    model = buildAccessibilityTree(layout);
    const triggerNode = findAccessibilityNode(model, "pop-btn")!;
    expect(triggerNode.states.expanded).toBe(true);
    expect(triggerNode.states.hasPopup).toBe("dialog");
    expect(triggerNode.controls).toBe("pop-content");
    const panel = findAccessibilityNode(model, "pop-content")!;
    expect(panel.role).toBe("dialog");
    expect(panel.name).toBe("Filters");

    // Function children receive close().
    expect(clickLayoutNode(layout, "pop-close")).toBe(true);
    expect(changes).toEqual([true, false]);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "pop-content")).toBeNull();

    // Clicking the backdrop dismisses the popover.
    setViewport(400, 500);
    expect(clickLayoutNode(layout, "pop-btn")).toBe(true);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "pop-content")).not.toBeNull();
    expect(dispatchClick(layout, 460, 370)).toBe(true);
    expect(changes).toEqual([true, false, true, false]);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "pop-content")).toBeNull();

    // Escape on the trigger closes an open popover.
    expect(clickLayoutNode(layout, "pop-btn")).toBe(true);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "pop-content")).not.toBeNull();
    focusNodeById(layout, "pop-btn");
    dispatchKeyboard(layout, keydownEvent("Escape"));
    expect(changes).toEqual([true, false, true, false, true, false]);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "pop-content")).toBeNull();
    setViewport(0);
  });

  test("supports top placement, end alignment and plain-content triggers", () => {
    const changes: boolean[] = [];
    function Harness() {
      return (
        <column style={{ width: 500, padding: 10 }}>
          <Popover
            id="pop2"
            defaultOpen
            side="top"
            align="end"
            label="Tip"
            trigger="Hint"
            onOpenChange={(next) => changes.push(next)}
          >
            <text>Above the trigger</text>
          </Popover>
        </column>
      );
    }
    let tree: RenderNode[] = render(<Harness />);
    beginRender();
    tree = render(<Harness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    const trigger = requireLayoutNode(layout, "pop2-trigger");
    const content = requireLayoutNode(layout, "pop2-content");
    expect(content.y + content.height).toBe(trigger.y - 8);
    expect(content.x + content.width).toBe(trigger.x + trigger.width);

    // Plain-content triggers are focusable and activate with the keyboard.
    expect(trigger.focusable).toBe(true);
    focusNodeById(layout, "pop2-trigger");
    dispatchKeyboard(layout, keydownEvent("Enter"));
    expect(changes).toEqual([false]);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "pop2-content")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// DropdownMenu
// ---------------------------------------------------------------------------

describe("DropdownMenu", () => {
  test("renders checkable entries, skips non-items and closes on outside click", () => {
    const picks: string[] = [];
    const toggles: boolean[] = [];
    function Harness() {
      const [compact, setCompact] = useState(false);
      const [sort, setSort] = useState("name");
      return (
        <column style={{ width: 500 }}>
          <DropdownMenu
            id="dm"
            triggerLabel="View"
            items={[
              { kind: "label", label: "Layout" },
              {
                label: "Compact",
                kind: "checkbox",
                checked: compact,
                onCheckedChange: (next) => { setCompact(next); toggles.push(next); },
              },
              {
                label: "Sort by name",
                kind: "radio",
                checked: sort === "name",
                onCheckedChange: () => setSort("name"),
              },
              {
                label: "Sort by date",
                kind: "radio",
                checked: sort === "date",
                onCheckedChange: () => setSort("date"),
              },
              { kind: "separator" },
              { label: "Reset", destructive: true, onSelect: () => picks.push("reset") },
            ]}
          />
          <text id="dm-state">{`${compact ? "compact" : "roomy"}-${sort}`}</text>
        </column>
      );
    }
    let tree: RenderNode[] = render(<Harness />);
    beginRender();
    tree = render(<Harness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "dm-menu")).toBeNull();

    expect(clickLayoutNode(layout, "dm-trigger")).toBe(true);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    const model = buildAccessibilityTree(layout);
    expect(findAccessibilityNode(model, "dm-menu")!.role).toBe("menu");
    expect(findAccessibilityNode(model, "dm-item-1")!.role).toBe("menuitemcheckbox");
    expect(findAccessibilityNode(model, "dm-item-1")!.states.checked).toBe(false);
    expect(findAccessibilityNode(model, "dm-item-2")!.role).toBe("menuitemradio");
    expect(findAccessibilityNode(model, "dm-item-2")!.states.checked).toBe(true);
    expect(findAccessibilityNode(model, "dm-item-3")!.states.checked).toBe(false);
    expect(findAccessibilityNode(model, "dm-item-5")!.name).toBe("Reset");

    // Keyboard navigation skips the label and separator and wraps around.
    focusNodeById(layout, "dm-trigger");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("dm-item-1");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("dm-item-2");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("dm-item-3");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("dm-item-5");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("dm-item-1");
    dispatchKeyboard(layout, keydownEvent("End"));
    expect(getFocusedId()).toBe("dm-item-5");
    dispatchKeyboard(layout, keydownEvent("Home"));
    expect(getFocusedId()).toBe("dm-item-1");

    // Choosing the checkbox toggles it, closes the menu and restores focus.
    dispatchKeyboard(layout, keydownEvent("Enter"));
    expect(toggles).toEqual([true]);
    expect(getFocusedId()).toBe("dm-trigger");
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(requireLayoutNode(layout, "dm-state").text).toBe("compact-name");
    expect(findLayoutNode(layout, "dm-menu")).toBeNull();

    // Reopen: the checkbox now reports checked, and a radio entry updates state.
    focusNodeById(layout, "dm-trigger");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(getFocusedId()).toBe("dm-item-1");
    expect(findAccessibilityNode(buildAccessibilityTree(layout), "dm-item-1")!.states.checked).toBe(true);
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    expect(getFocusedId()).toBe("dm-item-3");
    dispatchKeyboard(layout, keydownEvent("Enter"));
    expect(getFocusedId()).toBe("dm-trigger");
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(requireLayoutNode(layout, "dm-state").text).toBe("compact-date");

    // Outside click closes via the backdrop and restores trigger focus.
    setViewport(400, 500);
    expect(clickLayoutNode(layout, "dm-trigger")).toBe(true);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "dm-menu")).not.toBeNull();
    expect(dispatchClick(layout, 460, 370)).toBe(true);
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    expect(findLayoutNode(layout, "dm-menu")).toBeNull();
    expect(getFocusedId()).toBe("dm-trigger");
    setViewport(0);

    // A destructive entry still selects normally.
    focusNodeById(layout, "dm-trigger");
    dispatchKeyboard(layout, keydownEvent("ArrowDown"));
    beginRender();
    tree = render(<Harness />);
    layout = calculateLayout(tree, 500, 0, 0);
    commitRender();
    dispatchKeyboard(layout, keydownEvent("End"));
    expect(getFocusedId()).toBe("dm-item-5");
    dispatchKeyboard(layout, keydownEvent("Enter"));
    expect(picks).toEqual(["reset"]);
  });
});