import { useEffect, useId, useRef, useState } from "../hooks";
import type { HollowChild, HollowElement } from "../jsx-runtime";
import { focusFirstInContainer, focusNodeById, getFocusedId, popFocusScope, pushFocusScope } from "../events";
import { getLayoutTree } from "../refs";
import { useTheme } from "../styling/theme";
import { Button, type ButtonSize, type ButtonVariant } from "./primitives";

// ---------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------

export interface DialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onClose?: () => void;
  title?: HollowChild;
  description?: HollowChild;
  children?: HollowChild;
  /** Action row at the bottom of the panel. */
  footer?: HollowChild;
  /** Alias for footer, matching the legacy Dialog prop. */
  actions?: HollowChild;
  closeLabel?: string;
  showCloseButton?: boolean;
  closeOnBackdrop?: boolean;
  width?: number;
  placement?: "center" | "top" | "bottom";
  id?: string;
  style?: Record<string, unknown>;
  panelStyle?: Record<string, unknown>;
  backdropStyle?: Record<string, unknown>;
}

function DialogCloseButton({ id, label, onClose }: { id: string; label: string; onClose: () => void }) {
  const theme = useTheme();
  const colors = theme.colors;
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  return (
    <box
      id={id}
      role="button"
      aria-label={label}
      focusable
      tabIndex={0}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={onClose}
      onKeyDown={(event: any) => {
        if (!event.repeat && (event.key === "Enter" || event.key === " " || event.key === "Escape")) onClose();
      }}
      style={{
        width: 28,
        height: 28,
        flex: "none",
        borderRadius: 6,
        borderWidth: 1,
        borderColor: focused ? colors.ring : "transparent",
        background: hovered || focused ? colors.muted : "transparent",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
      }}
    >
      <text style={{ fontSize: 14, fontWeight: 500, color: colors.mutedForeground, textAlign: "center" }}>
        ×
      </text>
    </box>
  );
}

/**
 * Modal dialog in shadcn's style. The backdrop paints the theme's translucent
 * `overlay` scrim token (`rgba(0, 0, 0, 0.5)` by default) through native ARGB paint.
 */
export function Dialog({
  open = false, onOpenChange, onClose, title, description, children, footer, actions,
  closeLabel = "Close", showCloseButton = true, closeOnBackdrop = true, width = 340,
  placement = "center", id, style, panelStyle, backdropStyle,
}: DialogProps) {
  const generatedId = useId();
  const theme = useTheme();
  const colors = theme.colors;
  const dialogId = id ?? generatedId;
  const panelId = `${dialogId}-panel`;
  const titleId = `${dialogId}-title`;
  const descriptionId = `${dialogId}-description`;
  const restoreFocusRef = useRef<string | null>(null);
  // Modal focus management: confine Tab to the panel, move initial focus inside
  // it, and restore focus to the previously focused element when it closes.
  useEffect(() => {
    if (!open) return;
    const nodes = getLayoutTree();
    restoreFocusRef.current = getFocusedId();
    pushFocusScope(panelId);
    if (!focusFirstInContainer(nodes, panelId)) focusNodeById(nodes, panelId);
    return () => {
      popFocusScope(panelId);
      const restore = restoreFocusRef.current;
      restoreFocusRef.current = null;
      if (restore) focusNodeById(getLayoutTree(), restore);
    };
  }, [open, panelId]);
  if (!open) return null;
  const close = () => {
    onOpenChange?.(false);
    onClose?.();
  };
  const footerContent = footer !== undefined ? footer : actions;
  const justifyContent = placement === "top" ? "flex-start" : placement === "bottom" ? "flex-end" : "center";

  return (
    <box
      id={`${dialogId}-overlay`}
      role="presentation"
      onClick={closeOnBackdrop ? close : undefined}
      onKeyDown={(event: any) => { if (event.key === "Escape") close(); }}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        zIndex: 1000,
        background: colors.overlay,
        flexDirection: "column",
        alignItems: "center",
        justifyContent,
        padding: 16,
        ...(backdropStyle ?? {}),
        ...(style ?? {}),
      }}
    >
      <column
        id={panelId}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title !== undefined ? titleId : undefined}
        aria-describedby={description !== undefined ? descriptionId : undefined}
        focusable
        tabIndex={-1}
        onKeyDown={(event: any) => { if (event.key === "Escape") close(); }}
        onClick={() => { /* Keep panel clicks from reaching the backdrop. */ }}
        style={{
          width,
          flexDirection: "column",
          gap: 14,
          padding: 20,
          borderRadius: theme.radius.xl,
          background: colors.popover,
          borderWidth: 1,
          borderColor: colors.border,
          boxShadow: "0 12px 32px rgba(0, 0, 0, 0.14)",
          ...(panelStyle ?? {}),
        }}
      >
        {title !== undefined || description !== undefined || showCloseButton ? (
          <row style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
            <column style={{ flex: 1, flexDirection: "column", gap: 4 }}>
              {title !== undefined ? (
                <text id={titleId} style={{ fontSize: 17, fontWeight: 600, color: colors.popoverForeground }}>{title}</text>
              ) : null}
              {description !== undefined ? (
                <text id={descriptionId} style={{ fontSize: 13, color: colors.mutedForeground }}>{description}</text>
              ) : null}
            </column>
            {showCloseButton ? <DialogCloseButton id={`${dialogId}-close`} label={closeLabel} onClose={close} /> : null}
          </row>
        ) : null}
        {children !== undefined ? (
          <column style={{ flexDirection: "column", gap: 10 }}>{children}</column>
        ) : null}
        {footerContent !== undefined ? (
          <row
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 8,
              minHeight: 36,
              flexShrink: 0,
            }}
          >
            {footerContent}
          </row>
        ) : null}
      </column>
    </box>
  );
}

