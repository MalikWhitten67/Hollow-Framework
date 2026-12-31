import { afterEach, describe, expect, test } from "bun:test";
import { setHollowHost, type HollowNative } from "../runtime/host";
import { measureText, setMeasureFn, clearMeasureCache } from "../runtime/measure";
import { calculateLayout, normalizeFontWeight, type LayoutNode } from "../runtime/layout";
import { registerFont, registerFonts, setDefaultFontFamily, getDefaultFontStack, getDefaultFontWeight } from "../runtime/fonts";
import { applyNativeCss, createWindow } from "../runtime/hollow";
import { beginRender, commitRender, setRenderScheduler } from "../runtime/hooks";
import { resetComponentInstances } from "../runtime/component";
import { resetHostRefs } from "../runtime/refs";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { render, type RenderNode } from "../runtime/renderer";
import { resetTransitions } from "../runtime/transitions";
import { setTransitionFrameScheduler } from "../runtime/transitions";
import { setResponsiveViewport } from "../runtime/responsive";

setRenderScheduler(() => {});

const nativeCalls: Array<{ fn: string; args: unknown[] }> = [];
let fontLoads: Record<string, boolean> = {};

function createFontNative(): HollowNative {
  const stub: Record<string, unknown> = {
    hollow_register_font: (family: string, path: string) => {
      nativeCalls.push({ fn: "hollow_register_font", args: [family, path] });
      return fontLoads[family] === false ? 0 : 1;
    },
    hollow_set_font_family: (family: string, weight: number) => {
      nativeCalls.push({ fn: "hollow_set_font_family", args: [family, weight] });
      return 0;
    },
  };
  return stub as unknown as HollowNative;
}

function installStubHost(initNative: () => Promise<HollowNative> = async () => createFontNative()) {
  setHollowHost({
    name: "test",
    platform: "win32",
    initNative,
    setTimeout: () => 0,
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
  });
}

installStubHost();

afterEach(async () => {
  resetComponentInstances();
  resetHostRefs();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
  setContentHeight(0);
  setRenderScheduler(() => {});
  setTransitionFrameScheduler(null);
  resetTransitions();
  setResponsiveViewport(0, 0);
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  clearMeasureCache();
  nativeCalls.length = 0;
  fontLoads = {};
  installStubHost();
  await setDefaultFontFamily("", 400);
  nativeCalls.length = 0;
});

function findNode(nodes: LayoutNode[], id: string): LayoutNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    const child = findNode(node.children, id);
    if (child) return child;
  }
  return undefined;
}

