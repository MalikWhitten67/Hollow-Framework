import { useId, useState } from "../hooks";
import { focusNodeById } from "../events";
import type { HollowChild } from "../jsx-runtime";
import { getLayoutTree, type HollowNodeHandle, type Ref } from "../refs";
import { useFormControl, useFormField, type FormControlSemanticProps } from "../form-context";
import { Image } from "./Image";
import { TextInput, type TextInputHandle } from "./TextInput";
import { TextArea, type TextAreaHandle } from "./TextArea";
import { lightTheme, useTheme, type HollowTheme } from "../styling/theme";

export interface BaseProps {
  children?: HollowChild;
  style?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

export type ButtonVariant = "default" | "outline" | "secondary" | "ghost" | "destructive" | "link";
export type ButtonSize = "default" | "xs" | "sm" | "lg" | "icon" | "icon-sm" | "icon-lg";

export interface ButtonProps {
  children?: HollowChild;
  onClick?: () => void;
  disabled?: boolean;
  variant?: ButtonVariant;
  size?: ButtonSize;
  id?: string;
  /** Receives the button's host node handle (focus, blur, rect). */
  ref?: Ref<HollowNodeHandle>;
  onFocus?: () => void;
  onBlur?: () => void;
  onKeyDown?: (event: any) => void;
  style?: Record<string, unknown>;
  "aria-label"?: string;
  "aria-expanded"?: boolean;
  "aria-haspopup"?: string;
  "aria-controls"?: string;
  "aria-pressed"?: boolean | "mixed";
  "aria-describedby"?: string;
  "aria-current"?: string;
}

const BUTTON_SIZE: Record<ButtonSize, Record<string, unknown>> = {
  xs: { paddingX: 8, paddingY: 4, fontSize: 11, borderRadius: 6 },
  sm: { paddingX: 10, paddingY: 6, fontSize: 12, borderRadius: 7 },
  default: { paddingX: 14, paddingY: 8, fontSize: 13, borderRadius: 8 },
  lg: { paddingX: 18, paddingY: 10, fontSize: 14, borderRadius: 8 },
  icon: { width: 36, height: 36, paddingX: 0, paddingY: 0, fontSize: 13, borderRadius: 8 },
  "icon-sm": { width: 32, height: 32, paddingX: 0, paddingY: 0, fontSize: 12, borderRadius: 7 },
  "icon-lg": { width: 40, height: 40, paddingX: 0, paddingY: 0, fontSize: 14, borderRadius: 8 },
};

/** Returns the style object for a button variant/size (the Hollow equivalent of shadcn's buttonVariants). */
export function buttonVariants(options: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  theme?: HollowTheme;
} = {}): Record<string, unknown> {
  const { variant = "default", size = "default", theme = lightTheme } = options;
  const colors = theme.colors;
  const palette: Record<ButtonVariant, { background: string; color: string; borderColor: string }> = {
    default: { background: colors.primary, color: colors.primaryForeground, borderColor: "transparent" },
    outline: { background: colors.background, color: colors.foreground, borderColor: colors.border },
    secondary: { background: colors.secondary, color: colors.secondaryForeground, borderColor: "transparent" },
    ghost: { background: "transparent", color: colors.foreground, borderColor: "transparent" },
    destructive: { background: colors.destructive, color: colors.destructiveForeground, borderColor: "transparent" },
    link: { background: "transparent", color: colors.primary, borderColor: "transparent" },
  };
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    textAlign: "center",
    flex: "none",
    borderWidth: variant === "link" ? 0 : 1,
    fontWeight: 500,
    cursor: "pointer",
    ...BUTTON_SIZE[size],
    borderRadius: size === "xs" ? theme.radius.sm : theme.radius.md,
    ...palette[variant],
  };
}

