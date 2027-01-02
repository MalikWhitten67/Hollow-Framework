import { useEffect, useId, useImperativeHandle, useRef, useState } from "../hooks";
import { readClipboardText, writeClipboardText } from "../clipboard";
import { nextWordBoundary, previousWordBoundary } from "../text-edit";
import { measureText } from "../measure";
import { useTheme } from "../styling/theme";
import { syncSoftKeyboard } from "../platform";
import type { HollowNodeHandle, Ref } from "../refs";

/** Imperative handle exposed by TextInput and TextArea refs. */
export interface TextInputHandle extends HollowNodeHandle {
  /** Replaces the text with an empty string and notifies onChange. */
  clear(): void;
  /** Selects the whole value. */
  selectAll(): void;
  /** Sets the selection range; setSelection(n) places a collapsed caret at n. */
  setSelection(start: number, end?: number): void;
  /** Returns the current selection (collapsed at the caret when nothing is selected). */
  getSelection(): { start: number; end: number };
}

export interface TextInputProps {
  value: string;
  onChange: (value: string) => void;
  /** Called when Enter is pressed while the input is focused. */
  onSubmit?: () => void;
  /** Called when the input loses focus (after its own focused state resets). */
  onBlur?: () => void;
  placeholder?: string;
  disabled?: boolean;
  width?: number;
  id?: string;
  /** Semantic form attributes forwarded to the focusable host box. */
  name?: string;
  required?: boolean;
  invalid?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-required"?: boolean;
  "aria-invalid"?: boolean;
  /** Receives the text input's imperative handle (focus, blur, selection, clear). */
  ref?: Ref<TextInputHandle>;
  style?: Record<string, unknown>;
  /** Style overrides applied after `style` while the input is focused (e.g. a custom focus ring). */
  focusStyle?: Record<string, unknown>;
}

