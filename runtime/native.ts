import { getHollowHost, type HollowNative } from "./host";

/** Loads the host native binding. On Bun this is bun:ffi; under QuickJS it is C. */
export async function initNative(): Promise<HollowNative> {
  return getHollowHost().initNative();
}

/** Opens the operating system folder picker. Returns a UTF-8 absolute path. */
export async function pickNativeFolder(): Promise<string | null> {
  const host = getHollowHost();
  if (host.platform !== "win32" && host.platform !== "linux" && host.platform !== "darwin" && host.platform !== "android") {
    throw new Error("The native folder picker is currently implemented for Windows, Linux, macOS and Android.");
  }
  const native = await initNative();
  return native.hollow_pick_folder();
}

/** Native CSS engine access. Parsing, selector matching and cascade execute in C. */
export async function resetNativeCss(): Promise<void> {
  const native = await initNative();
  native.hollow_css_reset();
}
export async function addNativeStylesheet(source: string): Promise<number> {
  const native = await initNative();
  return native.hollow_css_add_stylesheet(source);
}
export async function beginNativeCssTree(nodeCount: number): Promise<boolean> {
  const native = await initNative();
  return native.hollow_css_begin_tree(nodeCount) !== 0;
}
export async function setNativeCssNode(
  index: number, parentIndex: number, tag: string, id = "", classes = "", inlineStyle = ""
): Promise<boolean> {
  const native = await initNative();
  return native.hollow_css_set_node(index, parentIndex, tag, id, classes, inlineStyle) !== 0;
}
export async function computeNativeCss(): Promise<boolean> {
  const native = await initNative();
  return native.hollow_css_compute() !== 0;
}
export async function getNativeCssProperty(nodeIndex: number, property: string): Promise<string | undefined> {
  const native = await initNative();
  return native.hollow_css_get_property(nodeIndex, property) ?? undefined;
}
export async function getNativeCssDiagnostic(): Promise<string> {
  const native = await initNative();
  return native.hollow_css_get_diagnostic();
}
