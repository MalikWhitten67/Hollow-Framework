import { useId, useRef, useState } from "./hooks";
import { focusNodeById } from "./events";
import { getLayoutTree } from "./refs";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Values managed by a form: an object whose properties are the fields. */
export type FormValues = object;
/** String keys of a form's values type. */
export type FieldName<V extends FormValues> = Extract<keyof V, string>;
/** Field name -> error message. */
export type FormErrors<V extends FormValues> = Partial<Record<FieldName<V>, string>>;
/** Field name -> whether the field has been touched. */
export type FormTouched<V extends FormValues> = Partial<Record<FieldName<V>, boolean>>;

/**
 * When a field is validated:
 * - "blur" (default): when the field loses focus; after the first submit attempt every change revalidates.
 * - "change": on every value change.
 * - "submit": only on submit (or on an explicit validate() / validateField() call).
 */
export type ValidateOn = "submit" | "blur" | "change";

/** Custom field check: return an error message to fail, or nothing to pass. */
export type FieldValidator = (value: any, values: Record<string, any>) => string | null | undefined | void;

export interface NumericRule {
  value: number;
  message?: string;
}

export interface PatternRule {
  value: RegExp;
  message?: string;
}

export interface FieldRules {
  /** Label used in default messages; defaults to the field name. */
  label?: string;
  /** Required flag: `true` uses the default message, a string is a custom message. */
  required?: boolean | string;
  minLength?: number | NumericRule;
  maxLength?: number | NumericRule;
  min?: number | NumericRule;
  max?: number | NumericRule;
  pattern?: RegExp | PatternRule;
  validate?: FieldValidator | FieldValidator[];
}

export type FormRules<V extends FormValues> = Partial<Record<FieldName<V>, FieldRules>>;
/** Whole-form check (e.g. cross-field). Its errors fill fields that have no field-rule error. */
export type FormValidator<V extends FormValues> = (values: V) => FormErrors<V> | null | undefined | void;

export interface FormSubmitHelpers<V extends FormValues> {
  /** The live form API; its values are always the latest ones. */
  form: FormApi<V>;
  values: V;
  reset: (nextValues?: Partial<V>) => void;
  setValue: <K extends FieldName<V>>(name: K, value: V[K], options?: SetValueOptions) => void;
  setError: (name: FieldName<V>, message: string) => void;
  setSubmitError: (message: string | null) => void;
}

export type FormSubmitHandler<V extends FormValues> = (values: V, helpers: FormSubmitHelpers<V>) => void | Promise<void>;

export interface FormConfig<V extends FormValues> {
  initialValues: V;
  rules?: FormRules<V>;
  validate?: FormValidator<V>;
  /** Defaults to "blur". */
  validateOn?: ValidateOn;
  onSubmit?: FormSubmitHandler<V>;
}

export interface SetValueOptions {
  /** Validate this field right away, whatever the form's validateOn mode is. */
  validate?: boolean;
}

/** Props a control binding adds when spread onto an input (`<Input {...form.field("email")} />`). */
export interface FormFieldBinding<V extends FormValues, K extends FieldName<V> = FieldName<V>> {
  id: string;
  name: K;
  value: V[K];
  onChange: (value: V[K]) => void;
  onBlur: () => void;
  /** Submits the form (Enter in a single-line Input). */
  onSubmit: () => void;
  required: boolean;
  invalid: boolean;
  error?: string;
  labelId: string;
  descriptionId: string;
  messageId: string;
  "aria-required"?: true;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}

