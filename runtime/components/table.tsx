import { useState } from "../hooks";
import type { HollowChild } from "../jsx-runtime";
import { useTheme } from "../styling/theme";
import { Checkbox } from "./forms";

export interface TableProps {
  children?: HollowChild;
  id?: string;
  style?: Record<string, unknown>;
}

export type TableAlign = "left" | "center" | "right";

/** Column sizing shared by TableHead and TableCell. */
export interface TableCellProps {
  children?: HollowChild;
  /**
   * Fixed pixel width, or "auto" for a column sized to its content. Omit to
   * share the remaining row width with the other flexible columns.
   */
  width?: number | "auto";
  /** Flex weight for a flexible column; "none" sizes the column to its content. */
  flex?: "none" | "1" | number;
  minWidth?: number;
  maxWidth?: number;
  align?: TableAlign;
  id?: string;
  style?: Record<string, unknown>;
}

export interface TableRowProps extends TableProps {
  /** Highlights the row with the muted token and marks it aria-selected. */
  selected?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}

/**
 * Resolves a column's sizing props into layout styles. Fixed widths never flex;
 * flexible columns start from a zero basis so the header and body cells with
 * the same sizing share identical column widths even when their text differs.
 */
function columnSizingStyle(props: Pick<TableCellProps, "width" | "flex" | "minWidth" | "maxWidth">): Record<string, unknown> {
  const { width, flex, minWidth, maxWidth } = props;
  const sizing: Record<string, unknown> = {};
  if (typeof width === "number") {
    sizing.flex = "none";
    sizing.width = width;
  } else if (flex !== undefined) {
    sizing.flex = flex;
    if (flex !== "none") sizing.flexBasis = 0;
  } else if (width === "auto") {
    sizing.flex = "none";
  } else {
    sizing.flex = 1;
    sizing.flexBasis = 0;
  }
  if (minWidth !== undefined) sizing.minWidth = minWidth;
  if (maxWidth !== undefined) sizing.maxWidth = maxWidth;
  return sizing;
}

/** Bordered, rounded table container. Compose with TableHeader/TableBody/TableRow/TableCell. */
export function Table({ children, id, style }: TableProps) {
  const theme = useTheme();
  return (
    <column
      id={id}
      role="table"
      style={{
        flexDirection: "column",
        gap: 0,
        borderRadius: theme.radius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border,
        background: theme.colors.card,
        overflow: "hidden",
        ...(style ?? {}),
      }}
    >
      {children}
    </column>
  );
}

export function TableHeader({ children, id, style }: TableProps) {
  const theme = useTheme();
  return (
    <column
      id={id}
      role="rowgroup"
      style={{ flexDirection: "column", gap: 0, background: theme.colors.muted, ...(style ?? {}) }}
    >
      {children}
    </column>
  );
}

export function TableBody({ children, id, style }: TableProps) {
  return (
    <column id={id} role="rowgroup" style={{ flexDirection: "column", gap: 0, ...(style ?? {}) }}>
      {children}
    </column>
  );
}

export function TableFooter({ children, id, style }: TableProps) {
  const theme = useTheme();
  return (
    <column
      id={id}
      role="rowgroup"
      style={{ flexDirection: "column", gap: 0, background: theme.colors.muted, ...(style ?? {}) }}
    >
      {children}
    </column>
  );
}

export function TableRow({ children, id, style, selected, disabled = false, onClick }: TableRowProps) {
  const theme = useTheme();
  const interactive = typeof onClick === "function" && !disabled;
  const activate = interactive ? onClick : undefined;
  return (
    <column style={{ flexDirection: "column", gap: 0 }}>
      <row
        id={id}
        role="row"
        aria-selected={selected}
        aria-disabled={disabled || undefined}
        focusable={interactive || undefined}
        tabIndex={interactive ? 0 : undefined}
        onClick={activate}
        onKeyDown={interactive ? (event: any) => {
          if (!event.repeat && (event.key === "Enter" || event.key === " ")) activate?.();
        } : undefined}
        style={{
          flexDirection: "row",
          alignItems: "stretch",
          gap: 0,
          paddingX: 4,
          background: selected ? theme.colors.muted : undefined,
          cursor: interactive ? "pointer" : disabled ? "default" : undefined,
          ...(style ?? {}),
        }}
      >
        {children}
      </row>
      <box style={{ height: 1, flex: "none", background: theme.colors.border }} />
    </column>
  );
}

export function TableHead({
  children, width, flex, minWidth, maxWidth, align = "left", id, style,
}: TableCellProps) {
  const theme = useTheme();
  return (
    <box
      id={id}
      role="columnheader"
      style={{
        ...columnSizingStyle({ width, flex, minWidth, maxWidth }),
        flexDirection: "row",
        alignItems: "center",
        justifyContent: align === "center" ? "center" : align === "right" ? "flex-end" : "flex-start",
        paddingX: 8,
        paddingY: 8,
        fontSize: 12,
        fontWeight: 500,
        color: theme.colors.mutedForeground,
        ...(style ?? {}),
      }}
    >
      {typeof children === "string" || typeof children === "number" ? (
        <text style={{ fontSize: 12, fontWeight: 500, color: theme.colors.mutedForeground, textAlign: align }}>
          {children}
        </text>
      ) : children}
    </box>
  );
}

