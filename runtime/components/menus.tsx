import { useEffect, useId, useRef, useState } from "../hooks";
import type { HollowChild } from "../jsx-runtime";
import { focusNodeById, getFocusedId } from "../events";
import { getLayoutTree } from "../refs";
import { useTheme } from "../styling/theme";
import { Button, type ButtonSize, type ButtonVariant } from "./primitives";

// ---------------------------------------------------------------------------
// Shared menu item model
// ---------------------------------------------------------------------------

export type MenuItemKind = "item" | "separator" | "label" | "checkbox" | "radio";

export interface MenuItem {
  /** Visible label. Optional (and ignored) for "separator" entries. */
  label?: HollowChild;
  /** Called when the entry is chosen (also runs for checkbox/radio entries). */
  onSelect?: () => void;
  disabled?: boolean;
  /** Right-aligned shortcut hint. */
  shortcut?: HollowChild;
  destructive?: boolean;
  /** Entry kind. Defaults to "item". */
  kind?: MenuItemKind;
  /** Checked state for "checkbox" and "radio" entries. */
  checked?: boolean;
  /** Called with the next checked state when a "checkbox" entry is chosen. */
  onCheckedChange?: (checked: boolean) => void;
  /** Leading icon, swatch or glyph. */
  icon?: HollowChild;
}

/** Backwards-compatible name for the dropdown item shape. */
export type DropdownMenuItem = MenuItem;

function focusableMenuIndices(items: MenuItem[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < items.length; i++) {
    const kind = items[i].kind ?? "item";
    if (kind === "separator" || kind === "label" || items[i].disabled) continue;
    out.push(i);
  }
  return out;
}

/** Fires onCheckedChange for checkable entries before onSelect. */
function notifyCheckedChange(item: MenuItem) {
  const kind = item.kind ?? "item";
  if (kind === "checkbox") item.onCheckedChange?.(!item.checked);
  else if (kind === "radio") item.onCheckedChange?.(true);
}

/** Next focusable entry index for arrow/Home/End navigation (wraps around). */
function nextMenuIndex(items: MenuItem[], from: number, key: string): number | null {
  const enabled = focusableMenuIndices(items);
  if (enabled.length === 0) return null;
  if (key === "Home") return enabled[0];
  if (key === "End") return enabled[enabled.length - 1];
  const pos = enabled.indexOf(from);
  const step = key === "ArrowUp" ? -1 : 1;
  if (pos < 0) return enabled[step > 0 ? 0 : enabled.length - 1];
  return enabled[(pos + step + enabled.length) % enabled.length];
}

// ---------------------------------------------------------------------------
// Menu surface
// ---------------------------------------------------------------------------

/** Transparent full-window layer behind a floating menu/popover; clicking it dismisses. */
export function MenuBackdrop({ id, onDismiss }: { id: string; onDismiss: () => void }) {
  return (
    <box
      id={id}
      role="presentation"
      onClick={onDismiss}
      style={{
        position: "fixed",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        zIndex: 1150,
        background: "transparent",
      }}
    />
  );
}

