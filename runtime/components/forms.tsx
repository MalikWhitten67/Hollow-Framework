import { useId, useState } from "../hooks";
import type { HollowChild } from "../jsx-runtime";
import type { HollowNodeHandle, Ref } from "../refs";
import { useTheme } from "../styling/theme";
import { useFormControl, type FormControlSemanticProps } from "../form-context";
import { CheckMark } from "./primitives";

// ---------------------------------------------------------------------------
// Checkbox
// ---------------------------------------------------------------------------

export interface CheckboxProps extends FormControlSemanticProps {
  checked: boolean;
  /** Shows the mixed mark and reports aria-checked="mixed"; toggling reports true. */
  indeterminate?: boolean;
  onChange: (checked: boolean) => void;
  children?: HollowChild;
  disabled?: boolean;
  id?: string;
  ref?: Ref<HollowNodeHandle>;
  style?: Record<string, unknown>;
}

export function Checkbox(props: CheckboxProps) {
  const { checked, indeterminate = false, onChange, children, disabled = false, id, ref, style } = props;
  const theme = useTheme();
  const colors = theme.colors;
  const [focused, setFocused] = useState(false);
  const control = useFormControl({ ...props, id });
  const invalid = control.invalid;
  const marked = checked || indeterminate;
  const toggle = () => { if (!disabled) onChange(indeterminate ? true : !checked); };

  return (
    <row
      ref={ref}
      id={control.id}
      role="checkbox"
      name={control.name}
      aria-checked={indeterminate ? "mixed" : checked}
      aria-disabled={disabled}
      required={control.required || undefined}
      aria-required={control.ariaRequired}
      aria-invalid={control.ariaInvalid}
      aria-label={control.ariaLabel}
      aria-labelledby={control.labelledBy}
      aria-describedby={control.describedBy}
      focusable={!disabled}
      tabIndex={disabled ? -1 : 0}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); control.onBlur(); }}
      onClick={toggle}
      onKeyDown={(event: any) => {
        if (!disabled && !event.repeat && (event.key === " " || event.key === "Enter")) toggle();
      }}
      style={{
        flexDirection: "row", alignItems: "center", gap: 8, flex: "none",
        cursor: disabled ? "default" : "pointer", ...(style ?? {}),
      }}
    >
      <box
        style={{
          width: 16, height: 16, flex: "none", borderRadius: 4, borderWidth: 1,
          borderColor: invalid ? colors.destructive : focused && !disabled ? colors.ring : marked ? colors.primary : colors.input,
          background: marked ? (disabled ? "#a3a3a3" : colors.primary) : disabled ? colors.muted : colors.background,
          alignItems: "center", justifyContent: "center",
        }}
      >
        {checked
          ? <CheckMark color={colors.primaryForeground} size={2} />
          : indeterminate
            ? <box style={{ width: 8, height: 2, flex: "none", borderRadius: 1, background: colors.primaryForeground }} />
            : null}
      </box>
      {children !== undefined ? (
        <text style={{ flex: "none", fontSize: 13, color: disabled ? colors.mutedForeground : colors.foreground }}>
          {children}
        </text>
      ) : null}
    </row>
  );
}

// ---------------------------------------------------------------------------
// Switch
// ---------------------------------------------------------------------------

export interface SwitchProps extends FormControlSemanticProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children?: HollowChild;
  disabled?: boolean;
  id?: string;
  ref?: Ref<HollowNodeHandle>;
  style?: Record<string, unknown>;
}

export function Switch(props: SwitchProps) {
  const { checked, onChange, children, disabled = false, id, ref, style } = props;
  const theme = useTheme();
  const colors = theme.colors;
  const [focused, setFocused] = useState(false);
  const control = useFormControl({ ...props, id });
  const invalid = control.invalid;
  const toggle = () => { if (!disabled) onChange(!checked); };

  return (
    <row
      ref={ref}
      id={control.id}
      role="switch"
      name={control.name}
      aria-checked={checked}
      aria-disabled={disabled}
      required={control.required || undefined}
      aria-required={control.ariaRequired}
      aria-invalid={control.ariaInvalid}
      aria-label={control.ariaLabel}
      aria-labelledby={control.labelledBy}
      aria-describedby={control.describedBy}
      focusable={!disabled}
      tabIndex={disabled ? -1 : 0}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); control.onBlur(); }}
      onClick={toggle}
      onKeyDown={(event: any) => {
        if (!disabled && !event.repeat && (event.key === " " || event.key === "Enter")) toggle();
      }}
      style={{
        flexDirection: "row", alignItems: "center", gap: 9, flex: "none",
        cursor: disabled ? "default" : "pointer", ...(style ?? {}),
      }}
    >
      <box
        style={{
          flexDirection: "row", alignItems: "center", width: 40, height: 22, padding: 2,
          borderRadius: 11, borderWidth: 1,
          borderColor: invalid ? colors.destructive : focused && !disabled ? colors.ring : "transparent",
          background: checked ? (disabled ? "#a3a3a3" : colors.primary) : disabled ? "#f5f5f5" : colors.input,
          justifyContent: checked ? "flex-end" : "flex-start",
        }}
      >
        <box
          style={{
            width: 16, height: 16, borderRadius: 8, borderWidth: 1,
            background: disabled ? "#fafafa" : colors.background,
            borderColor: checked ? (disabled ? "#a3a3a3" : colors.primary) : "#d4d4d4",
          }}
        />
      </box>
      {children !== undefined ? (
        <text style={{ flex: "none", fontSize: 13, color: disabled ? colors.mutedForeground : colors.foreground }}>
          {children}
        </text>
      ) : null}
    </row>
  );
}

