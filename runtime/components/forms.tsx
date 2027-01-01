import { useEffect, useId, useRef, useState } from "../hooks";
import type { HollowChild } from "../jsx-runtime";
import { focusNodeById } from "../events";
import { getLayoutTree, type HollowNodeHandle, type Ref } from "../refs";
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
  id, option, selected, disabled, invalid, tabIndex, onSelect, onBlur, onNavigate,
}: {
  id: string; option: RadioOption; selected: boolean; disabled: boolean; invalid: boolean; tabIndex: number;
  onSelect: () => void; onBlur?: () => void; onNavigate: (key: string) => void;
}) {
  const theme = useTheme();
  const colors = theme.colors;
  const [focused, setFocused] = useState(false);
  return (
    <row
      id={id}
      role="radio"
      aria-checked={selected}
      aria-disabled={disabled}
      aria-invalid={invalid || undefined}
      focusable={!disabled}
      tabIndex={disabled ? -1 : tabIndex}
      gap={8}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); onBlur?.(); }}
      onClick={disabled ? undefined : onSelect}
      onKeyDown={(event: any) => {
        if (disabled) return;
        if (!event.repeat && (event.key === " " || event.key === "Enter")) onSelect();
        else if (event.key === "ArrowDown" || event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "ArrowLeft" || event.key === "Home" || event.key === "End") onNavigate(event.key);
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
  const optionId = (index: number) => `${control.id}-option-${index}`;
  const selectedIndex = options.findIndex((option) => option.value === value);
  const hasSelection = selectedIndex >= 0 && !disabled;
  const rovingIndex = disabled ? -1 : hasSelection ? selectedIndex : 0;
  const navigate = (from: number, key: string) => {
    if (disabled || options.length === 0) return;
    let next: number;
    if (key === "Home") next = 0;
    else if (key === "End") next = options.length - 1;
    else {
      const step = key === "ArrowDown" || key === "ArrowRight" ? 1 : -1;
      next = (from + step + options.length) % options.length;
    }
    if (next !== selectedIndex) onChange(options[next].value);
    focusNodeById(getLayoutTree(), optionId(next));
  };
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
      aria-orientation={direction === "row" ? "horizontal" : "vertical"}
      style={{ flexDirection: direction, gap: direction === "row" ? 16 : 10, ...(style ?? {}) }}
    >
      {options.map((option, index) => (
        <RadioItem
          key={option.value}
          id={optionId(index)}
          option={option}
          selected={option.value === value}
          disabled={disabled}
          invalid={control.invalid}
          tabIndex={index === rovingIndex ? 0 : -1}
          onBlur={control.onBlur}
          onSelect={() => { if (!disabled) onChange(option.value); }}
          onNavigate={(key) => navigate(index, key)}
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
  const popupId = `${selectId}-popup`;
  const optionDomId = (index: number) => `${selectId}-option-${options[index].value}`;
  const firstEnabledIndex = options.findIndex((option) => !option.disabled);
  const lastEnabledIndex = (() => {
    for (let i = options.length - 1; i >= 0; i--) if (!options[i].disabled) return i;
    return -1;
  })();
  const selectedIndex = options.findIndex((option) => option.value === value && !option.disabled);
  const [activeIndex, setActiveIndex] = useState(selectedIndex >= 0 ? selectedIndex : firstEnabledIndex);
  const pendingFocusRef = useRef<{ index: number } | null>(null);
  const focusOption = (index: number) => {
    if (index < 0 || index >= options.length || options[index].disabled) return;
    setActiveIndex(index);
    focusNodeById(getLayoutTree(), optionDomId(index));
  };
  const navigate = (from: number, key: string) => {
    const enabled = options.map((option, index) => (option.disabled ? -1 : index)).filter((index) => index >= 0);
    if (enabled.length === 0) return;
    let next: number;
    if (key === "Home") next = enabled[0];
    else if (key === "End") next = enabled[enabled.length - 1];
    else {
      const pos = enabled.indexOf(from);
      const step = key === "ArrowDown" || key === "ArrowRight" ? 1 : -1;
      next = pos < 0 ? enabled[step > 0 ? 0 : enabled.length - 1] : enabled[(pos + step + enabled.length) % enabled.length];
    }
    focusOption(next);
  };
  useEffect(() => {
    if (!open || disabled) return;
    const target = selectedIndex >= 0 ? selectedIndex : firstEnabledIndex;
    if (target >= 0) setActiveIndex(target);
    const pending = pendingFocusRef.current;
    pendingFocusRef.current = null;
    if (pending) focusNodeById(getLayoutTree(), optionDomId(pending.index));
  }, [open, disabled]);

  return (
    <column style={{ position: "relative", flexDirection: "column", gap: 0, width, ...(style ?? {}) }}>
      <row
        ref={ref}
        id={selectId}
        role="combobox"
        name={control.name}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? popupId : undefined}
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
          else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            if (!open) {
              const target = selectedIndex >= 0 ? selectedIndex : (event.key === "ArrowDown" ? firstEnabledIndex : lastEnabledIndex);
              pendingFocusRef.current = target >= 0 ? { index: target } : null;
              setOpen(true);
            } else {
              navigate(activeIndex, event.key);
            }
          } else if (open && (event.key === "Home" || event.key === "End")) {
            navigate(activeIndex, event.key);
          }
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
          id={popupId}
          role="listbox"
          style={{
            position: "absolute", left: 0, right: 0, top: 40, zIndex: 1200,
            flexDirection: "column", gap: 2, padding: 4, borderRadius: theme.radius.md,
            background: colors.popover, borderWidth: 1, borderColor: colors.border,
          }}
        >
          {options.map((option, index) => {
            const isSelected = option.value === value;
            const isDisabled = disabled || !!option.disabled;
            return (
              <row
                key={option.value}
                id={optionDomId(index)}
                role="option"
                aria-selected={isSelected}
                aria-disabled={isDisabled || undefined}
                focusable={!isDisabled}
                tabIndex={isDisabled ? -1 : index === activeIndex ? 0 : -1}
                onFocus={() => { if (!isDisabled) setActiveIndex(index); }}
                onClick={isDisabled ? undefined : () => { onChange(option.value); setOpen(false); focusNodeById(getLayoutTree(), selectId); }}
                onKeyDown={(event: any) => {
                  if (isDisabled) return;
                  if (event.key === "Enter" || event.key === " ") { onChange(option.value); setOpen(false); focusNodeById(getLayoutTree(), selectId); }
                  else if (event.key === "Escape") { setOpen(false); focusNodeById(getLayoutTree(), selectId); }
                  else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") navigate(index, event.key);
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
      aria-orientation="horizontal"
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
        else if (event.key === "ArrowRight" || event.key === "ArrowUp") onChange(clamp(value + step));
        else if (event.key === "PageDown") onChange(clamp(value - step * 10));
        else if (event.key === "PageUp") onChange(clamp(value + step * 10));
        else if (event.key === "Home") onChange(clamp(min));
        else if (event.key === "End") onChange(clamp(max));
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
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.max(0, Math.min(max, value))}
      aria-label={typeof label === "string" ? label : undefined}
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
      aria-disabled={disabled || undefined}
      disabled={disabled || undefined}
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
