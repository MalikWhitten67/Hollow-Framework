import { afterEach, describe, expect, test } from "bun:test";
import { beginRender, commitRender, setRenderScheduler, useState } from "../runtime/hooks";
import { resetComponentInstances } from "../runtime/component";
import { setHollowHost } from "../runtime/host";
import { setMeasureFn } from "../runtime/measure";
import { render, type RenderNode } from "../runtime/renderer";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import {
  blurNodeById,
  dispatchClick,
  dispatchKeyboard,
  focusNodeById,
  resetInteractionState,
} from "../runtime/events";
import type { HollowKeyEvent } from "../runtime/keyboard";
import { resetHostRefs } from "../runtime/refs";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { clearDiagnostics, getDiagnostics } from "../runtime/devtools";
import { Router, RouterLink, useParams, useRoute, useRouter } from "../runtime/api";
import type {
  RouteComponentProps, RouteHistorySnapshot, RouteLocation, RouterApi, RouterProps,
} from "../runtime/api";

setRenderScheduler(() => {});

function installStubHost() {
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setHollowHost({
    name: "test",
    platform: "linux",
    initNative: () => {
      throw new Error("native backend is not available in unit tests");
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
    preloadImage: () => {},
    getCachedImagePath: () => undefined,
  });
}

installStubHost();

let currentRouter: RouterApi | null = null;
let currentLocation: RouteLocation | null = null;
let currentHookParams: Record<string, unknown> | null = null;
let changes: Array<{ location: RouteLocation; history: RouteHistorySnapshot }> = [];

afterEach(() => {
  resetComponentInstances();
  blurNodeById([], undefined);
  resetInteractionState();
  resetHostRefs();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
  setContentHeight(0);
  setRenderScheduler(() => {});
  installStubHost();
  clearDiagnostics();
  currentRouter = null;
  currentLocation = null;
  currentHookParams = null;
  changes = [];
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

function findRenderNode(nodes: RenderNode[], predicate: (node: RenderNode) => boolean): RenderNode | null {
  for (const child of nodes) {
    if (typeof child === "string" || typeof child === "number") continue;
    if (predicate(child)) return child;
    const found = findRenderNode(child.children as RenderNode[], predicate);
    if (found) return found;
  }
  return null;
}

function requireRenderNode(nodes: RenderNode[], id: string): RenderNode {
  const node = findRenderNode(nodes, (candidate) => candidate.props.id === id);
  if (!node) throw new Error("Render node not found: " + id);
  return node;
}

/** Text of the laid-out (therefore visible, active) node with this id. */
function textOf(layout: LayoutNode[], id: string): string {
  return requireLayoutNode(layout, id).text ?? "";
}

/** Text of a render-tree node, including inactive screens that layout skips. */
function renderTextOf(tree: RenderNode[], id: string): string {
  const collect = (children: Array<RenderNode | string | number>): string =>
    children
      .map((child) => (typeof child === "string" || typeof child === "number" ? String(child) : collect(child.children)))
      .join("");
  return collect(requireRenderNode(tree, id).children);
}

function keydown(key: string, options?: { repeat?: boolean }): HollowKeyEvent {
  return {
    type: "keydown", key, keyCode: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
    repeat: Boolean(options?.repeat),
  };
}

function clickNode(layout: LayoutNode[], id: string, dx = 1, dy = 1) {
  const node = requireLayoutNode(layout, id);
  return dispatchClick(layout, node.x + dx, node.y + dy);
}

// --- Screens (module scope so their identity is stable across renders) -------

let counterSetter: ((value: number | ((previous: number) => number)) => void) | null = null;

function Probe() {
  currentRouter = useRouter();
  currentLocation = useRoute();
  currentHookParams = useParams();
  return null;
}

function HomeScreen() {
  return (
    <column id="home-screen">
      <Probe />
      <text id="home-title">Home</text>
    </column>
  );
}

function DetailsScreen({ name, params }: RouteComponentProps) {
  return (
    <column id="details-screen">
      <Probe />
      <text id="details-title">{name + ":" + String(params.id ?? "-")}</text>
    </column>
  );
}

function SettingsScreen() {
  return (
    <column id="settings-screen">
      <Probe />
      <text id="settings-title">Settings</text>
    </column>
  );
}

function ProfileScreen() {
  return (
    <column id="profile-screen">
      <Probe />
      <text id="profile-title">Profile</text>
    </column>
  );
}

function CounterScreen() {
  const [count, setCount] = useState(0);
  counterSetter = setCount;
  return (
    <column id="counter-screen">
      <Probe />
      <text id="counter-value">{String(count)}</text>
      <box id="counter-inc" role="button" focusable onClick={() => setCount((previous) => previous + 1)}>
        <text>+</text>
      </box>
    </column>
  );
}

function LinksScreen() {
  return (
    <column id="links-screen">
      <Probe />
      <RouterLink id="go-details" to="details" params={{ id: "42" }}>
        <text>Details</text>
      </RouterLink>
      <RouterLink id="go-settings" to="settings" replace>
        <text>Settings</text>
      </RouterLink>
      <RouterLink id="go-links" to="links" activeStyle={{ color: "#ff0000" }}>
        <text>Links</text>
      </RouterLink>
      <RouterLink id="go-disabled" to="profile" disabled>
        <text>Profile</text>
      </RouterLink>
    </column>
  );
}

function FallbackProbe() {
  currentRouter = useRouter();
  return <text id="fallback-title">Nothing here</text>;
}

const routes = {
  home: HomeScreen,
  details: DetailsScreen,
  settings: SettingsScreen,
  profile: ProfileScreen,
  counter: CounterScreen,
  links: LinksScreen,
};

function routerHarness(initialProps: Partial<RouterProps>) {
  let currentProps: Partial<RouterProps> = { id: "nav", routes, ...initialProps };
  const rerender = (nextProps?: Partial<RouterProps>) => {
    if (nextProps) currentProps = { ...currentProps, ...nextProps };
    beginRender();
    const tree = render(
      <box id="app" style={{ width: 400, height: 400 }}>
        <Router {...(currentProps as RouterProps)} />
      </box>
    );
    const layout = calculateLayout(tree, 400, 0, 0);
    commitRender();
    return { tree, layout };
  };
  return rerender;
}

function recordChange(location: RouteLocation, history: RouteHistorySnapshot) {
  changes.push({ location, history });
}

describe("Router", () => {
  test("renders the initial route and exposes location, params and history through hooks", () => {
    const rerender = routerHarness({ initial: "home", initialParams: { tab: "recent" }, onChange: recordChange });
    const { tree, layout } = rerender();

    expect(requireLayoutNode(layout, "home-title")).toBeTruthy();
    expect(textOf(layout, "home-title")).toBe("Home");
    expect(currentRouter).not.toBeNull();
    expect(currentRouter!.name).toBe("home");
    expect(currentRouter!.params).toEqual({ tab: "recent" });
    expect(currentHookParams).toEqual({ tab: "recent" });
    expect(currentRouter!.location).toEqual({ name: "home", params: { tab: "recent" }, key: "r1" });
    expect(currentLocation).toEqual(currentRouter!.location);
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["home"]);
    expect(currentRouter!.history.index).toBe(0);
    expect(currentRouter!.canGoBack).toBe(false);
    expect(currentRouter!.canGoForward).toBe(false);
    expect(currentRouter!.hasRoute("home")).toBe(true);
    expect(currentRouter!.hasRoute("ghost")).toBe(false);
    expect(currentRouter!.hasRoute("toString")).toBe(false);
    expect(changes).toEqual([]);

    // Deterministic ids: the container and the active screen wrapper named from the entry key.
    expect(requireRenderNode(tree, "nav").type).toBe("box");
    expect(requireRenderNode(tree, "nav-screen-r1").props.style).toMatchObject({ flexDirection: "column", flex: 1 });
    expect((requireRenderNode(tree, "nav-screen-r1").props.style as Record<string, unknown>).display).toBeUndefined();

  });

  test("defaults to the first registered route and ignores undefined params", () => {
    const rerender = routerHarness({ initialParams: { a: "1", b: undefined } });
    rerender();
    expect(currentRouter!.name).toBe("home");
    expect(currentRouter!.location!.key).toBe("r1");
    expect(currentRouter!.params).toEqual({ a: "1" });
    expect(Object.keys(currentRouter!.params)).toEqual(["a"]);
  });

  test("navigate pushes entries, fires onChange and truncates forward history", () => {
    const rerender = routerHarness({ initial: "home", onChange: recordChange });
    rerender();

    expect(currentRouter!.navigate("details", { id: "42" })).toBe(true);
    expect(currentRouter!.navigate("settings")).toBe(true);
    let { tree, layout } = rerender();
    expect(textOf(layout, "settings-title")).toBe("Settings");
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["home", "details", "settings"]);
    expect(currentRouter!.history.index).toBe(2);
    expect(currentRouter!.canGoBack).toBe(true);
    expect(currentRouter!.canGoForward).toBe(false);
    expect(changes.map((change) => change.location.name + ":" + change.history.entries.length + ":" + change.history.index))
      .toEqual(["details:2:1", "settings:3:2"]);

    expect(currentRouter!.back()).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "details-title")).toBe("details:42");
    expect(currentRouter!.params).toEqual({ id: "42" });
    expect(currentRouter!.canGoForward).toBe(true);
    expect(requireLayoutNode(layout, "nav-screen-r2")).toBeTruthy();
    expect(findLayoutNode(layout, "settings-title")).toBeNull();

    // Navigating after going back drops the forward entries.
    expect(currentRouter!.navigate("profile")).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "profile-title")).toBe("Profile");
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["home", "details", "profile"]);
    expect(currentRouter!.history.index).toBe(2);
    expect(currentRouter!.canGoForward).toBe(false);
    expect(currentRouter!.navigate("details", { id: "7" })).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "details-title")).toBe("details:7");
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["home", "details", "profile", "details"]);
    expect(changes.map((change) => change.location.name + ":" + change.history.entries.length + ":" + change.history.index))
      .toEqual(["details:2:1", "settings:3:2", "details:3:1", "profile:3:2", "details:4:3"]);
  });

  test("applies multiple navigations made in the same tick in order", () => {
    const rerender = routerHarness({ initial: "home", onChange: recordChange });
    rerender();
    expect(currentRouter!.navigate("details", { id: "1" })).toBe(true);
    expect(currentRouter!.navigate("settings")).toBe(true);
    expect(currentRouter!.back()).toBe(true);
    expect(currentRouter!.forward()).toBe(true);
    expect(currentRouter!.replace("profile")).toBe(true);
    const { tree, layout } = rerender();
    expect(textOf(layout, "profile-title")).toBe("Profile");
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["home", "details", "profile"]);
    expect(currentRouter!.history.index).toBe(2);
    // Every transition saw the stack the previous one produced.
    expect(changes.map((change) => change.history.entries.length + ":" + change.history.index))
      .toEqual(["2:1", "3:2", "3:1", "3:2", "3:2"]);
  });

  test("replace swaps the active entry and reset collapses the stack", () => {
    const rerender = routerHarness({ initial: "home", onChange: recordChange });
    rerender();
    expect(currentRouter!.navigate("details", { id: "1" })).toBe(true);
    expect(currentRouter!.replace("details", { id: "2" })).toBe(true);
    let { tree, layout } = rerender();
    expect(textOf(layout, "details-title")).toBe("details:2");
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["home", "details"]);
    expect(currentRouter!.history.index).toBe(1);
    expect(currentRouter!.history.entries.map((entry) => entry.key)).toEqual(["r1", "r3"]);

    expect(currentRouter!.reset("settings", { id: "s" })).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "settings-title")).toBe("Settings");
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["settings"]);
    expect(currentRouter!.history.index).toBe(0);
    expect(currentRouter!.canGoBack).toBe(false);
    expect(currentRouter!.canGoForward).toBe(false);
    expect(currentRouter!.params).toEqual({ id: "s" });
    // Entries dropped by reset were unmounted, so their screens are gone from the tree.
    expect(findRenderNode(tree, (node) => node.props.id === "details-title")).toBeNull();
    expect(findRenderNode(tree, (node) => node.props.id === "home-title")).toBeNull();
  });

  test("back, forward and go clamp to the stack bounds", () => {
    const rerender = routerHarness({ initial: "home", onChange: recordChange });
    rerender();
    currentRouter!.navigate("details", { id: "1" });
    currentRouter!.navigate("settings");
    let { tree, layout } = rerender();
    expect(textOf(layout, "settings-title")).toBe("Settings");
    changes = [];

    expect(currentRouter!.back()).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "details-title")).toBe("details:1");
    expect(currentRouter!.history.index).toBe(1);

    expect(currentRouter!.back()).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "home-title")).toBe("Home");
    expect(currentRouter!.history.index).toBe(0);
    expect(currentRouter!.back()).toBe(false);
    expect(currentRouter!.go(-3)).toBe(false);
    expect(changes.length).toBe(2);

    expect(currentRouter!.forward()).toBe(true);
    expect(currentRouter!.go(5)).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "settings-title")).toBe("Settings");
    expect(currentRouter!.history.index).toBe(2);
    expect(currentRouter!.forward()).toBe(false);
    expect(currentRouter!.go(1)).toBe(false);
    expect(currentRouter!.go(0)).toBe(false);
    expect(currentRouter!.go(Number.NaN)).toBe(false);
    expect(currentRouter!.go(1.9)).toBe(false);
    // Fractional deltas truncate: -1.9 moves back one entry.
    expect(currentRouter!.go(-1.9)).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "details-title")).toBe("details:1");
    expect(currentRouter!.history.index).toBe(1);
    expect(currentRouter!.history.entries.length).toBe(3);
    expect(changes.map((change) => change.location.name + ":" + change.history.index))
      .toEqual(["details:1", "home:0", "details:1", "settings:2", "details:1"]);
  });

  test("keeps visited screens mounted and hidden so their state survives back and forward", () => {
    const rerender = routerHarness({ initial: "counter", onChange: recordChange });
    let { tree, layout } = rerender();
    expect(textOf(layout, "counter-value")).toBe("0");
    expect(clickNode(layout, "counter-inc")).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "counter-value")).toBe("1");
    expect(clickNode(layout, "counter-inc")).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "counter-value")).toBe("2");

    expect(currentRouter!.navigate("details", { id: "7" })).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "details-title")).toBe("details:7");
    // The inactive screen stays in the render tree hidden with its state, and drops out of layout and focus.
    expect(requireRenderNode(tree, "nav-screen-r1").props.style).toMatchObject({ display: "none" });
    expect(renderTextOf(tree, "counter-value")).toBe("2");
    expect(findLayoutNode(layout, "counter-value")).toBeNull();
    expect(findLayoutNode(layout, "counter-inc")).toBeNull();
    expect(focusNodeById(layout, "counter-inc")).toBe(false);
    expect(focusNodeById(layout, "app")).toBe(false);

    // Forward and back reuse the same screen instances; the counter keeps counting.
    expect(currentRouter!.back()).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "counter-value")).toBe("2");
    expect(findLayoutNode(layout, "counter-inc")).not.toBeNull();
    expect(findLayoutNode(layout, "details-title")).toBeNull();
    expect(requireRenderNode(tree, "nav-screen-r2").props.style).toMatchObject({ display: "none" });
    expect(clickNode(layout, "counter-inc")).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "counter-value")).toBe("3");

    expect(currentRouter!.forward()).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "details-title")).toBe("details:7");
    expect(renderTextOf(tree, "counter-value")).toBe("3");
  });

  test("unmounts inactive screens when keepMounted is false", () => {
    const rerender = routerHarness({ initial: "counter", keepMounted: false });
    let { tree, layout } = rerender();
    expect(clickNode(layout, "counter-inc")).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "counter-value")).toBe("1");

    expect(currentRouter!.navigate("details", { id: "9" })).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "details-title")).toBe("details:9");
    expect(findRenderNode(tree, (node) => node.props.id === "counter-value")).toBeNull();
    expect(findRenderNode(tree, (node) => node.props.id === "nav-screen-r1")).toBeNull();

    // Coming back mounts a fresh screen with fresh state.
    expect(currentRouter!.back()).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "counter-value")).toBe("0");
    expect(findRenderNode(tree, (node) => node.props.id === "details-title")).toBeNull();
    expect(clickNode(layout, "counter-inc")).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "counter-value")).toBe("1");

    expect(currentRouter!.forward()).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "details-title")).toBe("details:9");
    expect(currentRouter!.history.entries.length).toBe(2);
  });

  test("ignores unknown routes and reports a router diagnostic", () => {
    const rerender = routerHarness({ initial: "home", onChange: recordChange });
    rerender();
    expect(currentRouter!.navigate("ghost")).toBe(false);
    expect(currentRouter!.navigate("ghost", { id: "1" }, { replace: true })).toBe(false);
    expect(currentRouter!.replace("ghost")).toBe(false);
    expect(currentRouter!.reset("ghost")).toBe(false);
    expect(currentRouter!.navigate("toString")).toBe(false);
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["home"]);
    expect(currentRouter!.history.index).toBe(0);
    expect(changes).toEqual([]);
    rerender();
    expect(currentRouter!.name).toBe("home");

    const unknown = getDiagnostics().filter((entry) => entry.source === "router");
    expect(unknown.map((entry) => entry.message + " x" + entry.count)).toEqual([
      'Unknown route "ghost". x4',
      'Unknown route "toString". x1',
    ]);
    expect(unknown.every((entry) => entry.level === "warn")).toBe(true);
  });

  test("falls back to the first route when the initial route is unknown", () => {
    const rerender = routerHarness({ initial: "ghost", initialParams: { a: "1" }, onChange: recordChange });
    const { tree, layout } = rerender();
    expect(textOf(layout, "home-title")).toBe("Home");
    expect(currentRouter!.name).toBe("home");
    expect(currentRouter!.params).toEqual({ a: "1" });
    expect(changes).toEqual([]);
    const warnings = getDiagnostics().filter((entry) => entry.source === "router");
    expect(warnings.length).toBe(1);
    expect(warnings[0].level).toBe("warn");
    expect(warnings[0].message).toBe('Unknown initial route "ghost"; opening "home".');
  });

  test("renders the fallback when no routes are registered", () => {
    const fallback = <FallbackProbe />;
    const rerender = routerHarness({ routes: {}, fallback, initial: "home" });
    const { tree, layout } = rerender();
    expect(textOf(layout, "fallback-title")).toBe("Nothing here");
    expect(requireLayoutNode(layout, "fallback-title")).toBeTruthy();
    expect(requireLayoutNode(layout, "nav")).toBeTruthy();
    expect(currentRouter!.location).toBeNull();
    expect(currentRouter!.name).toBeNull();
    expect(currentRouter!.params).toEqual({});
    expect(currentRouter!.history).toEqual({ entries: [], index: 0 });
    expect(currentRouter!.canGoBack).toBe(false);
    expect(currentRouter!.canGoForward).toBe(false);
    expect(currentRouter!.hasRoute("home")).toBe(false);
    expect(currentRouter!.navigate("home")).toBe(false);
    expect(currentRouter!.back()).toBe(false);
    expect(currentRouter!.forward()).toBe(false);
    expect(currentRouter!.go(1)).toBe(false);
    expect(currentRouter!.reset("home")).toBe(false);
    const warnings = getDiagnostics().filter((entry) => entry.source === "router" && entry.level === "warn");
    expect(warnings.map((entry) => entry.message)).toEqual([
      'Unknown initial route "home"; no routes are registered.',
      'Unknown route "home".',
    ]);

    // A Router with no routes and no fallback renders an empty container.
    const emptyRerender = routerHarness({ routes: {} });
    resetComponentInstances();
    const empty = emptyRerender();
    expect(empty.tree.length).toBe(1);
    expect(requireRenderNode(empty.tree, "nav").children.length).toBe(0);
  });

  test("renders the fallback when the active route's component disappears", () => {
    const fallback = <text id="missing-title">Missing screen</text>;
    const rerender = routerHarness({ initial: "home", onChange: recordChange });
    rerender();
    currentRouter!.navigate("details", { id: "5" });
    let { tree, layout } = rerender();
    expect(textOf(layout, "details-title")).toBe("details:5");

    // Re-render without the details screen: the history entry stays, the fallback paints.
    ({ tree, layout } = rerender({ routes: { home: HomeScreen }, fallback }));
    expect(textOf(layout, "missing-title")).toBe("Missing screen");
    expect(findLayoutNode(layout, "details-title")).toBeNull();
    expect(currentRouter!.name).toBe("details");
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["home", "details"]);
    const warnings = getDiagnostics().filter((entry) => entry.source === "router");
    expect(warnings.map((entry) => entry.message)).toEqual(['No component registered for route "details".']);

    // Restoring the component paints the screen again.
    ({ tree, layout } = rerender({ routes, fallback }));
    expect(textOf(layout, "details-title")).toBe("details:5");
    expect(findLayoutNode(layout, "missing-title")).toBeNull();
  });

  test("RouterLink navigates on click, Enter and Space and marks the active route", () => {
    const rerender = routerHarness({ initial: "links", onChange: recordChange });
    let { tree, layout } = rerender();

    // The active link (to="links") is marked current and picks up activeStyle.
    expect(requireRenderNode(tree, "go-links").props["aria-current"]).toBe("page");
    expect(requireRenderNode(tree, "go-links").props.style).toMatchObject({ color: "#ff0000", flexDirection: "row" });
    expect(requireRenderNode(tree, "go-details").props["aria-current"]).toBeUndefined();
    expect((requireRenderNode(tree, "go-details").props.style as Record<string, unknown>).color).toBe("#0a0a0a");
    expect(requireRenderNode(tree, "go-details").props.role).toBe("link");
    expect(requireRenderNode(tree, "go-details").props.focusable).toBe(true);
    expect(requireRenderNode(tree, "go-details").props.tabIndex).toBe(0);

    // Disabled links are not focusable and ignore clicks.
    const disabled = requireRenderNode(tree, "go-disabled");
    expect(disabled.props.focusable).toBe(false);
    expect(disabled.props.tabIndex).toBeUndefined();
    expect(disabled.props["aria-disabled"]).toBe(true);
    expect(requireLayoutNode(layout, "go-disabled").focusable).toBe(false);
    expect(clickNode(layout, "go-disabled")).toBe(false);
    ({ layout } = rerender());
    expect(currentRouter!.name).toBe("links");

    // Enter on a focused link navigates; key repeat is ignored.
    expect(focusNodeById(layout, "go-details")).toBe(true);
    dispatchKeyboard(layout, keydown("Enter", { repeat: true }));
    ({ layout } = rerender());
    expect(currentRouter!.name).toBe("links");
    dispatchKeyboard(layout, keydown("Enter"));
    let rerendered = rerender();
    tree = rerendered.tree;
    layout = rerendered.layout;
    expect(textOf(layout, "details-title")).toBe("details:42");
    expect(currentRouter!.name).toBe("details");
    expect(currentRouter!.params).toEqual({ id: "42" });
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["links", "details"]);

    // Back to the links screen: go-links is current again.
    expect(currentRouter!.back()).toBe(true);
    ({ tree, layout } = rerender());
    expect(requireLayoutNode(layout, "links-screen")).toBeTruthy();
    expect(requireRenderNode(tree, "go-links").props["aria-current"]).toBe("page");
    expect(requireRenderNode(tree, "go-details").props["aria-current"]).toBeUndefined();

    // Clicking a replace link swaps the active entry in place (forward entries survive).
    expect(clickNode(layout, "go-settings", 5, 5)).toBe(true);
    ({ tree, layout } = rerender());
    expect(textOf(layout, "settings-title")).toBe("Settings");
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["settings", "details"]);
    expect(currentRouter!.history.index).toBe(0);
    expect(currentRouter!.canGoForward).toBe(true);
    expect(requireRenderNode(tree, "nav-screen-r2").props.style).toMatchObject({ display: "none" });

    // Reset puts the links screen back; Space activates a focused link too.
    expect(currentRouter!.reset("links")).toBe(true);
    ({ tree, layout } = rerender());
    expect(requireLayoutNode(layout, "links-screen")).toBeTruthy();
    expect(focusNodeById(layout, "go-details")).toBe(true);
    dispatchKeyboard(layout, keydown(" "));
    ({ tree, layout } = rerender());
    expect(textOf(layout, "details-title")).toBe("details:42");
    expect(currentRouter!.history.entries.map((entry) => entry.name)).toEqual(["links", "details"]);
    // onChange fires for every stack change: push, back, replace, reset and push again.
    expect(changes.map((change) => change.location.name)).toEqual(["details", "links", "settings", "links", "details"]);
  });

  test("useRouter and useRoute throw outside their scope", () => {
    const rerender = routerHarness({ initial: "details", initialParams: { id: "11", flag: true } });
    rerender();
    expect(currentHookParams).toEqual({ id: "11", flag: true });
    expect(currentLocation!.key).toBe("r1");

    resetComponentInstances();
    function OutsideRouter() {
      useRouter();
      return null;
    }
    let error: unknown = null;
    try {
      beginRender();
      render(<OutsideRouter />);
    } catch (caught) {
      error = caught;
    }
    expect(error instanceof Error).toBe(true);
    expect((error as Error).message).toBe("useRouter() must be called inside a <Router>.");

    // Inside a Router with no active route, useRouter works but useRoute has no location.
    resetComponentInstances();
    currentRouter = null;
    function OutsideRoute() {
      currentRouter = useRouter();
      useRoute();
      return null;
    }
    error = null;
    try {
      beginRender();
      render(<Router routes={{}} fallback={<OutsideRoute />} />);
    } catch (caught) {
      error = caught;
    }
    expect(currentRouter).not.toBeNull();
    expect(currentRouter!.name).toBeNull();
    expect(error instanceof Error).toBe(true);
    expect((error as Error).message).toBe("useRoute() requires an active route.");
  });
});
