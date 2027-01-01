import { useEffect, useId, useRef, useState } from "../hooks";
import type { HollowChild, HollowElement } from "../jsx-runtime";
import { focusFirstInContainer, focusNodeById, getFocusedId, popFocusScope, pushFocusScope } from "../events";
import { getLayoutTree } from "../refs";
import { useTheme } from "../styling/theme";
import { Button, type ButtonSize, type ButtonVariant } from "./primitives";
import { MenuBackdrop } from "./menus";

export { DropdownMenu, ContextMenu, Menubar } from "./menus";
export type {
  MenuItem, MenuItemKind, DropdownMenuItem, DropdownMenuProps, ContextMenuProps,
  MenubarMenu, MenubarProps,
} from "./menus";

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
  /** Close on Escape (default true). */
  closeOnEscape?: boolean;
  /** ARIA role for the panel: "dialog" (default) or "alertdialog". */
  role?: "dialog" | "alertdialog";
  /** Initial focus target id inside the panel (defaults to the first focusable child). */
  initialFocus?: string;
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
  closeLabel = "Close", showCloseButton = true, closeOnBackdrop = true, closeOnEscape = true,
  role = "dialog", initialFocus, width = 340, placement = "center", id, style, panelStyle, backdropStyle,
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
    if (initialFocus && focusNodeById(nodes, initialFocus)) {
      // The caller picked an explicit initial focus target.
    } else if (!focusFirstInContainer(nodes, panelId)) {
      focusNodeById(nodes, panelId);
    }
    return () => {
      popFocusScope(panelId);
      const restore = restoreFocusRef.current;
      restoreFocusRef.current = null;
      if (restore) focusNodeById(getLayoutTree(), restore);
    };
  }, [open, panelId, initialFocus]);
  if (!open) return null;
  const close = () => {
    onOpenChange?.(false);
    onClose?.();
  };
  const handleEscape = (event: any) => {
    if (closeOnEscape && event.key === "Escape") close();
  };
  const footerContent = footer !== undefined ? footer : actions;
  const justifyContent = placement === "top" ? "flex-start" : placement === "bottom" ? "flex-end" : "center";

  return (
    <box
      id={`${dialogId}-overlay`}
      role="presentation"
      onClick={closeOnBackdrop ? close : undefined}
      onKeyDown={handleEscape}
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
        role={role}
        aria-modal="true"
        aria-labelledby={title !== undefined ? titleId : undefined}
        aria-describedby={description !== undefined ? descriptionId : undefined}
        focusable
        tabIndex={-1}
        onKeyDown={handleEscape}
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
// AlertDialog
// ---------------------------------------------------------------------------

export interface AlertDialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title?: HollowChild;
  description?: HollowChild;
  children?: HollowChild;
  /** Confirm button label (default "Continue"). */
  confirmLabel?: HollowChild;
  /** Cancel button label (default "Cancel"). */
  cancelLabel?: HollowChild;
  onConfirm?: () => void;
  /** Called when the dialog is dismissed with Escape, Cancel or (if enabled) the backdrop. */
  onCancel?: () => void;
  /** Style the confirm button as destructive. */
  destructive?: boolean;
  /** Hide the cancel button (single-action acknowledgement). Default true shows it. */
  showCancel?: boolean;
  confirmDisabled?: boolean;
  width?: number;
  placement?: "center" | "top" | "bottom";
  id?: string;
  style?: Record<string, unknown>;
  panelStyle?: Record<string, unknown>;
  backdropStyle?: Record<string, unknown>;
}

/**
 * Confirmation dialog built on Dialog: role="alertdialog", no close (X)
 * button, Escape/Cancel dismiss, initial focus on Cancel (or Confirm when the
 * cancel button is hidden) and focus restored afterwards.
 */
