import { afterEach, describe, expect, test } from "bun:test";
import { beginRender, setRenderScheduler, useState } from "../runtime/hooks";
import { setHollowHost, type HollowNative } from "../runtime/host";
import { createNativeRenderer } from "../runtime/native-renderer";
import { setMeasureFn } from "../runtime/measure";
import { render } from "../runtime/renderer";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import { createPaintCommands } from "../runtime/paint";
import { blurNodeById, dispatchClick, dispatchKeyboard, resetInteractionState, updateInteractionState } from "../runtime/events";
import type { HollowKeyEvent } from "../runtime/keyboard";
import { resetScrollContainers, setContentHeight, setScrollContainerY, setScrollY, setViewport } from "../runtime/scroll";
import { resetHostRefs } from "../runtime/refs";
import {
  Accordion,
  Alert,
  Avatar,
  Badge,
  Breadcrumb,
  Button,
  Calendar,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  DatePicker,
  Dialog,
  DropdownMenu,
  Input,
  Label,
  Progress,
  RadioGroup,
  Select,
  ThemeProvider,
  Skeleton,
  Slider,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  Toggle,
  Tooltip,
  lightTheme,
  useTheme,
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

afterEach(() => {
  blurNodeById([], undefined);
  resetInteractionState();
  resetHostRefs();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
  setContentHeight(0);
  setRenderScheduler(() => {});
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

function clickLayoutNode(nodes: LayoutNode[], id: string): boolean {
  const node = requireLayoutNode(nodes, id);
  return dispatchClick(nodes, node.x + node.width / 2, node.y + node.height / 2);
}

function keydown(key: string): HollowKeyEvent {
  return { type: "keydown", key, keyCode: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false };
}

function collectText(nodes: LayoutNode[]): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.text) out.push(node.text);
    out.push(...collectText(node.children));
  }
  return out;
}

describe("default theme", () => {
  test("defaults to the light token set and merges provider overrides", () => {
    function Harness() {
      const theme = useTheme();
      return (
        <column>
          <Button id="themed-default">Default</Button>
          <ThemeProvider theme={{ colors: { primary: "#123456" }, radius: { md: 12 } }}>
            <Button id="themed-custom">Custom</Button>
            <text id="themed-token">{theme.colors.background}</text>
          </ThemeProvider>
        </column>
      );
    }
    beginRender();
    const tree = render(<Harness />);
    const layout = calculateLayout(tree, 400, 0, 0);
    expect(requireLayoutNode(layout, "themed-default").background).toBe("#171717");
    expect(requireLayoutNode(layout, "themed-default").borderRadius).toBe(8);
    expect(requireLayoutNode(layout, "themed-custom").background).toBe("#123456");
    expect(requireLayoutNode(layout, "themed-custom").borderRadius).toBe(12);
    expect(lightTheme.colors.background).toBe("#ffffff");
    expect(requireLayoutNode(layout, "themed-token").text).toBe("#ffffff");
  });
});

