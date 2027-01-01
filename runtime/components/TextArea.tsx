import { useEffect, useId, useImperativeHandle, useRef, useState } from "../hooks";
import { readClipboardText, writeClipboardText } from "../clipboard";
import { nextWordBoundary, previousWordBoundary } from "../text-edit";
import { measureText } from "../measure";
import { useTheme } from "../styling/theme";
import { syncSoftKeyboard } from "../platform";
import type { HollowNodeHandle, Ref } from "../refs";
import type { TextInputHandle } from "./TextInput";

/** TextArea exposes the same imperative handle as TextInput. */
export type TextAreaHandle = TextInputHandle;

export interface TextAreaProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  width?: number;
  height?: number;
  id?: string;
  /** Called when the text area loses focus (after its own focused state resets). */
  onBlur?: () => void;
  /** Semantic form attributes forwarded to the focusable host box. */
  name?: string;
  required?: boolean;
  invalid?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-required"?: boolean;
  "aria-invalid"?: boolean;
  /** Receives the text area's imperative handle (focus, blur, selection, clear). */
  ref?: Ref<TextAreaHandle>;
  style?: Record<string, unknown>;
  /** Style overrides applied after `style` while the text area is focused (e.g. a custom focus ring). */
  focusStyle?: Record<string, unknown>;
}

