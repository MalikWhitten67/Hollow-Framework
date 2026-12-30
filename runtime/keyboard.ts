export type HollowKeyEvent = {
  type: "keydown" | "keyup";
  key: string;
  keyCode: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  repeat: boolean;
};

export type HollowTextInputEvent = {
  type: "textinput";
  text: string;
  codePoint: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
};

export type HollowInputEvent = HollowKeyEvent | HollowTextInputEvent;

export function keyNameFromVirtualKey(code: number): string {
  if (code >= 0x41 && code <= 0x5A) return String.fromCharCode(code).toLowerCase();
  if (code >= 0x30 && code <= 0x39) return String.fromCharCode(code);
  if (code >= 0x60 && code <= 0x69) return String(code - 0x60);
  if (code >= 0x70 && code <= 0x87) return `F${code - 0x6F}`;

  const names: Record<number, string> = {
    0x08: "Backspace",
    0x09: "Tab",
    0x0D: "Enter",
    0x10: "Shift",
    0x11: "Control",
    0x12: "Alt",
    0x13: "Pause",
    0x14: "CapsLock",
    0x1B: "Escape",
    0x20: " ",
    0x21: "PageUp",
    0x22: "PageDown",
    0x23: "End",
    0x24: "Home",
    0x25: "ArrowLeft",
    0x26: "ArrowUp",
    0x27: "ArrowRight",
    0x28: "ArrowDown",
    0x2D: "Insert",
    0x2E: "Delete",
    0x5B: "Meta",
    0x5C: "Meta",
    0x6A: "*",
    0x6B: "+",
    0x6D: "-",
    0x6E: ".",
    0x6F: "/",
    0xA0: "Shift",
    0xA1: "Shift",
    0xA2: "Control",
    0xA3: "Control",
    0xA4: "Alt",
    0xA5: "Alt",
  };

  return names[code] ?? "Unidentified";
}

export function createNativeInputEvent(
  type: number,
  keyCode: number,
  modifiers: number,
  repeat: number,
  codePoint: number
): HollowInputEvent | null {
  const flags = {
    shiftKey: (modifiers & 1) !== 0,
    ctrlKey: (modifiers & 2) !== 0,
    altKey: (modifiers & 4) !== 0,
    metaKey: (modifiers & 8) !== 0,
  };

  if (type === 1 || type === 2) {
    return {
      type: type === 1 ? "keydown" : "keyup",
      key: keyNameFromVirtualKey(keyCode),
      keyCode,
      ...flags,
      repeat: repeat !== 0,
    };
  }

  if (type === 3 && codePoint > 0 && codePoint <= 0x10FFFF) {
    return {
      type: "textinput",
      text: String.fromCodePoint(codePoint),
      codePoint,
      ...flags,
    };
  }

  return null;
}