export function Button({
  children, onClick, disabled = false, variant = "default", size = "default", id, ref, onFocus, onBlur, onKeyDown, style,
  "aria-label": ariaLabel, "aria-expanded": ariaExpanded, "aria-haspopup": ariaHasPopup,
  "aria-controls": ariaControls, "aria-pressed": ariaPressed, "aria-describedby": ariaDescribedBy,
  "aria-current": ariaCurrent,
}: ButtonProps) {
  const generatedId = useId();
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const base = buttonVariants({ variant, size, theme });
  const disabledStyle = disabled
    ? {
        background: variant === "default" ? "#e5e5e5"
          : variant === "destructive" ? "#f5c2c2"
            : variant === "secondary" ? theme.colors.secondary
              : variant === "outline" ? theme.colors.background : "transparent",
        color: variant === "destructive" ? "#b91c1c" : "#a3a3a3",
        borderColor: variant === "outline" ? theme.colors.border : "transparent",
      }
    : {};
  const focusStyle = focused && !disabled && variant !== "link"
    ? { borderColor: variant === "destructive" ? theme.colors.destructive : theme.colors.ring }
    : {};

  return (
    <box
      ref={ref}
      id={id ?? generatedId}
      role="button"
      disabled={disabled || undefined}
      aria-disabled={disabled || undefined}
      aria-label={ariaLabel}
      aria-expanded={ariaExpanded}
      aria-haspopup={ariaHasPopup}
      aria-controls={ariaControls}
      aria-pressed={ariaPressed}
      aria-describedby={ariaDescribedBy}
      aria-current={ariaCurrent}
      focusable={!disabled}
      tabIndex={disabled ? -1 : 0}
      onFocus={() => { setFocused(true); onFocus?.(); }}
      onBlur={() => { setFocused(false); onBlur?.(); }}
      onClick={disabled ? undefined : onClick}
      onKeyDown={(event: any) => {
        if (!disabled && !event.repeat && (event.key === "Enter" || event.key === " ")) onClick?.();
        onKeyDown?.(event);
      }}
      style={{
        ...base,
        cursor: disabled ? "default" : "pointer",
        ...disabledStyle,
        ...focusStyle,
        ...(style ?? {}),
      }}
    >
      {children}
    </box>
  );
}

// ---------------------------------------------------------------------------
// Badge
// ---------------------------------------------------------------------------

export type BadgeVariant = "default" | "secondary" | "destructive" | "outline";

export interface BadgeProps extends BaseProps {
  variant?: BadgeVariant;
  id?: string;
}

export function badgeVariants(options: { variant?: BadgeVariant; theme?: HollowTheme } = {}): Record<string, unknown> {
  const { variant = "default", theme = lightTheme } = options;
  const colors = theme.colors;
  const palette: Record<BadgeVariant, { background: string; color: string; borderColor: string }> = {
    default: { background: colors.primary, color: colors.primaryForeground, borderColor: "transparent" },
    secondary: { background: colors.secondary, color: colors.secondaryForeground, borderColor: "transparent" },
    destructive: { background: colors.destructive, color: colors.destructiveForeground, borderColor: "transparent" },
    outline: { background: "transparent", color: colors.foreground, borderColor: colors.border },
  };
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flex: "none",
    paddingX: 8,
    paddingY: 3,
    borderRadius: theme.radius.full,
    borderWidth: 1,
    fontSize: 11,
    fontWeight: 500,
    ...palette[variant],
  };
}

export function Badge({ children, variant = "default", id, style }: BadgeProps) {
  const theme = useTheme();
  const base = badgeVariants({ variant, theme }) as Record<string, unknown>;
  const content =
    typeof children === "string" || typeof children === "number" ? (
      <text
        style={{
          fontSize: 11,
          fontWeight: 500,
          color: base.color,
          textAlign: "center",
          flex: "none",
        }}
      >
        {children}
      </text>
    ) : (
      children
    );

  return (
    <box
      id={id}
      style={{
        ...base,
        paddingX: 12,
        paddingY: 4,
        minHeight: 22,
        ...(style ?? {}),
      }}
    >
      {content}
    </box>
  );
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

export interface CardProps extends BaseProps {
  size?: "default" | "sm";
  id?: string;
  /** Legacy boolean/px padding override; omit to use size-based spacing. */
  padding?: boolean | number;
  /** Legacy px gap override; omit to use size-based spacing. */
  gap?: number;
}

export function Card({ children, size = "default", id, padding, gap, style }: CardProps) {
  const theme = useTheme();
  const spacing = size === "sm" ? 12 : 16;
  const resolvedPadding = padding === undefined ? spacing : padding === true ? spacing : padding === false ? 0 : padding;
  const resolvedGap = gap === undefined ? spacing : gap;
  return (
    <column
      id={id}
      style={{
        flexDirection: "column",
        gap: resolvedGap,
        padding: resolvedPadding,
        borderRadius: theme.radius.xl,
        background: theme.colors.card,
        borderWidth: 1,
        borderColor: theme.colors.border,
        ...(style ?? {}),
      }}
    >
      {children}
    </column>
  );
}

export function CardHeader({ children, style }: BaseProps) {
  return <column style={{ flexDirection: "column", gap: 4, ...(style ?? {}) }}>{children}</column>;
}

export function CardTitle({ children, style }: BaseProps) {
  const theme = useTheme();
  return (
    <text style={{ fontSize: 15, fontWeight: 600, color: theme.colors.cardForeground, ...(style ?? {}) }}>
      {children}
    </text>
  );
}

export function CardDescription({ children, style }: BaseProps) {
  const theme = useTheme();
  return (
    <text style={{ fontSize: 12, color: theme.colors.mutedForeground, ...(style ?? {}) }}>
      {children}
    </text>
  );
}

export function CardAction({ children, style }: BaseProps) {
  return <row style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: "none", ...(style ?? {}) }}>{children}</row>;
}