export function TableCell({
  children, width, flex, minWidth, maxWidth, align = "left", id, style,
}: TableCellProps) {
  const theme = useTheme();
  return (
    <box
      id={id}
      role="cell"
      style={{
        ...columnSizingStyle({ width, flex, minWidth, maxWidth }),
        flexDirection: "row",
        alignItems: "center",
        justifyContent: align === "center" ? "center" : align === "right" ? "flex-end" : "flex-start",
        paddingX: 8,
        paddingY: 9,
        fontSize: 13,
        color: theme.colors.foreground,
        ...(style ?? {}),
      }}
    >
      {typeof children === "string" || typeof children === "number" ? (
        <text style={{ fontSize: 13, color: theme.colors.foreground, textAlign: align }}>{children}</text>
      ) : children}
    </box>
  );
}

export function TableCaption({ children, id, style }: TableProps) {
  const theme = useTheme();
  return (
    <box
      id={id}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        paddingX: 12,
        paddingY: 8,
        ...(style ?? {}),
      }}
    >
      <text style={{ fontSize: 12, color: theme.colors.mutedForeground }}>{children}</text>
    </box>
  );
}

// ---------------------------------------------------------------------------
// DataTable
// ---------------------------------------------------------------------------

export type DataTableKey = string | number;
export type DataTableKeyList = readonly DataTableKey[];
export type DataTableSelectionMode = "none" | "single" | "multiple";

/** One column of a DataTable. Column sizing props match TableCell. */
export interface DataTableColumn<T> {
  /** Unique column id; also the row property read when cell is omitted. */
  key: string;
  header: HollowChild;
  /** Cell renderer. When omitted, row[key] is rendered as text. */
  cell?: (row: T, rowIndex: number) => HollowChild;
  width?: number | "auto";
  flex?: "none" | "1" | number;
  minWidth?: number;
  maxWidth?: number;
  align?: TableAlign;
  headerAlign?: TableAlign;
  headerStyle?: Record<string, unknown>;
  cellStyle?: Record<string, unknown>;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T, rowIndex: number) => DataTableKey;
  /**
   * "none" renders no selection column, "single" selects one row at a time and
   * "multiple" adds a select-all checkbox plus per-row checkboxes. Defaults to
   * "multiple" when any selection prop is given, otherwise "none".
   */
  selectionMode?: DataTableSelectionMode;
  /** Controlled selected row keys. Pair with onSelectionChange. */
  selectedKeys?: readonly DataTableKey[];
  /** Initial selected row keys for uncontrolled selection. */
  defaultSelectedKeys?: readonly DataTableKey[];
  /** Called with the next selected keys (row order, disabled rows excluded). */
  onSelectionChange?: (keys: DataTableKey[]) => void;
  /** Disabled rows cannot be selected or clicked and are skipped by select-all. */
  isRowDisabled?: (row: T, rowIndex: number) => boolean;
  /** Called when a row is clicked; selection (if enabled) updates first. */
  onRowClick?: (row: T, rowIndex: number) => void;
  /** Extra row style; receives the row's current selected state. */
  rowStyle?: (row: T, rowIndex: number, selected: boolean) => Record<string, unknown> | undefined;
  selectAllLabel?: string;
  selectRowLabel?: (row: T, rowIndex: number) => string;
  emptyState?: HollowChild;
  caption?: HollowChild;
  id?: string;
  style?: Record<string, unknown>;
}

const SELECT_COLUMN_WIDTH = 36;
const SELECT_CELL_PADDING = 4;

function defaultCellValue<T>(row: T, key: string): HollowChild {
  if (row === null || typeof row !== "object") return "";
  const value = (row as Record<string, unknown>)[key];
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object" && "type" in value && "props" in value) return value as HollowChild;
  return String(value);
}

/**
 * Data-driven table with aligned column sizing (fixed, content-sized or flex
 * columns shared between header and body) and single/multiple row selection.
 */