export interface FormApi<V extends FormValues> {
  /** Stable id prefix used for field, label, description and message ids. */
  readonly id: string;
  readonly values: V;
  readonly errors: FormErrors<V>;
  readonly touched: FormTouched<V>;
  /** True when any value differs from the initial (or last reset) values. */
  readonly dirty: boolean;
  /** True when the current values pass every rule (errors do not need to be shown yet). */
  readonly isValid: boolean;
  readonly isSubmitting: boolean;
  /** Number of submit attempts so far; after the first one, edits revalidate the form. */
  readonly submitCount: number;
  /** Message from the last submit handler that threw, cleared by the next submit or edit. */
  readonly submitError: string | null;
  readonly validateOn: ValidateOn;
  setValue<K extends FieldName<V>>(name: K, value: V[K], options?: SetValueOptions): void;
  setTouched(name: FieldName<V>, value?: boolean): void;
  /** Marks the field touched and validates it according to validateOn (or after a submit attempt). */
  blur(name: FieldName<V>): void;
  /** Validates one field, stores (or clears) its error and returns the message. */
  validateField(name: FieldName<V>): string | undefined;
  /** Validates every field at once, stores the errors and returns them. */
  validate(): FormErrors<V>;
  clearErrors(name?: FieldName<V>): void;
  setError(name: FieldName<V>, message: string): void;
  setSubmitError(message: string | null): void;
  /**
   * Validates every field, marks all fields touched, counts the attempt and focuses the first
   * invalid control in field order. When valid, runs the submit handler (the argument, else
   * config.onSubmit). Resolves true when the form was valid and the handler did not throw.
   */
  handleSubmit(onValid?: FormSubmitHandler<V>): Promise<boolean>;
  /** Restores initial values (or adopts nextValues as the new initial values) and clears errors/touched/submit state. */
  reset(nextValues?: Partial<V>): void;
  /** Focuses the control registered for this field (or its default control id). */
  focus(name: FieldName<V>): boolean;
  /** Default control id for a field: `<form id>-<name>`. */
  controlId(name: FieldName<V>): string;
  /** Lets FormField bind its control id to the field so focus()/submit focus the right control. */
  registerControl(name: FieldName<V>, id: string): void;
  isRequired(name: FieldName<V>): boolean;
  /** Props for a control rendered without FormField: `<Input {...form.field("email")} />`. */
  field<K extends FieldName<V>>(name: K): FormFieldBinding<V, K>;
  /** Alias for field(). */
  getFieldProps<K extends FieldName<V>>(name: K): FormFieldBinding<V, K>;
}

// ---------------------------------------------------------------------------
// Pure validation helpers
// ---------------------------------------------------------------------------

/** Empty values: null, undefined, NaN, blank strings, empty arrays and unchecked booleans (false). */
export function isEmptyFieldValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (typeof value === "number") return Number.isNaN(value);
  if (typeof value === "boolean") return value === false;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function numericRule(rule: number | NumericRule): NumericRule {
  return typeof rule === "number" ? { value: rule } : rule;
}

function patternRule(rule: RegExp | PatternRule): PatternRule {
  return rule instanceof RegExp ? { value: rule } : rule;
}

/**
 * Validates one field value against its rules. Returns the first error message or undefined.
 * Rules run in order: required, minLength, maxLength, min, max, pattern, custom validators.
 * Empty optional values skip the format rules; boolean values only take part in required.
 */
export function validateFieldValue(
  name: string,
  value: unknown,
  rules: FieldRules = {},
  values: Record<string, any> = {},
): string | undefined {
  const label = rules.label ?? name;
  const empty = isEmptyFieldValue(value);
  if (rules.required && empty) {
    return typeof rules.required === "string" ? rules.required : label + " is required";
  }
  // Booleans only take part in required; empty optional values skip the format rules
  // (custom validators still run).
  if (typeof value === "boolean") return undefined;
  if (!empty) {
    if (typeof value === "string") {
      if (rules.minLength !== undefined) {
        const rule = numericRule(rules.minLength);
        if (value.length < rule.value) return rule.message ?? label + " must be at least " + rule.value + " characters";
      }
      if (rules.maxLength !== undefined) {
        const rule = numericRule(rules.maxLength);
        if (value.length > rule.value) return rule.message ?? label + " must be at most " + rule.value + " characters";
      }
      if (rules.pattern !== undefined) {
        const rule = patternRule(rules.pattern);
        rule.value.lastIndex = 0;
        const matches = rule.value.test(value);
        rule.value.lastIndex = 0;
        if (!matches) return rule.message ?? label + " is not valid";
      }
    }
    if (typeof value === "number") {
      if (rules.min !== undefined) {
        const rule = numericRule(rules.min);
        if (value < rule.value) return rule.message ?? label + " must be at least " + rule.value;
      }
      if (rules.max !== undefined) {
        const rule = numericRule(rules.max);
        if (value > rule.value) return rule.message ?? label + " must be at most " + rule.value;
      }
    }
  }
  if (rules.validate !== undefined) {
    const checks = Array.isArray(rules.validate) ? rules.validate : [rules.validate];
    for (const check of checks) {
      const result = check(value, values);
      if (typeof result === "string" && result.length > 0) return result;
    }
  }
  return undefined;
}