export function CardContent({ children, style }: BaseProps) {
  return <column style={{ flexDirection: "column", gap: 10, ...(style ?? {}) }}>{children}</column>;
}

export function CardFooter({ children, style }: BaseProps) {
  const theme = useTheme();
  return (
    <row
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingTop: 12,
        borderTopWidth: 1,
        borderColor: theme.colors.border,
        ...(style ?? {}),
      }}
    >
      {children}
    </row>
  );
}

// ---------------------------------------------------------------------------
// Alert
// ---------------------------------------------------------------------------

export interface AlertProps extends BaseProps {
  variant?: "default" | "destructive";
  title?: HollowChild;
  description?: HollowChild;
  icon?: HollowChild;
  action?: HollowChild;
  id?: string;
}

export function Alert({ variant = "default", title, description, icon, action, children, id, style }: AlertProps) {
  const theme = useTheme();
  const destructive = variant === "destructive";
  const accent = destructive ? theme.colors.destructive : theme.colors.foreground;
  const descriptionColor = destructive ? "#b91c1c" : theme.colors.mutedForeground;
  const badge = destructive ? "!" : "i";
  return (
    <row
      id={id}
      role="alert"
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
        padding: 12,
        borderRadius: theme.radius.lg,
        background: theme.colors.card,
        borderWidth: 1,
        borderColor: destructive ? "#fca5a5" : theme.colors.border,
        ...(style ?? {}),
      }}
    >
      <box
        style={{
          width: 18, height: 18, flex: "none", borderRadius: 9, borderWidth: 1,
          borderColor: destructive ? "#fca5a5" : theme.colors.border,
          background: destructive ? theme.colors.card : theme.colors.muted,
          alignItems: "center", justifyContent: "center",
          fontSize: 11, fontWeight: 600, color: accent,
        }}
      >
        {icon ?? badge}
      </box>
      <column style={{ flex: 1, flexDirection: "column", gap: 2 }}>
        {title !== undefined ? (
          <text style={{ fontSize: 13, fontWeight: 600, color: accent }}>{title}</text>
        ) : null}
        {description !== undefined ? (
          <text style={{ fontSize: 12, color: descriptionColor }}>{description}</text>
        ) : null}
        {children}
      </column>
      {action !== undefined ? <box style={{ flex: "none" }}>{action}</box> : null}
    </row>
  );
}

export function AlertTitle({ children, style }: BaseProps) {
  const theme = useTheme();
  return <text style={{ fontSize: 13, fontWeight: 600, color: theme.colors.foreground, ...(style ?? {}) }}>{children}</text>;
}

export function AlertDescription({ children, style }: BaseProps) {
  const theme = useTheme();
  return <text style={{ fontSize: 12, color: theme.colors.mutedForeground, ...(style ?? {}) }}>{children}</text>;
}

// ---------------------------------------------------------------------------
// Avatar / Skeleton / Separator / Kbd / Spinner
// ---------------------------------------------------------------------------

export interface AvatarProps extends BaseProps {
  src?: string;
  alt?: string;
  fallback?: HollowChild;
  size?: number;
  id?: string;
}

