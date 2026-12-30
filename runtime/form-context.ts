import { useId, useContext } from "./hooks";
import { createContext, type HollowContext } from "./jsx-runtime";
import type { FormApi, FormValues } from "./form";

// ---------------------------------------------------------------------------
// Form contexts
// ---------------------------------------------------------------------------

/** State a FormField shares with the label, description, message and controls inside it. */
export interface FormFieldContextValue {
  /** Control id for this field (the default `<form id>-<name>` unless overridden). */
  id: string;
  name: string;
  formId: string;
  labelId: string;
  descriptionId: string;
  messageId: string;
  required: boolean;
  invalid: boolean;
  /** Current error message, when the field is invalid. */
  error?: string;
  /** Space-separated ids for aria-describedby (description and/or error message). */
  describedBy?: string;
  /** Id of the rendered label, for aria-labelledby. */
  labelledBy?: string;
  /** Label text when the FormField label is a plain string. */
  label?: string;
  /** Marks the field touched and validates it per the form's validateOn mode. */
  blur: () => void;
  /** Submits the form (Enter in a single-line Input). */
  submit: () => void;
  /** Per-render bookkeeping: message rendered at most once; label/description rendered manually. */
  rendered?: { message: boolean; label?: boolean; description?: boolean };
}

/** The nearest form's API, provided by <Form form={form}>; null outside a Form. */
export const FormContext: HollowContext<FormApi<any> | null> = createContext<FormApi<any> | null>(null);

/** The nearest FormField's state; null outside a FormField. */
export const FormFieldContext: HollowContext<FormFieldContextValue | null> = createContext<FormFieldContextValue | null>(null);

/** Returns the form API provided by the nearest <Form>, or null outside one. */
export function useFormContext<V extends FormValues = FormValues>(): FormApi<V> | null {
  return useContext(FormContext) as FormApi<V> | null;
}

/** Returns the nearest FormField state, or null outside a FormField. */
export function useFormField(): FormFieldContextValue | null {
  return useContext(FormFieldContext);
}

// ---------------------------------------------------------------------------
// Shared control semantics
// ---------------------------------------------------------------------------

/** Optional semantic props every form control understands. */
export interface FormControlSemanticProps {
  /** Field name in the surrounding form; defaults to the enclosing FormField's name. */
  name?: string;
  /** Required flag; defaults to the enclosing FormField's required state. */
  required?: boolean;
  /** Invalid flag; defaults to whether the enclosing FormField has an error. */
  invalid?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

/** Resolved semantics a control spreads onto its focusable host node. */
export interface ResolvedFormControl {
  id: string;
  field: FormFieldContextValue | null;
  name: string | undefined;
  required: boolean;
  invalid: boolean;
  describedBy: string | undefined;
  labelledBy: string | undefined;
  ariaLabel: string | undefined;
  ariaRequired: true | undefined;
  ariaInvalid: true | undefined;
  /** Call from the control's onBlur: marks the field touched and validates per validateOn. */
  onBlur: () => void;
}

/**
 * Resolves id/name/required/invalid/aria props for a form control. Inside a FormField the
 * field id, name, required flag, error state and aria wiring come from the field context;
 * explicit props win, and outside a FormField the control keeps its standalone behaviour.
 */
export function useFormControl(props: FormControlSemanticProps & { id?: string }): ResolvedFormControl {
  const generatedId = useId();
  const field = useFormField();
  const form = useFormContext();
  const name = props.name ?? field?.name;
  const required = props.required ?? field?.required ?? false;
  const invalid = props.invalid ?? field?.invalid ?? false;
  // Field wiring (description and/or error message) comes first, then any explicit ids, deduplicated.
  const describedIds = [field?.describedBy, props["aria-describedby"]]
    .filter(Boolean).join(" ").split(/\s+/).filter(Boolean);
  const describedBy = describedIds.length > 0 ? Array.from(new Set(describedIds)).join(" ") : undefined;
  const labelledBy = props["aria-labelledby"] ?? field?.labelledBy;
  const ariaLabel = props["aria-label"] ?? field?.label;
  const id = field?.id ?? props.id ?? generatedId;
  const onBlur = () => {
    if (field) field.blur();
    else if (form && props.name !== undefined) (form as FormApi<any>).blur(props.name);
  };
  return {
    id, field, name, required, invalid, describedBy, labelledBy, ariaLabel,
    ariaRequired: required ? true : undefined,
    ariaInvalid: invalid ? true : undefined,
    onBlur,
  };
}
