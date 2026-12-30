import { useId, useState } from "../hooks";
import type { HollowChild, HollowElement } from "../jsx-runtime";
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
        id={`${dialogId}-panel`}
        role="dialog"
        aria-modal="true"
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
                <text style={{ fontSize: 17, fontWeight: 600, color: colors.popoverForeground }}>{title}</text>
              ) : null}
              {description !== undefined ? (
                <text style={{ fontSize: 13, color: colors.mutedForeground }}>{description}</text>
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
  onChoose,
  onEscape,
}: {
  id: string;
  item: DropdownMenuItem;
  onChoose: () => void;
  onEscape: () => void;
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
      tabIndex={item.disabled ? -1 : 0}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={item.disabled ? undefined : onChoose}
      onKeyDown={(event: any) => {
        if (item.disabled) return;
        if (event.key === "Enter" || event.key === " ") onChoose();
        else if (event.key === "Escape") onEscape();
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
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const activeOpen = open ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const choose = (item: DropdownMenuItem, index: number) => {
    if (item.disabled) return;
    setOpen(false);
    item.onSelect?.();
    onSelect?.(item, index);
  };

  return (
    <column style={{ position: "relative", flexDirection: "column", alignSelf: "flex-start", ...(style ?? {}) }}>
      <Button
        id={`${menuId}-trigger`}
        variant={triggerVariant}
        size={triggerSize}
        disabled={disabled}
        onClick={() => setOpen(!activeOpen)}
        onKeyDown={(event: any) => { if (event.key === "Escape" && activeOpen) setOpen(false); }}
        style={triggerStyle}
      >
        {triggerLabel ?? "Menu"}
      </Button>
      {activeOpen && !disabled ? (
        <column
          id={`${menuId}-menu`}
          role="menu"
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
              onChoose={() => choose(item, index)}
              onEscape={() => setOpen(false)}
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