function MenuEntryRow({
  id,
  item,
  tabIndex,
  onChoose,
  onEscape,
  onNavigate,
  onHorizontal,
  onRestoreFocus,
}: {
  id: string;
  item: MenuItem;
  tabIndex: number;
  onChoose: () => void;
  onEscape: () => void;
  onNavigate: (key: string) => void;
  onHorizontal?: (direction: -1 | 1) => void;
  /** Refocus the menu's active entry after clicking a disabled row. */
  onRestoreFocus?: () => void;
}) {
  const theme = useTheme();
  const colors = theme.colors;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const kind = item.kind ?? "item";
  const checkable = kind === "checkbox" || kind === "radio";
  const role = kind === "checkbox" ? "menuitemcheckbox" : kind === "radio" ? "menuitemradio" : "menuitem";
  const active = !item.disabled && (hovered || focused);
  const color = item.disabled
    ? colors.mutedForeground
    : item.destructive
      ? colors.destructive
      : colors.popoverForeground;

  return (
    <row
      id={id}
      role={role}
      aria-checked={checkable ? !!item.checked : undefined}
      aria-disabled={item.disabled}
      focusable={!item.disabled}
      tabIndex={item.disabled ? -1 : tabIndex}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={item.disabled ? onRestoreFocus : onChoose}
      onKeyDown={(event: any) => {
        if (item.disabled) return;
        const key = event.key;
        if (key === "Enter" || key === " ") onChoose();
        else if (key === "Escape") onEscape();
        else if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") onNavigate(key);
        else if ((key === "ArrowLeft" || key === "ArrowRight") && onHorizontal) {
          onHorizontal(key === "ArrowRight" ? 1 : -1);
        }
      }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        paddingX: 8,
        paddingY: 7,
        borderRadius: 6,
        background: active ? colors.muted : "transparent",
        opacity: item.disabled ? 0.5 : 1,
        cursor: item.disabled ? "default" : "pointer",
      }}
    >
      {checkable ? (
        <text
          aria-hidden="true"
          style={{ width: 12, flex: "none", fontSize: 12, color, textAlign: "center" }}
        >
          {kind === "radio" ? (item.checked ? "●" : "") : item.checked ? "✓" : ""}
        </text>
      ) : null}
      {item.icon !== undefined ? (
        <box style={{ width: 16, height: 16, flex: "none", flexDirection: "row", alignItems: "center", justifyContent: "center" }}>
          {item.icon}
        </box>
      ) : null}
      {typeof item.label === "string" || typeof item.label === "number" ? (
        <text style={{ flex: 1, fontSize: 13, color }}>{item.label}</text>
      ) : (
        <box style={{ flex: 1 }}>{item.label ?? null}</box>
      )}
      {item.shortcut !== undefined ? (
        <text style={{ flex: "none", fontSize: 11, color: colors.mutedForeground }}>{item.shortcut}</text>
      ) : null}
    </row>
  );
}

interface MenuPanelProps {
  id: string;
  items: MenuItem[];
  rovingIndex: number;
  itemIdPrefix: string;
  labelledBy?: string;
  onChoose: (item: MenuItem, index: number) => void;
  onEscape: () => void;
  onNavigate: (from: number, key: string) => void;
  onHorizontal?: (direction: -1 | 1, from: number) => void;
  style?: Record<string, unknown>;
}

function MenuPanel({
  id, items, rovingIndex, itemIdPrefix, labelledBy, onChoose, onEscape, onNavigate, onHorizontal, style,
}: MenuPanelProps) {
  const theme = useTheme();
  const colors = theme.colors;
  // Clicking non-item surfaces (padding, labels, separators or a disabled
  // row) must not drop focus out of the menu; refocus the active entry.
  const restoreFocus = () => {
    const enabled = focusableMenuIndices(items);
    if (enabled.length === 0) return;
    const target = enabled.includes(rovingIndex) ? rovingIndex : enabled[0];
    focusNodeById(getLayoutTree(), `${itemIdPrefix}${target}`);
  };
  return (
    <column
      id={id}
      role="menu"
      aria-labelledby={labelledBy}
      onClick={restoreFocus}
      style={{
        position: "absolute",
        zIndex: 1200,
        flexDirection: "column",
        gap: 2,
        padding: 4,
        borderRadius: theme.radius.md,
        background: colors.popover,
        borderWidth: 1,
        borderColor: colors.border,
        boxShadow: "0 4px 16px rgba(0, 0, 0, 0.08)",
        ...(style ?? {}),
      }}
    >
      {items.map((item, index) => {
        const kind = item.kind ?? "item";
        if (kind === "separator") {
          return (
            <box
              key={index}
              role="separator"
              onClick={restoreFocus}
              style={{ height: 1, flexShrink: 0, marginY: 4, marginX: -4, background: colors.border }}
            />
          );
        }
        if (kind === "label") {
          return (
            <text
              key={index}
              role="presentation"
              onClick={restoreFocus}
              style={{
                flexShrink: 0,
                fontSize: 11,
                fontWeight: 600,
                color: colors.mutedForeground,
                paddingX: 8,
                paddingTop: 5,
                paddingBottom: 2,
              }}
            >
              {typeof item.label === "string" || typeof item.label === "number" ? item.label : item.label ?? ""}
            </text>
          );
        }
        return (
          <MenuEntryRow
            key={index}
            id={`${itemIdPrefix}${index}`}
            item={item}
            tabIndex={index === rovingIndex ? 0 : -1}
            onChoose={() => onChoose(item, index)}
            onEscape={onEscape}
            onNavigate={(key) => onNavigate(index, key)}
            onHorizontal={onHorizontal ? (direction) => onHorizontal(direction, index) : undefined}
            onRestoreFocus={restoreFocus}
          />
        );
      })}
    </column>
  );
}