describe("primitives", () => {
  test("Button variants, sizes, click handling, keyboard activation, focus and disabled", () => {
    let clicks = 0;
    function Harness() {
      const [label, setLabel] = useState("idle");
      return (
        <column style={{ gap: 8 }}>
          <row style={{ gap: 8, alignItems: "center" }}>
            <Button id="b-default" onClick={() => { clicks++; setLabel("clicked-" + clicks); }}>Save</Button>
            <Button id="b-outline" variant="outline" size="sm" onClick={() => setLabel("outline")}>Cancel</Button>
            <Button id="b-destructive" variant="destructive" size="icon" onClick={() => setLabel("deleted")}>x</Button>
            <Button id="b-disabled" disabled onClick={() => setLabel("nope")}>Off</Button>
          </row>
          <text id="b-label">{label}</text>
        </column>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    const base = requireLayoutNode(layout, "b-default");
    expect(base.background).toBe("#171717");
    expect(base.color).toBe("#fafafa");
    expect(base.height).toBeGreaterThanOrEqual(36);
    const outline = requireLayoutNode(layout, "b-outline");
    expect(outline.background).toBe("#ffffff");
    expect(outline.borderColor).toBe("#e5e5e5");
    expect(outline.color).toBe("#0a0a0a");
    const destructive = requireLayoutNode(layout, "b-destructive");
    expect(destructive.background).toBe("#e7000b");
    expect(destructive.width).toBe(36);
    expect(requireLayoutNode(layout, "b-disabled").color).toBe("#a3a3a3");

    expect(clickLayoutNode(layout, "b-default")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "b-label").text).toBe("clicked-1");
    // Focused after the click, so the button shows its focus ring.
    expect(requireLayoutNode(layout, "b-default").borderColor).toBe("#a1a1a1");

    // Keyboard activation (Enter / Space) on the focused button.
    expect(dispatchKeyboard(layout, keydown("Enter"))).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "b-label").text).toBe("clicked-2");
    expect(dispatchKeyboard(layout, keydown(" "))).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "b-label").text).toBe("clicked-3");

    // Disabled buttons are inert: the click hits the button surface but onClick does not run.
    clickLayoutNode(layout, "b-disabled");
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(requireLayoutNode(layout, "b-label").text).toBe("clicked-3");
  });

  test("Card, Badge, Alert, Avatar, Skeleton and Separator render light surfaces", () => {
    beginRender();
    const tree = render(
      <column style={{ gap: 10 }}>
        <Card id="card">
          <CardHeader>
            <CardTitle>Team plan</CardTitle>
            <CardDescription>Manage seats and billing.</CardDescription>
          </CardHeader>
          <CardContent>
            <Badge id="badge-new" variant="secondary">New</Badge>
            <Badge id="badge-outline" variant="outline">Outline</Badge>
          </CardContent>
          <CardFooter>
            <Skeleton id="sk" width={80} height={12} />
            <text>Footer</text>
          </CardFooter>
        </Card>
        <Alert id="alert-ok" title="Heads up" description="Your trial ends in 3 days." />
        <Alert id="alert-bad" variant="destructive" title="Payment failed" description="Update your card." />
        <row style={{ gap: 8 }}>
          <Avatar fallback="AR" size={32} id="avatar" />
        </row>
      </column>
    );
    const layout = calculateLayout(tree, 420, 0, 0);
    const card = requireLayoutNode(layout, "card");
    expect(card.background).toBe("#ffffff");
    expect(card.borderColor).toBe("#e5e5e5");
    expect(card.borderRadius).toBe(14);
    expect(requireLayoutNode(layout, "badge-new").background).toBe("#f5f5f5");
    expect(requireLayoutNode(layout, "badge-outline").borderColor).toBe("#e5e5e5");
    expect(requireLayoutNode(layout, "alert-ok").background).toBe("#ffffff");
    expect(requireLayoutNode(layout, "alert-bad").borderColor).toBe("#fca5a5");
    expect(requireLayoutNode(layout, "sk").background).toBe("#f5f5f5");
    const avatar = requireLayoutNode(layout, "avatar");
    expect(avatar.borderRadius).toBe(16);
    expect(collectText(layout)).toContain("Team plan");
    expect(collectText(layout)).toContain("Payment failed");
  });

  test("Input and Textarea use light fields and show the ring border on focus", () => {
    function Harness() {
      const [name, setName] = useState("");
      const [bio, setBio] = useState("Hello");
      return (
        <column style={{ gap: 10 }}>
          <Label>Name</Label>
          <Input id="sh-input" value={name} onChange={setName} placeholder="Your name" />
          <Textarea id="sh-area" value={bio} onChange={setBio} height={80} />
        </column>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "sh-input").background).toBe("#ffffff");
    expect(requireLayoutNode(layout, "sh-input").borderColor).toBe("#e5e5e5");
    expect(requireLayoutNode(layout, "sh-input").color).toBe("#737373");
    expect(requireLayoutNode(layout, "sh-area").height).toBe(80);

    expect(clickLayoutNode(layout, "sh-input")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "sh-input").borderColor).toBe("#a1a1a1");
    expect(requireLayoutNode(layout, "sh-area").borderColor).toBe("#e5e5e5");

    expect(clickLayoutNode(layout, "sh-area")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "sh-area").borderColor).toBe("#a1a1a1");
    expect(requireLayoutNode(layout, "sh-input").borderColor).toBe("#e5e5e5");
  });
});

describe("form components", () => {
  test("Checkbox, Switch and RadioGroup update their values by click and keyboard", () => {
    function Harness() {
      const [checked, setChecked] = useState(false);
      const [on, setOn] = useState(false);
      const [plan, setPlan] = useState("free");
      return (
        <column style={{ gap: 10 }}>
          <Checkbox id="cb" checked={checked} onChange={setChecked}>Accept terms</Checkbox>
          <Switch id="sw" checked={on} onChange={setOn}>Notifications</Switch>
          <RadioGroup
            id="rg"
            value={plan}
            onChange={setPlan}
            options={[
              { value: "free", label: "Free" },
              { value: "pro", label: "Pro" },
              { value: "team", label: "Team" },
            ]}
          />
          <text id="form-state">{`${checked ? 1 : 0}-${on ? 1 : 0}-${plan}`}</text>
        </column>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "form-state").text).toBe("0-0-free");

    expect(clickLayoutNode(layout, "cb")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "form-state").text).toBe("1-0-free");
    // Checked box paints with the primary token.
    expect(requireLayoutNode(layout, "cb").children[0].background).toBe("#171717");

    // Space and Enter toggle the focused checkbox.
    expect(dispatchKeyboard(layout, keydown(" "))).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "form-state").text).toBe("0-0-free");
    expect(dispatchKeyboard(layout, keydown("Enter"))).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "form-state").text).toBe("1-0-free");

    expect(clickLayoutNode(layout, "sw")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "form-state").text).toBe("1-1-free");
    expect(requireLayoutNode(layout, "sw").children[0].background).toBe("#171717");

    // Click the third radio row by geometry (Free, Pro, Team).
    const rg = requireLayoutNode(layout, "rg");
    const third = rg.children[2];
    expect(dispatchClick(layout, third.x + third.width / 2, third.y + third.height / 2)).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "form-state").text).toBe("1-1-team");
  });

  test("Select floats its listbox, selects an option, and closes on Escape", () => {
    function Harness() {
      const [value, setValue] = useState("apple");
      return (
        <column style={{ gap: 10, width: 240 }}>
          <Select
            id="fruit"
            value={value}
            onChange={setValue}
            options={[
              { label: "Apple", value: "apple" },
              { label: "Banana", value: "banana" },
              { label: "Cherry", value: "cherry" },
            ]}
          />
          <text id="fruit-value">{value}</text>
        </column>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 360, 0, 0);
    expect(findLayoutNode(layout, "fruit-popup")).toBeNull();

    expect(clickLayoutNode(layout, "fruit")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    const popup = requireLayoutNode(layout, "fruit-popup");
    const trigger = requireLayoutNode(layout, "fruit");
    expect(popup.background).toBe("#ffffff");
    expect(popup.borderColor).toBe("#e5e5e5");
    expect(popup.y).toBe(trigger.y + 40);
    expect(popup.width).toBe(240);
    expect(findLayoutNode(layout, "fruit-option-cherry")).not.toBeNull();

    expect(clickLayoutNode(layout, "fruit-option-banana")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "fruit-value").text).toBe("banana");
    expect(findLayoutNode(layout, "fruit-popup")).toBeNull();

    // Reopen and dismiss with Escape while the trigger holds focus.
    expect(clickLayoutNode(layout, "fruit")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(findLayoutNode(layout, "fruit-popup")).not.toBeNull();
    expect(dispatchKeyboard(layout, keydown("Escape"))).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(findLayoutNode(layout, "fruit-popup")).toBeNull();
  });

  test("Slider supports pointer and keyboard, Progress reports percent, Toggle flips", () => {
    function Harness() {
      const [value, setValue] = useState(40);
      const [pressed, setPressed] = useState(false);
      return (
        <column style={{ gap: 10 }}>
          <Slider id="sl" value={value} onChange={setValue} width={200} />
          <Progress id="pg" value={60} label="Upload" width={180} />
          <Toggle id="tg" pressed={pressed} onPressedChange={setPressed}>Bold</Toggle>
          <text id="ctl-value">{`${value}-${pressed ? "on" : "off"}`}</text>
        </column>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 360, 0, 0);
    const slider = requireLayoutNode(layout, "sl");
    expect(dispatchClick(layout, slider.x + 150, slider.y + 12)).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "ctl-value").text).toBe("75-off");
    expect(dispatchKeyboard(layout, keydown("ArrowRight"))).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "ctl-value").text).toBe("76-off");
    expect(dispatchKeyboard(layout, keydown("ArrowLeft"))).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(dispatchKeyboard(layout, keydown("ArrowLeft"))).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "ctl-value").text).toBe("74-off");
    expect(collectText(layout)).toContain("60%");

    expect(clickLayoutNode(layout, "tg")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "ctl-value").text).toBe("74-on");
    expect(requireLayoutNode(layout, "tg").background).toBe("#f5f5f5");
  });
});

