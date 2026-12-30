import { afterEach, describe, expect, test } from "bun:test";
import { beginRender, commitRender, setRenderScheduler, useState } from "../runtime/hooks";
import { setHollowHost } from "../runtime/host";
import { setMeasureFn } from "../runtime/measure";
import { render, type RenderNode } from "../runtime/renderer";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import { blurNodeById, dispatchClick, dispatchKeyboard, getFocusedId, resetInteractionState } from "../runtime/events";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { resetHostRefs } from "../runtime/refs";
import { resetComponentInstances } from "../runtime/component";
import type { HollowInputEvent, HollowKeyEvent } from "../runtime/keyboard";
import {
  Button, Checkbox, Form, FormDescription, FormField, FormLabel, FormMessage, Input, Label, RadioGroup, Select, Slider,
  Textarea, isEmptyFieldValue, useForm, validateFieldValue, validateFormValues,
  type FormApi, type FormErrors, type FormRules, type FormSubmitHandler, type FormValues, type ValidateOn,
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
  resetComponentInstances();
  resetHostRefs();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
  setContentHeight(0);
  setRenderScheduler(() => {});
  installStubHost();
});

// ---------------------------------------------------------------------------
// Harness helpers (stub backend, same pattern as test/shadcn.test.tsx)
// ---------------------------------------------------------------------------

function isRenderNode(child: RenderNode | string | number): child is RenderNode {
  return typeof child === "object" && child !== null;
}

function findRenderNode(nodes: RenderNode[], test: (node: RenderNode) => boolean): RenderNode | null {
  for (const node of nodes) {
    if (test(node)) return node;
    const found = findRenderNode(node.children.filter(isRenderNode), test);
    if (found) return found;
  }
  return null;
}

function renderNodeById(nodes: RenderNode[], id: string): RenderNode | null {
  return findRenderNode(nodes, (node) => node.props.id === id);
}

function renderNodeText(node: RenderNode): string {
  return node.children.filter((child): child is string => typeof child === "string").join("");
}