// ---------------------------------------------------------------------------
// DropdownMenu
// ---------------------------------------------------------------------------

export interface DropdownMenuProps {
  items: MenuItem[];
  triggerLabel?: HollowChild;
  triggerVariant?: ButtonVariant;
  triggerSize?: ButtonSize;
  triggerStyle?: Record<string, unknown>;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSelect?: (item: MenuItem, index: number) => void;
  align?: "start" | "end";
  width?: number;
  disabled?: boolean;
  /** Close when a click lands outside the menu (default true). */
  closeOnOutsideClick?: boolean;
  id?: string;
  style?: Record<string, unknown>;
  menuStyle?: Record<string, unknown>;
}

function menuOffsetForSize(size: ButtonSize): number {
  if (size === "xs") return 31;
  if (size === "sm" || size === "icon-sm") return 35;
  if (size === "lg" || size === "icon-lg") return 45;
  return 40;
}

/** Button-triggered menu that floats below (or flips above) its trigger. */
export function DropdownMenu({
  items, triggerLabel, triggerVariant = "outline", triggerSize = "default", triggerStyle,
  open, defaultOpen = false, onOpenChange, onSelect, align = "start", width = 196,
  disabled = false, closeOnOutsideClick = true, id, style, menuStyle,
}: DropdownMenuProps) {
  const generatedId = useId();
  const menuId = id ?? generatedId;
  const triggerId = `${menuId}-trigger`;
  const menuNodeId = `${menuId}-menu`;
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const activeOpen = open ?? internalOpen;
  const firstFocusable = focusableMenuIndices(items)[0] ?? -1;
  const [rovingIndex, setRovingIndex] = useState(firstFocusable);
  const pendingFocusRef = useRef(false);
  const setOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const restoreTriggerFocus = () => focusNodeById(getLayoutTree(), triggerId);
  const closeAndRestore = () => {
    setOpen(false);
    restoreTriggerFocus();
  };
  const choose = (item: MenuItem, index: number) => {
    if (item.disabled) return;
    notifyCheckedChange(item);
    setOpen(false);
    restoreTriggerFocus();
    item.onSelect?.();
    onSelect?.(item, index);
  };
  const focusItem = (index: number) => {
    if (index < 0 || index >= items.length || items[index].disabled) return;
    setRovingIndex(index);
    focusNodeById(getLayoutTree(), `${menuId}-item-${index}`);
  };
  const navigate = (from: number, key: string) => {
    const next = nextMenuIndex(items, from, key);
    if (next !== null) focusItem(next);
  };
  useEffect(() => {
    if (!activeOpen || disabled) {
      pendingFocusRef.current = false;
      return;
    }
    const enabled = focusableMenuIndices(items);
    if (enabled.length === 0) return;
    const selected = enabled.includes(rovingIndex) ? rovingIndex : enabled[0];
    if (!enabled.includes(rovingIndex)) setRovingIndex(selected);
    if (pendingFocusRef.current) {
      pendingFocusRef.current = false;
      focusNodeById(getLayoutTree(), `${menuId}-item-${selected}`);
    }
  }, [activeOpen, disabled, menuId]);

  return (
    <column style={{ position: "relative", flexDirection: "column", alignSelf: "flex-start", ...(style ?? {}) }}>
      <Button
        id={triggerId}
        variant={triggerVariant}
        size={triggerSize}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={activeOpen}
        aria-controls={activeOpen ? menuNodeId : undefined}
        onClick={() => setOpen(!activeOpen)}
        onKeyDown={(event: any) => {
          if (disabled) return;
          if (event.key === "Escape" && activeOpen) { closeAndRestore(); return; }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const enabled = focusableMenuIndices(items);
            if (!activeOpen) {
              if (enabled.length > 0) setRovingIndex(event.key === "ArrowDown" ? enabled[0] : enabled[enabled.length - 1]);
              pendingFocusRef.current = true;
              setOpen(true);
            } else if (enabled.length > 0) {
              focusItem(event.key === "ArrowDown" ? enabled[0] : enabled[enabled.length - 1]);
            }
          }
        }}
        style={triggerStyle}
      >
        {triggerLabel ?? "Menu"}
      </Button>
      {activeOpen && !disabled ? (
        <>
          {closeOnOutsideClick ? (
            <MenuBackdrop id={`${menuNodeId}-backdrop`} onDismiss={closeAndRestore} />
          ) : null}
          <MenuPanel
            id={menuNodeId}
            items={items}
            rovingIndex={rovingIndex}
            itemIdPrefix={`${menuId}-item-`}
            labelledBy={triggerId}
            onChoose={choose}
            onEscape={closeAndRestore}
            onNavigate={navigate}
            style={{
              ...(align === "end" ? { right: 0 } : { left: 0 }),
              top: menuOffsetForSize(triggerSize),
              width,
              ...(menuStyle ?? {}),
            }}
          />
        </>
      ) : null}
    </column>
  );
}