export function AlertDialog({
  open = false, onOpenChange, title, description, children, confirmLabel = "Continue",
  cancelLabel = "Cancel", onConfirm, onCancel, destructive = false, showCancel = true,
  confirmDisabled = false, width = 360, placement = "center", id, style, panelStyle, backdropStyle,
}: AlertDialogProps) {
  const generatedId = useId();
  const dialogId = id ?? generatedId;
  const cancel = () => {
    onOpenChange?.(false);
    onCancel?.();
  };
  const confirm = () => {
    if (confirmDisabled) return;
    onOpenChange?.(false);
    onConfirm?.();
  };
  const confirmButton = (
    <Button
      id={`${dialogId}-confirm`}
      variant={destructive ? "destructive" : "default"}
      disabled={confirmDisabled}
      onClick={confirm}
      onKeyDown={(event: any) => { if (event.key === "Escape") cancel(); }}
    >
      {confirmLabel}
    </Button>
  );
  const cancelButton = showCancel ? (
    <Button
      id={`${dialogId}-cancel`}
      variant="outline"
      onClick={cancel}
      onKeyDown={(event: any) => { if (event.key === "Escape") cancel(); }}
    >
      {cancelLabel}
    </Button>
  ) : null;
  return (
    <Dialog
      id={dialogId}
      open={open}
      role="alertdialog"
      title={title}
      description={description}
      showCloseButton={false}
      closeOnBackdrop={false}
      initialFocus={showCancel ? `${dialogId}-cancel` : `${dialogId}-confirm`}
      width={width}
      placement={placement}
      style={style}
      panelStyle={panelStyle}
      backdropStyle={backdropStyle}
      onOpenChange={(next) => { if (!next) cancel(); }}
      footer={
        <row style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {cancelButton}
          {confirmButton}
        </row>
      }
    >
      {children}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Popover
// ---------------------------------------------------------------------------

export interface PopoverTriggerState {
  open: boolean;
  toggle: () => void;
  close: () => void;
}

export interface PopoverProps {
  /**
   * Trigger element (cloned to add click/keyboard/aria wiring), a render
   * function receiving the open state + toggle/close, or plain content that is
   * wrapped in a focusable button-like row.
   */
  trigger: HollowChild | ((state: PopoverTriggerState) => HollowChild);
  children?: HollowChild | ((close: () => void) => HollowChild);
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: "start" | "end";
  side?: "bottom" | "top";
  width?: number;
  /** Gap in px between the trigger and the panel (default 8). */
  offset?: number;
  disabled?: boolean;
  closeOnOutsideClick?: boolean;
  closeOnEscape?: boolean;
  /** ARIA role for the panel (default "dialog"). */
  role?: string;
  /** Accessible label for the panel when it has no visible heading. */
  label?: string;
  id?: string;
  style?: Record<string, unknown>;
  triggerStyle?: Record<string, unknown>;
  contentStyle?: Record<string, unknown>;
}

/**
 * Non-modal floating panel anchored to a trigger. Clicking the trigger toggles
 * it, clicking outside dismisses it, and Escape closes it while the trigger or
 * any focusable panel content that handles Escape has focus.
 */
export function Popover({
  trigger, children, open, defaultOpen = false, onOpenChange, align = "start",
  side = "bottom", width = 240, offset = 8, disabled = false, closeOnOutsideClick = true,
  closeOnEscape = true, role = "dialog", label, id, style, triggerStyle, contentStyle,
}: PopoverProps) {
  const generatedId = useId();
  const theme = useTheme();
  const colors = theme.colors;
  const popoverId = id ?? generatedId;
  const contentId = `${popoverId}-content`;
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const activeOpen = (open ?? internalOpen) && !disabled;
  const setOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const toggle = () => { if (!disabled) setOpen(!activeOpen); };
  const close = () => setOpen(false);

  let triggerNode: HollowChild;
  if (typeof trigger === "function") {
    triggerNode = trigger({ open: activeOpen, toggle, close });
  } else if (trigger && typeof trigger === "object" && !Array.isArray(trigger)) {
    const element = trigger as HollowElement;
    const props = element.props ?? {};
    const originalClick = props.onClick as (() => void) | undefined;
    const originalKeyDown = props.onKeyDown as ((event: any) => void) | undefined;
    triggerNode = {
      ...element,
      props: {
        ...props,
        onClick: () => {
          originalClick?.();
          toggle();
        },
        onKeyDown: (event: any) => {
          originalKeyDown?.(event);
          if (closeOnEscape && event.key === "Escape" && activeOpen) close();
        },
        "aria-haspopup": props["aria-haspopup"] ?? role,
        "aria-expanded": activeOpen,
        "aria-controls": activeOpen ? contentId : undefined,
      },
    };
  } else {
    triggerNode = (
      <box
        id={`${popoverId}-trigger`}
        role="button"
        aria-haspopup={role}
        aria-expanded={activeOpen}
        aria-controls={activeOpen ? contentId : undefined}
        focusable={!disabled}
        tabIndex={disabled ? -1 : 0}
        onClick={disabled ? undefined : toggle}
        onKeyDown={(event: any) => {
          if (disabled) return;
          if (event.key === "Enter" || event.key === " ") toggle();
          else if (closeOnEscape && event.key === "Escape" && activeOpen) close();
        }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingX: 8,
          paddingY: 4,
          borderRadius: 6,
          ...(triggerStyle ?? {}),
        }}
      >
        {trigger}
      </box>
    );
  }

  const content = typeof children === "function" ? children(close) : children;
  // A zero-height anchor placed at the trigger's edge gives the absolutely
  // positioned panel its origin: after the trigger for side="bottom" (top:
  // offset) and before the trigger for side="top" (bottom: offset).
  const anchor = activeOpen ? (
    <box style={{ position: "relative", flexDirection: "column", height: 0, flexShrink: 0 }}>
      {closeOnOutsideClick ? (
        <MenuBackdrop id={`${popoverId}-backdrop`} onDismiss={close} />
      ) : null}
      <column
        id={contentId}
        role={role}
        aria-label={label}
        onKeyDown={(event: any) => {
          if (closeOnEscape && event.key === "Escape") close();
        }}
        style={{
          position: "absolute",
          ...(align === "end" ? { right: 0 } : { left: 0 }),
          ...(side === "top" ? { bottom: offset } : { top: offset }),
          width,
          zIndex: 1200,
          flexDirection: "column",
          gap: 8,
          padding: 12,
          borderRadius: theme.radius.md,
          background: colors.popover,
          borderWidth: 1,
          borderColor: colors.border,
          boxShadow: "0 4px 16px rgba(0, 0, 0, 0.08)",
          ...(contentStyle ?? {}),
        }}
      >
        {content}
      </column>
    </box>
  ) : null;
  return (
    <column style={{ position: "relative", flexDirection: "column", alignSelf: "flex-start", ...(style ?? {}) }}>
      {side === "top" ? anchor : null}
      {triggerNode}
      {side === "top" ? null : anchor}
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