import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clearDiagnostics, getDiagnostics, resetDevTools } from "../runtime/devtools";
import { setMeasureFn } from "../runtime/measure";
import { beginRender, setRenderScheduler } from "../runtime/hooks";
import { resetComponentInstances } from "../runtime/component";
import { render } from "../runtime/renderer";
import { calculateLayout } from "../runtime/layout";
import { resetHostRefs } from "../runtime/refs";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import { resetInteractionState } from "../runtime/events";
import { setInspectorRenderTree } from "../runtime/inspector";

beforeEach(() => {
  resetDevTools();
  clearDiagnostics();
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setRenderScheduler(() => {});
});

afterEach(() => {
  resetComponentInstances();
  resetHostRefs();
  resetScrollContainers();
  setContentHeight(0);
  setScrollY(0);
  setViewport(0);
  resetInteractionState();
  setInspectorRenderTree(null);
  clearDiagnostics();
});

function bySource(source: string) {
  return getDiagnostics().filter((entry) => entry.source === source);
}

describe("actionable host prop diagnostics", () => {
  test("reports non-function handlers and unknown props with did-you-mean suggestions", () => {
    beginRender();
    render(
      <box
        id="bad"
        onClick={"not a function" as unknown as () => void}
        colour="#fff"
        onclick={() => {}}
        onDoubleClick={() => {}}
      />
    );

    const props = bySource("props");
    expect(props).toHaveLength(4);
    expect(props[0].message).toContain('<box#bad> at root');
    expect(props[0].message).toContain('event handler "onClick" must be a function, received a string');
    expect(props[0].message).toContain("onClick={() => ...}");
    expect(props[1].message).toContain('unknown prop "colour". Did you mean "color"?');
    expect(props[2].message).toContain('unknown event handler "onclick". Did you mean "onClick"?');
    expect(props[3].message).toContain('unknown event handler "onDoubleClick"');
    expect(props[3].message).toContain("onClick, onKeyDown");
  });

  test("reports malformed style and focusable/tabIndex props", () => {
    beginRender();
    render(
      <box
        id="types"
        style={"color: red" as unknown as Record<string, unknown>}
        focusable={"yes" as unknown as boolean}
        tabIndex={"first" as unknown as number}
      />
    );

    const style = bySource("style");
    const props = bySource("props");
    expect(style).toHaveLength(1);
    expect(style[0].message).toContain('style "style" must be an object, received a string');
    expect(style[0].message).toContain("style={{ width: 240");
    expect(props.map((entry) => entry.message).join("\n")).toContain('prop "focusable" must be a boolean');
    expect(props.map((entry) => entry.message).join("\n")).toContain('prop "tabIndex" must be a number');
  });

  test("accepts valid host props without noise", () => {
    beginRender();
    render(
      <box
        id="ok"
        role="button"
        aria-label="Save"
        data-testid="save"
        focusable
        tabIndex={0}
        onClick={() => {}}
        className="primary"
        style={{ paddingX: 8, marginLeft: 4, width: "100%", background: "#0f172a", color: "#fff", opacity: 0.5 }}
      />
    );
    expect(getDiagnostics()).toEqual([]);
  });
});

describe("actionable inline style diagnostics", () => {
  test("suggests supported keys for common aliases, typos and kebab-case keys", () => {
    beginRender();
    render(
      <box
        id="styled"
        style={{
          backgroundColour: "#fff",
          backgroundColor: "#fff",
          paddingHorizontal: 4,
          marginVertical: 2,
          "margin-left": 8,
          colour: "#eee",
          widht: 100,
          notARealStyle: true,
        } as unknown as Record<string, unknown>}
      />
    );

    const style = bySource("style");
    const messages = style.map((entry) => entry.message);
    expect(messages).toHaveLength(8);
    expect(messages[0]).toContain('unsupported style "backgroundColour". Did you mean "background"?');
    expect(messages[1]).toContain('unsupported style "backgroundColor". Did you mean "background"?');
    expect(messages[2]).toContain('unsupported style "paddingHorizontal". Did you mean "paddingX"?');
    expect(messages[3]).toContain('unsupported style "marginVertical". Did you mean "marginY"?');
    expect(messages[4]).toContain('unsupported style "margin-left". Did you mean "marginLeft"?');
    expect(messages[5]).toContain('unsupported style "colour". Did you mean "color"?');
    expect(messages[6]).toContain('unsupported style "widht". Did you mean "width"?');
    expect(messages[7]).toContain('unsupported style "notARealStyle". Remove it');
    expect(messages[0]).toContain("<box#styled> at root");
  });

  test("reports invalid enum values and non-numeric lengths and opacity", () => {
    beginRender();
    render(
      <box
        id="values"
        style={{
          display: "banana",
          flexDirection: "diagonal",
          justifyContent: "around",
          overflow: "clip",
          width: "wide",
          paddingTop: -1,
          opacity: 2,
          zIndex: "high",
          flex: "lots",
          aspectRatio: -2,
          fontWeight: "heavy",
        } as unknown as Record<string, unknown>}
      />
    );

    const messages = bySource("style").map((entry) => entry.message);
    expect(messages).toContain('<box#values> at root: style "display" has unsupported value "banana". Expected one of: flex, inline-flex, block, inline-block, inline, grid, none, contents.');
    expect(messages.some((message) => message.includes('style "flexDirection" has unsupported value "diagonal"'))).toBe(true);
    expect(messages.some((message) => message.includes('style "justifyContent" has unsupported value "around"'))).toBe(true);
    expect(messages.some((message) => message.includes('style "overflow" has unsupported value "clip"'))).toBe(true);
    expect(messages.some((message) => message.includes('style "width" must be a number or CSS length, received "wide"'))).toBe(true);
    expect(messages.some((message) => message.includes('style "paddingTop" must be a number or CSS length, received -1'))).toBe(false); // negative offsets are valid
    expect(messages.some((message) => message.includes('style "opacity" must be a number from 0 to 1, received 2'))).toBe(true);
    expect(messages.some((message) => message.includes('style "zIndex" must be a finite number, received a string'))).toBe(true);
    expect(messages.some((message) => message.includes('style "flex" must be a non-negative number'))).toBe(true);
    expect(messages.some((message) => message.includes('style "aspectRatio" must be zero or greater'))).toBe(true);
    expect(messages.some((message) => message.includes('style "fontWeight" must be a weight from 100 to 900'))).toBe(true);
  });

  test("accepts supported style values including CSS lengths, gradients and bold weights", () => {
    beginRender();
    render(
      <column
        id="valid-style"
        style={{
          width: "100%",
          height: 120,
          paddingX: 8,
          marginBlock: "4px 8px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "space-between",
          overflow: "auto",
          opacity: 0.8,
          fontFamily: "Inter, sans-serif",
          fontWeight: "bold",
          backgroundGradient: { from: "#0f172a", to: "#1e293b", direction: "horizontal" },
          transform: "rotate(0deg)",
        }}
      >
        <text style={{ color: "#fff", fontSize: 12, flex: "none" }}>ok</text>
      </column>
    );
    expect(getDiagnostics()).toEqual([]);
  });
});