// ---------------------------------------------------------------------------
// ContextMenu
// ---------------------------------------------------------------------------

export interface ContextMenuProps {
  items: MenuItem[];
  /** Area that opens the menu on right-click. */
  children?: HollowChild;
  disabled?: boolean;
  /** Controlled open state (use with onOpenChange). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSelect?: (item: MenuItem, index: number) => void;
  /** Controlled top-left position in wrapper-local coordinates. */
  position?: { x: number; y: number };
  width?: number;
  id?: string;
  /** Styles for the wrapper around the right-click area. */
  style?: Record<string, unknown>;
  menuStyle?: Record<string, unknown>;
}

/**
 * Right-click context menu. The wrapper captures secondary (right) clicks via
 * onContextMenu, opens a floating menu at the pointer and restores focus when
 * an item is chosen or Escape closes it.
 */
export function ContextMenu({
  items, children, disabled = false, open, onOpenChange, onSelect, position,
  width = 196, id, style, menuStyle,
}: ContextMenuProps) {
  const generatedId = useId();
  const menuId = id ?? generatedId;
  const targetId = `${menuId}-target`;
  const menuNodeId = `${menuId}-menu`;
  const [internalOpen, setInternalOpen] = useState(false);
  const [internalPosition, setInternalPosition] = useState({ x: 0, y: 0 });
  const activeOpen = (open ?? internalOpen) && !disabled;
  const activePosition = position ?? internalPosition;
  const firstFocusable = focusableMenuIndices(items)[0] ?? -1;
  const [rovingIndex, setRovingIndex] = useState(firstFocusable);
  const restoreFocusRef = useRef<string | null>(null);
  const pendingFocusRef = useRef(false);
  const setOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const close = () => {
    setOpen(false);
    const restore = restoreFocusRef.current;
    restoreFocusRef.current = null;
    if (restore) focusNodeById(getLayoutTree(), restore);
  };
  const focusItem = (index: number) => {
    if (index < 0 || index >= items.length || items[index].disabled) return;
    setRovingIndex(index);
    focusNodeById(getLayoutTree(), `${menuId}-item-${index}`);
  };
  const navigate = (from: number, key: string) => {
    const next = nextMenuIndex(items, from, key);
    if (next !== null) focusItem(next);
  };
  const choose = (item: MenuItem, index: number) => {
    if (item.disabled) return;
    notifyCheckedChange(item);
    setOpen(false);
    const restore = restoreFocusRef.current;
    restoreFocusRef.current = null;
    if (restore) focusNodeById(getLayoutTree(), restore);
    item.onSelect?.();
    onSelect?.(item, index);
  };
  useEffect(() => {
    if (!activeOpen) {
      pendingFocusRef.current = false;
      return;
    }
    const enabled = focusableMenuIndices(items);
    if (enabled.length === 0) return;
    const selected = enabled.includes(rovingIndex) ? rovingIndex : enabled[0];
    if (!enabled.includes(rovingIndex)) setRovingIndex(selected);
    if (pendingFocusRef.current) {
      pendingFocusRef.current = false;
      focusNodeById(getLayoutTree(), `${menuId}-item-${selected}`);
    }
  }, [activeOpen, menuId]);

  return (
    <column
      id={targetId}
      onContextMenu={(localX: number, localY: number) => {
        if (disabled) return;
        restoreFocusRef.current = getFocusedId();
        setInternalPosition({ x: Math.max(0, Math.round(localX)), y: Math.max(0, Math.round(localY)) });
        setRovingIndex(firstFocusable);
        pendingFocusRef.current = true;
        setOpen(true);
      }}
      style={{ position: "relative", flexDirection: "column", ...(style ?? {}) }}
    >
      {children}
      {activeOpen ? (
        <>
          <MenuBackdrop id={`${menuNodeId}-backdrop`} onDismiss={() => close()} />
          <MenuPanel
            id={menuNodeId}
            items={items}
            rovingIndex={rovingIndex}
            itemIdPrefix={`${menuId}-item-`}
            onChoose={choose}
            onEscape={() => close()}
            onNavigate={navigate}
            style={{ left: activePosition.x, top: activePosition.y, width, ...(menuStyle ?? {}) }}
          />
        </>
      ) : null}
    </column>
  );
}