// ---------------------------------------------------------------------------
// RadioGroup
// ---------------------------------------------------------------------------

export interface RadioOption {
  label: HollowChild;
  value: string;
}

export interface RadioGroupProps extends FormControlSemanticProps {
  value: string;
  options: RadioOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  direction?: "row" | "column";
  id?: string;
  style?: Record<string, unknown>;
}

function RadioItem({
  option, selected, disabled, invalid, onSelect, onBlur,
}: {
  option: RadioOption; selected: boolean; disabled: boolean; invalid: boolean; onSelect: () => void; onBlur?: () => void;
}) {
  const generatedId = useId();
  const theme = useTheme();
  const colors = theme.colors;
  const [focused, setFocused] = useState(false);
  return (
    <row
      id={generatedId}
      role="radio"
      aria-checked={selected}
      aria-disabled={disabled}
      aria-invalid={invalid || undefined}
      focusable={!disabled}
      tabIndex={disabled ? -1 : 0}
      gap={8}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); onBlur?.(); }}
      onClick={disabled ? undefined : onSelect}
      onKeyDown={(event: any) => {
        if (!disabled && !event.repeat && (event.key === " " || event.key === "Enter")) onSelect();
      }}
      style={{
        flexDirection: "row", alignItems: "center", gap: 8, flex: "none",
        cursor: disabled ? "default" : "pointer",
      }}
    >
      <box
        style={{
          width: 16, height: 16, flex: "none", borderRadius: 8, borderWidth: 1,
          borderColor: invalid ? colors.destructive : focused && !disabled ? colors.ring : selected ? colors.primary : colors.input,
          background: disabled ? colors.muted : colors.background,
          alignItems: "center", justifyContent: "center",
        }}
      >
        <box
          style={{
            width: 8, height: 8, borderRadius: 4,
            background: selected ? (disabled ? "#a3a3a3" : colors.primary) : "transparent",
          }}
        />
      </box>
      <text style={{ flex: "none", fontSize: 13, color: disabled ? colors.mutedForeground : colors.foreground }}>
        {option.label}
      </text>
    </row>
  );
}

export function RadioGroup(props: RadioGroupProps) {
  const { value, options, onChange, disabled = false, direction = "column", id, style } = props;
  const control = useFormControl({ ...props, id });
  return (
    <column
      id={control.id}
      role="radiogroup"
      name={control.name}
      aria-required={control.ariaRequired}
      aria-invalid={control.ariaInvalid}
      aria-label={control.ariaLabel}
      aria-labelledby={control.labelledBy}
      aria-describedby={control.describedBy}
      style={{ flexDirection: direction, gap: direction === "row" ? 16 : 10, ...(style ?? {}) }}
    >
      {options.map((option) => (
        <RadioItem
          key={option.value}
          option={option}
          selected={option.value === value}
          disabled={disabled}
          invalid={control.invalid}
          onBlur={control.onBlur}
          onSelect={() => { if (!disabled) onChange(option.value); }}
        />
      ))}
    </column>
  );
}

// ---------------------------------------------------------------------------
// Select (floating listbox overlay)
// ---------------------------------------------------------------------------

export interface SelectOption {
  label: string;
  value: string;
  disabled?: boolean;
}

export interface SelectProps extends FormControlSemanticProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  width?: number;
  id?: string;
  ref?: Ref<HollowNodeHandle>;
  style?: Record<string, unknown>;
}