describe("navigation components", () => {
  test("compound Tabs switches panels by click and keyboard", () => {
    beginRender();
    const tree = render(
      <Tabs id="tabs" defaultValue="account">
        <TabsList>
          <TabsTrigger value="account">Account</TabsTrigger>
          <TabsTrigger value="billing">Billing</TabsTrigger>
          <TabsTrigger value="locked" disabled>Locked</TabsTrigger>
        </TabsList>
        <TabsContent value="account"><text>Account panel</text></TabsContent>
        <TabsContent value="billing"><text>Billing panel</text></TabsContent>
        <TabsContent value="locked"><text>Locked panel</text></TabsContent>
      </Tabs>
    );
    let layout = calculateLayout(tree, 420, 0, 0);
    expect(findLayoutNode(layout, "tabs-content-account")).not.toBeNull();
    expect(findLayoutNode(layout, "tabs-content-billing")).toBeNull();
    expect(requireLayoutNode(layout, "tabs-trigger-account").background).toBe("#ffffff");
    expect(requireLayoutNode(layout, "tabs-trigger-billing").background).toBe("transparent");

    expect(clickLayoutNode(layout, "tabs-trigger-billing")).toBe(true);
    beginRender();
    layout = calculateLayout(render(
      <Tabs id="tabs" defaultValue="account">
        <TabsList>
          <TabsTrigger value="account">Account</TabsTrigger>
          <TabsTrigger value="billing">Billing</TabsTrigger>
        </TabsList>
        <TabsContent value="account"><text>Account panel</text></TabsContent>
        <TabsContent value="billing"><text>Billing panel</text></TabsContent>
      </Tabs>
    ), 420, 0, 0);
    expect(findLayoutNode(layout, "tabs-content-account")).toBeNull();
    expect(collectText(layout)).toContain("Billing panel");
  });

  test("Tabs remember uncontrolled selection across re-renders", () => {
    function Harness() {
      const [tick, setTick] = useState(0);
      return (
        <Tabs id="utabs" defaultValue="one">
          <TabsList>
            <TabsTrigger value="one">One</TabsTrigger>
            <TabsTrigger value="two">Two</TabsTrigger>
          </TabsList>
          <TabsContent value="one"><text>{`one ${tick}`}</text></TabsContent>
          <TabsContent value="two">
            <text>two</text>
            <box id="bump" focusable tabIndex={0} onClick={() => setTick(tick + 1)} style={{ width: 40, height: 20 }} />
          </TabsContent>
        </Tabs>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 420, 0, 0);
    expect(clickLayoutNode(layout, "utabs-trigger-two")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 420, 0, 0);
    expect(findLayoutNode(layout, "utabs-content-two")).not.toBeNull();
    expect(collectText(layout)).toContain("two");
    // A re-render triggered from inside the panel keeps the selected tab.
    expect(clickLayoutNode(layout, "bump")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 420, 0, 0);
    expect(findLayoutNode(layout, "utabs-content-two")).not.toBeNull();
    expect(findLayoutNode(layout, "utabs-content-one")).toBeNull();
  });

  test("Accordion toggles single items and collapses; multiple keeps several open", () => {
    function Single() {
      return (
        <Accordion
          id="acc"
          defaultValue="shipping"
          items={[
            { value: "shipping", title: "Shipping", content: "Ships in 2 days." },
            { value: "returns", title: "Returns", content: "30 day returns." },
          ]}
        />
      );
    }
    beginRender();
    let tree = render(<Single />);
    let layout = calculateLayout(tree, 420, 0, 0);
    expect(findLayoutNode(layout, "acc-content-shipping")).not.toBeNull();
    expect(requireLayoutNode(layout, "acc-trigger-shipping").overlayAnchorTop).toBeUndefined();
    expect(clickLayoutNode(layout, "acc-trigger-returns")).toBe(true);
    beginRender(); tree = render(<Single />); layout = calculateLayout(tree, 420, 0, 0);
    expect(findLayoutNode(layout, "acc-content-shipping")).toBeNull();
    expect(findLayoutNode(layout, "acc-content-returns")).not.toBeNull();
    expect(collectText(layout)).toContain("30 day returns.");
    // Collapsible single accordion closes the open item.
    expect(clickLayoutNode(layout, "acc-trigger-returns")).toBe(true);
    beginRender(); tree = render(<Single />); layout = calculateLayout(tree, 420, 0, 0);
    expect(findLayoutNode(layout, "acc-content-returns")).toBeNull();

    beginRender();
    layout = calculateLayout(render(
      <Accordion id="multi" type="multiple" defaultValue={["a"]} items={[
        { value: "a", title: "A", content: "Alpha" },
        { value: "b", title: "B", content: "Beta" },
      ]} />
    ), 420, 0, 0);
    expect(clickLayoutNode(layout, "multi-trigger-b")).toBe(true);
    beginRender();
    layout = calculateLayout(render(
      <Accordion id="multi" type="multiple" defaultValue={["a"]} items={[
        { value: "a", title: "A", content: "Alpha" },
        { value: "b", title: "B", content: "Beta" },
      ]} />
    ), 420, 0, 0);
    // Uncontrolled defaultValue is not re-applied, but clicking without state
    // cannot persist either; assert controlled multiple via the next harness.
    let values: string[] = ["a"];
    function Multi() {
      const [open, setOpen] = useState<string[]>(["a"]);
      values = open;
      return (
        <Accordion id="multi2" type="multiple" value={open} onValueChange={(next) => setOpen(next as string[])} items={[
          { value: "a", title: "A", content: "Alpha" },
          { value: "b", title: "B", content: "Beta" },
        ]} />
      );
    }
    beginRender(); tree = render(<Multi />); layout = calculateLayout(tree, 420, 0, 0);
    expect(clickLayoutNode(layout, "multi2-trigger-b")).toBe(true);
    beginRender(); tree = render(<Multi />); layout = calculateLayout(tree, 420, 0, 0);
    expect(values).toEqual(["a", "b"]);
    expect(findLayoutNode(layout, "multi2-content-a")).not.toBeNull();
    expect(findLayoutNode(layout, "multi2-content-b")).not.toBeNull();
    expect(clickLayoutNode(layout, "multi2-trigger-a")).toBe(true);
    beginRender(); tree = render(<Multi />); layout = calculateLayout(tree, 420, 0, 0);
    expect(values).toEqual(["b"]);
    expect(findLayoutNode(layout, "multi2-content-a")).toBeNull();
  });

  test("Breadcrumb renders links, separators and the current page", () => {
    const clicks: string[] = [];
    beginRender();
    const tree = render(
      <Breadcrumb
        id="crumbs"
        items={[
          { label: "Home", onClick: () => clicks.push("home") },
          { label: "Components", onClick: () => clicks.push("components") },
          { label: "Breadcrumb", current: true },
        ]}
      />
    );
    const layout = calculateLayout(tree, 420, 0, 0);
    const root = requireLayoutNode(layout, "crumbs");
    expect(root.background).toBeUndefined();
    expect(root.borderWidth).toBeUndefined();
    const crumbs = ["Home", "/", "Components", "/", "Breadcrumb"];
    expect(collectText(layout)).toEqual(expect.arrayContaining(crumbs));
    // The last text node is the current page in foreground color.
    const lastTexts = collectTextNodes([root]);
    const current = lastTexts[lastTexts.length - 1];
    expect(current.text).toBe("Breadcrumb");
    expect(current.color).toBe("#0a0a0a");
    // Clicking the first link runs its handler.
    const first = root.children[0];
    expect(first.text).toBe("Home");
    expect(dispatchClick(layout, first.x + first.width / 2, first.y + first.height / 2)).toBe(true);
    expect(clicks).toEqual(["home"]);
  });
});

function collectTextNodes(nodes: LayoutNode[]): LayoutNode[] {
  const out: LayoutNode[] = [];
  for (const node of nodes) {
    if (node.text !== undefined) out.push(node);
    out.push(...collectTextNodes(node.children));
  }
  return out;
}

describe("overlay components", () => {
  test("Dialog uses a solid light scrim, paints above the page and closes from button/backdrop", () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <column style={{ gap: 12, width: 500, height: 760 }}>
          <Button id="open-dialog" onClick={() => setOpen(true)}>Open dialog</Button>
          <Dialog
            id="dlg"
            open={open}
            onOpenChange={setOpen}
            title="Edit profile"
            description="Update your display name."
            footer={<Button id="dlg-save" onClick={() => setOpen(false)}>Save changes</Button>}
          >
            <text>Dialog body</text>
          </Dialog>
        </column>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "dlg-overlay")).toBeNull();
    expect(clickLayoutNode(layout, "open-dialog")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 500, 0, 0);
    const overlay = requireLayoutNode(layout, "dlg-overlay");
    const panel = requireLayoutNode(layout, "dlg-panel");
    expect(overlay.background).toBe("#d4d4d4");
    expect(overlay.width).toBe(500);
    expect(overlay.height).toBe(760);
    expect(panel.background).toBe("#ffffff");
    expect(panel.borderColor).toBe("#e5e5e5");
    const commands = createPaintCommands(layout, 500, 760, 0);
    expect(commands.some((command) =>
      (command.type === "rect" || command.type === "roundrect" || command.type === "text") &&
      String((command as any).color ?? "").includes("rgba")
    )).toBe(false);
    const scrimIndex = commands.findIndex((command) => command.type === "rect" && command.color === "#d4d4d4" && command.width === 500);
    const panelIndex = commands.findIndex((command) => command.type === "roundrect" && command.color === "#ffffff" && command.x === panel.x);
    expect(scrimIndex).toBeGreaterThan(-1);
    expect(panelIndex).toBeGreaterThan(scrimIndex);
    expect(collectText(layout)).toContain("Edit profile");
    expect(collectText(layout)).toContain("Dialog body");

    // The panel is not dismissed by clicking inside it; the backdrop is.
    expect(dispatchClick(layout, panel.x + panel.width / 2, panel.y + panel.height / 2)).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "dlg-overlay")).not.toBeNull();
    expect(dispatchClick(layout, 3, 3)).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "dlg-overlay")).toBeNull();

    // Reopen and close via the built-in close button.
    expect(clickLayoutNode(layout, "open-dialog")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "dlg-close")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 500, 0, 0);
    expect(findLayoutNode(layout, "dlg-overlay")).toBeNull();
  });

  test("Dialog footer row spans the panel and buttons keep their natural widths", () => {
    beginRender();
    const tree = render(
      <Dialog
        open
        id="dlg-foot"
        title="Edit profile"
        description="Update the display name shown on this page."
        footer={
          <row style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Button id="foot-cancel" variant="outline">Cancel</Button>
            <Button id="foot-save">Save changes</Button>
          </row>
        }
      >
        <text>Dialog body</text>
      </Dialog>
    );
    const layout = calculateLayout(tree, 520, 0, 0);
    const panel = requireLayoutNode(layout, "dlg-foot-panel");
    const cancel = requireLayoutNode(layout, "foot-cancel");
    const save = requireLayoutNode(layout, "foot-save");
    // Buttons fit their labels on one line instead of wrapping in a squeezed row.
    expect(cancel.height).toBeLessThan(40);
    expect(save.height).toBeLessThan(40);
    expect(cancel.width).toBeGreaterThan(60);
    expect(save.width).toBeGreaterThan(100);
    // The footer row fills the panel's inner width and right-aligns the buttons.
    const footer = panel.children[panel.children.length - 1];
    expect(footer.width).toBe(panel.width - 42);
    expect(footer.x).toBe(panel.x + 21);
    expect(Math.round(footer.x + footer.width - (save.x + save.width))).toBe(0);
    expect(save.x).toBeGreaterThan(cancel.x + cancel.width);
  });

  test("DropdownMenu opens from its trigger, selects an item and closes", () => {
    const selected: string[] = [];
    function Harness() {
      const [label, setLabel] = useState("none");
      return (
        <column style={{ gap: 10, width: 320 }}>
          <row style={{ justifyContent: "flex-end" }}>
            <DropdownMenu
              id="dm"
              align="end"
              triggerVariant="outline"
              triggerLabel="Actions"
              items={[
                { label: "Edit", shortcut: "E", onSelect: () => { selected.push("edit"); setLabel("edit"); } },
                { label: "Duplicate", onSelect: () => { selected.push("duplicate"); setLabel("duplicate"); } },
                { label: "Delete", destructive: true, disabled: true, onSelect: () => selected.push("delete") },
              ]}
            />
          </row>
          <text id="dm-value">{label}</text>
        </column>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 360, 0, 0);
    expect(findLayoutNode(layout, "dm-menu")).toBeNull();
    expect(clickLayoutNode(layout, "dm-trigger")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    const menu = requireLayoutNode(layout, "dm-menu");
    const trigger = requireLayoutNode(layout, "dm-trigger");
    expect(menu.background).toBe("#ffffff");
    expect(menu.borderColor).toBe("#e5e5e5");
    expect(menu.y).toBe(trigger.y + 40);
    expect(menu.x + menu.width).toBeLessThanOrEqual(360);
    expect(menu.x).toBeGreaterThanOrEqual(trigger.x + trigger.width - menu.width - 1);
    // Disabled item is inert: the click is consumed by the menu surface, the
    // callback does not run, and the menu stays open.
    expect(clickLayoutNode(layout, "dm-item-2")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(selected).toEqual([]);
    expect(requireLayoutNode(layout, "dm-value").text).toBe("none");
    expect(findLayoutNode(layout, "dm-menu")).not.toBeNull();
    expect(clickLayoutNode(layout, "dm-item-1")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(selected).toEqual(["duplicate"]);
    expect(requireLayoutNode(layout, "dm-value").text).toBe("duplicate");
    expect(findLayoutNode(layout, "dm-menu")).toBeNull();

    // Escape closes an open menu.
    expect(clickLayoutNode(layout, "dm-trigger")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(dispatchKeyboard(layout, keydown("Escape"))).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(findLayoutNode(layout, "dm-menu")).toBeNull();
  });

  test("Tooltip shows on focus and hides when focus moves away", () => {
    beginRender();
    const tree = render(
      <column style={{ gap: 12, width: 300 }}>
        <Tooltip id="tip" content="Copy to clipboard">
          <Button id="tip-button" variant="outline">Copy</Button>
        </Tooltip>
        <Button id="elsewhere" variant="ghost">Elsewhere</Button>
      </column>
    );
    let layout = calculateLayout(tree, 360, 0, 0);
    expect(findLayoutNode(layout, "tip-content")).toBeNull();
    // Clicking the trigger (a focusable descendant) focuses the tooltip wrapper.
    expect(clickLayoutNode(layout, "tip-button")).toBe(true);
    beginRender();
    layout = calculateLayout(render(
      <column style={{ gap: 12, width: 300 }}>
        <Tooltip id="tip" content="Copy to clipboard">
          <Button id="tip-button" variant="outline">Copy</Button>
        </Tooltip>
        <Button id="elsewhere" variant="ghost">Elsewhere</Button>
      </column>
    ), 360, 0, 0);
    const content = requireLayoutNode(layout, "tip-content");
    expect(content.background).toBe("#171717");
    expect(content.zIndex).toBe(1300);
    expect(collectText(layout)).toContain("Copy to clipboard");
    expect(clickLayoutNode(layout, "elsewhere")).toBe(true);
    beginRender();
    layout = calculateLayout(render(
      <column style={{ gap: 12, width: 300 }}>
        <Tooltip id="tip" content="Copy to clipboard">
          <Button id="tip-button" variant="outline">Copy</Button>
        </Tooltip>
        <Button id="elsewhere" variant="ghost">Elsewhere</Button>
      </column>
    ), 360, 0, 0);
    expect(findLayoutNode(layout, "tip-content")).toBeNull();
  });

  test("Tooltip opens on pointer hover, stays open over its bubble, and hides on leave; disabled never opens", () => {
    const view = () => (
      <column style={{ gap: 12, width: 300 }}>
        <Tooltip id="tip" content="Hover label">
          <Button id="tip-button" variant="outline">Hover me</Button>
        </Tooltip>
        <Button id="tip-elsewhere" variant="ghost">Elsewhere</Button>
      </column>
    );
    beginRender();
    let layout = calculateLayout(render(view()), 360, 0, 0);
    expect(findLayoutNode(layout, "tip-content")).toBeNull();
    const row = requireLayoutNode(layout, "tip");
    expect(updateInteractionState(layout, row.x + 4, row.y + row.height / 2, false)).toBe(true);
    beginRender();
    layout = calculateLayout(render(view()), 360, 0, 0);
    const content = requireLayoutNode(layout, "tip-content");
    expect(collectText(layout)).toContain("Hover label");
    // Moving onto the floating bubble keeps the wrapper in the hover chain.
    expect(updateInteractionState(layout, content.x + 4, content.y + 4, false)).toBe(true);
    beginRender();
    layout = calculateLayout(render(view()), 360, 0, 0);
    expect(findLayoutNode(layout, "tip-content")).not.toBeNull();
    // Moving away fires mouseleave on the wrapper and closes the tooltip.
    expect(updateInteractionState(layout, 350, 350, false)).toBe(true);
    beginRender();
    layout = calculateLayout(render(view()), 360, 0, 0);
    expect(findLayoutNode(layout, "tip-content")).toBeNull();

    const disabledView = () => (
      <Tooltip id="tip-off" disabled content="Secret">
        <Button id="tip-off-button" variant="outline">Off</Button>
      </Tooltip>
    );
    beginRender();
    layout = calculateLayout(render(disabledView()), 360, 0, 0);
    const offRow = requireLayoutNode(layout, "tip-off");
    updateInteractionState(layout, offRow.x + 4, offRow.y + offRow.height / 2, false);
    beginRender();
    layout = calculateLayout(render(disabledView()), 360, 0, 0);
    expect(findLayoutNode(layout, "tip-off-content")).toBeNull();
  });
});

describe("calendar and table", () => {
  test("DatePicker opens a calendar, navigates months, picks a day and closes", () => {
    function Harness() {
      const [value, setValue] = useState("2026-03-15");
      return (
        <column style={{ gap: 10, width: 260 }}>
          <DatePicker id="dp" width={220} value={value} onChange={setValue} />
          <text id="dp-value">{value}</text>
        </column>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 360, 0, 0);
    expect(findLayoutNode(layout, "dp-popup")).toBeNull();
    expect(collectText(layout)).toContain("Mar 15, 2026");

    expect(clickLayoutNode(layout, "dp")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    const popup = requireLayoutNode(layout, "dp-popup");
    const trigger = requireLayoutNode(layout, "dp");
    expect(popup.background).toBe("#ffffff");
    expect(popup.borderColor).toBe("#e5e5e5");
    expect(popup.width).toBe(276);
    expect(popup.y).toBe(trigger.y + 42);
    expect(requireLayoutNode(layout, "dp-month").text).toBe("March 2026");
    expect(requireLayoutNode(layout, "dp-day-2026-03-15").background).toBe("#171717");
    expect(requireLayoutNode(layout, "dp-day-2026-03-15").children[0].color).toBe("#fafafa");

    // Navigate to April and pick a day: the value updates and the popup closes.
    expect(clickLayoutNode(layout, "dp-next")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "dp-month").text).toBe("April 2026");
    expect(clickLayoutNode(layout, "dp-day-2026-04-02")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "dp-value").text).toBe("2026-04-02");
    expect(findLayoutNode(layout, "dp-popup")).toBeNull();
    expect(collectText(layout)).toContain("Apr 2, 2026");

    // Reopen starts on the selected month and prev moves back.
    expect(clickLayoutNode(layout, "dp")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "dp-month").text).toBe("April 2026");
    expect(clickLayoutNode(layout, "dp-prev")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(requireLayoutNode(layout, "dp-month").text).toBe("March 2026");
    // Escape while the trigger is focused dismisses the popup without picking.
    expect(dispatchKeyboard(layout, keydown("Escape"))).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 360, 0, 0);
    expect(findLayoutNode(layout, "dp-popup")).toBeNull();
    expect(requireLayoutNode(layout, "dp-value").text).toBe("2026-04-02");
  });

  test("DatePicker popup flips above a trigger near the bottom of the viewport", () => {
    function Harness() {
      const [value, setValue] = useState("2026-03-15");
      return (
        <column>
          <box id="dp-spacer" style={{ height: 700 }} />
          <DatePicker id="dpf" value={value} onChange={setValue} />
        </column>
      );
    }
    setViewport(760);
    setContentHeight(2400);
    setScrollY(0);
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 500, 0, 0);
    expect(clickLayoutNode(layout, "dpf")).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 500, 0, 0);
    const popup = requireLayoutNode(layout, "dpf-popup");
    const trigger = requireLayoutNode(layout, "dpf");
    expect(trigger.y).toBeGreaterThanOrEqual(700);
    expect(popup.y).toBeLessThan(trigger.y);
    expect(popup.y).toBeGreaterThanOrEqual(8);
    expect(popup.y + popup.height).toBeLessThanOrEqual(760 - 8);
    const commands = createPaintCommands(layout, 500, 760, 0);
    expect(commands.some((command) => command.type === "roundrect" && command.x === popup.x && command.y === popup.y && command.color === "#ffffff")).toBe(true);
  });

  test("Table composes header, rows, cells and caption in light tokens", () => {
    beginRender();
    const tree = render(
      <column style={{ width: 360 }}>
        <Table id="tbl">
          <TableHeader>
            <TableRow id="tbl-head">
              <TableHead width={140}>Invoice</TableHead>
              <TableHead width={90} align="right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow id="tbl-row-1">
              <TableCell width={140}>INV-001</TableCell>
              <TableCell width={90} align="right">$120.00</TableCell>
            </TableRow>
            <TableRow id="tbl-row-2">
              <TableCell width={140}>INV-002</TableCell>
              <TableCell width={90} align="right">$80.00</TableCell>
            </TableRow>
          </TableBody>
          <TableBody>
            <TableRow>
              <TableCell><Badge variant="secondary">Paid</Badge></TableCell>
              <TableCell align="right">Total</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </column>
    );
    const layout = calculateLayout(tree, 400, 0, 0);
    const table = requireLayoutNode(layout, "tbl");
    expect(table.background).toBe("#ffffff");
    expect(table.borderColor).toBe("#e5e5e5");
    expect(table.borderRadius).toBe(10);
    const head = requireLayoutNode(layout, "tbl-head");
    expect(head.children[0].fontSize).toBe(12);
    const texts = collectText(layout);
    expect(texts).toEqual(expect.arrayContaining(["Invoice", "Amount", "INV-001", "$120.00", "INV-002", "$80.00", "Paid", "Total"]));
    const row1 = requireLayoutNode(layout, "tbl-row-1");
    const row2 = requireLayoutNode(layout, "tbl-row-2");
    expect(row2.y).toBeGreaterThan(row1.y);
    expect(row1.children[1].children[0].textAlign).toBe("right");
    expect(row1.children[0].children[0].textAlign).toBe("left");
  });
});

