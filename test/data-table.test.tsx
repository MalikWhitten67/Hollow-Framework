import { afterEach, describe, expect, test } from "bun:test";
import { beginRender, setRenderScheduler, useState } from "../runtime/hooks";
import { resetComponentInstances } from "../runtime/component";
import { setHollowHost } from "../runtime/host";
import { setMeasureFn, measureText } from "../runtime/measure";
import { render, type RenderNode } from "../runtime/renderer";
import { calculateLayout, type LayoutNode } from "../runtime/layout";
import { blurNodeById, dispatchClick, dispatchKeyboard, resetInteractionState } from "../runtime/events";
import type { HollowKeyEvent } from "../runtime/keyboard";
import { resetHostRefs } from "../runtime/refs";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import {
  Checkbox,
  DataGrid,
  DataTable,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  type DataTableColumn,
  type DataTableKey,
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

function collectText(nodes: LayoutNode[]): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.text) out.push(node.text);
    out.push(...collectText(node.children));
  }
  return out;
}

function expectClose(actual: number, expected: number) {
  expect(Math.abs(actual - expected)).toBeLessThan(0.05);
}

type Item = { id: string; name: string; qty: number };
const items: Item[] = [
  { id: "a", name: "Apples", qty: 3 },
  { id: "b", name: "Bananas", qty: 5 },
  { id: "c", name: "Cherries", qty: 7 },
];
const itemColumns: DataTableColumn<Item>[] = [
  { key: "name", header: "Name", flex: 2 },
  { key: "qty", header: "Qty", width: 70, align: "right" },
];