export function Select(props: SelectProps) {
  const { value, options, onChange, placeholder = "Select an option", disabled = false, width, id, ref, style } = props;
  const theme = useTheme();
  const colors = theme.colors;
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const control = useFormControl({ ...props, id });
  const invalid = control.invalid;
  const selectId = control.id;
  const selected = options.find((option) => option.value === value);

  return (
    <column style={{ position: "relative", flexDirection: "column", gap: 0, width, ...(style ?? {}) }}>
      <row
        ref={ref}
        id={selectId}
        role="combobox"
        name={control.name}
        aria-expanded={open}
        aria-disabled={disabled}
        aria-required={control.ariaRequired}
        aria-invalid={control.ariaInvalid}
        aria-label={control.ariaLabel}
        aria-labelledby={control.labelledBy}
        aria-describedby={control.describedBy}
        focusable={!disabled}
        tabIndex={disabled ? -1 : 0}
        onFocus={() => setFocused(true)}
        onBlur={() => { setFocused(false); control.onBlur(); }}
        onClick={() => { if (!disabled) setOpen(!open); }}
        onKeyDown={(event: any) => {
          if (disabled) return;
          if (event.key === "Enter" || event.key === " ") setOpen(!open);
          else if (event.key === "Escape") setOpen(false);
        }}
        style={{
          flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8,
          paddingX: 12, paddingY: 8, borderRadius: theme.radius.md, borderWidth: 1,
          borderColor: invalid ? colors.destructive : open || focused ? colors.ring : colors.input,
          background: disabled ? colors.muted : colors.background,
          cursor: disabled ? "default" : "pointer",
        }}
      >
        <text style={{ flex: 1, fontSize: 13, color: disabled ? "#a3a3a3" : selected ? colors.foreground : colors.mutedForeground }}>
          {selected?.label ?? placeholder}
        </text>
        <text style={{ fontSize: 10, color: colors.mutedForeground }}>{open ? "^" : "v"}</text>
      </row>
      {open && !disabled ? (
        <column
          id={`${selectId}-popup`}
          role="listbox"
          style={{
            position: "absolute", left: 0, right: 0, top: 40, zIndex: 1200,
            flexDirection: "column", gap: 2, padding: 4, borderRadius: theme.radius.md,
            background: colors.popover, borderWidth: 1, borderColor: colors.border,
          }}
        >
          {options.map((option) => {
            const isSelected = option.value === value;
            const isDisabled = disabled || !!option.disabled;
            return (
              <row
                key={option.value}
                id={`${selectId}-option-${option.value}`}
                role="option"
                aria-selected={isSelected}
                focusable={!isDisabled}
                tabIndex={isDisabled ? -1 : 0}
                onClick={isDisabled ? undefined : () => { onChange(option.value); setOpen(false); }}
                onKeyDown={(event: any) => {
                  if (isDisabled) return;
                  if (event.key === "Enter" || event.key === " ") { onChange(option.value); setOpen(false); }
                  else if (event.key === "Escape") setOpen(false);
                }}
                style={{
                  flexDirection: "row", alignItems: "center", gap: 6, paddingX: 8, paddingY: 7,
                  borderRadius: 6, background: isSelected ? colors.accent : "transparent",
                  cursor: isDisabled ? "default" : "pointer",
                }}
              >
                <box style={{ width: 12, height: 12, flex: "none", alignItems: "center", justifyContent: "center" }}>
                  {isSelected ? <CheckMark color={colors.foreground} size={2} /> : null}
                </box>
                <text style={{
                  flex: 1, fontSize: 13, fontWeight: isSelected ? 500 : 400,
                  color: option.disabled ? "#a3a3a3" : isSelected ? colors.accentForeground : colors.foreground,
                }}>
                  {option.label}
                </text>
              </row>
            );
          })}
        </column>
      ) : null}
    </column>
  );
}

// ---------------------------------------------------------------------------
// Slider
// ---------------------------------------------------------------------------

export interface SliderProps extends FormControlSemanticProps {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  width?: number;
  disabled?: boolean;
  ref?: Ref<HollowNodeHandle>;
  id?: string;
  style?: Record<string, unknown>;
}