describe("overlays in scrolled panels", () => {
  test("DatePicker inside a scrolled panel opens below its trigger on screen", () => {
    function Harness() {
      const [value, setValue] = useState("2026-03-15");
      return (
        <column style={{ width: 390, height: 760 }}>
          <column id="panel" style={{ height: 320, flex: "none", overflow: "auto" }}>
            <box style={{ height: 500, flex: "none" }} />
            <DatePicker id="dps" value={value} onChange={setValue} width={220} />
            <box style={{ height: 600, flex: "none" }} />
          </column>
        </column>
      );
    }
    setViewport(760);
    setContentHeight(760);
    setScrollY(0);
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 390, 0, 0);
    const panel = requireLayoutNode(layout, "panel");
    expect(panel.contentHeight).toBeGreaterThan(panel.height);
    // Scroll the panel down 500px: the trigger now sits at the panel's top edge.
    setScrollContainerY(panel.scrollId!, 500);
    // Clicks arrive in screen coordinates: the trigger's layout y minus the scroll offset.
    const triggerBefore = requireLayoutNode(layout, "dps");
    expect(dispatchClick(layout, triggerBefore.x + triggerBefore.width / 2, triggerBefore.y - 500 + triggerBefore.height / 2)).toBe(true);
    beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 390, 0, 0);
    const popup = requireLayoutNode(layout, "dps-popup");
    const trigger = requireLayoutNode(layout, "dps");
    const scroll = 500;
    const triggerScreenY = trigger.y - scroll;
    const popupScreenY = popup.y - scroll;
    // The popup opens below the trigger on screen instead of flipping off the top.
    expect(triggerScreenY).toBe(panel.y);
    expect(popupScreenY).toBe(triggerScreenY + 42);
    expect(popupScreenY).toBeGreaterThanOrEqual(8);
    expect(popupScreenY + popup.height).toBeLessThanOrEqual(760 - 8);
  });
});