// ---------------------------------------------------------------------------
// Menubar
// ---------------------------------------------------------------------------

export interface MenubarMenu {
  label: HollowChild;
  items: MenuItem[];
  disabled?: boolean;
  /** Dropdown width for this menu. */
  width?: number;
}

export interface MenubarProps {
  menus: MenubarMenu[];
  /** Controlled index of the open menu (null = all closed). */
  open?: number | null;
  defaultOpen?: number | null;
  onOpenChange?: (index: number | null) => void;
  onSelect?: (item: MenuItem, menuIndex: number, itemIndex: number) => void;
  /** Default dropdown width (default 196). */
  width?: number;
  /** Close when a click lands outside the menubar (default true). */
  closeOnOutsideClick?: boolean;
  id?: string;
  style?: Record<string, unknown>;
  menuStyle?: Record<string, unknown>;
}

function MenubarTrigger({
  id,
  label,
  menuId,
  open,
  disabled,
  onToggle,
  onOpenAt,
  onMove,
}: {
  id: string;
  label: HollowChild;
  menuId: string;
  open: boolean;
  disabled?: boolean;
  onToggle: () => void;
  onOpenAt: (edge: "first" | "last") => void;
  onMove: (direction: -1 | 1) => void;
}) {
  const theme = useTheme();
  const colors = theme.colors;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const active = !disabled && (hovered || focused || open);
  return (
    <row
      id={id}
      role="menuitem"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      aria-disabled={disabled}
      focusable={!disabled}
      tabIndex={disabled ? -1 : 0}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={disabled ? undefined : onToggle}
      onKeyDown={(event: any) => {
        if (disabled) return;
        const key = event.key;
        if (key === "ArrowDown") onOpenAt("first");
        else if (key === "ArrowUp") onOpenAt("last");
        else if (key === "Enter" || key === " ") onOpenAt("first");
        else if (key === "Escape" && open) onToggle();
        else if (key === "ArrowRight") onMove(1);
        else if (key === "ArrowLeft") onMove(-1);
      }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        paddingX: 10,
        paddingY: 6,
        borderRadius: 6,
        background: active ? colors.muted : "transparent",
        opacity: disabled ? 0.5 : 1,
        cursor: disabled ? "default" : "pointer",
      }}
    >
      {typeof label === "string" || typeof label === "number" ? (
        <text style={{ fontSize: 13, color: colors.popoverForeground }}>{label}</text>
      ) : label}
    </row>
  );
}

/**
 * Horizontal application menu bar (File / Edit / View ...). Each menu opens
 * beneath its trigger; ArrowLeft/ArrowRight move between triggers (and between
 * open menus), ArrowDown/ArrowUp open and enter a menu, Escape closes it.
 */