describe("table primitives", () => {
  test("sizes fixed, content and flex columns and aligns header and body cells", () => {
    beginRender();
    const tree = render(
      <column style={{ width: 420 }}>
        <Table id="tbl">
          <TableHeader>
            <TableRow id="t-head">
              <TableHead width={90}>ID</TableHead>
              <TableHead flex={2}>Product name</TableHead>
              <TableHead flex={1} align="right">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow id="t-row-1">
              <TableCell width={90}>1</TableCell>
              <TableCell flex={2}>A much longer product description</TableCell>
              <TableCell flex={1} align="right">ok</TableCell>
            </TableRow>
            <TableRow id="t-row-2">
              <TableCell width={90}>2</TableCell>
              <TableCell flex={2}>Short</TableCell>
              <TableCell flex={1} align="right">backordered</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </column>
    );
    const layout = calculateLayout(tree, 500, 0, 0);
    const head = requireLayoutNode(layout, "t-head").children;
    const row1 = requireLayoutNode(layout, "t-row-1").children;
    const row2 = requireLayoutNode(layout, "t-row-2").children;

    // Fixed width columns keep their declared width in header and body.
    expect(head[0].width).toBe(90);
    expect(row1[0].width).toBe(90);
    expect(row2[0].width).toBe(90);

    // Flex columns share the remaining width by weight, independent of text
    // length, so every row lines up with the header.
    expectClose(row1[1].x, head[1].x);
    expectClose(row2[1].x, head[1].x);
    expectClose(row1[1].width, head[1].width);
    expectClose(row2[1].width, head[1].width);
    expectClose(row1[2].x, head[2].x);
    expectClose(row2[2].x, head[2].x);
    expectClose(row1[2].width, head[2].width);
    expectClose(row2[2].width, head[2].width);
    expectClose(row1[1].width, row1[2].width * 2);
    // Every row fills the table's inner width with no gaps or overflow.
    const rowWidth = requireLayoutNode(layout, "t-row-1").width;
    expectClose(row1.reduce((sum, cell) => sum + cell.width, 0), rowWidth - 8);

    // Content-sized ("auto") columns hug their own text plus horizontal padding
    // and keep that width as the table gets wider; only flex columns grow.
    beginRender();
    const autoTree = render(
      <column>
        <Table>
          <TableHeader>
            <TableRow id="a-head">
              <TableHead width="auto">SKU</TableHead>
              <TableHead flex={1}>Name</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow id="a-row">
              <TableCell width="auto">AB</TableCell>
              <TableCell flex={1}>Apples</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </column>
    );
    const narrow = calculateLayout(autoTree, 420, 0, 0);
    const wide = calculateLayout(autoTree, 700, 0, 0);
    const aHead = requireLayoutNode(narrow, "a-head").children;
    const aRow = requireLayoutNode(narrow, "a-row").children;
    expectClose(aHead[0].width, measureText("SKU", 12) + 16);
    expectClose(aRow[0].width, measureText("AB", 13) + 16);
    expect(aHead[1].x).toBeGreaterThanOrEqual(aHead[0].x + aHead[0].width - 0.05);
    expect(aRow[1].x).toBeGreaterThanOrEqual(aRow[0].x + aRow[0].width - 0.05);
    const wideHead = requireLayoutNode(wide, "a-head").children;
    const wideRow = requireLayoutNode(wide, "a-row").children;
    expectClose(wideHead[0].width, aHead[0].width);
    expectClose(wideRow[0].width, aRow[0].width);
    expect(wideRow[1].width).toBeGreaterThan(aRow[1].width + 200);

    // minWidth acts as a floor for flexible columns.
    beginRender();
    const floorTree = render(
      <column style={{ width: 200 }}>
        <Table>
          <TableRow id="f-row">
            <TableCell id="f-a" flex={1} minWidth={120}>A</TableCell>
            <TableCell id="f-b" flex={1}>B</TableCell>
          </TableRow>
        </Table>
      </column>
    );
    const floorLayout = calculateLayout(floorTree, 300, 0, 0);
    const floorA = requireLayoutNode(floorLayout, "f-a");
    const floorB = requireLayoutNode(floorLayout, "f-b");
    expect(floorA.width).toBeGreaterThanOrEqual(120);
    expect(floorA.width - floorB.width).toBeGreaterThan(110);
  });

  test("TableRow shows selection state and activates by click or keyboard unless disabled", () => {
    const activations: string[] = [];
    function RowHarness() {
      const [selectedId, setSelectedId] = useState("r1");
      const activate = (id: string) => { activations.push(id); setSelectedId(id); };
      return (
        <column style={{ width: 320 }}>
          <Table>
            <TableBody>
              <TableRow id="r1" selected={selectedId === "r1"} onClick={() => activate("r1")}>
                <TableCell id="r1-cell">One</TableCell>
              </TableRow>
              <TableRow id="r2" selected={selectedId === "r2"} onClick={() => activate("r2")}>
                <TableCell id="r2-cell">Two</TableCell>
              </TableRow>
              <TableRow id="r3" disabled onClick={() => activate("r3")}>
                <TableCell id="r3-cell">Three</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </column>
      );
    }
    beginRender();
    let tree = render(<RowHarness />);
    let layout = calculateLayout(tree, 320, 0, 0);
    expect(requireLayoutNode(layout, "r1").background).toBe("#f5f5f5");
    expect(requireLayoutNode(layout, "r2").background).toBeUndefined();
    expect(requireRenderNode(tree, "r1").props["aria-selected"]).toBe(true);
    expect(requireRenderNode(tree, "r2").props["aria-selected"]).toBe(false);
    const disabledRow = requireRenderNode(tree, "r3");
    expect(disabledRow.props["aria-disabled"]).toBe(true);
    expect(requireLayoutNode(layout, "r3").focusable).toBe(false);

    // Clicking a cell still activates the surrounding row.
    expect(clickLayoutNode(layout, "r2-cell")).toBe(true);
    beginRender();
    tree = render(<RowHarness />);
    layout = calculateLayout(tree, 320, 0, 0);
    expect(requireLayoutNode(layout, "r2").background).toBe("#f5f5f5");
    expect(requireLayoutNode(layout, "r1").background).toBeUndefined();
    expect(activations).toEqual(["r2"]);

    // The clicked row keeps focus, and Enter / Space activate it too.
    expect(dispatchKeyboard(layout, keydown("Enter"))).toBe(true);
    expect(dispatchKeyboard(layout, keydown(" "))).toBe(true);
    expect(activations).toEqual(["r2", "r2", "r2"]);

    // Disabled rows ignore pointer input entirely.
    expect(clickLayoutNode(layout, "r3-cell")).toBe(false);
    expect(activations).toEqual(["r2", "r2", "r2"]);
  });
});