export function Avatar({ src, alt = "", fallback, size = 36, id, style }: AvatarProps) {
  const theme = useTheme();
  return (
    <box
      id={id}
      style={{
        width: size,
        height: size,
        flex: "none",
        borderRadius: size / 2,
        overflow: "hidden",
        background: theme.colors.muted,
        borderWidth: 1,
        borderColor: theme.colors.border,
        alignItems: "center",
        justifyContent: "center",
        fontSize: Math.max(10, Math.round(size * 0.34)),
        fontWeight: 600,
        color: theme.colors.foreground,
        ...(style ?? {}),
      }}
    >
      {src ? <Image src={src} width={size} height={size} alt={alt} /> : fallback}
    </box>
  );
}

export function Skeleton({
  width, height = 14, radius, id, style,
}: { width?: number; height?: number; radius?: number; id?: string; style?: Record<string, unknown> }) {
  const theme = useTheme();
  return (
    <box
      id={id}
      style={{
        width, height, flex: "none", borderRadius: radius ?? theme.radius.md,
        background: theme.colors.muted, ...(style ?? {}),
      }}
    />
  );
}

export function Separator({
  orientation = "horizontal", id, style,
}: { orientation?: "horizontal" | "vertical"; id?: string; style?: Record<string, unknown> }) {
  const theme = useTheme();
  return (
    <box
      id={id}
      role="separator"
      style={{
        flex: "none",
        width: orientation === "vertical" ? 1 : undefined,
        height: orientation === "vertical" ? 20 : 1,
        alignSelf: "stretch",
        background: theme.colors.border,
        ...(style ?? {}),
      }}
    />
  );
}

export function Kbd({ children, style }: BaseProps) {
  const theme = useTheme();
  return (
    <box
      style={{
        flexDirection: "row", alignItems: "center", justifyContent: "center", flex: "none",
        paddingX: 6, paddingY: 2, borderRadius: 5, borderWidth: 1, borderColor: theme.colors.border,
        background: theme.colors.muted, fontSize: 11, fontWeight: 500, color: theme.colors.mutedForeground,
        ...(style ?? {}),
      }}
    >
      {children}
    </box>
  );
}

