import { useId, useRef, useState } from "../hooks";
import type { HollowChild } from "../jsx-runtime";
import type { HollowKeyEvent } from "../keyboard";
import type { HollowNodeHandle } from "../refs";
import { useTheme } from "../styling/theme";

export type SplitDirection = "horizontal" | "vertical";

export interface SplitPaneProps {
  /**
   * "horizontal" (default) puts the panes side by side behind a vertical
   * handle; "vertical" stacks them behind a horizontal handle.
   */
  direction?: SplitDirection;
  /** Controlled size of the primary (first) pane in pixels. */
  size?: number;
  /** Initial size of the primary pane when uncontrolled. Default 240. */
  defaultSize?: number;
  /** Smallest size the primary pane can reach. Default 80. */
  minSize?: number;
  /** Largest size the primary pane can reach; the container size minus the handle and the secondary pane's minimum still apply. */
  maxSize?: number;
  /** Smallest size the secondary pane keeps. Default 80. */
  minSecondarySize?: number;
  /** Called with the clamped size whenever a drag or key press changes it. */
  onResize?: (size: number) => void;
  /** Thickness of the draggable handle in pixels. Default 6. */
  handleSize?: number;
  /** Pixels moved per arrow key press; Shift multiplies it by 4. Default 16. */
  keyboardStep?: number;
  disabled?: boolean;
  primary: HollowChild;
  secondary: HollowChild;
  primaryStyle?: Record<string, unknown>;
  secondaryStyle?: Record<string, unknown>;
  handleStyle?: Record<string, unknown>;
  style?: Record<string, unknown>;
  /** Prefix for the generated ids (`<id>-primary`, `<id>-handle`, `<id>-secondary`). */
  id?: string;
  /** Accessible name for the resize handle. Default "Resize panes". */
  handleLabel?: string;
}

interface DragSession {
  pointer: number;
  startSize: number;
  total: number | undefined;
}

/**
 * Two resizable panes with a draggable, keyboard-focusable handle between
 * them. Drag the handle, or focus it and use the arrow keys (Home/End jump to
 * the limits); nested SplitPanes give three or more resizable regions.
 *
 * ```tsx
 * <SplitPane id="editor" defaultSize={280} minSize={160} primary={<Sidebar />} secondary={<Editor />} />
 * ```
 */