describe("DataTable", () => {
  test("multiple selection with select-all, row clicks, keyboard and aligned columns", () => {
    const changes: DataTableKey[][] = [];
    function MultiHarness() {
      return (
        <column style={{ width: 420 }}>
          <DataTable
            id="dt"
            rows={items}
            columns={itemColumns}
            rowKey={(row) => row.id}
            defaultSelectedKeys={["b"]}
            onSelectionChange={(keys) => changes.push(keys)}
          />
        </column>
      );
    }
    const rerender = () => {
      beginRender();
      const nextTree = render(<MultiHarness />);
      const nextLayout = calculateLayout(nextTree, 480, 0, 0);
      return { tree: nextTree, layout: nextLayout };
    };

    let { tree, layout } = rerender();

    // Default cell rendering reads row[column.key]; caption/cells are aligned.
    expect(collectText(layout)).toEqual(expect.arrayContaining(["Name", "Qty", "Apples", "3", "Bananas", "5"]));
    const headerCells = requireLayoutNode(layout, "dt-header").children;
    const rowA = requireLayoutNode(layout, "dt-row-a");
    const rowB = requireLayoutNode(layout, "dt-row-b");
    expect(headerCells).toHaveLength(3);
    expect(rowA.children).toHaveLength(3);
    expect(headerCells[0].width).toBe(36);
    expect(rowA.children[0].width).toBe(36);
    expect(rowB.children[2].width).toBe(70);
    expect(headerCells[2].width).toBe(70);
    expectClose(rowA.children[1].x, headerCells[1].x);
    expectClose(headerCells[1].width, rowA.children[1].width);
    expectClose(rowA.children[1].width, rowB.children[1].width);

    // Uncontrolled default selection highlights row b and leaves select-all mixed.
    expect(rowB.background).toBe("#f5f5f5");
    expect(rowA.background).toBeUndefined();
    expect(requireRenderNode(tree, "dt-select-b").props["aria-checked"]).toBe(true);
    expect(requireRenderNode(tree, "dt-select-a").props["aria-checked"]).toBe(false);
    expect(requireRenderNode(tree, "dt-select-all").props["aria-checked"]).toBe("mixed");

    // Clicking the mixed select-all checkbox selects every row.
    expect(clickLayoutNode(layout, "dt-select-all")).toBe(true);
    ({ tree, layout } = rerender());
    expect(changes[0]).toEqual(["a", "b", "c"]);
    expect(requireRenderNode(tree, "dt-select-all").props["aria-checked"]).toBe(true);
    expect(requireLayoutNode(layout, "dt-row-a").background).toBe("#f5f5f5");
    expect(requireLayoutNode(layout, "dt-row-c").background).toBe("#f5f5f5");

    // Clicking a row checkbox removes just that row and returns select-all to mixed.
    expect(clickLayoutNode(layout, "dt-select-a")).toBe(true);
    ({ tree, layout } = rerender());
    expect(changes[1]).toEqual(["b", "c"]);
    expect(requireRenderNode(tree, "dt-select-all").props["aria-checked"]).toBe("mixed");
    expect(requireLayoutNode(layout, "dt-row-a").background).toBeUndefined();
    expect(requireRenderNode(tree, "dt-row-a").props["aria-selected"]).toBe(false);
    expect(requireRenderNode(tree, "dt-row-b").props["aria-selected"]).toBe(true);

    // Clicking a row toggles it; Enter on the focused row does the same.
    expect(clickLayoutNode(layout, "dt-row-c")).toBe(true);
    ({ tree, layout } = rerender());
    expect(changes[2]).toEqual(["b"]);
    expect(requireLayoutNode(layout, "dt-row-c").background).toBeUndefined();

    expect(clickLayoutNode(layout, "dt-row-c")).toBe(true);
    ({ layout } = rerender());
    expect(changes[3]).toEqual(["b", "c"]);
    expect(dispatchKeyboard(layout, keydown("Enter"))).toBe(true);
    ({ tree, layout } = rerender());
    expect(changes[4]).toEqual(["b"]);

    // A mixed select-all selects every row; clicking a full select-all clears all rows.
    clickLayoutNode(layout, "dt-select-all");
    ({ layout } = rerender());
    expect(changes[5]).toEqual(["a", "b", "c"]);
    expect(requireLayoutNode(layout, "dt-row-b").background).toBe("#f5f5f5");
    clickLayoutNode(layout, "dt-select-all");
    ({ tree, layout } = rerender());
    expect(changes[6]).toEqual([]);
    expect(requireLayoutNode(layout, "dt-row-b").background).toBeUndefined();
    expect(requireRenderNode(tree, "dt-select-all").props["aria-checked"]).toBe(false);
  });

  test("single selection is controlled, has no select-all, and replaces the selected row", () => {
    const changes: DataTableKey[][] = [];
    function SingleHarness() {
      const [keys, setKeys] = useState<DataTableKey[]>(["a"]);
      return (
        <column style={{ width: 380 }}>
          <DataTable
            id="sd"
            rows={items}
            columns={itemColumns}
            rowKey={(row) => row.id}
            selectionMode="single"
            selectedKeys={keys}
            onSelectionChange={(next) => { changes.push(next); setKeys(next); }}
          />
        </column>
      );
    }
    const rerender = () => {
      beginRender();
      const nextTree = render(<SingleHarness />);
      return { tree: nextTree, layout: calculateLayout(nextTree, 400, 0, 0) };
    };

    let { tree, layout } = rerender();
    const checkboxes = (nodes: RenderNode[]): RenderNode[] => {
      const out: RenderNode[] = [];
      for (const node of nodes) {
        if (typeof node === "string" || typeof node === "number") continue;
        if (node.props.role === "checkbox") out.push(node);
        out.push(...checkboxes(node.children as RenderNode[]));
      }
      return out;
    };
    const initialBoxes = checkboxes(tree);
    expect(initialBoxes.map((node) => node.props.id)).toEqual(["sd-select-a", "sd-select-b", "sd-select-c"]);
    expect(requireRenderNode(tree, "sd-select-a").props["aria-checked"]).toBe(true);
    expect(requireLayoutNode(layout, "sd-row-a").background).toBe("#f5f5f5");
    // Single mode shows an empty header spacer in the selection column.
    const singleHeader = requireLayoutNode(layout, "sd-header").children;
    expect(singleHeader).toHaveLength(3);
    expect(singleHeader[0].width).toBe(36);
    expect(checkboxes(tree).every((node) => node.props.id !== "sd-select-all")).toBe(true);

    // Clicking another row replaces the selection.
    expect(clickLayoutNode(layout, "sd-row-b")).toBe(true);
    ({ tree, layout } = rerender());
    expect(changes[0]).toEqual(["b"]);
    expect(requireLayoutNode(layout, "sd-row-b").background).toBe("#f5f5f5");
    expect(requireLayoutNode(layout, "sd-row-a").background).toBeUndefined();

    // Clicking the selected row again keeps it selected in single mode.
    expect(clickLayoutNode(layout, "sd-row-b")).toBe(true);
    ({ layout } = rerender());
    expect(changes[1]).toEqual(["b"]);
    expect(requireLayoutNode(layout, "sd-row-b").background).toBe("#f5f5f5");

    // Unchecking a row checkbox clears the selection.
    expect(clickLayoutNode(layout, "sd-select-b")).toBe(true);
    ({ tree, layout } = rerender());
    expect(changes[2]).toEqual([]);
    expect(requireLayoutNode(layout, "sd-row-b").background).toBeUndefined();
    expect(requireRenderNode(tree, "sd-select-b").props["aria-checked"]).toBe(false);

    // Checking another row's checkbox selects only that row.
    expect(clickLayoutNode(layout, "sd-select-c")).toBe(true);
    ({ tree, layout } = rerender());
    expect(changes[3]).toEqual(["c"]);
    expect(requireLayoutNode(layout, "sd-row-c").background).toBe("#f5f5f5");
    expect(requireRenderNode(tree, "sd-select-a").props["aria-checked"]).toBe(false);
  });

  test("disabled rows, row click callbacks, captions and the empty state", () => {
    const calls: string[] = [];
    function DisabledHarness() {
      return (
        <column style={{ width: 400 }}>
          <DataTable
            id="dd"
            caption="Inventory"
            rows={items}
            columns={itemColumns}
            rowKey={(row) => row.id}
            defaultSelectedKeys={["c"]}
            isRowDisabled={(row) => row.id === "a"}
            selectRowLabel={(row) => "Choose " + row.name}
            onSelectionChange={(keys) => calls.push("sel:" + keys.join(","))}
            onRowClick={(row) => calls.push("row:" + row.id)}
          />
        </column>
      );
    }
    const rerender = () => {
      beginRender();
      const nextTree = render(<DisabledHarness />);
      return { tree: nextTree, layout: calculateLayout(nextTree, 440, 0, 0) };
    };

    let { tree, layout } = rerender();
    expect(collectText(layout)).toContain("Inventory");
    const disabledRow = requireRenderNode(tree, "dd-row-a");
    expect(disabledRow.props["aria-disabled"]).toBe(true);
    expect(disabledRow.props["aria-selected"]).toBe(false);
    const disabledCheckbox = requireRenderNode(tree, "dd-select-a");
    expect(disabledCheckbox.props["aria-disabled"]).toBe(true);
    expect(disabledCheckbox.props["aria-label"]).toBe("Choose Apples");
    // Disabled rows ignore row clicks and checkbox clicks.
    expect(clickLayoutNode(layout, "dd-row-a")).toBe(false);
    clickLayoutNode(layout, "dd-select-a");
    expect(calls).toEqual([]);

    // Row clicks report selection first, then the row click callback.
    expect(clickLayoutNode(layout, "dd-row-b")).toBe(true);
    expect(calls).toEqual(["sel:b,c", "row:b"]);
    // Clicking the same row again toggles it back off.
    ({ tree, layout } = rerender());
    expect(clickLayoutNode(layout, "dd-row-b")).toBe(true);
    expect(calls).toEqual(["sel:b,c", "row:b", "sel:c", "row:b"]);

    // Select-all selects only the enabled rows.
    ({ tree, layout } = rerender());
    expect(clickLayoutNode(layout, "dd-select-all")).toBe(true);
    expect(calls).toEqual(["sel:b,c", "row:b", "sel:c", "row:b", "sel:b,c"]);
    ({ tree, layout } = rerender());
    expect(requireRenderNode(tree, "dd-select-all").props["aria-checked"]).toBe(true);
    expect(requireRenderNode(tree, "dd-row-a").props["aria-selected"]).toBe(false);
    expect(requireRenderNode(tree, "dd-row-b").props["aria-selected"]).toBe(true);

    // Empty rows show the empty state and disable select-all.
    function EmptyHarness() {
      return (
        <column style={{ width: 360 }}>
          <DataTable
            id="et"
            rows={[] as Item[]}
            columns={itemColumns}
            rowKey={(row: Item) => row.id}
            selectionMode="multiple"
            emptyState="Nothing here."
          />
        </column>
      );
    }
    beginRender();
    const emptyTree = render(<EmptyHarness />);
    const emptyLayout = calculateLayout(emptyTree, 360, 0, 0);
    expect(collectText(emptyLayout)).toContain("Nothing here.");
    expect(collectText(emptyLayout)).toContain("Name");
    const emptySelectAll = requireRenderNode(emptyTree, "et-select-all");
    expect(emptySelectAll.props["aria-checked"]).toBe(false);
    expect(emptySelectAll.props["aria-disabled"]).toBe(true);
    expect(requireRenderNode(emptyTree, "et-header").props.role).toBe("row");
  });

  test("Checkbox indeterminate state reports mixed and DataGrid aliases DataTable", () => {
    expect(DataGrid).toBe(DataTable);
    const changes: boolean[] = [];
    function IndeterminateHarness() {
      return (
        <column>
          <Checkbox id="mixed" checked={false} indeterminate aria-label="Select all rows" onChange={(value) => changes.push(value)} />
        </column>
      );
    }
    beginRender();
    const tree = render(<IndeterminateHarness />);
    const layout = calculateLayout(tree, 200, 0, 0);
    const box = requireRenderNode(tree, "mixed");
    expect(box.props.role).toBe("checkbox");
    expect(box.props["aria-checked"]).toBe("mixed");
    expect(clickLayoutNode(layout, "mixed")).toBe(true);
    expect(changes).toEqual([true]);
  });
});