// ---------------------------------------------------------------------------
// DropdownMenu
// ---------------------------------------------------------------------------

export interface DropdownMenuItem {
  label: HollowChild;
  onSelect?: () => void;
  disabled?: boolean;
  shortcut?: HollowChild;
  destructive?: boolean;
}

export interface DropdownMenuProps {
  items: DropdownMenuItem[];
  triggerLabel?: HollowChild;
  triggerVariant?: ButtonVariant;
  triggerSize?: ButtonSize;
  triggerStyle?: Record<string, unknown>;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSelect?: (item: DropdownMenuItem, index: number) => void;
  align?: "start" | "end";
  width?: number;
  disabled?: boolean;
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

function DropdownMenuItemRow({
  id,
  item,
  tabIndex,
  onChoose,
  onEscape,
  onNavigate,
}: {
  id: string;
  item: DropdownMenuItem;
  tabIndex: number;
  onChoose: () => void;
  onEscape: () => void;
  onNavigate: (key: string) => void;
}) {
  const theme = useTheme();
  const colors = theme.colors;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const active = !item.disabled && (hovered || focused);
  const color = item.disabled
    ? colors.mutedForeground
    : item.destructive
      ? colors.destructive
      : colors.popoverForeground;

  return (
    <row
      id={id}
      role="menuitem"
      aria-disabled={item.disabled}
      focusable={!item.disabled}
      tabIndex={item.disabled ? -1 : tabIndex}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={item.disabled ? undefined : onChoose}
      onKeyDown={(event: any) => {
        if (item.disabled) return;
        if (event.key === "Enter" || event.key === " ") onChoose();
        else if (event.key === "Escape") onEscape();
        else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") onNavigate(event.key);
      }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        paddingX: 8,
        paddingY: 7,
        borderRadius: 6,
        background: active ? colors.muted : "transparent",
        opacity: item.disabled ? 0.5 : 1,
        cursor: item.disabled ? "default" : "pointer",
      }}
    >
      {typeof item.label === "string" || typeof item.label === "number" ? (
        <text style={{ flex: 1, fontSize: 13, color }}>{item.label}</text>
      ) : (
        <box style={{ flex: 1 }}>{item.label}</box>
      )}
      {item.shortcut !== undefined ? (
        <text style={{ flex: "none", fontSize: 11, color: colors.mutedForeground }}>{item.shortcut}</text>
      ) : null}
    </row>
  );
}