export function SplitPane(props: SplitPaneProps) {
  const {
    direction = "horizontal",
    size,
    defaultSize = 240,
    minSize = 80,
    maxSize,
    minSecondarySize = 80,
    onResize,
    handleSize = 6,
    keyboardStep = 16,
    disabled = false,
    primary,
    secondary,
    primaryStyle,
    secondaryStyle,
    handleStyle,
    style,
    id,
    handleLabel = "Resize panes",
  } = props;

  const horizontal = direction !== "vertical";
  const thickness = Math.max(1, handleSize);
  const theme = useTheme();
  const colors = theme.colors;
  const generatedId = useId();
  const baseId = id ?? generatedId;
  const primaryId = baseId + "-primary";
  const handleId = baseId + "-handle";
  const secondaryId = baseId + "-secondary";

  const containerRef = useRef<HollowNodeHandle | null>(null);
  const drag = useRef<DragSession | null>(null);
  const [innerSize, setInnerSize] = useState(defaultSize);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [focused, setFocused] = useState(false);

  // Container extent along the resize axis; unknown until the first layout.
  const containerSize = (): number | undefined => {
    const rect = containerRef.current?.rect;
    if (!rect) return undefined;
    return horizontal ? rect.width : rect.height;
  };

  // Allowed range for the primary pane. `total` is the container extent when
  // known, so a drag can never push the secondary pane under its minimum.
  const bounds = (total: number | undefined) => {
    const availableMax = total !== undefined ? Math.max(0, total - thickness - minSecondarySize) : Infinity;
    const upper = Math.max(0, Math.min(maxSize ?? Infinity, availableMax));
    const lower = Math.min(Math.max(0, minSize), upper);
    return { lower, upper };
  };

  const resolve = (value: number, total?: number): number => {
    const { lower, upper } = bounds(total);
    return Math.max(lower, Math.min(upper, value));
  };

  const current = resolve(size !== undefined ? size : innerSize);
  const latest = useRef(current);
  latest.current = current;

  const { lower, upper } = bounds(containerSize());
  const ariaMax = Number.isFinite(upper) ? upper : maxSize ?? Math.max(current, lower);

  const commit = (next: number, total?: number) => {
    const clamped = resolve(next, total);
    if (Math.abs(clamped - latest.current) < 0.001) return;
    latest.current = clamped;
    if (size === undefined) setInnerSize(clamped);
    onResize?.(clamped);
  };

  const beginDrag = (local: number, abs: number | undefined) => {
    if (disabled) return;
    const total = containerSize();
    const start = resolve(latest.current, total);
    drag.current = {
      pointer: abs !== undefined ? abs : start + local,
      startSize: start,
      total,
    };
    setDragging(true);
  };

  const moveDrag = (local: number, abs: number | undefined) => {
    const session = drag.current;
    if (!session || disabled) return;
    // The handle moves with the pane, so only the absolute pointer position
    // gives a stable delta for the drag.
    const pointer = abs !== undefined ? abs : session.startSize + local;
    commit(session.startSize + (pointer - session.pointer), session.total);
  };

  const endDrag = () => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
  };

  const handleKeyDown = (event: HollowKeyEvent) => {
    if (disabled) return;
    const growKey = horizontal ? "ArrowRight" : "ArrowDown";
    const shrinkKey = horizontal ? "ArrowLeft" : "ArrowUp";
    const step = keyboardStep * (event.shiftKey ? 4 : 1);
    let next: number;
    const total = containerSize();
    const limits = bounds(total);
    const base = resolve(latest.current, total);
    if (event.key === shrinkKey) next = base - step;
    else if (event.key === growKey) next = base + step;
    else if (event.key === "Home") next = limits.lower;
    else if (event.key === "End") {
      if (!Number.isFinite(limits.upper)) return;
      next = limits.upper;
    } else return;
    commit(next, total);
  };

  const active = dragging || focused;
  const handleBackground = disabled
    ? colors.border
    : active
      ? colors.primary
      : hovered
        ? colors.mutedForeground
        : colors.border;

  const handlePointerDown = (x: number, y: number, absX?: number, absY?: number) => {
    beginDrag(horizontal ? x : y, horizontal ? absX : absY);
  };
  const handlePointerMove = (x: number, y: number, absX?: number, absY?: number) => {
    moveDrag(horizontal ? x : y, horizontal ? absX : absY);
  };

  return (
    <box
      id={id}
      ref={containerRef}
      style={{
        flexDirection: horizontal ? "row" : "column",
        alignItems: "stretch",
        ...(style ?? {}),
      }}
    >
      <box
        id={primaryId}
        style={{
          ...(primaryStyle ?? {}),
          overflow: "hidden",
          flex: "none",
          flexShrink: 0,
          ...(horizontal ? { width: current } : { height: current }),
        }}
      >
        {primary}
      </box>
      <box
        id={handleId}
        role="separator"
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-label={handleLabel}
        aria-valuenow={Math.round(current)}
        aria-valuemin={Math.round(lower)}
        aria-valuemax={Math.round(ariaMax)}
        aria-disabled={disabled}
        tabIndex={disabled ? undefined : 0}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          drag.current = null;
          setDragging(false);
        }}
        onMouseEnter={() => {
          if (!disabled) setHovered(true);
        }}
        onMouseLeave={() => setHovered(false)}
        onMouseDown={handlePointerDown}
        onMouseMove={handlePointerMove}
        onMouseUp={endDrag}
        onKeyDown={handleKeyDown}
        style={{
          ...(handleStyle ?? {}),
          flex: "none",
          flexShrink: 0,
          alignSelf: "stretch",
          ...(horizontal ? { width: thickness } : { height: thickness }),
          background: handleBackground,
          cursor: disabled ? undefined : horizontal ? "ew-resize" : "ns-resize",
        }}
      />
      <box
        id={secondaryId}
        style={{
          ...(secondaryStyle ?? {}),
          overflow: "hidden",
          flex: 1,
          ...(horizontal ? { minWidth: minSecondarySize } : { minHeight: minSecondarySize }),
        }}
      >
        {secondary}
      </box>
    </box>
  );
}