export function TextInput(props: TextInputProps) {
  const {
    value, onChange, onSubmit, onBlur, placeholder = "", disabled = false, width, id, ref, style, focusStyle,
    name, required = false, invalid = false,
  } = props;
  const generatedId = useId();
  const theme = useTheme();
  const colors = theme.colors;
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const [caretVisible, setCaretVisible] = useState(true);
  const [, setSelectionVersion] = useState(0);
  const refreshSelection = () => {
    setCaretVisible(true);
    setSelectionVersion(version => version + 1);
  };
  const buffer = useRef(value);
  const cursor = useRef(value.length);
  const anchor = useRef<number | null>(null);
  const history = useRef({ undo: [] as string[], redo: [] as string[] });
  const selecting = useRef(false);
  const latest = useRef({ onChange, onSubmit, onBlur });
  latest.current = { onChange, onSubmit, onBlur };
  // Internal callback ref to the focusable host box; the stable handle below
  // delegates focus/rect/id to it.
  const hostHandle = useRef<HollowNodeHandle | null>(null);
  const bindHostHandle = useRef((next: HollowNodeHandle | null) => { hostHandle.current = next; }).current;

  useEffect(() => {
    if (value !== buffer.current) {
      buffer.current = value;
      cursor.current = value.length;
      anchor.current = null;
      history.current.undo = [];
      history.current.redo = [];
      setDraft(value);
    }
  }, [value]);

  const commit = (next: string, nextCursor: number) => {
    if (next !== buffer.current) {
      history.current.undo.push(buffer.current);
      if (history.current.undo.length > 100) history.current.undo.shift();
      history.current.redo = [];
    }
    buffer.current = next;
    cursor.current = nextCursor;
    setCaretVisible(true);
    setDraft(next);
    latest.current.onChange(next);
  };

  useEffect(() => {
    if (!focused || disabled) {
      setCaretVisible(true);
      return;
    }
    setCaretVisible(true);
    const timer = setInterval(() => {
      setCaretVisible(visible => !visible);
    }, 530);
    return () => clearInterval(timer);
  }, [focused, disabled]);

  const selectedRange = () => {
    if (anchor.current === null || anchor.current === cursor.current) return null;
    return [Math.min(anchor.current, cursor.current), Math.max(anchor.current, cursor.current)] as const;
  };

  const replaceSelection = (insert: string) => {
    const text = buffer.current;
    const range = selectedRange();
    const start = range?.[0] ?? cursor.current;
    const end = range?.[1] ?? cursor.current;
    commit(text.slice(0, start) + insert + text.slice(end), start + insert.length);
    anchor.current = null;
  };

  const moveCursor = (next: number, extend: boolean) => {
    if (extend) {
      if (anchor.current === null) anchor.current = cursor.current;
    } else {
      anchor.current = null;
    }
    cursor.current = Math.max(0, Math.min(buffer.current.length, next));
    refreshSelection();
  };

  const displayValue = () => draft || placeholder;
  const positionAt = (localX: number) => {
    const text = buffer.current;
    const inset = typeof style?.paddingLeft === "number" ? style.paddingLeft : (typeof style?.paddingX === "number" ? style.paddingX : (typeof style?.padding === "number" ? style.padding : 12));
    const target = Math.max(0, localX - inset);
    const fontSize = typeof style?.fontSize === "number" ? style.fontSize : 16;
    let low = 0, high = text.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (measureText(text.slice(0, middle), fontSize) < target) low = middle + 1;
      else high = middle;
    }
    if (low > 0 && measureText(text.slice(0, low), fontSize) - target > target - measureText(text.slice(0, low - 1), fontSize)) low--;
    return low;
  };
  const selection = focused ? selectedRange() : null;
  const showingPlaceholder = draft.length === 0;

  const handle = useRef<TextInputHandle | null>(null);
  if (!handle.current) {
    const clampIndex = (position: number) => Math.max(0, Math.min(buffer.current.length, Math.round(position)));
    handle.current = {
      get type() { return hostHandle.current?.type ?? "box"; },
      get id() { return hostHandle.current?.id; },
      get path() { return hostHandle.current?.path ?? ""; },
      get rect() { return hostHandle.current?.rect ?? null; },
      focus: () => hostHandle.current?.focus() ?? false,
      blur: () => { hostHandle.current?.blur(); },
      isFocused: () => hostHandle.current?.isFocused() ?? false,
      clear: () => { anchor.current = null; commit("", 0); refreshSelection(); },
      selectAll: () => { anchor.current = 0; cursor.current = buffer.current.length; refreshSelection(); },
      setSelection: (start: number, end?: number) => {
        const from = clampIndex(start);
        const to = clampIndex(end ?? start);
        cursor.current = to;
        anchor.current = from === to ? null : from;
        refreshSelection();
      },
      getSelection: () => {
        const range = selectedRange();
        return range ? { start: range[0], end: range[1] } : { start: cursor.current, end: cursor.current };
      },
    };
  }
  useImperativeHandle(ref, () => handle.current!, []);

  return (
    <box ref={bindHostHandle} id={id ?? generatedId} role="textbox" name={name}
      required={required || undefined} aria-required={required || props["aria-required"] || undefined}
      aria-invalid={invalid || props["aria-invalid"] || undefined} aria-label={props["aria-label"]}
      aria-labelledby={props["aria-labelledby"]} aria-describedby={props["aria-describedby"]}
      focusable={!disabled} tabIndex={disabled ? -1 : 0} disabled={disabled || undefined}
      value={draft} placeholder={placeholder || undefined}
      onSetValue={(next: string) => { if (disabled) return; anchor.current = null; commit(next, next.length); refreshSelection(); }}
      onFocus={() => { setFocused(true); syncSoftKeyboard(true); }} onBlur={() => { setFocused(false); anchor.current = null; selecting.current = false; syncSoftKeyboard(false); latest.current.onBlur?.(); }}
      onMouseDown={(x: number) => { cursor.current = positionAt(x); anchor.current = null; selecting.current = true; refreshSelection(); }}
      onMouseMove={(x: number) => { if (!selecting.current) return; if (anchor.current === null) anchor.current = cursor.current; cursor.current = positionAt(x); refreshSelection(); }}
      onMouseUp={() => { selecting.current = false; }}
      onKeyDown={(event: any) => {
        if (disabled) return;
        const text = buffer.current;
        const at = Math.min(cursor.current, text.length);
        const range = selectedRange();
        const extend = !!event.shiftKey;
        const command = !!(event.ctrlKey || event.metaKey);

        if (event.key === "Enter" || event.keyCode === 13) {
          latest.current.onSubmit?.();
          return;
        }
        if (command && ["z", "Z", "y", "Y"].includes(event.key)) {
          const undo = event.key.toLowerCase() === "z" && !event.shiftKey;
          const source = undo ? history.current.undo : history.current.redo;
          const destination = undo ? history.current.redo : history.current.undo;
          const restored = source.pop();
          if (restored !== undefined) {
            destination.push(buffer.current); buffer.current = restored;
            cursor.current = restored.length; anchor.current = null;
            setDraft(restored); latest.current.onChange(restored); refreshSelection();
          }
          return;
        }
        if (command && (event.key === "c" || event.key === "C")) {
          if (range) void writeClipboardText(text.slice(range[0], range[1])).catch(() => {});
          return;
        }
        if (command && (event.key === "x" || event.key === "X")) {
          if (range) {
            const selected = text.slice(range[0], range[1]);
            void writeClipboardText(selected).then(ok => { if (ok) replaceSelection(""); }).catch(() => {});
          }
          return;
        }
        if (command && (event.key === "v" || event.key === "V")) {
          void readClipboardText().then(pasted => { if (pasted !== null) replaceSelection(pasted); }).catch(() => {});
          return;
        }
        if (command && (event.key === "a" || event.key === "A")) {
          anchor.current = 0; cursor.current = text.length; refreshSelection(); return;
        }
        if (event.key === "ArrowLeft") {
          const position = range && !extend ? range[0] : at;
          moveCursor(command ? previousWordBoundary(text, position) : position - 1, extend); return;
        }
        if (event.key === "ArrowRight") {
          const position = range && !extend ? range[1] : at;
          moveCursor(command ? nextWordBoundary(text, position) : position + 1, extend); return;
        }
        if (event.key === "Home") { moveCursor(0, extend); return; }
        if (event.key === "End") { moveCursor(text.length, extend); return; }
        if (event.key === "Backspace" || event.keyCode === 8) {
          if (range) replaceSelection("");
          else if (at > 0) { cursor.current = at; anchor.current = command ? previousWordBoundary(text, at) : at - 1; replaceSelection(""); }
          return;
        }
        if (event.key === "Delete" || event.keyCode === 46) {
          if (range) replaceSelection("");
          else if (at < text.length) { anchor.current = command ? nextWordBoundary(text, at) : at + 1; replaceSelection(""); }
        }
      }}
      onTextInput={(input: string, event: any) => {
        if (disabled || event?.ctrlKey || event?.metaKey || input === "\t" || input === "\b" || input === "\u007f" || input === "\r" || input === "\n") return;
        replaceSelection(input);
      }}
      style={{ width, paddingX: 12, paddingY: 10, borderRadius: theme.radius.md, borderWidth: focused ? 2 : 1,
        borderColor: invalid ? colors.destructive : focused ? colors.ring : colors.input, background: disabled ? colors.muted : colors.background,
        color: draft ? colors.foreground : colors.mutedForeground, cursor: "text", ...(style ?? {}), ...(focused && !disabled ? (focusStyle ?? {}) : {}) }}>
      <p
        selectionStart={selection && !showingPlaceholder ? selection[0] : undefined}
        selectionEnd={selection && !showingPlaceholder ? selection[1] : undefined}
        caretPosition={focused && !selection && caretVisible ? (showingPlaceholder ? 0 : cursor.current) : undefined}
      >{displayValue()}</p>
    </box>
  );
}