describe("font plumbing", () => {
  test("normalizeFontWeight handles keywords, numbers and clamps", () => {
    expect(normalizeFontWeight("bold")).toBe(700);
    expect(normalizeFontWeight("Normal")).toBe(400);
    expect(normalizeFontWeight("bolder")).toBe(700);
    expect(normalizeFontWeight("lighter")).toBe(300);
    expect(normalizeFontWeight("650")).toBe(650);
    expect(normalizeFontWeight(50)).toBe(100);
    expect(normalizeFontWeight(1200)).toBe(900);
    expect(normalizeFontWeight("heavy")).toBeUndefined();
    expect(normalizeFontWeight(undefined)).toBeUndefined();
    expect(normalizeFontWeight(NaN)).toBeUndefined();
  });

  test("measure cache keys include family and weight", () => {
    const seen: Array<[string, number, string | undefined, number | undefined]> = [];
    setMeasureFn((text, fontSize, family, weight) => {
      seen.push([text, fontSize, family, weight]);
      return text.length * fontSize + (family === "Wide" ? 10 : 0) + (weight === 700 ? 5 : 0);
    });
    expect(measureText("hi", 10, "Narrow", 400)).toBe(20);
    expect(measureText("hi", 10, "Narrow", 400)).toBe(20);
    expect(seen).toHaveLength(1);
    expect(measureText("hi", 10, "Wide", 400)).toBe(30);
    expect(measureText("hi", 10, "Narrow", 700)).toBe(25);
    expect(measureText("hi", 10)).toBe(20);
    expect(seen).toHaveLength(4);
    clearMeasureCache();
    measureText("hi", 10, "Narrow", 400);
    expect(seen).toHaveLength(5);
  });

  test("layout inherits fontFamily/fontWeight and measures with them", () => {
    const measured: Array<{ text: string; family?: string; weight?: number }> = [];
    setMeasureFn((text, _size, family, weight) => {
      measured.push({ text, family, weight });
      return text.length * 10 + (family === "Wide" ? 50 : 0) + (weight === 700 ? 20 : 0);
    });
    beginRender();
    const tree = render(
      <column style={{ width: 400, alignItems: "flex-start", fontFamily: "Wide, sans-serif", fontWeight: "bold" }}>
        <p id="child" style={{ fontSize: 10 }}>hello</p>
        <p id="override" style={{ fontSize: 10, fontFamily: "Narrow", fontWeight: 400 }}>hello</p>
      </column>
    );
    commitRender();
    const layout = calculateLayout(tree, 400, 0, 0);
    const child = findNode(layout, "child");
    expect(child).toBeDefined();
    expect(child?.fontFamily).toBe("Wide, sans-serif");
    expect(child?.fontWeight).toBe(700);
    const override = findNode(layout, "override");
    expect(override?.fontFamily).toBe("Narrow");
    expect(override?.fontWeight).toBe(400);
    expect(measured.some((entry) => entry.text === "hello" && entry.family === "Wide, sans-serif" && entry.weight === 700)).toBe(true);
    expect(measured.some((entry) => entry.text === "hello" && entry.family === "Narrow" && entry.weight === 400)).toBe(true);
  });

  test("applyNativeCss inherits inline-declared font family and weight onto descendants", () => {
    setHollowHost({
      name: "test", platform: "linux",
      initNative: () => { throw new Error("native backend is not available in unit tests"); },
      setTimeout: () => 0, clearTimeout: () => {}, queueMicrotask: (callback) => callback(),
      now: () => 2000,
    });
    const computed: Record<number, string> = {
      0: "font-family='Brand Font', sans-serif\nfont-weight=bold",
      1: "",
      2: "font-weight=600",
    };
    const native = {
      hollow_css_clear_stylesheets: () => {},
      hollow_css_set_viewport: () => {},
      hollow_css_add_stylesheet: () => {},
      hollow_css_reset_tree: () => {},
      hollow_css_begin_tree: () => true,
      hollow_css_set_node: () => {},
      hollow_css_set_text_content: () => {},
      hollow_css_set_attribute: () => {},
      hollow_css_compute: () => true,
      hollow_css_get_applied_style: (index: number) => computed[index] ?? "",
    };
    beginRender();
    const tree = render(
      <column style={{ fontFamily: "'Brand Font', sans-serif", fontWeight: "bold" }}>
        <p id="inherited">a</p>
        <p id="semi" style={{ fontWeight: 600 }}>b</p>
      </column>
    );
    commitRender();
    applyNativeCss(native as never, tree, [], 800, 600);
    const rootStyle = ((tree[0] as RenderNode).props.style as Record<string, unknown>);
    expect(rootStyle.fontFamily).toBe("'Brand Font', sans-serif");
    expect(rootStyle.fontWeight).toBe(700);
    const inherited = ((tree[0] as RenderNode).children[0] as RenderNode).props.style as Record<string, unknown>;
    expect(inherited.fontFamily).toBe("'Brand Font', sans-serif");
    expect(inherited.fontWeight).toBe(700);
    const semi = ((tree[0] as RenderNode).children[1] as RenderNode).props.style as Record<string, unknown>;
    expect(semi.fontFamily).toBe("'Brand Font', sans-serif");
    expect(semi.fontWeight).toBe(600);
  });

  test("registerFont/registerFonts/setDefaultFontFamily forward to native and track defaults", async () => {
    installStubHost();
    fontLoads = { Missing: false };
    expect(await registerFont("Inter", "/fonts/inter.ttf")).toBe(true);
    expect(await registerFont("", "/x.ttf")).toBe(false);
    expect(await registerFont("Missing", "/missing.ttf")).toBe(false);
    const loaded = await registerFonts([
      { family: "Inter", path: "/fonts/inter.ttf" },
      { family: "Missing", path: "/missing.ttf" },
      { family: "", path: "/none.ttf" },
    ]);
    expect(loaded).toEqual(["Inter"]);
    expect(nativeCalls.filter((call) => call.fn === "hollow_register_font").map((call) => call.args))
      .toEqual([
        ["Inter", "/fonts/inter.ttf"],
        ["Missing", "/missing.ttf"],
        ["Inter", "/fonts/inter.ttf"],
        ["Missing", "/missing.ttf"],
      ]);

    expect(getDefaultFontStack()).toBe("");
    expect(getDefaultFontWeight()).toBe(400);
    await setDefaultFontFamily(["Body", "sans-serif"], 550);
    expect(getDefaultFontStack()).toBe("Body, sans-serif");
    expect(getDefaultFontWeight()).toBe(550);
    expect(nativeCalls.at(-1)).toEqual({ fn: "hollow_set_font_family", args: ["Body, sans-serif", 550] });
    await setDefaultFontFamily("  Mono  ", 2000);
    expect(getDefaultFontStack()).toBe("Mono");
    expect(getDefaultFontWeight()).toBe(900);
  });

  test("createWindow selects the node font before measuring text", async () => {
    const calls: string[] = [];
    const stub = {
      hollow_create_window: () => 1,
      hollow_poll_events: () => 1,
      hollow_get_client_width: () => 400,
      hollow_get_client_height: () => 300,
      hollow_get_refresh_rate: () => 60,
      hollow_css_begin_tree: () => 0,
      hollow_set_font_family: (family: string, weight: number) => {
        calls.push("font:" + family + ":" + weight);
        return 0;
      },
      hollow_measure_text: (text: string, fontSize: number) => {
        calls.push("measure:" + text);
        return text.length * fontSize * 0.6;
      },
      hollow_draw_text: () => {},
    };
    const native = new Proxy(stub as unknown as HollowNative, {
      get(target, property) {
        if (typeof property !== "string" || property === "then") return undefined;
        if (property in target) return (target as unknown as Record<string, unknown>)[property];
        return () => 0;
      },
    });
    setHollowHost({
      name: "test", platform: "win32",
      initNative: async () => native,
      setTimeout: () => 0, clearTimeout: () => {}, queueMicrotask: (callback) => callback(),
      now: () => 1000, preloadImage: () => {}, getCachedImagePath: () => undefined,
    });
    await setDefaultFontFamily(["Fallback"], 500);
    calls.length = 0;
    const win = await createWindow(
      () => <text style={{ fontFamily: "Special", fontWeight: 700 }}>hi</text>,
      { width: 400, height: 300, padding: 0 }
    );
    const fontIndex = calls.indexOf("font:Special:700");
    const measureIndex = calls.indexOf("measure:hi");
    expect(fontIndex).toBeGreaterThanOrEqual(0);
    expect(measureIndex).toBeGreaterThan(fontIndex);
    win.close();
  });
});