/** Button-triggered menu that floats below (or flips above) its trigger. */
export function DropdownMenu({
  items, triggerLabel, triggerVariant = "outline", triggerSize = "default", triggerStyle,
  open, defaultOpen = false, onOpenChange, onSelect, align = "start", width = 196,
  disabled = false, id, style, menuStyle,
}: DropdownMenuProps) {
  const generatedId = useId();
  const theme = useTheme();
  const colors = theme.colors;
  const menuId = id ?? generatedId;
  const triggerId = `${menuId}-trigger`;
  const menuNodeId = `${menuId}-menu`;
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const activeOpen = open ?? internalOpen;
  const [rovingIndex, setRovingIndex] = useState(() => items.findIndex((item) => !item.disabled));
  const pendingFocusRef = useRef(false);
  const setOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const choose = (item: DropdownMenuItem, index: number) => {
    if (item.disabled) return;
    setOpen(false);
    focusNodeById(getLayoutTree(), triggerId);
    item.onSelect?.();
    onSelect?.(item, index);
  };
  const enabledIndices = () => items.map((item, index) => (item.disabled ? -1 : index)).filter((index) => index >= 0);
  const focusItem = (index: number) => {
    if (index < 0 || index >= items.length || items[index].disabled) return;
    setRovingIndex(index);
    focusNodeById(getLayoutTree(), `${menuId}-item-${index}`);
  };
  const navigate = (from: number, key: string) => {
    const enabled = enabledIndices();
    if (enabled.length === 0) return;
    let next: number;
    if (key === "Home") next = enabled[0];
    else if (key === "End") next = enabled[enabled.length - 1];
    else {
      const pos = enabled.indexOf(from);
      const step = key === "ArrowDown" ? 1 : -1;
      next = pos < 0 ? enabled[step > 0 ? 0 : enabled.length - 1] : enabled[(pos + step + enabled.length) % enabled.length];
    }
    focusItem(next);
  };
  useEffect(() => {
    if (!activeOpen || disabled) {
      pendingFocusRef.current = false;
      return;
    }
    const enabled = enabledIndices();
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
          if (event.key === "Escape" && activeOpen) { setOpen(false); return; }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const enabled = enabledIndices();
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
        <column
          id={menuNodeId}
          role="menu"
          aria-labelledby={triggerId}
          style={{
            position: "absolute",
            ...(align === "end" ? { right: 0 } : { left: 0 }),
            top: menuOffsetForSize(triggerSize),
            width,
            zIndex: 1200,
            flexDirection: "column",
            gap: 2,
            padding: 4,
            borderRadius: theme.radius.md,
            background: colors.popover,
            borderWidth: 1,
            borderColor: colors.border,
            boxShadow: "0 4px 16px rgba(0, 0, 0, 0.08)",
            ...(menuStyle ?? {}),
          }}
        >
          {items.map((item, index) => (
            <DropdownMenuItemRow
              key={index}
              id={`${menuId}-item-${index}`}
              item={item}
              tabIndex={index === rovingIndex ? 0 : -1}
              onChoose={() => choose(item, index)}
              onEscape={() => { setOpen(false); focusNodeById(getLayoutTree(), triggerId); }}
              onNavigate={(key) => navigate(index, key)}
            />
          ))}
        </column>
      ) : null}
    </column>
  );
}

// ---------------------------------------------------------------------------
// Tooltip
// ---------------------------------------------------------------------------

export interface TooltipProps {
  content: HollowChild;
  children?: HollowChild;
  disabled?: boolean;
  width?: number;
  id?: string;
  style?: Record<string, unknown>;
  contentStyle?: Record<string, unknown>;
}

/**
 * Shows a small label while the pointer hovers the trigger or it has keyboard
 * focus (Tab). Focus events do not bubble in Hollow, so a single element child
 * (for example a Button) has its onFocus/onBlur handlers wrapped; the wrapper
 * row itself tracks mouse enter/leave and is focusable for non-focusable
 * children.
 */
export function Tooltip({
  content, children, disabled = false, width = 150, id, style, contentStyle,
}: TooltipProps) {
  const generatedId = useId();
  const theme = useTheme();
  const colors = theme.colors;
  const tooltipId = id ?? generatedId;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const showFocus = () => { if (!disabled) setFocused(true); };
  const hideFocus = () => setFocused(false);
  let trigger: HollowChild = children;
  if (children && typeof children === "object" && !Array.isArray(children)) {
    const element = children as HollowElement;
    const props = element.props ?? {};
    const childFocus = props.onFocus as (() => void) | undefined;
    const childBlur = props.onBlur as (() => void) | undefined;
    trigger = {
      ...element,
      props: {
        ...props,
        onFocus: () => { childFocus?.(); showFocus(); },
        onBlur: () => { childBlur?.(); hideFocus(); },
      },
    };
  }
  const visible = !disabled && (hovered || focused);
  return (
    <row
      id={tooltipId}
      focusable={!disabled}
      tabIndex={disabled ? -1 : 0}
      onFocus={showFocus}
      onBlur={hideFocus}
      onMouseEnter={() => { if (!disabled) setHovered(true); }}
      onMouseLeave={() => setHovered(false)}
      style={{ position: "relative", flexDirection: "row", alignItems: "center", alignSelf: "flex-start", ...(style ?? {}) }}
    >
      {trigger}
      {visible && !disabled ? (
        <column
          id={`${tooltipId}-content`}
          role="tooltip"
          style={{
            position: "absolute",
            left: 0,
            top: 38,
            zIndex: 1300,
            width,
            flexDirection: "column",
            paddingX: 8,
            paddingY: 5,
            borderRadius: 6,
            background: colors.primary,
            color: colors.primaryForeground,
            boxShadow: "0 4px 12px rgba(0, 0, 0, 0.12)",
            ...(contentStyle ?? {}),
          }}
        >
          {typeof content === "string" || typeof content === "number" ? (
            <text style={{ fontSize: 11, color: colors.primaryForeground }}>{content}</text>
          ) : content}
        </column>
      ) : null}
    </row>
  );
}