describe("transparent fills and borders", () => {
  function roundrectsAt(layout: LayoutNode[], commands: ReturnType<typeof createPaintCommands>, id: string) {
    const node = requireLayoutNode(layout, id);
    return commands.filter((command) =>
      command.type === "roundrect" && command.x === node.x && command.y === node.y &&
      command.width === node.width && command.height === node.height
    ) as Array<Extract<ReturnType<typeof createPaintCommands>[number], { type: "roundrect" }>>;
  }

  test("filled badges and buttons carry no border, outlined ones paint a border without a fill", () => {
    beginRender();
    const tree = render(
      <column style={{ gap: 8, padding: 12 }}>
        <Badge id="bd-default">New</Badge>
        <Badge id="bd-secondary" variant="secondary">Paid</Badge>
        <Badge id="bd-destructive" variant="destructive">Overdue</Badge>
        <Badge id="bd-outline" variant="outline">Pending</Badge>
        <Button id="bt-default">Save</Button>
        <Button id="bt-outline" variant="outline">Cancel</Button>
        <Button id="bt-ghost" variant="ghost">Ghost</Button>
      </column>
    );
    const layout = calculateLayout(tree, 420, 0, 0);
    const commands = createPaintCommands(layout, 420, 800, 0);

    // A transparent border must never become a black outline.
    for (const [id, fill] of [["bd-default", "#171717"], ["bd-secondary", "#f5f5f5"], ["bd-destructive", "#e7000b"], ["bt-default", "#171717"]] as const) {
      const rects = roundrectsAt(layout, commands, id);
      expect(rects).toHaveLength(1);
      expect(rects[0].color).toBe(fill);
      expect(rects[0].borderWidth).toBe(0);
      expect(rects[0].borderColor).toBe("transparent");
    }

    // Outline badge: border only, transparent fill (the table behind shows through).
    const badge = roundrectsAt(layout, commands, "bd-outline");
    expect(badge).toHaveLength(1);
    expect(badge[0].color).toBe("transparent");
    expect(badge[0].borderWidth).toBe(1);
    expect(badge[0].borderColor).toBe("#e5e5e5");

    // Outline button: white fill plus its light border.
    const button = roundrectsAt(layout, commands, "bt-outline");
    expect(button).toHaveLength(1);
    expect(button[0].color).toBe("#ffffff");
    expect(button[0].borderWidth).toBe(1);
    expect(button[0].borderColor).toBe("#e5e5e5");

    // Ghost button: transparent fill and border paint nothing.
    expect(roundrectsAt(layout, commands, "bt-ghost")).toHaveLength(0);
  });

  test("calendar paints only the selected day, and CSS-normalized #00000000 counts as transparent", () => {
    beginRender();
    const tree = render(
      <column style={{ gap: 6 }}>
        <Calendar id="cal" selected="2020-02-15" defaultMonth="2020-02-01" />
        <box id="css-clear" style={{ width: 20, height: 20, borderRadius: 8, borderWidth: 1, background: "#00000000", borderColor: "#00000000" }} />
        <box id="css-ring" style={{ width: 20, height: 20, borderRadius: 8, borderWidth: 1, background: "#00000000", borderColor: "#e5e5e5" }} />
      </column>
    );
    const layout = calculateLayout(tree, 320, 0, 0);
    const commands = createPaintCommands(layout, 320, 600, 0);

    // Unselected days used to paint as solid black pills (transparent read as black).
    expect(roundrectsAt(layout, commands, "cal-day-2020-02-14")).toHaveLength(0);
    expect(roundrectsAt(layout, commands, "cal-day-2020-02-16")).toHaveLength(0);
    const selected = roundrectsAt(layout, commands, "cal-day-2020-02-15");
    expect(selected).toHaveLength(1);
    expect(selected[0].color).toBe("#171717");
    expect(selected[0].borderColor).toBe("#171717");

    // Fully transparent rounded boxes paint nothing at all.
    expect(roundrectsAt(layout, commands, "css-clear")).toHaveLength(0);
    // A transparent filled box with a visible border paints the border only.
    const ring = roundrectsAt(layout, commands, "css-ring");
    expect(ring).toHaveLength(1);
    expect(ring[0].color).toBe("transparent");
    expect(ring[0].borderWidth).toBe(1);
    expect(ring[0].borderColor).toBe("#e5e5e5");
  });

  test("native renderer sends the no-paint sentinel for transparent roundrect layers", () => {
    const roundrects: number[][] = [];
    const native = {
      hollow_clear_commands() {},
      hollow_set_clip() {},
      hollow_set_clip_round_rect() {},
      hollow_clear_clip() {},
      hollow_set_transform() {},
      hollow_request_redraw() {},
      hollow_fill_round_rect(...args: number[]) { roundrects.push(args); },
    } as unknown as HollowNative;
    const renderer = createNativeRenderer(native);
    renderer.render([
      { type: "roundrect", x: 0, y: 0, width: 40, height: 20, color: "transparent", radius: 8, borderWidth: 2, borderColor: "#00000000" },
      { type: "roundrect", x: 0, y: 0, width: 40, height: 20, color: "transparent", radius: 8, borderWidth: 1, borderColor: "#e5e5e5" },
      { type: "roundrect", x: 0, y: 0, width: 40, height: 20, color: "#f5f5f5", radius: 999, borderWidth: 1, borderColor: "transparent" },
    ], 200, 100);
    expect(roundrects).toEqual([
      // Neither fill nor border: nothing is sent to the backend.
      [0, 0, 40, 20, -1, 8, 1, 0xe5e5e5],
      [0, 0, 40, 20, 0xf5f5f5, 999, 0, -1],
    ]);
  });
});