describe("layout overflow diagnostics", () => {
  test("names the overflowing child, parent and amount, with a fix", () => {
    beginRender();
    const tree = render(
      <column id="panel" style={{ width: 100, height: 40 }}>
        <box id="child" style={{ width: 80, height: 70 }} />
      </column>
    );
    calculateLayout(tree, 400, 0, 0);

    const layout = bySource("layout");
    expect(layout).toHaveLength(1);
    expect(layout[0].level).toBe("warn");
    expect(layout[0].message).toContain("<box#child> at root.h");
    expect(layout[0].message).toContain("<column#panel> at root");
    expect(layout[0].message).toContain("30px past the bottom edge");
    expect(layout[0].message).toContain("100x40");
    expect(layout[0].message).toContain('overflow: "hidden" | "auto"');
    // The same layout pass reports each offending child once and dedupes later passes.
    calculateLayout(tree, 400, 0, 0);
    expect(bySource("layout")).toHaveLength(1);
    expect(bySource("layout")[0].count).toBe(2);
  });

  test("reports horizontal overflow in a fixed-width row", () => {
    beginRender();
    const tree = render(
      <row id="toolbar" style={{ width: 80, height: 30 }}>
        <box id="a" style={{ width: 70, height: 20, flexShrink: 0 }} />
        <box id="b" style={{ width: 70, height: 20, flexShrink: 0 }} />
      </row>
    );
    calculateLayout(tree, 400, 0, 0);
    const layout = bySource("layout");
    expect(layout).toHaveLength(1);
    expect(layout[0].message).toContain("60px past the right edge");
  });

  test("ignores clipping/scrolling containers, hidden subtrees and positioned children", () => {
    beginRender();
    const tree = render(
      <column>
        <column id="hidden-parent" style={{ width: 100, height: 40, overflow: "hidden" }}>
          <box style={{ width: 180, height: 90 }} />
        </column>
        <column id="scroll-parent" style={{ width: 100, height: 40, overflow: "auto" }}>
          <box style={{ width: 180, height: 90 }} />
        </column>
        <column id="visible-parent" style={{ width: 100, height: 40 }}>
          <box style={{ width: 90, height: 20 }} />
          <box style={{ width: 180, height: 90, visibility: "hidden" }} />
          <box style={{ width: 180, height: 90, position: "absolute", left: 0, top: 60 }} />
        </column>
        <column id="invisible-parent" style={{ width: 100, height: 40, visibility: "hidden" }}>
          <box style={{ width: 180, height: 90 }} />
        </column>
      </column>
    );
    calculateLayout(tree, 400, 0, 0);
    expect(bySource("layout")).toEqual([]);
  });

  test("ignores sub-pixel rounding but reports a real overflow beyond one pixel", () => {
    beginRender();
    const covered = render(
      <column style={{ width: 100, height: 40 }}>
        <box style={{ width: 80, height: 40.4 }} />
      </column>
    );
    calculateLayout(covered, 400, 0, 0);
    expect(bySource("layout")).toEqual([]);

    const overflowing = render(
      <column style={{ width: 100, height: 40 }}>
        <box style={{ width: 80, height: 42 }} />
      </column>
    );
    calculateLayout(overflowing, 400, 0, 0);
    expect(bySource("layout")).toHaveLength(1);
  });
});