export function Menubar({
  menus, open, defaultOpen = null, onOpenChange, onSelect, width = 196,
  closeOnOutsideClick = true, id, style, menuStyle,
}: MenubarProps) {
  const generatedId = useId();
  const barId = id ?? generatedId;
  const [internalOpen, setInternalOpen] = useState<number | null>(defaultOpen);
  const [roving, setRoving] = useState(0);
  const activeOpen = open !== undefined ? open : internalOpen;
  const pendingFocusRef = useRef<"first" | "last" | null>(null);
  const setOpenIndex = (next: number | null) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const triggerId = (index: number) => `${barId}-trigger-${index}`;
  const itemId = (menuIndex: number, itemIndex: number) => `${barId}-menu-${menuIndex}-item-${itemIndex}`;
  const focusTrigger = (index: number) => {
    const count = menus.length;
    if (count === 0) return;
    const wrapped = ((index % count) + count) % count;
    if (menus[wrapped]?.disabled) return;
    focusNodeById(getLayoutTree(), triggerId(wrapped));
  };
  const moveTrigger = (from: number, direction: -1 | 1) => {
    const count = menus.length;
    for (let step = 1; step <= count; step++) {
      const candidate = ((from + direction * step) % count + count) % count;
      if (!menus[candidate]?.disabled) {
        if (activeOpen !== null) {
          setOpenIndex(candidate);
          setRoving(0);
        }
        focusNodeById(getLayoutTree(), triggerId(candidate));
        return;
      }
    }
  };
  const focusMenuItem = (menuIndex: number, mode: "first" | "last") => {
    const items = menus[menuIndex]?.items ?? [];
    const enabled = focusableMenuIndices(items);
    if (enabled.length === 0) return;
    const itemIndex = mode === "first" ? enabled[0] : enabled[enabled.length - 1];
    setRoving(itemIndex);
    focusNodeById(getLayoutTree(), itemId(menuIndex, itemIndex));
  };
  const openAt = (menuIndex: number, mode: "first" | "last") => {
    setOpenIndex(menuIndex);
    pendingFocusRef.current = mode;
    // Focus right away when the panel is already mounted, otherwise the effect
    // below focuses after the open render commits.
    if (activeOpen === menuIndex) {
      pendingFocusRef.current = null;
      focusMenuItem(menuIndex, mode);
    }
  };
  const closeAndRestore = (menuIndex: number | null) => {
    setOpenIndex(null);
    if (menuIndex !== null) focusNodeById(getLayoutTree(), triggerId(menuIndex));
  };
  const choose = (menuIndex: number, item: MenuItem, itemIndex: number) => {
    if (item.disabled) return;
    notifyCheckedChange(item);
    closeAndRestore(menuIndex);
    item.onSelect?.();
    onSelect?.(item, menuIndex, itemIndex);
  };
  useEffect(() => {
    if (activeOpen === null) {
      pendingFocusRef.current = null;
      return;
    }
    const mode = pendingFocusRef.current;
    if (!mode) return;
    pendingFocusRef.current = null;
    focusMenuItem(activeOpen, mode);
  }, [activeOpen]);
  const navigate = (menuIndex: number, from: number, key: string) => {
    const items = menus[menuIndex]?.items ?? [];
    const next = nextMenuIndex(items, from, key);
    if (next !== null) {
      setRoving(next);
      focusNodeById(getLayoutTree(), itemId(menuIndex, next));
    }
  };
  const horizontal = (menuIndex: number, direction: -1 | 1) => {
    const count = menus.length;
    for (let step = 1; step <= count; step++) {
      const candidate = ((menuIndex + direction * step) % count + count) % count;
      if (menus[candidate]?.disabled) continue;
      openAt(candidate, "first");
      return;
    }
  };

  return (
    <box style={{ position: "relative", flexDirection: "column", alignSelf: "flex-start", ...(style ?? {}) }}>
      <row role="menubar" style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        {menus.map((menu, index) => {
          const isOpen = activeOpen === index;
          return (
            <column key={index} style={{ position: "relative", flexDirection: "column" }}>
              <MenubarTrigger
                id={triggerId(index)}
                label={menu.label}
                menuId={`${barId}-menu-${index}`}
                open={isOpen}
                disabled={menu.disabled}
                onToggle={() => {
                  if (isOpen) closeAndRestore(index);
                  else setOpenIndex(index);
                }}
                onOpenAt={(edge) => openAt(index, edge)}
                onMove={(direction) => moveTrigger(index, direction)}
              />
              {isOpen && !menu.disabled ? (
                <MenuPanel
                  id={`${barId}-menu-${index}`}
                  items={menu.items}
                  rovingIndex={roving}
                  itemIdPrefix={`${barId}-menu-${index}-item-`}
                  labelledBy={triggerId(index)}
                  onChoose={(item, itemIndex) => choose(index, item, itemIndex)}
                  onEscape={() => closeAndRestore(index)}
                  onNavigate={(from, key) => navigate(index, from, key)}
                  onHorizontal={(direction) => horizontal(index, direction)}
                  style={{ left: 0, top: 32, width: menu.width ?? width, ...(menuStyle ?? {}) }}
                />
              ) : null}
            </column>
          );
        })}
      </row>
      {activeOpen !== null && !menus[activeOpen]?.disabled && closeOnOutsideClick ? (
        <MenuBackdrop id={`${barId}-backdrop`} onDismiss={() => closeAndRestore(activeOpen)} />
      ) : null}
    </box>
  );
}