function alertTexts(nodes: RenderNode[]): string[] {
  const out: string[] = [];
  const walk = (list: RenderNode[]) => {
    for (const node of list) {
      if (node.props.role === "alert") out.push(renderNodeText(node));
      walk(node.children.filter(isRenderNode));
    }
  };
  walk(nodes);
  return out;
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

function clickLayoutNode(nodes: LayoutNode[], id: string): boolean {
  const node = requireLayoutNode(nodes, id);
  return dispatchClick(nodes, node.x + node.width / 2, node.y + node.height / 2);
}

function keydown(key: string): HollowKeyEvent {
  return { type: "keydown", key, keyCode: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false };
}

function typeText(text: string): HollowInputEvent {
  return { type: "textinput", text, codePoint: text.charCodeAt(0), shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };
}

async function flushAsync() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

// ---------------------------------------------------------------------------
// Pure validation helpers
// ---------------------------------------------------------------------------

describe("form validation helpers", () => {
  test("empty values, required rules and default/custom messages", () => {
    expect(isEmptyFieldValue(null)).toBe(true);
    expect(isEmptyFieldValue(undefined)).toBe(true);
    expect(isEmptyFieldValue("")).toBe(true);
    expect(isEmptyFieldValue("   ")).toBe(true);
    expect(isEmptyFieldValue([])).toBe(true);
    expect(isEmptyFieldValue(false)).toBe(true);
    expect(isEmptyFieldValue(Number.NaN)).toBe(true);
    expect(isEmptyFieldValue("a")).toBe(false);
    expect(isEmptyFieldValue(0)).toBe(false);
    expect(isEmptyFieldValue(true)).toBe(false);
    expect(isEmptyFieldValue(["a"])).toBe(false);

    expect(validateFieldValue("name", "", { required: true })).toBe("name is required");
    expect(validateFieldValue("name", "", { label: "Full name", required: true })).toBe("Full name is required");
    expect(validateFieldValue("name", "", { required: "Tell us your name" })).toBe("Tell us your name");
    expect(validateFieldValue("name", "   ", { label: "Name", required: true })).toBe("Name is required");
    expect(validateFieldValue("name", "Ada", { required: true })).toBeUndefined();
    expect(validateFieldValue("name", "", { required: false })).toBeUndefined();
    expect(validateFieldValue("accept", false, { required: "Please accept the terms" })).toBe("Please accept the terms");
    expect(validateFieldValue("accept", true, { required: true })).toBeUndefined();
    expect(validateFieldValue("tags", [], { required: true })).toBe("tags is required");
    expect(validateFieldValue("age", 0, { required: true })).toBeUndefined();
  });

  test("length, range, pattern and custom rules run in order and skip empty optional values", () => {
    expect(validateFieldValue("name", "a", { minLength: 2 })).toBe("name must be at least 2 characters");
    expect(validateFieldValue("name", "ab", { minLength: 2 })).toBeUndefined();
    expect(validateFieldValue("name", "abc", { maxLength: 2 })).toBe("name must be at most 2 characters");
    expect(validateFieldValue("name", "abc", { maxLength: { value: 2, message: "Too long" } })).toBe("Too long");
    expect(validateFieldValue("name", "a", { label: "Name", required: true, minLength: 3 })).toBe("Name must be at least 3 characters");
    expect(validateFieldValue("name", "", { minLength: 2, pattern: /^[A-Z]+$/ })).toBeUndefined();
    expect(validateFieldValue("age", 12, { min: 18 })).toBe("age must be at least 18");
    expect(validateFieldValue("age", 18, { min: 18 })).toBeUndefined();
    expect(validateFieldValue("age", 70, { max: 65 })).toBe("age must be at most 65");
    expect(validateFieldValue("age", 70, { max: { value: 65, message: "Too old" } })).toBe("Too old");
    expect(validateFieldValue("age", "12", { min: 18 })).toBeUndefined();
    expect(validateFieldValue("email", "nope", { pattern: /^\S+@\S+$/ })).toBe("email is not valid");
    expect(validateFieldValue("email", "a@b.c", { pattern: /^\S+@\S+$/ })).toBeUndefined();
    expect(validateFieldValue("email", "nope", { pattern: { value: /^\S+@\S+$/, message: "Enter a valid email" } })).toBe("Enter a valid email");
    const global = /\d+/g;
    expect(validateFieldValue("code", "abc", { pattern: global })).toBe("code is not valid");
    expect(validateFieldValue("code", "abc", { pattern: global })).toBe("code is not valid");
    expect(global.lastIndex).toBe(0);
    const checks = [(value: any) => (value === "a" ? "No a" : undefined), () => "second check"];
    expect(validateFieldValue("name", "a", { validate: checks })).toBe("No a");
    expect(validateFieldValue("name", "b", { validate: checks })).toBe("second check");
    expect(validateFieldValue("name", "b", { validate: (_value: any, values: any) => (values.other === 1 ? "Cross-field" : undefined) }, { other: 1 })).toBe("Cross-field");
    expect(validateFieldValue("name", "", { required: true, minLength: 2 })).toBe("name is required");
  });

  test("validateFormValues runs field rules first and lets the form validator fill the gaps", () => {
    const values = { email: "", password: "secret", confirm: "other" };
    const errors = validateFormValues(
      values,
      { email: { required: true }, password: { required: true, minLength: 4 }, confirm: { required: true } },
      (all) => ({
        confirm: all.password === all.confirm ? undefined : "Passwords do not match",
        email: "Whole-form email error",
        password: "Password is weak",
      }),
    );
    expect(errors).toEqual({ email: "email is required", password: "Password is weak", confirm: "Passwords do not match" });
    expect(validateFormValues({ email: "a@b.c" }, { email: { required: true } })).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// Semantic controls
// ---------------------------------------------------------------------------

interface AccountValues {
  name: string;
  email: string;
  bio: string;
  accept: boolean;
  plan: string;
  level: number;
}

const accountRules: FormRules<AccountValues> = {
  name: { label: "Name", required: true, minLength: 2 },
  email: { label: "Email", required: true, pattern: /^\S+@\S+$/ },
  bio: { label: "Bio", maxLength: 5 },
  accept: { label: "Terms", required: "Please accept the terms" },
  plan: { label: "Plan", required: true },
  level: { label: "Level", min: 1 },
};

const initialAccount: AccountValues = { name: "", email: "", bio: "", accept: false, plan: "", level: 0 };

describe("semantic form controls", () => {
  test("Form, FormField, labels, descriptions and aria wiring reach every control type", () => {
    let api: FormApi<AccountValues> | null = null;
    function Harness() {
      const form = useForm<AccountValues>({ initialValues: initialAccount, rules: accountRules });
      api = form;
      return (
        <column>
          <Form form={form} id="account-form" label="Account">
            <FormField name="name" label="Name" description="Your display name.">
              <Input {...form.field("name")} />
            </FormField>
            <FormField name="email" label="Email">
              <Input {...form.field("email")} />
            </FormField>
            <FormField name="bio" label="Bio" description="Short bio.">
              <Textarea {...form.field("bio")} />
            </FormField>
            <FormField name="accept" label="Accept terms">
              <Checkbox checked={form.values.accept} onChange={(checked) => form.setValue("accept", checked)} />
            </FormField>
            <FormField name="plan" label="Plan">
              <Select value={form.values.plan} onChange={(value) => form.setValue("plan", value)} options={[{ label: "Free", value: "free" }, { label: "Pro", value: "pro" }]} />
            </FormField>
            <FormField name="level" label="Level">
              <Slider value={form.values.level} onChange={(value) => form.setValue("level", value)} />
            </FormField>
          </Form>
          <Label id="plain-label">Standalone</Label>
          <Input id="plain-input" value="" onChange={() => {}} />
          <Label id="plain-input-label" htmlFor="plain-input">Plain label for input</Label>
        </column>
      );
    }
    beginRender();
    const tree = render(<Harness />);
    const layout = calculateLayout(tree, 480, 0, 0);
    const form = api!;
    const nameId = form.controlId("name");

    // Form container.
    const formNode = renderNodeById(tree, "account-form");
    expect(formNode!.props.role).toBe("form");
    expect(formNode!.props["aria-label"]).toBe("Account");

    // Input inside FormField: id, name, required, aria wiring from the field.
    const nameNode = renderNodeById(tree, nameId)!;
    expect(nameNode.props.role).toBe("textbox");
    expect(nameNode.props.name).toBe("name");
    expect(nameNode.props.required).toBe(true);
    expect(nameNode.props["aria-required"]).toBe(true);
    expect(nameNode.props["aria-invalid"]).toBeUndefined();
    expect(nameNode.props["aria-label"]).toBe("Name");
    expect(nameNode.props["aria-labelledby"]).toBe(nameId + "-label");
    expect(nameNode.props["aria-describedby"]).toBe(nameId + "-description");
    // Label text + required marker, and the description text.
    const labelNode = renderNodeById(tree, nameId + "-label")!;
    expect(labelNode.children).toEqual(["Name"]);
    // The required * marker is a separate aria-hidden text node next to the label text.
    const requiredMarker = findRenderNode(tree, (node) => node.type === "text" && node.props["aria-hidden"] === "true" && node.children.includes("*"));
    expect(requiredMarker).not.toBeNull();
    expect(renderNodeText(requiredMarker!)).toBe("*");
    expect(findLayoutNode(layout, nameId + "-label")).not.toBeNull();
    expect(renderNodeById(tree, nameId + "-description")!.children).toEqual(["Your display name."]);
    const emailId = form.controlId("email");
    const emailNode = renderNodeById(tree, emailId)!;
    expect(emailNode.props.required).toBe(true);
    expect(emailNode.props["aria-describedby"]).toBeUndefined();
    expect(renderNodeById(tree, emailId + "-message")).toBeNull();
    const bioId = form.controlId("bio");
    const bioNode = renderNodeById(tree, bioId)!;
    expect(bioNode.props.role).toBe("textbox");
    expect(bioNode.props["aria-multiline"]).toBe("true");
    expect(bioNode.props.required).toBeUndefined();
    expect(bioNode.props["aria-required"]).toBeUndefined();
    expect(bioNode.props["aria-describedby"]).toBe(bioId + "-description");

    // Checkbox, Select, Slider and RadioGroup report the same field semantics.
    const acceptId = form.controlId("accept");
    const acceptNode = renderNodeById(tree, acceptId)!;
    expect(acceptNode.props.role).toBe("checkbox");
    expect(acceptNode.props.name).toBe("accept");
    expect(acceptNode.props.required).toBe(true);
    expect(acceptNode.props["aria-required"]).toBe(true);
    expect(acceptNode.props["aria-labelledby"]).toBe(acceptId + "-label");
    const planId = form.controlId("plan");
    const planNode = renderNodeById(tree, planId)!;
    expect(planNode.props.role).toBe("combobox");
    expect(planNode.props.name).toBe("plan");
    expect(planNode.props["aria-required"]).toBe(true);
    expect(planNode.props.required).toBeUndefined();
    const levelId = form.controlId("level");
    const levelNode = renderNodeById(tree, levelId)!;
    expect(levelNode.props.role).toBe("slider");
    expect(levelNode.props.name).toBe("level");
    expect(levelNode.props["aria-labelledby"]).toBe(levelId + "-label");

    // Standalone controls are untouched: no field id override, no required/aria-invalid.
    const plain = renderNodeById(tree, "plain-input")!;
    expect(plain.props.role).toBe("textbox");
    expect(plain.props.name).toBeUndefined();
    expect(plain.props.required).toBeUndefined();
    expect(plain.props["aria-required"]).toBeUndefined();
    expect(plain.props["aria-invalid"]).toBeUndefined();
    expect(plain.props["aria-describedby"]).toBeUndefined();
    const plainLabel = renderNodeById(tree, "plain-label")!;
    expect(plainLabel.type).toBe("text");
    expect(plainLabel.children).toEqual(["Standalone"]);
    // Label with htmlFor is a clickable row that focuses its control.
    const plainLabelRow = findRenderNode(tree, (node) => node.type === "row" && typeof node.props.onClick === "function" && node.children.some((child) => isRenderNode(child) && child.props.id === "plain-input-label"));
    expect(plainLabelRow).not.toBeNull();
    expect(clickLayoutNode(layout, "plain-input-label")).toBe(true);
    expect(getFocusedId()).toBe("plain-input");

    // Clicking the FormField label (or its required marker) focuses the control.
    expect(clickLayoutNode(layout, nameId + "-label")).toBe(true);
    expect(getFocusedId()).toBe(nameId);
    blurNodeById(layout, nameId);
    expect(getFocusedId()).toBeNull();
  });

  test("RadioGroup inside a FormField forwards name, required and arranges options", () => {
    let api: FormApi<{ plan: string }> | null = null;
    function Harness() {
      const form = useForm<{ plan: string }>({ initialValues: { plan: "" }, rules: { plan: { required: true } } });
      api = form;
      return (
        <Form form={form}>
          <FormField name="plan" label="Plan">
            <RadioGroup
              value={form.values.plan}
              onChange={(value) => form.setValue("plan", value)}
              options={[{ value: "free", label: "Free" }, { value: "pro", label: "Pro" }]}
            />
          </FormField>
        </Form>
      );
    }
    beginRender();
    const tree = render(<Harness />);
    const id = api!.controlId("plan");
    const group = renderNodeById(tree, id)!;
    expect(group.props.role).toBe("radiogroup");
    expect(group.props.name).toBe("plan");
    expect(group.props.required).toBeUndefined();
    expect(group.props["aria-required"]).toBe(true);
    expect(group.props["aria-labelledby"]).toBe(id + "-label");
  });
});

// ---------------------------------------------------------------------------
// Submission flow
// ---------------------------------------------------------------------------

interface SignupValues { name: string; email: string; bio: string; }

const signupRules: FormRules<SignupValues> = {
  name: { label: "Name", required: true, minLength: 2 },
  email: { label: "Email", required: true, pattern: /^\S+@\S+$/ },
  bio: { label: "Bio", maxLength: 5 },
};

describe("form submission", () => {
  test("submit shows validation messages, marks fields invalid and focuses the first invalid control", async () => {
    let api: FormApi<SignupValues> | null = null;
    const submitted: SignupValues[] = [];
    function Harness() {
      const form = useForm<SignupValues>({
        initialValues: { name: "", email: "", bio: "" },
        rules: signupRules,
        onSubmit: (values) => { submitted.push({ ...values }); },
      });
      api = form;
      return (
        <Form form={form} label="Sign up">
          <FormField name="name" label="Name" description="Your display name.">
            <Input {...form.field("name")} />
          </FormField>
          <FormField name="email" label="Email">
            <Input {...form.field("email")} />
          </FormField>
          <FormField name="bio" label="Bio">
            <Textarea {...form.field("bio")} />
          </FormField>
          <Button id="submit-btn" onClick={() => { void form.handleSubmit(); }}>Create account</Button>
          <text id="status">{`${form.submitCount}|${form.isSubmitting ? "submitting" : "idle"}|${form.submitError ?? ""}|${form.dirty ? "dirty" : "clean"}|${form.isValid ? "valid" : "invalid"}`}</text>
        </Form>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 480, 0, 0);
    let form = api!;
    const rerender = () => { beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 480, 0, 0); commitRender(); form = api!; };
    const nameId = form.controlId("name");
    const emailId = form.controlId("email");
    const bioId = form.controlId("bio");
    expect(requireLayoutNode(layout, "status").text).toBe("0|idle||clean|invalid");
    expect(alertTexts(tree)).toEqual([]);

    // Submit an empty form.
    expect(clickLayoutNode(layout, "submit-btn")).toBe(true);
    await flushAsync();
    rerender();
    expect(submitted).toEqual([]);
    expect(form.submitCount).toBe(1);
    expect(form.errors).toEqual({ name: "Name is required", email: "Email is required" });
    expect(form.touched).toEqual({ name: true, email: true, bio: true });
    expect(requireLayoutNode(layout, "status").text).toBe("1|idle||clean|invalid");
    expect(alertTexts(tree)).toEqual(["Name is required", "Email is required"]);
    // Messages carry the field message id and appear once each.
    expect(renderNodeText(renderNodeById(tree, nameId + "-message")!)).toBe("Name is required");
    expect(renderNodeById(tree, emailId + "-message")!.props.role).toBe("alert");
    expect(findRenderNode(tree, (node) => node.props.id === bioId + "-message")).toBeNull();
    // Invalid fields: aria-invalid, destructive border and error id in aria-describedby.
    const nameNode = renderNodeById(tree, nameId)!;
    expect(nameNode.props["aria-invalid"]).toBe(true);
    expect(nameNode.props["aria-describedby"]).toBe(nameId + "-description " + nameId + "-message");
    expect(requireLayoutNode(layout, nameId).borderColor).toBe("#e7000b");
    const emailNode = renderNodeById(tree, emailId)!;
    expect(emailNode.props["aria-invalid"]).toBe(true);
    expect(emailNode.props["aria-describedby"]).toBe(emailId + "-message");
    expect(requireLayoutNode(layout, emailId).borderColor).toBe("#e7000b");
    // The valid field keeps its normal border.
    expect(requireLayoutNode(layout, bioId).borderColor).toBe("#e5e5e5");
    // Focus jumped to the first invalid control.
    expect(getFocusedId()).toBe(nameId);

    // After a submit attempt, typing revalidates the field: 1 character is too short.
    expect(dispatchKeyboard(layout, typeText("A"))).toBe(true);
    rerender();
    expect(form.values.name).toBe("A");
    expect(form.errors.name).toBe("Name must be at least 2 characters");
    expect(alertTexts(tree)).toEqual(["Name must be at least 2 characters", "Email is required"]);
    expect(dispatchKeyboard(layout, typeText("d"))).toBe(true);
    rerender();
    expect(form.values.name).toBe("Ad");
    expect(form.errors.name).toBeUndefined();
    expect(renderNodeById(tree, nameId)!.props["aria-invalid"]).toBeUndefined();
    expect(requireLayoutNode(layout, nameId).borderColor).not.toBe("#e7000b");

    // Type an invalid email, then a valid one (each keystroke revalidates after submit).
    expect(clickLayoutNode(layout, emailId)).toBe(true);
    rerender();
    expect(getFocusedId()).toBe(emailId);
    for (const ch of "ada") { expect(dispatchKeyboard(layout, typeText(ch))).toBe(true); rerender(); }
    expect(form.values.email).toBe("ada");
    expect(form.errors.email).toBe("Email is not valid");
    for (const ch of "@example.com") { expect(dispatchKeyboard(layout, typeText(ch))).toBe(true); rerender(); }
    expect(form.values.email).toBe("ada@example.com");
    expect(form.errors).toEqual({});
    expect(alertTexts(tree)).toEqual([]);
    expect(requireLayoutNode(layout, "status").text).toBe("1|idle||dirty|valid");

    // Submitting now runs the handler with the current values.
    expect(clickLayoutNode(layout, "submit-btn")).toBe(true);
    await flushAsync();
    rerender();
    expect(submitted).toEqual([{ name: "Ad", email: "ada@example.com", bio: "" }]);
    expect(form.submitCount).toBe(2);
    expect(requireLayoutNode(layout, "status").text).toBe("2|idle||dirty|valid");
    expect(getFocusedId()).toBe("submit-btn");
  });

  function makeNickHarness(mode: ValidateOn) {
    let api: FormApi<{ nick: string }> | null = null;
    function Harness() {
      const form = useForm<{ nick: string }>({
        initialValues: { nick: "" },
        rules: { nick: { label: "Nickname", required: true, minLength: 3 } },
        validateOn: mode,
      });
      api = form;
      return (
        <Form form={form}>
          <FormField name="nick" label="Nickname">
            <Input {...form.field("nick")} />
          </FormField>
          <Input id="other" value="" onChange={() => {}} />
        </Form>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 420, 0, 0);
    const rerender = () => { beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 420, 0, 0); commitRender(); };
    const typeChars = (value: string) => {
      for (const ch of value) { dispatchKeyboard(layout, typeText(ch)); rerender(); }
    };
    return { api: () => api!, getTree: () => tree, getLayout: () => layout, rerender, typeChars };
  }

  test("validateOn blur (default) validates on blur and revalidates a visible error while typing", () => {
    const h = makeNickHarness("blur");
    const id = h.api().controlId("nick");
    expect(clickLayoutNode(h.getLayout(), id)).toBe(true);
    h.typeChars("ab");
    expect(h.api().values.nick).toBe("ab");
    expect(alertTexts(h.getTree())).toEqual([]);
    expect(h.api().touched.nick).toBeUndefined();

    // Moving focus to another control blurs the field and shows its error.
    expect(clickLayoutNode(h.getLayout(), "other")).toBe(true);
    h.rerender();
    expect(h.api().touched.nick).toBe(true);
    expect(h.api().errors.nick).toBe("Nickname must be at least 3 characters");
    expect(alertTexts(h.getTree())).toEqual(["Nickname must be at least 3 characters"]);

    // A visible error revalidates as the user types, even before the first submit.
    expect(clickLayoutNode(h.getLayout(), id)).toBe(true);
    h.rerender();
    h.typeChars("c");
    expect(h.api().values.nick).toBe("abc");
    expect(h.api().errors.nick).toBeUndefined();
    expect(alertTexts(h.getTree())).toEqual([]);
  });

  test("validateOn change validates on every keystroke before any blur", () => {
    const h = makeNickHarness("change");
    const id = h.api().controlId("nick");
    expect(clickLayoutNode(h.getLayout(), id)).toBe(true);
    h.typeChars("a");
    expect(h.api().errors.nick).toBe("Nickname must be at least 3 characters");
    expect(h.api().touched.nick).toBeUndefined();
    expect(alertTexts(h.getTree())).toEqual(["Nickname must be at least 3 characters"]);
    h.typeChars("bc");
    expect(h.api().values.nick).toBe("abc");
    expect(h.api().errors).toEqual({});
    expect(alertTexts(h.getTree())).toEqual([]);
  });

  test("validateOn submit stays quiet on blur and change until submit", async () => {
    const h = makeNickHarness("submit");
    const id = h.api().controlId("nick");
    expect(clickLayoutNode(h.getLayout(), id)).toBe(true);
    h.typeChars("a");
    expect(clickLayoutNode(h.getLayout(), "other")).toBe(true);
    h.rerender();
    expect(h.api().touched.nick).toBe(true);
    expect(h.api().errors).toEqual({});
    expect(alertTexts(h.getTree())).toEqual([]);

    const valid = await h.api().handleSubmit();
    h.rerender();
    expect(valid).toBe(false);
    expect(h.api().submitCount).toBe(1);
    expect(h.api().errors.nick).toBe("Nickname must be at least 3 characters");
    expect(alertTexts(h.getTree())).toEqual(["Nickname must be at least 3 characters"]);
    expect(getFocusedId()).toBe(id);
  });

  test("Enter in an Input submits the form; Enter in a Textarea adds a newline", async () => {
    const submitted: SignupValues[] = [];
    let api: FormApi<SignupValues> | null = null;
    function Harness() {
      const form = useForm<SignupValues>({
        initialValues: { name: "Ada", email: "ada@example.com", bio: "hi" },
        rules: signupRules,
        onSubmit: (values) => { submitted.push({ ...values }); },
      });
      api = form;
      return (
        <Form form={form}>
          <FormField name="name" label="Name"><Input {...form.field("name")} /></FormField>
          <FormField name="bio" label="Bio"><Textarea {...form.field("bio")} /></FormField>
        </Form>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 420, 0, 0);
    let form = api!;
    const rerender = () => { beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 420, 0, 0); commitRender(); form = api!; };
    const nameId = form.controlId("name");
    const bioId = form.controlId("bio");

    // Enter in the Input submits (the handler is async, so flush a microtask).
    expect(clickLayoutNode(layout, nameId)).toBe(true);
    rerender();
    expect(dispatchKeyboard(layout, keydown("Enter"))).toBe(true);
    await flushAsync();
    rerender();
    expect(submitted).toEqual([{ name: "Ada", email: "ada@example.com", bio: "hi" }]);
    expect(form.submitCount).toBe(1);

    // Enter in the Textarea inserts a newline and never submits.
    expect(clickLayoutNode(layout, bioId)).toBe(true);
    rerender();
    expect(dispatchKeyboard(layout, keydown("Enter"))).toBe(true);
    rerender();
    expect(form.values.bio).toBe("hi\n");
    await flushAsync();
    expect(submitted.length).toBe(1);
    expect(form.submitCount).toBe(1);

    // A single-line Input with an explicit onSubmit calls it instead of submitting.
    let custom = 0;
    function CustomHarness() {
      return <Input id="search" value="q" onChange={() => {}} onSubmit={() => { custom++; }} />;
    }
    beginRender();
    const customTree = render(<CustomHarness />);
    const customLayout = calculateLayout(customTree, 300, 0, 0);
    expect(clickLayoutNode(customLayout, "search")).toBe(true);
    expect(dispatchKeyboard(customLayout, keydown("Enter"))).toBe(true);
    expect(custom).toBe(1);
  });

  test("async submit tracks isSubmitting, thrown handlers set submitError, and double submits are ignored", async () => {
    let api: FormApi<{ email: string }> | null = null;
    let release: (() => void) | null = null;
    let attempts = 0;
    let fail = false;
    const handler: FormSubmitHandler<{ email: string }> = async () => {
      attempts++;
      await new Promise<void>((resolve) => { release = resolve; });
      if (fail) throw new Error("Server is unavailable");
    };
    function Harness() {
      const form = useForm<{ email: string }>({
        initialValues: { email: "ada@example.com" },
        rules: { email: { label: "Email", required: true, pattern: /^\S+@\S+$/ } },
        onSubmit: handler,
      });
      api = form;
      return (
        <Form form={form}>
          <FormField name="email" label="Email"><Input {...form.field("email")} /></FormField>
          <Button id="send" onClick={() => { void form.handleSubmit(); }}>Send</Button>
          <text id="state">{`${form.isSubmitting ? "submitting" : "idle"}|${form.submitError ?? ""}|${form.errors.email ?? ""}`}</text>
        </Form>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 420, 0, 0);
    let form = api!;
    const rerender = () => { beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 420, 0, 0); form = api!; };

    // First attempt: handler pending, so isSubmitting is true; a second submit is ignored.
    expect(clickLayoutNode(layout, "send")).toBe(true);
    rerender();
    expect(form.isSubmitting).toBe(true);
    expect(attempts).toBe(1);
    expect(requireLayoutNode(layout, "state").text).toBe("submitting||");
    const second = await form.handleSubmit();
    expect(second).toBe(false);
    expect(attempts).toBe(1);
    release!();
    await flushAsync();
    rerender();
    expect(form.isSubmitting).toBe(false);
    expect(form.submitError).toBeNull();
    expect(form.submitCount).toBe(1);
    expect(requireLayoutNode(layout, "state").text).toBe("idle||");

    // A handler that throws records the message and resolves false.
    fail = true;
    expect(clickLayoutNode(layout, "send")).toBe(true);
    rerender();
    expect(attempts).toBe(2);
    expect(form.isSubmitting).toBe(true);
    release!();
    await flushAsync();
    rerender();
    expect(form.isSubmitting).toBe(false);
    expect(form.submitError).toBe("Server is unavailable");
    expect(requireLayoutNode(layout, "state").text).toBe("idle|Server is unavailable|");

    // The next edit clears submitError and the next good submit succeeds.
    expect(clickLayoutNode(layout, form.controlId("email"))).toBe(true);
    rerender();
    expect(dispatchKeyboard(layout, typeText("x"))).toBe(true);
    rerender();
    expect(form.values.email).toBe("ada@example.comx");
    expect(form.submitError).toBeNull();
    fail = false;
    expect(clickLayoutNode(layout, "send")).toBe(true);
    rerender();
    release!();
    await flushAsync();
    rerender();
    expect(form.submitError).toBeNull();
    expect(form.isSubmitting).toBe(false);
    expect(attempts).toBe(3);
    // An explicit handler passed to handleSubmit() overrides config.onSubmit.
    let explicit = 0;
    const ok = form.handleSubmit(() => { explicit++; });
    expect(await ok).toBe(true);
    expect(explicit).toBe(1);
    expect(attempts).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Form API helpers
// ---------------------------------------------------------------------------

describe("form API helpers", () => {
  test("reset, validate, validateField, setError, clearErrors, setTouched, dirty and isValid", () => {
    let api: FormApi<{ name: string; age: number; tags: string[] }> | null = null;
    function Harness() {
      const form = useForm<{ name: string; age: number; tags: string[] }>({
        initialValues: { name: "Ada", age: 36, tags: ["math"] },
        rules: { name: { label: "Name", required: true, minLength: 2 }, age: { label: "Age", min: 18 } },
        validate: (values) => (values.tags.length === 0 ? { tags: "Pick at least one tag" } : undefined),
      });
      api = form;
      return (
        <Form form={form}>
          <text id="api-state">
            {`${String(form.dirty)}|${String(form.isValid)}|${form.errors.name ?? ""}|${form.errors.age ?? ""}|${form.errors.tags ?? ""}|${String(form.touched.name ?? false)}`}
          </text>
        </Form>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 900, 0, 0);
    let form = api!;
    const rerender = () => { beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 900, 0, 0); form = api!; };
    expect(requireLayoutNode(layout, "api-state").text).toBe("false|true||||false");

    // setValue marks dirty; invalid values make isValid false before any error is stored.
    form.setValue("name", "A");
    rerender();
    expect(form.dirty).toBe(true);
    expect(form.isValid).toBe(false);
    expect(form.errors).toEqual({});
    expect(requireLayoutNode(layout, "api-state").text).toBe("true|false||||false");

    // validateField validates and stores a single error; validate() checks everything.
    expect(form.validateField("name")).toBe("Name must be at least 2 characters");
    rerender();
    expect(form.errors).toEqual({ name: "Name must be at least 2 characters" });
    form.setValue("age", 12);
    rerender();
    expect(form.errors).toEqual({ name: "Name must be at least 2 characters" });
    expect(form.validate()).toEqual({ name: "Name must be at least 2 characters", age: "Age must be at least 18" });
    rerender();
    expect(requireLayoutNode(layout, "api-state").text).toBe("true|false|Name must be at least 2 characters|Age must be at least 18||false");

    // The form-level validator contributes errors for fields without field rules.
    form.setValue("tags", [], { validate: true });
    rerender();
    expect(form.errors.tags).toBe("Pick at least one tag");

    // setError / clearErrors(name) / clearErrors().
    form.setError("age", "Must be 21 or older");
    form.setTouched("name");
    rerender();
    expect(form.errors.age).toBe("Must be 21 or older");
    expect(form.touched.name).toBe(true);
    expect(requireLayoutNode(layout, "api-state").text).toBe("true|false|Name must be at least 2 characters|Must be 21 or older|Pick at least one tag|true");
    form.clearErrors("age");
    rerender();
    expect(form.errors.age).toBeUndefined();
    expect(form.errors.name).toBeDefined();
    form.clearErrors();
    rerender();
    expect(form.errors).toEqual({});
    expect(requireLayoutNode(layout, "api-state").text).toBe("true|false||||true");

    // reset() restores initial values and clears state; reset(next) adopts new baselines.
    form.setTouched("age", false);
    form.setError("name", "stale");
    form.reset();
    rerender();
    expect(form.values).toEqual({ name: "Ada", age: 36, tags: ["math"] });
    expect(form.errors).toEqual({});
    expect(form.dirty).toBe(false);
    expect(form.touched).toEqual({});
    expect(form.submitCount).toBe(0);
    expect(form.isValid).toBe(true);
    expect(requireLayoutNode(layout, "api-state").text).toBe("false|true||||false");
    form.reset({ name: "Grace", age: 30 });
    rerender();
    expect(form.values).toEqual({ name: "Grace", age: 30, tags: ["math"] });
    expect(form.dirty).toBe(false);
    // Array values compare by content for dirty.
    form.setValue("tags", ["math"]);
    rerender();
    expect(form.dirty).toBe(false);
    form.setValue("tags", ["math", "code"]);
    rerender();
    expect(form.dirty).toBe(true);
    expect(form.isValid).toBe(true);
  });

  test("field() bindings wire standalone controls to the form outside a FormField", async () => {
    let api: FormApi<{ email: string }> | null = null;
    const submitted: string[] = [];
    function Harness() {
      const form = useForm<{ email: string }>({
        initialValues: { email: "" },
        rules: { email: { label: "Email", required: true, pattern: /^\S+@\S+$/ } },
        onSubmit: (values) => { submitted.push(values.email); },
      });
      api = form;
      return (
        <Form form={form}>
          <Label htmlFor={form.controlId("email")}>Email</Label>
          <Input {...form.getFieldProps("email")} />
          <Button id="mark" onClick={() => form.setError("email", "That email is already registered")}>Mark taken</Button>
          <text id="err">{form.errors.email ?? ""}</text>
        </Form>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 420, 0, 0);
    let form = api!;
    const rerender = () => { beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 420, 0, 0); form = api!; };
    const emailId = form.controlId("email");

    // The binding supplies id/value/onChange/name/required and aria attributes.
    const node = renderNodeById(tree, emailId)!;
    expect(node.props.name).toBe("email");
    expect(node.props.required).toBe(true);
    expect(node.props["aria-required"]).toBe(true);
    expect(node.props["aria-invalid"]).toBeUndefined();
    expect(node.props["aria-describedby"]).toBeUndefined();

    // Typing goes through the bound onChange; Enter submits through the bound onSubmit.
    expect(clickLayoutNode(layout, emailId)).toBe(true);
    rerender();
    for (const ch of "ada@example.com") { expect(dispatchKeyboard(layout, typeText(ch))).toBe(true); rerender(); }
    expect(form.values.email).toBe("ada@example.com");
    expect(form.errors).toEqual({});
    expect(dispatchKeyboard(layout, keydown("Enter"))).toBe(true);
    await flushAsync();
    rerender();
    expect(submitted).toEqual(["ada@example.com"]);

    // Blur runs form.blur(name) even without a FormField; focus(name) finds the bound control id.
    expect(blurNodeById(layout, emailId)).toBeUndefined();
    const focusLayout = calculateLayout(tree, 420, 0, 0);
    expect(form.focus("email")).toBe(true);
    rerender();
    expect(getFocusedId()).toBe(emailId);
    expect(focusLayout).toBeDefined();

    // setError marks the bound control invalid and links the message id.
    expect(clickLayoutNode(layout, "mark")).toBe(true);
    rerender();
    expect(form.errors.email).toBe("That email is already registered");
    expect(requireLayoutNode(layout, "err").text).toBe("That email is already registered");
    const invalidNode = renderNodeById(tree, emailId)!;
    expect(invalidNode.props["aria-invalid"]).toBe(true);
    expect(invalidNode.props["aria-describedby"]).toBe(emailId + "-message");
    expect(requireLayoutNode(layout, emailId).borderColor).toBe("#e7000b");
  });

  test("custom FormLabel, FormDescription and FormMessage composition, and one message per field", () => {
    function Harness() {
      const form = useForm<{ code: string }>({
        initialValues: { code: "" },
        rules: { code: { label: "Code", required: true, minLength: 3 } },
        validateOn: "change",
      });
      return (
        <Form form={form}>
          <FormField name="code" showMessage={false}>
            <FormLabel>Invite code</FormLabel>
            <FormDescription>Six characters.</FormDescription>
            <Input {...form.field("code")} />
            <FormMessage />
          </FormField>
          <FormField name="code" id="dup-field" label="Auto message" showMessage>
            <FormMessage />
          </FormField>
          <FormMessage id="loose-message">Loose message</FormMessage>
        </Form>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 420, 0, 0);
    const rerender = () => { beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 420, 0, 0); };

    // Nothing shown yet except the static loose message.
    expect(alertTexts(tree)).toEqual(["Loose message"]);
    const codeInput = findRenderNode(tree, (node) => node.props.role === "textbox")!;
    const fieldId = codeInput.props.id as string;
    // FormLabel/FormDescription used without label/description props still wire the control.
    expect(renderNodeById(tree, fieldId + "-label")!.children).toEqual(["Invite code"]);
    expect(renderNodeById(tree, fieldId + "-description")!.children).toEqual(["Six characters."]);
    expect(codeInput.props["aria-describedby"]).toBe(fieldId + "-description");
    expect(codeInput.props["aria-labelledby"]).toBe(fieldId + "-label");

    // Type one character: change validation fails and every FormMessage shows the live error.
    expect(clickLayoutNode(layout, fieldId)).toBe(true);
    expect(dispatchKeyboard(layout, typeText("A"))).toBe(true);
    rerender();
    const errorText = "Code must be at least 3 characters";
    expect(renderNodeById(tree, fieldId)!.props["aria-invalid"]).toBe(true);
    expect(renderNodeById(tree, fieldId)!.props["aria-describedby"]).toBe(fieldId + "-description " + fieldId + "-message");
    expect(renderNodeText(renderNodeById(tree, fieldId + "-message")!)).toBe(errorText);
    // The second FormField renders its own auto message once; the explicit duplicate inside it
    // and the message auto-rendered next to the first field's custom one are suppressed.
    const messages: string[] = [];
    const walk = (nodes: RenderNode[]) => {
      for (const node of nodes) {
        if (typeof node.props.id === "string" && node.props.id.endsWith("-message")) messages.push(node.props.id + ":" + renderNodeText(node));
        walk(node.children.filter(isRenderNode));
      }
    };
    walk(tree);
    expect(messages).toEqual([fieldId + "-message:" + errorText, "dup-field-message:" + errorText, "loose-message:Loose message"]);
    expect(alertTexts(tree)).toEqual([errorText, errorText, "Loose message"]);
  });

  test("two forms on one page keep separate ids and state", () => {
    const forms: Array<FormApi<{ email: string }>> = [];
    function Harness() {
      const first = useForm<{ email: string }>({ initialValues: { email: "" }, rules: { email: { required: true } } });
      const second = useForm<{ email: string }>({ initialValues: { email: "kept@example.com" }, rules: { email: { required: true } } });
      forms[0] = first;
      forms[1] = second;
      return (
        <column>
          <Form form={first} id="first-form" label="First">
            <FormField name="email" label="First email"><Input {...first.field("email")} /></FormField>
          </Form>
          <Form form={second} id="second-form" label="Second">
            <FormField name="email" label="Second email"><Input {...second.field("email")} /></FormField>
          </Form>
        </column>
      );
    }
    beginRender();
    let tree = render(<Harness />);
    let layout = calculateLayout(tree, 420, 0, 0);
    const rerender = () => { beginRender(); tree = render(<Harness />); layout = calculateLayout(tree, 420, 0, 0); };
    const [first, second] = forms;
    expect(first.id).not.toBe(second.id);
    expect(first.controlId("email")).not.toBe(second.controlId("email"));
    expect(renderNodeById(tree, first.controlId("email"))!.props["aria-labelledby"]).toBe(first.controlId("email") + "-label");
    expect(renderNodeById(tree, second.controlId("email"))!.props["aria-labelledby"]).toBe(second.controlId("email") + "-label");
    second.setValue("email", "");
    rerender();
    expect(forms[1].validate()).toEqual({ email: "email is required" });
    rerender();
    expect(forms[0].errors).toEqual({});
    expect(forms[1].errors).toEqual({ email: "email is required" });
    expect(alertTexts(tree)).toEqual(["email is required"]);
    // Labels of the two forms focus their own controls.
    expect(clickLayoutNode(layout, second.controlId("email") + "-label")).toBe(true);
    expect(getFocusedId()).toBe(second.controlId("email"));
  });
});
