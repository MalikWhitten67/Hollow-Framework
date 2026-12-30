import { useId } from "../hooks";
import type { HollowChild } from "../jsx-runtime";
import type { FormApi, FormValues } from "../form";
import { FormContext, FormFieldContext, useFormContext, useFormField, type FormFieldContextValue } from "../form-context";
import { useTheme } from "../styling/theme";
import { Label } from "./primitives";

// ---------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------

export interface FormProps<V extends FormValues = FormValues> {
  /** The object returned by useForm(). */
  form: FormApi<V>;
  children?: HollowChild;
  id?: string;
  /** Accessible name for the form (aria-label). */
  label?: string;
  style?: Record<string, unknown>;
}

/**
 * Semantic form container: provides the form to every FormField and control inside it.
 * It renders a column with role="form"; submit with a Button calling form.handleSubmit()
 * or by pressing Enter in a single-line Input.
 */
export function Form<V extends FormValues = FormValues>({ form, children, id, label, style }: FormProps<V>) {
  const generatedId = useId();
  return (
    <FormContext.Provider value={form as unknown as FormApi<any>}>
      <column
        id={id ?? generatedId}
        role="form"
        aria-label={label}
        style={{ flexDirection: "column", alignItems: "stretch", flex: "none", gap: 16, ...(style ?? {}) }}
      >
        {children}
      </column>
    </FormContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// FormField
// ---------------------------------------------------------------------------

export interface FormFieldProps {
  /** Field name in the form values (and the key of its rules and errors). */
  name: string;
  /** Label rendered above the control; also used for aria-label when it is a string. */
  label?: HollowChild;
  /** Helper text rendered under the control and referenced by aria-describedby. */
  description?: HollowChild;
  /** Overrides the required flag derived from the field rules. */
  required?: boolean;
  /** Overrides the invalid flag derived from the field error. */
  invalid?: boolean;
  /** Render the error message automatically below the control (default true). */
  showMessage?: boolean;
  /** Overrides the default control id (`<form id>-<name>`). */
  id?: string;
  style?: Record<string, unknown>;
  children?: HollowChild;
}

/**
 * Binds one field of the surrounding Form: renders its label (with a required marker),
 * exposes the field context (id, name, required, invalid, error and aria wiring) to the
 * control inside, and renders the description and error message with role="alert".
 * Clicking the label focuses the control.
 */
export function FormField(props: FormFieldProps) {
  const { name, label, description, required, invalid, showMessage = true, id, style, children } = props;
  // FormField takes a runtime field name, so it uses the loosely typed API.
  const form = useFormContext<any>();
  if (!form) throw new Error("FormField must be rendered inside <Form form={form}>.");
  const fieldId = id ?? form.controlId(name);
  const labelId = fieldId + "-label";
  const descriptionId = fieldId + "-description";
  const messageId = fieldId + "-message";
  form.registerControl(name, fieldId);
  const rawError = (form.errors as Record<string, string | undefined>)[name];
  const isRequired = required ?? form.isRequired(name);
  const isInvalid = invalid ?? Boolean(rawError);
  const error = isInvalid ? rawError : undefined;
  const hasLabel = label !== undefined && label !== null && label !== false;
  const hasDescription = description !== undefined && description !== null && description !== false;
  // FormLabel/FormDescription rendered manually inside the field flip these flags during this
  // render, so the getters below also pick up a composed label/description.
  const rendered = { message: false, label: false, description: false };
  const context: FormFieldContextValue = {
    id: fieldId,
    name,
    formId: form.id,
    labelId,
    descriptionId,
    messageId,
    required: isRequired,
    invalid: isInvalid,
    error,
    get describedBy() {
      const ids = [hasDescription || rendered.description ? descriptionId : undefined, error ? messageId : undefined].filter(Boolean);
      return ids.length > 0 ? ids.join(" ") : undefined;
    },
    get labelledBy() {
      return hasLabel || rendered.label ? labelId : undefined;
    },
    label: typeof label === "string" ? label : undefined,
    blur: () => form.blur(name),
    submit: () => { void form.handleSubmit(); },
    rendered,
  };
  return (
    <FormFieldContext.Provider value={context}>
      <column style={{ flexDirection: "column", alignItems: "stretch", flex: "none", gap: 6, ...(style ?? {}) }}>
        {hasLabel ? (
          <Label id={labelId} htmlFor={fieldId} required={isRequired} invalid={isInvalid}>{label}</Label>
        ) : null}
        {children}
        {hasDescription ? <FormDescription>{description}</FormDescription> : null}
        {showMessage ? <FormMessage /> : null}
      </column>
    </FormFieldContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// FormLabel / FormDescription / FormMessage
// ---------------------------------------------------------------------------

export interface FormLabelProps {
  children?: HollowChild;
  /** Id of the control the label focuses; defaults to the enclosing FormField's control. */
  htmlFor?: string;
  required?: boolean;
  invalid?: boolean;
  disabled?: boolean;
  id?: string;
  style?: Record<string, unknown>;
}

/** Label wired to the enclosing FormField (htmlFor, required marker, invalid colour, click-to-focus). */
export function FormLabel({ children, htmlFor, required, invalid, disabled, id, style }: FormLabelProps) {
  const field = useFormField();
  if (field?.rendered) field.rendered.label = true;
  return (
    <Label
      id={id ?? field?.labelId}
      htmlFor={htmlFor ?? field?.id}
      required={required ?? field?.required}
      invalid={invalid ?? field?.invalid}
      disabled={disabled}
      style={style}
    >
      {children}
    </Label>
  );
}

export interface FormDescriptionProps {
  children?: HollowChild;
  id?: string;
  style?: Record<string, unknown>;
}

/** Muted helper text for the enclosing FormField; uses the field's description id. */
export function FormDescription({ children, id, style }: FormDescriptionProps) {
  const field = useFormField();
  const theme = useTheme();
  if (children === undefined || children === null || children === false) return null;
  if (field?.rendered) field.rendered.description = true;
  return (
    <text id={id ?? field?.descriptionId} style={{ fontSize: 12, color: theme.colors.mutedForeground, ...(style ?? {}) }}>
      {children}
    </text>
  );
}

export interface FormMessageProps {
  /** Shown when the field has no error; omitted -> nothing renders while the field is valid. */
  children?: HollowChild;
  id?: string;
  style?: Record<string, unknown>;
}

/**
 * Destructive error message (role="alert") for the enclosing FormField. FormField already
 * places one below the control; add your own only with showMessage={false} to choose the spot.
 * A message is rendered at most once per field render.
 */
export function FormMessage({ children, id, style }: FormMessageProps) {
  const field = useFormField();
  const theme = useTheme();
  if (field?.rendered) {
    if (field.rendered.message) return null;
    field.rendered.message = true;
  }
  const message = field?.error;
  if (!message && (children === undefined || children === null || children === false)) return null;
  return (
    <text id={id ?? field?.messageId} role="alert" style={{ fontSize: 12, color: theme.colors.destructive, ...(style ?? {}) }}>
      {message ?? children}
    </text>
  );
}