export function DataTable<T>(props: DataTableProps<T>) {
  const {
    columns, rows, rowKey, selectionMode, selectedKeys, defaultSelectedKeys, onSelectionChange,
    isRowDisabled, onRowClick, rowStyle,
    selectAllLabel = "Select all rows",
    selectRowLabel = (_row: T, index: number) => "Select row " + (index + 1),
    emptyState = "No rows.",
    caption,
    id, style,
  } = props;

  const wantsSelection = selectionMode !== undefined || selectedKeys !== undefined
    || defaultSelectedKeys !== undefined || onSelectionChange !== undefined;
  const mode: DataTableSelectionMode = selectionMode ?? (wantsSelection ? "multiple" : "none");
  const selectable = mode !== "none";
  const controlled = selectedKeys !== undefined;
  const [internalKeys, setInternalKeys] = useState<DataTableKey[]>(() => [...(defaultSelectedKeys ?? [])]);
  const activeKeys: readonly DataTableKey[] = controlled ? (selectedKeys as readonly DataTableKey[]) : internalKeys;

  const keys = rows.map((row, index) => rowKey(row, index));
  const disabledRows = rows.map((row, index) => (isRowDisabled ? !!isRowDisabled(row, index) : false));
  const selectableKeys = keys.filter((_key, index) => !disabledRows[index]);
  const activeSet = new Set(activeKeys);
  const selectedSet = new Set(
    keys.filter((key, index) => !disabledRows[index] && activeSet.has(key))
  );

  // Normalizes a selection to selectable row keys in row order, then reports it.
  const commitSelection = (nextKeys: DataTableKeyList) => {
    const allowed = new Set(selectableKeys);
    const requested = new Set(nextKeys);
    const seen = new Set<DataTableKey>();
    const next: DataTableKey[] = [];
    for (const key of keys) {
      if (!allowed.has(key) || !requested.has(key) || seen.has(key)) continue;
      seen.add(key);
      next.push(key);
    }
    if (!controlled) setInternalKeys(next);
    onSelectionChange?.(next);
  };

  const setRowSelected = (key: DataTableKey, index: number, next: boolean) => {
    if (disabledRows[index]) return;
    if (mode === "single") {
      commitSelection(next ? [key] : []);
    } else if (mode === "multiple") {
      const nextKeys = new Set(selectedSet);
      if (next) nextKeys.add(key);
      else nextKeys.delete(key);
      commitSelection([...nextKeys]);
    }
  };

  const allSelected = selectableKeys.length > 0 && selectableKeys.every((key) => selectedSet.has(key));
  const someSelected = selectableKeys.some((key) => selectedSet.has(key));

  return (
    <Table id={id} style={style}>
      {caption !== undefined ? <TableCaption>{caption}</TableCaption> : null}
      <TableHeader>
        <TableRow id={id ? id + "-header" : undefined}>
          {selectable ? (
            mode === "multiple" ? (
              <TableHead
                width={SELECT_COLUMN_WIDTH}
                align="center"
                style={{ paddingX: SELECT_CELL_PADDING }}
              >
                <Checkbox
                  id={id ? id + "-select-all" : undefined}
                  checked={allSelected}
                  indeterminate={someSelected && !allSelected}
                  disabled={selectableKeys.length === 0}
                  aria-label={selectAllLabel}
                  onChange={(checked) => commitSelection(checked ? selectableKeys : [])}
                />
              </TableHead>
            ) : (
              <TableHead width={SELECT_COLUMN_WIDTH} style={{ paddingX: SELECT_CELL_PADDING }} />
            )
          ) : null}
          {columns.map((column) => (
            <TableHead
              key={column.key}
              width={column.width}
              flex={column.flex}
              minWidth={column.minWidth}
              maxWidth={column.maxWidth}
              align={column.headerAlign ?? column.align ?? "left"}
              style={column.headerStyle}
            >
              {column.header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.length === 0 ? (
          <TableRow>
            {selectable ? (
              <TableCell width={SELECT_COLUMN_WIDTH} style={{ paddingX: SELECT_CELL_PADDING }} />
            ) : null}
            <TableCell align="center">{emptyState}</TableCell>
          </TableRow>
        ) : rows.map((row, index) => {
          const key = keys[index];
          const disabled = disabledRows[index];
          const selected = selectable && selectedSet.has(key);
          const rowClickable = (selectable || typeof onRowClick === "function") && !disabled;
          const extraStyle = rowStyle ? rowStyle(row, index, selected) : undefined;
          return (
            <TableRow
              key={String(key)}
              id={id ? id + "-row-" + String(key) : undefined}
              selected={selectable ? selected : undefined}
              disabled={disabled}
              onClick={rowClickable ? () => {
                if (selectable) setRowSelected(key, index, mode === "single" ? true : !selected);
                onRowClick?.(row, index);
              } : undefined}
              style={extraStyle}
            >
              {selectable ? (
                <TableCell width={SELECT_COLUMN_WIDTH} align="center" style={{ paddingX: SELECT_CELL_PADDING }}>
                  <Checkbox
                    id={id ? id + "-select-" + String(key) : undefined}
                    checked={selected}
                    disabled={disabled}
                    aria-label={selectRowLabel(row, index)}
                    onChange={(checked) => setRowSelected(key, index, checked)}
                  />
                </TableCell>
              ) : null}
              {columns.map((column) => (
                <TableCell
                  key={column.key}
                  width={column.width}
                  flex={column.flex}
                  minWidth={column.minWidth}
                  maxWidth={column.maxWidth}
                  align={column.align ?? "left"}
                  style={column.cellStyle}
                >
                  {column.cell ? column.cell(row, index) : defaultCellValue(row, column.key)}
                </TableCell>
              ))}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** Alias for DataTable, for grid-style data sets. */
export const DataGrid = DataTable;
