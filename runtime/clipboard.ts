import { initNative } from "./native";

/** Write UTF-8 text to the operating system clipboard. */
export async function writeClipboardText(text: string): Promise<boolean> {
  const native = await initNative();
  return native.hollow_clipboard_set_text(text) !== 0;
}

/** Read UTF-8 text from the operating system clipboard, or null if unavailable. */
export async function readClipboardText(): Promise<string | null> {
  const native = await initNative();
  return native.hollow_clipboard_get_text();
}