export function Slider(props: SliderProps) {
  const { value, onChange, min = 0, max = 100, step = 1, width = 220, disabled = false, ref, id, style } = props;
  const theme = useTheme();
  const colors = theme.colors;
  const control = useFormControl({ ...props, id });
  const invalid = control.invalid;
  const [focused, setFocused] = useState(false);
  const clamp = (next: number) => Math.max(min, Math.min(max, Math.round(next / step) * step));
  const setFromX = (x: number) => {
    const ratio = Math.max(0, Math.min(1, x / width));
    onChange(clamp(min + ratio * (max - min)));
  };
  const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  const thumb = 16;
  const thumbLeft = Math.max(0, Math.min(width - thumb, width * ratio - thumb / 2));

  return (
    <box
      ref={ref}
      id={control.id}
      role="slider"
      name={control.name}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-disabled={disabled}
      aria-required={control.ariaRequired}
      aria-invalid={control.ariaInvalid}
      aria-label={control.ariaLabel}
      aria-labelledby={control.labelledBy}
      aria-describedby={control.describedBy}
      width={width}
      height={24}
      focusable={!disabled}
      tabIndex={disabled ? -1 : 0}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); control.onBlur(); }}
      onMouseDown={(x: number) => { if (!disabled) setFromX(x); }}
      onMouseMove={(x: number) => { if (!disabled) setFromX(x); }}
      onKeyDown={(event: any) => {
        if (disabled) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowDown") onChange(clamp(value - step));
        if (event.key === "ArrowRight" || event.key === "ArrowUp") onChange(clamp(value + step));
      }}
      style={{ position: "relative", width, height: 24, cursor: disabled ? "default" : "pointer", ...(style ?? {}) }}
    >
      <box style={{ position: "absolute", left: 0, top: 9, width, height: 6, borderRadius: 3, background: colors.muted }} />
      <box style={{
        position: "absolute", left: 0, top: 9, width: width * ratio, height: 6, borderRadius: 3,
        background: disabled ? "#a3a3a3" : colors.primary,
      }} />
      <box style={{
        position: "absolute", left: thumbLeft, top: 4, width: thumb, height: thumb, borderRadius: thumb / 2,
        borderWidth: 2, borderColor: invalid ? colors.destructive : disabled ? "#a3a3a3" : focused ? colors.ring : colors.primary,
        background: disabled ? colors.muted : colors.background,
      }} />
    </box>
  );
}

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

export interface ProgressProps {
  value: number;
  max?: number;
  label?: HollowChild;
  width?: number;
  id?: string;
  style?: Record<string, unknown>;
}

 export function Progress({ value, max = 100, label, width = 220, id, style }: ProgressProps) {
  const theme = useTheme();
  const colors = theme.colors;
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const fillWidth = Math.round(width * ratio);

  return (
    <column
      id={id}
      style={{
        width,
        flex: "none",
        flexDirection: "column",
        gap: 6,
        ...(style ?? {}),
      }}
    >
      {label !== undefined ? (
        <row
          style={{
            width,
            flex: "none",
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <text style={{ flex: "none", fontSize: 12, color: colors.foreground }}>{label}</text>
          <text style={{ flex: "none", fontSize: 12, color: colors.mutedForeground }}>
            {`${Math.round(ratio * 100)}%`}
          </text>
        </row>
      ) : null}
      <box
        style={{
          width,
          height: 8,
          flex: "none",
          borderRadius: 4,
          background: colors.muted,
          overflow: "hidden",
        }}
      >
        {fillWidth > 0 ? (
          <box
            style={{
              width: fillWidth,
              height: 8,
              flex: "none",
              borderRadius: 4,
              background: colors.primary,
            }}
          />
        ) : null}
      </box>
    </column>
  );
}


// ---------------------------------------------------------------------------
// Toggle
// ---------------------------------------------------------------------------

export interface ToggleProps {
  children?: HollowChild;
  pressed?: boolean;
  defaultPressed?: boolean;
  onPressedChange?: (pressed: boolean) => void;
  variant?: "default" | "outline";
  size?: "sm" | "default" | "lg";
  disabled?: boolean;
  id?: string;
  style?: Record<string, unknown>;
}

export function Toggle({
  children, pressed, defaultPressed = false, onPressedChange, variant = "default", size = "default",
  disabled = false, id, style,
}: ToggleProps) {
  const generatedId = useId();
  const theme = useTheme();
  const colors = theme.colors;
  const [internal, setInternal] = useState(defaultPressed);
  const [focused, setFocused] = useState(false);
  const active = pressed ?? internal;
  const sizes = {
    sm: { paddingX: 7, paddingY: 4, fontSize: 12, borderRadius: 6 },
    default: { paddingX: 9, paddingY: 6, fontSize: 13, borderRadius: 7 },
    lg: { paddingX: 12, paddingY: 8, fontSize: 14, borderRadius: 8 },
  }[size];
  const toggle = () => {
    if (disabled) return;
    const next = !active;
    if (pressed === undefined) setInternal(next);
    onPressedChange?.(next);
  };
  return (
    <box
      id={id ?? generatedId}
      role="button"
      aria-pressed={active}
      focusable={!disabled}
      tabIndex={disabled ? -1 : 0}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onClick={disabled ? undefined : toggle}
      onKeyDown={(event: any) => {
        if (!disabled && !event.repeat && (event.key === " " || event.key === "Enter")) toggle();
      }}
      style={{
        flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, flex: "none",
        borderWidth: 1, borderColor: focused && !disabled ? colors.ring : variant === "outline" ? colors.input : "transparent",
        background: active ? colors.accent : variant === "outline" ? colors.background : "transparent",
        color: disabled ? "#a3a3a3" : active ? colors.accentForeground : colors.foreground,
        fontWeight: 500, cursor: disabled ? "default" : "pointer",
        ...sizes,
        ...(style ?? {}),
      }}
    >
      {children}
    </box>
  );
}