export function TextArea(props: TextAreaProps) {
  const {
    value, onChange, placeholder = "", disabled = false, width, height = 120, id, ref, style, focusStyle,
    onBlur, name, required = false, invalid = false,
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
  const preferredColumn = useRef<number | null>(null);
  const selecting = useRef(false);
  const latest = useRef({ onChange, onBlur });
  latest.current = { onChange, onBlur };
  const hostHandle = useRef<HollowNodeHandle | null>(null);
  const bindHostHandle = useRef((next: HollowNodeHandle | null) => { hostHandle.current = next; }).current;

  useEffect(() => {
    if (value !== buffer.current) {
      buffer.current = value;
      cursor.current = value.length;
      anchor.current = null;
      history.current.undo = []; history.current.redo = []; preferredColumn.current = null;
      setDraft(value);
    }
  }, [value]);

  const commit = (next: string, nextCursor: number) => {
    if (next !== buffer.current) {
      history.current.undo.push(buffer.current);
      if (history.current.undo.length > 100) history.current.undo.shift();
      history.current.redo = [];
    }
    buffer.current = next; cursor.current = nextCursor; setCaretVisible(true); setDraft(next); latest.current.onChange(next);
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
  const range = () => anchor.current === null || anchor.current === cursor.current
    ? null : [Math.min(anchor.current, cursor.current), Math.max(anchor.current, cursor.current)] as const;
  const replace = (insert: string) => {
    const selected = range(), start = selected?.[0] ?? cursor.current, end = selected?.[1] ?? cursor.current;
    commit(buffer.current.slice(0, start) + insert + buffer.current.slice(end), start + insert.length);
    anchor.current = null;
  };
  const move = (next: number, extend: boolean) => {
    if (extend) { if (anchor.current === null) anchor.current = cursor.current; }
    else anchor.current = null;
    cursor.current = Math.max(0, Math.min(buffer.current.length, next));
    refreshSelection();
  };
  const display = () => draft || placeholder;
  const selected = focused ? range() : null;
  const showingPlaceholder = draft.length === 0;
  const positionAt = (localX: number, localY: number) => {
    const text = buffer.current;
    const lines = text.split("\n");
    const padX = typeof style?.paddingLeft === "number" ? style.paddingLeft : (typeof style?.paddingX === "number" ? style.paddingX : (typeof style?.padding === "number" ? style.padding : 10));
    const padY = typeof style?.paddingTop === "number" ? style.paddingTop : (typeof style?.paddingY === "number" ? style.paddingY : (typeof style?.padding === "number" ? style.padding : 10));
    const fontSize = typeof style?.fontSize === "number" ? style.fontSize : 16;
    const lineHeight = fontSize * 1.4;
    const lineIndex = Math.max(0, Math.min(lines.length - 1, Math.floor((localY - padY) / lineHeight)));
    const line = lines[lineIndex] ?? "";
    const target = Math.max(0, localX - padX);
    let low = 0;
    let bestDistance = Math.abs(target);
    for (let index = 1; index <= line.length; index++) {
      const distance = Math.abs(measureText(line.slice(0, index), fontSize) - target);
      if (distance < bestDistance) { low = index; bestDistance = distance; }
    }
    const lineStart = lines.slice(0, lineIndex).reduce((sum, item) => sum + item.length + 1, 0);
    return lineStart + low;
  };

  const handle = useRef<TextAreaHandle | null>(null);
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
      clear: () => { anchor.current = null; preferredColumn.current = null; commit("", 0); refreshSelection(); },
      selectAll: () => { anchor.current = 0; cursor.current = buffer.current.length; preferredColumn.current = null; refreshSelection(); },
      setSelection: (start: number, end?: number) => {
        const from = clampIndex(start);
        const to = clampIndex(end ?? start);
        cursor.current = to;
        anchor.current = from === to ? null : from;
        preferredColumn.current = null;
        refreshSelection();
      },
      getSelection: () => {
        const selectedRange = range();
        return selectedRange ? { start: selectedRange[0], end: selectedRange[1] } : { start: cursor.current, end: cursor.current };
      },
    };
  }
  useImperativeHandle(ref, () => handle.current!, []);

  return (
    <box ref={bindHostHandle} id={id ?? generatedId} role="textbox" aria-multiline="true" name={name}
      required={required || undefined} aria-required={required || props["aria-required"] || undefined}
      aria-invalid={invalid || props["aria-invalid"] || undefined} aria-label={props["aria-label"]}
      aria-labelledby={props["aria-labelledby"]} aria-describedby={props["aria-describedby"]}
      focusable={!disabled} tabIndex={disabled ? -1 : 0} disabled={disabled || undefined}
      value={draft} placeholder={placeholder || undefined}
      onSetValue={(next: string) => { if (disabled) return; anchor.current = null; preferredColumn.current = null; commit(next, next.length); refreshSelection(); }}
      onFocus={() => { setFocused(true); syncSoftKeyboard(true); }} onBlur={() => { setFocused(false); anchor.current = null; selecting.current = false; syncSoftKeyboard(false); latest.current.onBlur?.(); }}
      onMouseDown={(x: number, y: number) => { cursor.current = positionAt(x, y); anchor.current = null; preferredColumn.current = null; selecting.current = true; refreshSelection(); }}
      onMouseMove={(x: number, y: number) => { if (!selecting.current) return; if (anchor.current === null) anchor.current = cursor.current; cursor.current = positionAt(x, y); refreshSelection(); }}
      onMouseUp={() => { selecting.current = false; }}
      onKeyDown={(event: any) => {
        if (disabled) return;
        const text = buffer.current, at = cursor.current, selected = range(), extend = !!event.shiftKey;
        const command = !!(event.ctrlKey || event.metaKey);
        if (command && ["z", "Z", "y", "Y"].includes(event.key)) {
          const undo = event.key.toLowerCase() === "z" && !event.shiftKey;
          const source = undo ? history.current.undo : history.current.redo;
          const destination = undo ? history.current.redo : history.current.undo;
          const restored = source.pop();
          if (restored !== undefined) {
            destination.push(buffer.current); buffer.current = restored;
            cursor.current = restored.length; anchor.current = null; preferredColumn.current = null;
            setDraft(restored); onChange(restored); refreshSelection();
          }
          return;
        }
        if (command && (event.key === "c" || event.key === "C")) {
          if (selected) void writeClipboardText(text.slice(selected[0], selected[1])).catch(() => {});
          return;
        }
        if (command && (event.key === "x" || event.key === "X")) {
          if (selected) {
            const copied = text.slice(selected[0], selected[1]);
            void writeClipboardText(copied).then(ok => { if (ok) replace(""); }).catch(() => {});
          }
          return;
        }
        if (command && (event.key === "v" || event.key === "V")) {
          void readClipboardText().then(pasted => { if (pasted !== null) replace(pasted); }).catch(() => {});
          return;
        }
        if (command && (event.key === "a" || event.key === "A")) { anchor.current = 0; cursor.current = text.length; refreshSelection(); return; }
        if (event.key === "ArrowLeft") { const position = selected && !extend ? selected[0] : at; preferredColumn.current = null; move(command ? previousWordBoundary(text, position) : position - 1, extend); return; }
        if (event.key === "ArrowRight") { const position = selected && !extend ? selected[1] : at; preferredColumn.current = null; move(command ? nextWordBoundary(text, position) : position + 1, extend); return; }
        if (event.key === "Home") {
          preferredColumn.current = null;
          const lineStart = text.lastIndexOf("\n", at - 1) + 1;
          move(command ? 0 : lineStart, extend);
          return;
        }
        if (event.key === "End") {
          preferredColumn.current = null;
          const nextBreak = text.indexOf("\n", at);
          move(command || nextBreak < 0 ? text.length : nextBreak, extend);
          return;
        }
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          const currentStart = text.lastIndexOf("\n", Math.max(0, at - 1)) + 1;
          const currentEndIndex = text.indexOf("\n", at);
          const currentEnd = currentEndIndex < 0 ? text.length : currentEndIndex;
          if (preferredColumn.current === null) preferredColumn.current = at - currentStart;
          const column = preferredColumn.current;
          if (event.key === "ArrowUp" && currentStart > 0) {
            const previousEnd = currentStart - 1;
            const previousStart = text.lastIndexOf("\n", Math.max(0, previousEnd - 1)) + 1;
            move(Math.min(previousEnd, previousStart + column), extend);
          } else if (event.key === "ArrowDown" && currentEnd < text.length) {
            const nextStart = currentEnd + 1;
            const nextBreak = text.indexOf("\n", nextStart);
            const nextEnd = nextBreak < 0 ? text.length : nextBreak;
            move(Math.min(nextEnd, nextStart + column), extend);
          }
          return;
        }
        if (event.key === "Backspace" || event.keyCode === 8) {
          preferredColumn.current = null;
          if (selected) replace("");
          else if (at > 0) { anchor.current = command ? previousWordBoundary(text, at) : at - 1; replace(""); }
          return;
        }
        if (event.key === "Delete" || event.keyCode === 46) {
          preferredColumn.current = null;
          if (selected) replace("");
          else if (at < text.length) { anchor.current = command ? nextWordBoundary(text, at) : at + 1; replace(""); }
          return;
        }
        if (event.key === "Enter") { preferredColumn.current = null; replace("\n"); }
      }}
      onTextInput={(input: string, event: any) => {
        if (disabled || event?.ctrlKey || event?.metaKey || input === "\b" || input === "\u007f" || input === "\r" || input === "\n") return;
        replace(input);
      }}
      style={{ width, height, padding: 10, borderRadius: theme.radius.md, borderWidth: focused ? 2 : 1,
        borderColor: invalid ? colors.destructive : focused ? colors.ring : colors.input, background: disabled ? colors.muted : colors.background,
        color: draft ? colors.foreground : colors.mutedForeground, cursor: "text", overflow: "hidden", ...(style ?? {}), ...(focused && !disabled ? (focusStyle ?? {}) : {}) }}>
      <p
        selectionStart={selected && !showingPlaceholder ? selected[0] : undefined}
        selectionEnd={selected && !showingPlaceholder ? selected[1] : undefined}
        caretPosition={focused && !selected && caretVisible ? (showingPlaceholder ? 0 : cursor.current) : undefined}
        style={{ whiteSpace: "pre-wrap" }}
      >{display()}</p>
    </box>
  );
}