/** Validates a whole values object: field rules first, then the form-level validator fills gaps. */
export function validateFormValues<V extends FormValues>(
  values: V,
  rules?: FormRules<V>,
  validate?: FormValidator<V>,
): FormErrors<V> {
  const errors: Record<string, string> = {};
  const raw = values as Record<string, any>;
  const ruleMap = (rules ?? {}) as Record<string, FieldRules | undefined>;
  const keys = new Set<string>([...Object.keys(raw), ...Object.keys(ruleMap)]);
  for (const key of keys) {
    const message = validateFieldValue(key, raw[key], ruleMap[key], raw);
    if (message) errors[key] = message;
  }
  if (validate) {
    const extra = validate(values) as Record<string, unknown> | null | undefined;
    if (extra) {
      for (const key of Object.keys(extra)) {
        const message = extra[key];
        if (typeof message === "string" && message.length > 0 && errors[key] === undefined) errors[key] = message;
      }
    }
  }
  return errors as FormErrors<V>;
}

function valueEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => Object.is(item, b[index]));
  }
  return false;
}

function valuesEqual(a: FormValues, b: FormValues): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set<string>([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) if (!valueEqual(left[key], right[key])) return false;
  return true;
}

// ---------------------------------------------------------------------------
// useForm
// ---------------------------------------------------------------------------

interface InternalFormState<V extends FormValues> {
  values: V;
  initialValues: V;
  errors: FormErrors<V>;
  touched: FormTouched<V>;
  isSubmitting: boolean;
  submitCount: number;
  submitError: string | null;
}

/**
 * Headless form state and submission helper. Every method reads the latest state, so handlers
 * captured in an earlier render (or passed to an async submit) still see fresh values.
 */
