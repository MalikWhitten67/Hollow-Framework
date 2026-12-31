/**
 * Native module / plugin escape hatch.
 *
 * Desktop and stub backends load a shared library exporting
 *   const char *hollow_plugin_invoke(const char *method, const char *args_json);
 *   void hollow_plugin_dispose(void); // optional
 * Android resolves the module name as a Java class with static
 * String method(String) or String method() instead (see HollowNative.callNative).
 */
import { initNative } from "./native";

export interface NativeModuleOptions {
  /** Module name passed to the backend; defaults to the library path. */
  name?: string;
}

export interface NativeModule {
  /** Backend handle (> 0). */
  readonly handle: number;
  readonly name: string;
  /** Calls a method with JSON-serializable arguments; returns parsed JSON or null. */
  call<T = unknown>(method: string, args?: unknown): T | null;
  /** Calls a method and returns its raw JSON string, or null. */
  callRaw(method: string, args?: unknown): string | null;
  /** Unloads the module (calls hollow_plugin_dispose when exported). */
  unload(): void;
}

/**
 * Loads a native module. Resolves null when the backend cannot load it
 * (missing file, missing hollow_plugin_invoke export, unsupported platform).
 */
export async function loadNativeModule(path: string, options: NativeModuleOptions = {}): Promise<NativeModule | null> {
  const native = await initNative();
  if (typeof native.hollow_native_module_load !== "function") return null;
  const name = options.name ?? path;
  const handle = native.hollow_native_module_load(path, options.name ?? "");
  if (!handle || handle <= 0) return null;
  const module: NativeModule = {
    handle,
    name,
    callRaw(method: string, args: unknown = {}): string | null {
      if (typeof native.hollow_native_module_call !== "function") return null;
      const raw = native.hollow_native_module_call(handle, method, JSON.stringify(args ?? {}));
      return typeof raw === "string" ? raw : raw === null || raw === undefined ? null : String(raw);
    },
    call<T = unknown>(method: string, args: unknown = {}): T | null {
      const raw = module.callRaw(method, args);
      if (raw === null) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return raw as unknown as T;
      }
    },
    unload(): void {
      try {
        native.hollow_native_module_unload?.(handle);
      } catch { /* best effort */ }
    },
  };
  return module;
}