export function Spinner({ size = 16, style }: { size?: number; style?: Record<string, unknown> }) {
  const theme = useTheme();
  return (
    <box
      role="status"
      aria-label="Loading"
      style={{
        width: size, height: size, flex: "none", borderRadius: size / 2,
        borderWidth: 2, borderColor: theme.colors.border, background: theme.colors.muted,
        ...(style ?? {}),
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// Label / Input / Textarea
// ---------------------------------------------------------------------------

export interface LabelProps extends BaseProps {
  /** Id of the control this label focuses when clicked. Defaults to the enclosing FormField's control. */
  htmlFor?: string;
  /** Shows a destructive * marker (aria-hidden); defaults to the enclosing FormField's required flag. */
  required?: boolean;
  /** Paints the label with the destructive token; defaults to the enclosing FormField's invalid flag. */
  invalid?: boolean;
  disabled?: boolean;
  id?: string;
}

export function Label(props: LabelProps) {
  const { children, style, htmlFor, required, invalid, disabled, id } = props;
  const theme = useTheme();
  const field = useFormField();
  const colors = theme.colors;
  const controlId = htmlFor ?? field?.id;
  const isRequired = required ?? field?.required ?? false;
  const isInvalid = invalid ?? field?.invalid ?? false;
  const text = (
    <text
      id={id}
      htmlFor={controlId || undefined}
      style={{
        fontSize: 13, fontWeight: 500,
        color: disabled ? colors.mutedForeground : isInvalid ? colors.destructive : colors.foreground,
        ...(style ?? {}),
      }}
    >
      {children}
    </text>
  );
  const marker = isRequired
    ? <text aria-hidden="true" style={{ fontSize: 13, fontWeight: 500, color: colors.destructive }}>*</text>
    : null;
  // A plain label with nothing to focus stays a bare text node.
  if (!controlId && !marker) return text;
  const canFocus = !!controlId && !disabled;
  return (
    <row
      role="presentation"
      onClick={canFocus ? () => { focusNodeById(getLayoutTree(), controlId); } : undefined}
      style={{ flexDirection: "row", alignItems: "center", gap: 3, flex: "none", cursor: canFocus ? "pointer" : "default" }}
    >
      {text}
      {marker}
    </row>
  );
}

export interface InputProps extends FormControlSemanticProps {
  value: string;
  onChange: (value: string) => void;
  /** Called on Enter; inside a FormField it defaults to submitting the field's form. */
  onSubmit?: () => void;
  placeholder?: string;
  disabled?: boolean;
  width?: number;
  id?: string;
  ref?: Ref<TextInputHandle>;
  style?: Record<string, unknown>;
}

/**
 * Single-line text field styled like shadcn's Input (wraps Hollow's native TextInput).
 * Inside a FormField it takes the field's id, name, required/invalid state, aria wiring,
 * blur validation and Enter-to-submit; standalone it behaves like a plain text input.
 */
export function Input(props: InputProps) {
  const { value, onChange, onSubmit, placeholder = "", disabled = false, width, id, ref, style } = props;
  const theme = useTheme();
  const colors = theme.colors;
  const control = useFormControl({ ...props, id });
  const invalid = control.invalid;
  const submit = onSubmit ?? (control.field ? control.field.submit : undefined);
  return (
    <TextInput
      value={value}
      onChange={onChange}
      onSubmit={submit}
      placeholder={placeholder}
      disabled={disabled}
      width={width}
      id={control.id}
      ref={ref}
      name={control.name}
      required={control.required}
      invalid={invalid}
      aria-label={control.ariaLabel}
      aria-labelledby={control.labelledBy}
      aria-describedby={control.describedBy}
      aria-required={control.ariaRequired}
      aria-invalid={control.ariaInvalid}
      onBlur={control.onBlur}
      style={{
        paddingX: 12,
        paddingY: 8,
        borderRadius: theme.radius.md,
        borderWidth: 1,
        borderColor: invalid ? colors.destructive : colors.input,
        background: disabled ? colors.muted : colors.background,
        color: disabled ? "#a3a3a3" : value ? colors.foreground : colors.mutedForeground,
        fontSize: 13,
        cursor: disabled ? "default" : "text",
        ...(style ?? {}),
      }}
      focusStyle={{ borderColor: invalid ? colors.destructive : colors.ring }}
    />
  );
}

export interface TextareaProps extends FormControlSemanticProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  width?: number;
  height?: number;
  id?: string;
  ref?: Ref<TextAreaHandle>;
  style?: Record<string, unknown>;
}

/**
 * Multi-line text field styled like shadcn's Textarea (wraps Hollow's native TextArea).
 * Inside a FormField it takes the field's id, name, required/invalid state, aria wiring and
 * blur validation; Enter inserts a newline rather than submitting.
 */
export function Textarea(props: TextareaProps) {
  const { value, onChange, placeholder = "", disabled = false, width, height = 84, id, ref, style } = props;
  const theme = useTheme();
  const colors = theme.colors;
  const control = useFormControl({ ...props, id });
  const invalid = control.invalid;
  return (
    <TextArea
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      disabled={disabled}
      width={width}
      height={height}
      id={control.id}
      ref={ref}
      name={control.name}
      required={control.required}
      invalid={invalid}
      aria-label={control.ariaLabel}
      aria-labelledby={control.labelledBy}
      aria-describedby={control.describedBy}
      aria-required={control.ariaRequired}
      aria-invalid={control.ariaInvalid}
      onBlur={control.onBlur}
      style={{
        paddingX: 12,
        paddingY: 9,
        borderRadius: theme.radius.md,
        borderWidth: 1,
        borderColor: invalid ? colors.destructive : colors.input,
        background: disabled ? colors.muted : colors.background,
        color: disabled ? "#a3a3a3" : value ? colors.foreground : colors.mutedForeground,
        fontSize: 13,
        cursor: disabled ? "default" : "text",
        ...(style ?? {}),
      }}
      focusStyle={{ borderColor: invalid ? colors.destructive : colors.ring }}
    />
  );
}

/** Small check mark drawn from pixel boxes so it renders in every font/host. */
export function CheckMark({ color = "#fafafa", size = 2 }: { color?: string; size?: number }) {
  const unit = size;
  const cells: Array<[number, number]> = [[0, 5], [2, 7], [4, 9], [6, 7], [8, 4], [10, 1]];
  return (
    <box style={{ width: unit * 6, height: unit * 6, flex: "none", position: "relative" }}>
      {cells.map(([col, row], index) => (
        <box
          key={index}
          style={{
            position: "absolute", left: col * unit, top: row * unit,
            width: unit, height: unit, background: color, borderRadius: 1,
          }}
        />
      ))}
    </box>
  );
}