export function useForm<V extends FormValues>(config: FormConfig<V>): FormApi<V> {
  const formId = useId();
  const [state, setState] = useState<InternalFormState<V>>(() => ({
    values: { ...config.initialValues },
    initialValues: { ...config.initialValues },
    errors: {},
    touched: {},
    isSubmitting: false,
    submitCount: 0,
    submitError: null,
  }));
  const stateRef = useRef(state);
  const configRef = useRef(config);
  configRef.current = config;
  const controlsRef = useRef(new Map<string, string>());

  const commit = (next: InternalFormState<V>) => {
    stateRef.current = next;
    setState(next);
  };
  const mode = (): ValidateOn => configRef.current.validateOn ?? "blur";
  const controlId = (name: string) => formId + "-" + name.replace(/\s+/g, "-");

  const allErrors = (values: V): FormErrors<V> => {
    const cfg = configRef.current;
    return validateFormValues(values, cfg.rules, cfg.validate);
  };
  const fieldMessage = (name: string, values: V): string | undefined => {
    const cfg = configRef.current;
    const raw = values as Record<string, any>;
    const rules = (cfg.rules as Record<string, FieldRules | undefined> | undefined)?.[name];
    const message = validateFieldValue(name, raw[name], rules, raw);
    if (message) return message;
    if (cfg.validate) {
      const extra = cfg.validate(values) as Record<string, unknown> | null | undefined;
      const formMessage = extra ? extra[name] : undefined;
      if (typeof formMessage === "string" && formMessage.length > 0) return formMessage;
    }
    return undefined;
  };
  const withFieldError = (errors: FormErrors<V>, name: string, message: string | undefined): FormErrors<V> => {
    const next = { ...(errors as Record<string, string>) };
    if (message) next[name] = message; else delete next[name];
    return next as FormErrors<V>;
  };
  const isRequired = (name: FieldName<V>): boolean => {
    const rules = (configRef.current.rules as Record<string, FieldRules | undefined> | undefined)?.[name as string];
    return Boolean(rules?.required);
  };

  const setValue = <K extends FieldName<V>>(name: K, value: V[K], options?: SetValueOptions): void => {
    const prev = stateRef.current;
    const values = { ...(prev.values as Record<string, unknown>), [name as string]: value } as V;
    let errors = prev.errors;
    const hadError = (prev.errors as Record<string, string | undefined>)[name as string] !== undefined;
    if (prev.submitCount > 0) errors = allErrors(values);
    // Before the first submit, only validate on change when the mode asks for it or the field is already showing an error.
    else if (options?.validate || mode() === "change" || hadError) errors = withFieldError(errors, name as string, fieldMessage(name as string, values));
    commit({ ...prev, values, errors, submitError: null });
  };

  const setTouched = (name: FieldName<V>, value = true): void => {
    const prev = stateRef.current;
    const touched = prev.touched as Record<string, boolean | undefined>;
    if (Boolean(touched[name as string]) === value) return;
    commit({ ...prev, touched: { ...touched, [name as string]: value } as FormTouched<V> });
  };

  const validateField = (name: FieldName<V>): string | undefined => {
    const prev = stateRef.current;
    const message = fieldMessage(name as string, prev.values);
    commit({ ...prev, errors: withFieldError(prev.errors, name as string, message) });
    return message;
  };

  const blur = (name: FieldName<V>): void => {
    const prev = stateRef.current;
    const touched = prev.touched as Record<string, boolean | undefined>;
    const nextTouched = touched[name as string] ? prev.touched : { ...touched, [name as string]: true } as FormTouched<V>;
    const shouldValidate = prev.submitCount > 0 || mode() === "blur";
    const errors = shouldValidate ? withFieldError(prev.errors, name as string, fieldMessage(name as string, prev.values)) : prev.errors;
    if (nextTouched === prev.touched && errors === prev.errors) return;
    commit({ ...prev, touched: nextTouched, errors });
  };

  const validate = (): FormErrors<V> => {
    const prev = stateRef.current;
    const errors = allErrors(prev.values);
    commit({ ...prev, errors });
    return errors;
  };

  const clearErrors = (name?: FieldName<V>): void => {
    const prev = stateRef.current;
    if (name === undefined) {
      if (Object.keys(prev.errors).length === 0) return;
      commit({ ...prev, errors: {} });
      return;
    }
    if (!((name as string) in (prev.errors as Record<string, unknown>))) return;
    const next = { ...(prev.errors as Record<string, string>) };
    delete next[name as string];
    commit({ ...prev, errors: next as FormErrors<V> });
  };

  const setError = (name: FieldName<V>, message: string): void => {
    const prev = stateRef.current;
    commit({ ...prev, errors: { ...(prev.errors as Record<string, string>), [name as string]: message } as FormErrors<V> });
  };

  const setSubmitError = (message: string | null): void => {
    const prev = stateRef.current;
    if (prev.submitError === message) return;
    commit({ ...prev, submitError: message });
  };

  const focus = (name: FieldName<V>): boolean => {
    const id = controlsRef.current.get(name as string) ?? controlId(name as string);
    return focusNodeById(getLayoutTree(), id);
  };

  const reset = (nextValues?: Partial<V>): void => {
    const prev = stateRef.current;
    const base = nextValues === undefined ? prev.initialValues : ({ ...(prev.initialValues as Record<string, unknown>), ...(nextValues as Record<string, unknown>) } as V);
    commit({
      values: { ...base },
      initialValues: { ...base },
      errors: {},
      touched: {},
      isSubmitting: false,
      submitCount: 0,
      submitError: null,
    });
  };

  const registerControl = (name: FieldName<V>, id: string): void => {
    const controls = controlsRef.current;
    if (controls.get(name as string) !== id) controls.set(name as string, id);
  };

  const handleSubmit = async (onValid?: FormSubmitHandler<V>): Promise<boolean> => {
    const prev = stateRef.current;
    if (prev.isSubmitting) return false;
    const cfg = configRef.current;
    const errors = allErrors(prev.values);
    const raw = prev.values as Record<string, unknown>;
    const ruleMap = (cfg.rules ?? {}) as Record<string, unknown>;
    const touched: Record<string, boolean> = { ...(prev.touched as Record<string, boolean>) };
    for (const key of new Set<string>([...Object.keys(raw), ...Object.keys(ruleMap), ...Object.keys(prev.touched)])) touched[key] = true;
    commit({ ...prev, errors, touched: touched as FormTouched<V>, submitCount: prev.submitCount + 1, submitError: null });
    const invalidKeys = Object.keys(errors);
    if (invalidKeys.length > 0) {
      const order = [...controlsRef.current.keys()].filter((key) => invalidKeys.includes(key));
      for (const key of invalidKeys) if (!order.includes(key)) order.push(key);
      const layout = getLayoutTree();
      for (const key of order) {
        const id = controlsRef.current.get(key) ?? controlId(key);
        if (focusNodeById(layout, id)) break;
      }
      return false;
    }
    const handler = onValid ?? cfg.onSubmit;
    if (!handler) return true;
    commit({ ...stateRef.current, isSubmitting: true, submitError: null });
    try {
      await handler(stateRef.current.values, { form: api, values: stateRef.current.values, reset, setValue, setError, setSubmitError });
      commit({ ...stateRef.current, isSubmitting: false });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      commit({ ...stateRef.current, isSubmitting: false, submitError: message });
      return false;
    }
  };

  const makeField = <K extends FieldName<V>>(name: K): FormFieldBinding<V, K> => {
    const current = stateRef.current;
    const raw = current.values as Record<string, any>;
    const error = (current.errors as Record<string, string | undefined>)[name as string];
    const required = isRequired(name);
    const invalid = Boolean(error);
    const baseId = controlId(name as string);
    const messageId = baseId + "-message";
    return {
      id: baseId,
      name,
      value: raw[name as string] as V[K],
      onChange: (value: V[K]) => setValue(name, value),
      onBlur: () => blur(name),
      onSubmit: () => { void handleSubmit(); },
      required,
      invalid,
      error,
      labelId: baseId + "-label",
      descriptionId: baseId + "-description",
      messageId,
      "aria-required": required ? true : undefined,
      "aria-invalid": invalid ? true : undefined,
      "aria-describedby": error ? messageId : undefined,
    };
  };

  const api: FormApi<V> = {
    id: formId,
    values: state.values,
    errors: state.errors,
    touched: state.touched,
    dirty: !valuesEqual(state.values, state.initialValues),
    isValid: Object.keys(allErrors(state.values)).length === 0,
    isSubmitting: state.isSubmitting,
    submitCount: state.submitCount,
    submitError: state.submitError,
    validateOn: config.validateOn ?? "blur",
    setValue,
    setTouched,
    blur,
    validateField,
    validate,
    clearErrors,
    setError,
    setSubmitError,
    handleSubmit,
    reset,
    focus,
    controlId: (name) => controlId(name as string),
    registerControl,
    isRequired,
    field: makeField,
    getFieldProps: makeField,
  };
  return api;
}
