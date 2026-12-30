import { afterEach, describe, expect, test } from "bun:test";
import { resetComponentInstances } from "../runtime/component";
import { clearDiagnostics, getDiagnostics } from "../runtime/devtools";
import { setHollowHost, type HollowStorageBackend } from "../runtime/host";
import { beginRender, commitRender, flushEffects, setRenderScheduler } from "../runtime/hooks";
import type { HollowChild } from "../runtime/jsx-runtime";
import { setMeasureFn } from "../runtime/measure";
import { resetHostRefs } from "../runtime/refs";
import { render } from "../runtime/renderer";
import { resetScrollContainers, setContentHeight, setScrollY, setViewport } from "../runtime/scroll";
import {
  STORAGE_FORMAT_VERSION,
  createMemoryStorageBackend,
  createSettings,
  createStorage,
  getStorage,
  storage as defaultStorage,
  useSetting,
  useStoredState,
  type HollowSettings,
  type HollowStorage,
  type SettingsSchema,
  type StoredStateOptions,
  type StoredStateSetter,
} from "../runtime/api";

setRenderScheduler(() => {});

function installStubHost(storageBackend?: HollowStorageBackend) {
  setMeasureFn((text, fontSize) => text.length * fontSize * 0.6);
  setHollowHost({
    name: "test",
    platform: "linux",
    initNative: () => { throw new Error("native backend is not available in unit tests"); },
    setTimeout: () => 0,
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 1000,
    storage: storageBackend,
  });
}

installStubHost();

afterEach(() => {
  resetComponentInstances();
  try { flushEffects(); } catch { /* cleanups must not mask the test result */ }
  resetHostRefs();
  resetScrollContainers();
  setScrollY(0);
  setViewport(0);
  setContentHeight(0);
  setRenderScheduler(() => {});
  clearDiagnostics();
  probe = null;
  probeRenders = 0;
  installStubHost();
});

function storageDiagnostics() {
  return getDiagnostics().filter((entry) => entry.source === "storage");
}

interface FakeBackend {
  backend: HollowStorageBackend;
  docs: Map<string, string>;
  state: { writes: number; failWrites: boolean; throwOnWrite: boolean; throwOnRead: boolean; removeCalls: number };
}

function createFakeBackend(options: { persistent?: boolean; failWrites?: boolean; throwOnWrite?: boolean; throwOnRead?: boolean } = {}): FakeBackend {
  const docs = new Map<string, string>();
  const state = {
    writes: 0,
    failWrites: options.failWrites === true,
    throwOnWrite: options.throwOnWrite === true,
    throwOnRead: options.throwOnRead === true,
    removeCalls: 0,
  };
  const backend: HollowStorageBackend = {
    persistent: options.persistent !== false,
    location: "fake://store",
    read(namespace) {
      if (state.throwOnRead) throw new Error("disk offline");
      return docs.get(namespace) ?? null;
    },
    write(namespace, contents) {
      state.writes += 1;
      if (state.throwOnWrite) throw new Error("disk full");
      if (state.failWrites) return false;
      docs.set(namespace, contents);
      return true;
    },
    remove(namespace) {
      state.removeCalls += 1;
      docs.delete(namespace);
    },
  };
  return { backend, docs, state };
}

// ---------------------------------------------------------------------------
// Probe component + render harness for the hooks
// ---------------------------------------------------------------------------

let probe: { value: any; set: StoredStateSetter<any> } | null = null;
let probeRenders = 0;

function Probe(props: { storageKey: string; fallback: any; options?: StoredStateOptions<any> }) {
  const [value, setValue] = useStoredState<any>(props.storageKey, props.fallback, props.options);
  probe = { value, set: setValue };
  probeRenders += 1;
  return <box id="probe" />;
}

let settingProbe: { value: any; set: StoredStateSetter<any> } | null = null;

function SettingProbe(props: { settings: HollowSettings<any>; name: string }) {
  const [value, setValue] = useSetting(props.settings, props.name);
  settingProbe = { value, set: setValue };
  return <box id="setting-probe" />;
}

function mount(element: HollowChild) {
  beginRender();
  const tree = render(element);
  commitRender();
  return tree;
}

// ---------------------------------------------------------------------------
// Core storage
// ---------------------------------------------------------------------------

describe("storage instances", () => {
  test("store JSON values, clone them, and support get/has/keys/all/remove/clear", () => {
    const backend = createMemoryStorageBackend();
    const store = createStorage({ namespace: "unit", backend });
    expect(store.namespace).toBe("unit");
    expect(store.persistent).toBe(false);
    expect(store.location).toBeUndefined();
    expect(store.get("missing")).toBeUndefined();
    expect(store.get("missing", 7)).toBe(7);

    expect(store.set("theme", "dark")).toBe(true);
    expect(store.set("user", { name: "Ada", tags: ["a"], count: 2 })).toBe(true);
    expect(store.has("theme")).toBe(true);
    expect(store.has("user")).toBe(true);
    expect(store.keys()).toEqual(["theme", "user"]);
    const all = store.all();
    expect(Object.getPrototypeOf(all)).toBeNull();
    expect({ ...all }).toEqual({ theme: "dark", user: { name: "Ada", tags: ["a"], count: 2 } });

    // Reads and writes are clones: mutating either side never leaks into the store.
    const read = store.get<{ name: string; tags: string[] }>("user")!;
    read.tags.push("b");
    expect(store.get("user")).toEqual({ name: "Ada", tags: ["a"], count: 2 });
    const input = { name: "Grace", tags: ["x"] };
    store.set("other", input);
    input.tags.push("y");
    expect(store.get("other")).toEqual({ name: "Grace", tags: ["x"] });

    // JSON-only value types survive unchanged.
    store.set("flag", true);
    store.set("nothing", null);
    store.set("list", [1, "two", false, null]);
    expect(store.get("flag")).toBe(true);
    expect(store.get("nothing")).toBeNull();
    expect(store.get("list")).toEqual([1, "two", false, null]);

    // undefined removes; missing removes are harmless no-ops.
    store.set("theme", undefined);
    expect(store.has("theme")).toBe(false);
    expect(store.remove("theme")).toBe(true);
    expect(store.set("temp", 1)).toBe(true);
    expect(store.remove("temp")).toBe(true);
    expect(store.has("temp")).toBe(false);

    expect(store.clear()).toBe(true);
    expect(store.keys()).toEqual([]);
    expect(store.get("user")).toBeUndefined();
    expect(store.clear()).toBe(true);
  });

  test("throws TypeError for values JSON cannot represent and leaves the store untouched", () => {
    const store = createStorage({ namespace: "types", backend: createMemoryStorageBackend() });
    store.set("keep", 1);
    expect(() => store.set("fn", () => 1)).toThrow(TypeError);
    expect(() => store.set("sym", Symbol("s"))).toThrow(TypeError);
    expect(() => store.set("big", BigInt(10))).toThrow(TypeError);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => store.set("cyclic", cyclic)).toThrow(TypeError);
    expect(() => store.set("fn", () => 1)).toThrow(/not JSON-serializable/);
    expect(store.keys()).toEqual(["keep"]);
  });

  test("round-trips through the versioned document format and caches instances per backend + namespace", () => {
    const backend = createMemoryStorageBackend();
    const first = createStorage({ namespace: "docs", backend });
    expect(createStorage({ namespace: "docs", backend })).toBe(first);
    expect(createStorage({ namespace: "other", backend })).not.toBe(first);
    expect(createStorage({ namespace: "docs", backend })).toBe(first);

    first.set("count", 3);
    first.set("nested", { ok: true, list: [1, "two", null] });
    const raw = backend.snapshot()["docs"];
    const parsed = JSON.parse(raw);
    expect(parsed.version).toBe(STORAGE_FORMAT_VERSION);
    expect(Object.keys(parsed)).toEqual(["version", "values"]);
    expect(parsed.values).toEqual({ count: 3, nested: { ok: true, list: [1, "two", null] } });

    const second = createStorage({ namespace: "docs", backend: createMemoryStorageBackend(backend.snapshot()) });
    expect(second).not.toBe(first);
    expect(second.get("count")).toBe(3);
    expect(second.get("nested")).toEqual({ ok: true, list: [1, "two", null] });
    second.set("count", 4);
    expect(first.get("count")).toBe(3);
    expect(second.get("count")).toBe(4);
  });

  test("explicit null backend gives an isolated in-memory store; omitted backend uses the host", () => {
    const a = createStorage({ backend: null });
    const b = createStorage({ backend: null });
    expect(a).not.toBe(b);
    expect(a.persistent).toBe(false);
    a.set("x", 1);
    expect(a.has("x")).toBe(true);
    expect(b.has("x")).toBe(false);

    // Without a host storage backend every caller shares one fallback per namespace.
    installStubHost();
    const sharedA = getStorage("shared-fallback");
    const sharedB = createStorage({ namespace: "shared-fallback" });
    expect(sharedA).toBe(sharedB);
    expect(sharedA.persistent).toBe(false);
    sharedA.set("k", "v");
    expect(getStorage("shared-fallback").get("k")).toBe("v");
    // The default store facade delegates to the current host's "settings" store.
    expect(defaultStorage.namespace).toBe("settings");
    expect(defaultStorage.set("name", "Hollow")).toBe(true);
    expect(getStorage().get("name")).toBe("Hollow");
    expect(defaultStorage.keys()).toContain("name");
    expect(defaultStorage.remove("name")).toBe(true);
    defaultStorage.clear();
  });

  test("uses the host storage backend, reports its location, and follows host switches", () => {
    const a = createFakeBackend();
    const b = createFakeBackend();
    installStubHost(a.backend);
    const storeA = getStorage("prefs");
    expect(storeA.persistent).toBe(true);
    expect(storeA.location).toBe("fake://store");
    storeA.set("k", "from-a");
    storeA.set("n", 1);
    expect(a.state.writes).toBe(2);
    expect(JSON.parse(a.docs.get("prefs")!).values).toEqual({ k: "from-a", n: 1 });

    installStubHost(b.backend);
    const storeB = getStorage("prefs");
    expect(storeB).not.toBe(storeA);
    expect(storeB.get("k")).toBeUndefined();
    storeB.set("k", "from-b");

    // Switching back reuses the original instance with its state intact.
    installStubHost(a.backend);
    expect(getStorage("prefs")).toBe(storeA);
    expect(getStorage("prefs").get("k")).toBe("from-a");
    expect(getStorage("prefs").get("n")).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Notifications and failures
// ---------------------------------------------------------------------------

describe("storage notifications and failures", () => {
  test("notifies subscribers only for real changes and stops after unsubscribe", () => {
    const store = createStorage({ namespace: "subs", backend: createMemoryStorageBackend() });
    const events: Array<string | null> = [];
    const unsubscribe = store.subscribe((key) => events.push(key));

    expect(store.set("a", 1)).toBe(true);
    expect(store.set("a", 1)).toBe(true); // unchanged: no write or notification
    expect(store.remove("missing")).toBe(true);
    expect(evictNoop(store)).toBe(true);
    expect(events).toEqual(["a"]);

    store.set("a", 2);
    store.set("b", { x: 1 });
    store.remove("a");
    store.clear();
    store.clear();
    expect(events).toEqual(["a", "a", "b", "a", null]);

    unsubscribe();
    store.set("c", 3);
    expect(events.length).toBe(5);
    expect(store.get("c")).toBe(3);
  });

  test("a throwing listener is reported and does not stop other listeners or the write", () => {
    clearDiagnostics();
    const store = createStorage({ namespace: "listeners", backend: createMemoryStorageBackend() });
    const seen: Array<string | null> = [];
    store.subscribe(() => { throw new Error("listener exploded"); });
    store.subscribe((key) => seen.push(key));

    expect(store.set("a", 1)).toBe(true);
    expect(store.get("a")).toBe(1);
    expect(seen).toEqual(["a"]);
    const warnings = storageDiagnostics();
    expect(warnings.length).toBe(1);
    expect(warnings[0].level).toBe("warn");
    expect(warnings[0].message).toContain("listener exploded");
  });

  test("a failed persistent write returns false, keeps the in-memory change, and warns", () => {
    clearDiagnostics();
    const fake = createFakeBackend({ failWrites: true });
    const store = createStorage({ namespace: "ro", backend: fake.backend });
    const events: Array<string | null> = [];
    store.subscribe((key) => events.push(key));

    expect(store.set("a", 1)).toBe(false);
    expect(store.get("a")).toBe(1);
    expect(events).toEqual(["a"]);
    expect(fake.docs.has("ro")).toBe(false);

    store.set("b", 2); // now persisted in memory; the next write can succeed
    expect(store.remove("a")).toBe(false);
    expect(store.has("a")).toBe(false);
    expect(store.clear()).toBe(false);
    expect(store.keys()).toEqual([]);
    expect(fake.state.writes).toBe(4);

    const warnings = storageDiagnostics();
    expect(warnings.length).toBe(1);
    expect(warnings[0].message).toContain('Could not save "ro"');

    // Once writes work again the same store persists normally.
    fake.state.failWrites = false;
    expect(store.set("c", 3)).toBe(true);
    expect(JSON.parse(fake.docs.get("ro")!).values).toEqual({ c: 3 });
  });

  test("a backend that throws on write is treated as a failed write, not a crash", () => {
    clearDiagnostics();
    const fake = createFakeBackend({ throwOnWrite: true });
    const store = createStorage({ namespace: "boom", backend: fake.backend });
    expect(store.set("a", 1)).toBe(false);
    expect(store.get("a")).toBe(1);
    const warnings = storageDiagnostics();
    expect(warnings.length).toBe(1);
    expect(warnings[0].message).toContain("disk full");
  });

  test("non-persistent backends report success even when writes are not kept", () => {
    clearDiagnostics();
    const fake = createFakeBackend({ persistent: false, failWrites: true });
    const store = createStorage({ namespace: "mem", backend: fake.backend });
    expect(store.persistent).toBe(false);
    expect(store.set("a", 1)).toBe(true);
    expect(store.get("a")).toBe(1);
    expect(store.remove("a")).toBe(true);
    expect(storageDiagnostics().length).toBe(0);
  });

  test("a backend that throws on read starts empty and warns", () => {
    clearDiagnostics();
    const fake = createFakeBackend({ throwOnRead: true });
    const store = createStorage({ namespace: "unreadable", backend: fake.backend });
    expect(store.keys()).toEqual([]);
    expect(store.get("a", "fallback")).toBe("fallback");
    const warnings = storageDiagnostics();
    expect(warnings.length).toBe(1);
    expect(warnings[0].message).toContain("disk offline");
    // Reading works again once the backend recovers, and writes persist.
    fake.state.throwOnRead = false;
    expect(store.set("a", 1)).toBe(true);
    expect(JSON.parse(fake.docs.get("unreadable")!).values).toEqual({ a: 1 });
  });

  test("corrupted or unsupported documents warn once and start empty, then heal on the next write", () => {
    clearDiagnostics();
    const backend = createMemoryStorageBackend({ settings: "{not json" });
    const store = createStorage({ namespace: "settings", backend });
    expect(store.keys()).toEqual([]);
    expect(store.get("theme", "light")).toBe("light");
    const warnings = storageDiagnostics();
    expect(warnings.length).toBe(1);
    expect(warnings[0].level).toBe("warn");
    expect(warnings[0].message).toContain("not valid JSON");
    expect(warnings[0].message).toContain('"settings"');

    store.set("fresh", true);
    expect(JSON.parse(backend.snapshot().settings).values).toEqual({ fresh: true });
  });

  test("rejects wrong shapes and unknown versions with a specific warning", () => {
    const cases: Array<[string, RegExp]> = [
      ["[]", /unexpected shape/],
      ['"text"', /unexpected shape/],
      [JSON.stringify({ version: 2, values: { a: 1 } }), /unsupported format version/],
      [JSON.stringify({ values: { a: 1 } }), /unsupported format version/],
      [JSON.stringify({ version: 1 }), /missing its values/],
      [JSON.stringify({ version: 1, values: [] }), /missing its values/],
    ];
    for (let i = 0; i < cases.length; i++) {
      const [raw, pattern] = cases[i];
      clearDiagnostics();
      const namespace = `bad-${i}`;
      const store = createStorage({ namespace, backend: createMemoryStorageBackend({ [namespace]: raw }) });
      expect(store.keys()).toEqual([]);
      const warnings = storageDiagnostics();
      expect(warnings.length).toBe(1);
      expect(warnings[0].message).toMatch(pattern);
    }
  });

  test("accepts valid documents with null, object and array values", () => {
    const doc = JSON.stringify({ version: 1, values: { n: 0, b: false, s: "", z: null, o: { a: [1, 2] }, l: [true] } });
    const store = createStorage({ namespace: "valid", backend: createMemoryStorageBackend({ valid: doc }) });
    expect(store.keys()).toEqual(["n", "b", "s", "z", "o", "l"]);
    expect(store.get("n")).toBe(0);
    expect(store.get("b")).toBe(false);
    expect(store.get("s")).toBe("");
    expect(store.get("z")).toBeNull();
    expect(store.get("o")).toEqual({ a: [1, 2] });
    expect(store.get("l")).toEqual([true]);
    expect(storageDiagnostics().length).toBe(0);
  });
});

function evictNoop(store: HollowStorage): boolean {
  return store.remove("never-there");
}

// ---------------------------------------------------------------------------
// useStoredState
// ---------------------------------------------------------------------------

describe("useStoredState", () => {
  test("reads the stored value, writes through the setter, and reacts to external changes", () => {
    const store = createStorage({ namespace: "hook-basic", backend: createMemoryStorageBackend() });
    store.set("count", 4);
    const options = { storage: store };
    const element = <Probe storageKey="count" fallback={0} options={options} />;

    mount(element);
    expect(probe!.value).toBe(4);
    expect(probeRenders).toBe(1);

    expect(probe!.set(5)).toBe(true);
    expect(store.get("count")).toBe(5);
    mount(element);
    expect(probe!.value).toBe(5);

    expect(probe!.set((n: number) => n + 1)).toBe(true);
    expect(store.get("count")).toBe(6);
    mount(element);
    expect(probe!.value).toBe(6);

    // External writes reach the component through its storage subscription.
    const rendersBefore = probeRenders;
    store.set("count", 10);
    expect(probeRenders).toBe(rendersBefore);
    mount(element);
    expect(probe!.value).toBe(10);

    // Writes to unrelated keys are ignored by this hook.
    const events: string[] = [];
    const unsubscribe = store.subscribe((key) => events.push(String(key)));
    store.set("unrelated", 1);
    unsubscribe();
    expect(events).toEqual(["unrelated"]);
    mount(element);
    expect(probe!.value).toBe(10);

    // clear() resets the hook to its default.
    store.clear();
    mount(element);
    expect(probe!.value).toBe(0);

    // Removing the key also falls back to the default.
    store.set("count", 3);
    mount(element);
    expect(probe!.value).toBe(3);
    store.remove("count");
    mount(element);
    expect(probe!.value).toBe(0);
  });

  test("a fresh mount reads the stored value even when the default is an object", () => {
    const store = createStorage({ namespace: "hook-object", backend: createMemoryStorageBackend() });
    store.set("prefs", { theme: "dark", density: "compact" });
    const options = { storage: store };
    const element = <Probe storageKey="prefs" fallback={{ theme: "light", density: "default" }} options={options} />;
    mount(element);
    expect(probe!.value).toEqual({ theme: "dark", density: "compact" });
    // An identical external write does not schedule a redundant update.
    store.set("prefs", { theme: "dark", density: "compact" });
    mount(element);
    expect(probe!.value).toEqual({ theme: "dark", density: "compact" });
    store.set("prefs", { theme: "dark", density: "compact", extra: true });
    mount(element);
    expect(probe!.value).toEqual({ theme: "dark", density: "compact", extra: true });
  });

  test("functional setters use the latest stored value and writes made before subscription commit are reconciled", () => {
    const store = createStorage({ namespace: "hook-fresh", backend: createMemoryStorageBackend() });
    const options = { storage: store };
    const element = <Probe storageKey="n" fallback={1} options={options} />;

    mount(element);
    expect(probe!.value).toBe(1);

    // A write that lands between render and commit (before the effect subscribes).
    beginRender();
    render(element);
    store.set("n", 41);
    commitRender();
    mount(element);
    expect(probe!.value).toBe(41);

    // The component has not re-rendered, but the functional setter reads storage.
    store.set("n", 100);
    expect(probe!.set((n: number) => n + 1)).toBe(true);
    expect(store.get("n")).toBe(101);
    mount(element);
    expect(probe!.value).toBe(101);
  });

  test("write failures return false while the component still shows the new value", () => {
    clearDiagnostics();
    const fake = createFakeBackend({ failWrites: true });
    const store = createStorage({ namespace: "hook-fail", backend: fake.backend });
    const options = { storage: store };
    const element = <Probe storageKey="name" fallback="none" options={options} />;
    mount(element);
    expect(probe!.set("Ada")).toBe(false);
    mount(element);
    expect(probe!.value).toBe("Ada");
    expect(store.get("name")).toBe("Ada");
  });

  test("parse and validate guard stored values and fall back to the default with a warning", () => {
    clearDiagnostics();
    const store = createStorage({ namespace: "hook-validate", backend: createMemoryStorageBackend() });
    store.set("port", "8080");
    const parse = (raw: unknown): number => {
      if (typeof raw !== "string") throw new Error("expected text");
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new Error("not a number");
      return value;
    };
    const parseOptions = { storage: store, parse };
    const parsed = <Probe storageKey="port" fallback={3000} options={parseOptions} />;
    mount(parsed);
    expect(probe!.value).toBe(8080);

    store.set("port", "not-a-number");
    mount(parsed);
    expect(probe!.value).toBe(3000);
    let warnings = storageDiagnostics();
    expect(warnings.length).toBe(1);
    expect(warnings[0].message).toContain("could not be read");
    expect(warnings[0].message).toContain("not a number");

    // Component ids are positional, so unmount the first probe before mounting another.
    resetComponentInstances();
    flushEffects();
    clearDiagnostics();
    store.set("name", 42);
    const validate = (value: unknown): value is string => typeof value === "string" && value.length > 0;
    const validated = <Probe storageKey="name" fallback="anonymous" options={{ storage: store, validate }} />;
    mount(validated);
    expect(probe!.value).toBe("anonymous");
    warnings = storageDiagnostics();
    expect(warnings.length).toBe(1);
    expect(warnings[0].message).toContain("is not valid");

    store.set("name", "Grace");
    mount(validated);
    expect(probe!.value).toBe("Grace");
  });

  test("switching storage or key resubscribes and unsubscribing on unmount stops updates", () => {
    const storeA = createStorage({ namespace: "hook-switch-a", backend: createMemoryStorageBackend() });
    const storeB = createStorage({ namespace: "hook-switch-b", backend: createMemoryStorageBackend() });
    storeA.set("k", "a");
    storeB.set("k", "b");

    const probeA = <Probe storageKey="k" fallback="?" options={{ storage: storeA }} />;
    const probeB = <Probe storageKey="k" fallback="?" options={{ storage: storeB }} />;
    const probeOther = <Probe storageKey="other" fallback="fallback" options={{ storage: storeB }} />;

    mount(probeA);
    expect(probe!.value).toBe("a");
    // Switching storage resubscribes in the effect, so the new value arrives on the next render.
    mount(probeB);
    mount(probeB);
    expect(probe!.value).toBe("b");
    storeA.set("k", "a2"); // the old store is no longer subscribed
    storeB.set("k", "b2");
    mount(probeB);
    expect(probe!.value).toBe("b2");
    // Switching key reads the new key; writes to the old key no longer matter.
    mount(probeOther);
    mount(probeOther);
    expect(probe!.value).toBe("fallback");
    storeB.set("k", "b3");
    mount(probeOther);
    expect(probe!.value).toBe("fallback");
    storeB.set("other", "changed");
    mount(probeOther);
    expect(probe!.value).toBe("changed");

    // Unmount, then write: the old subscription is gone and does not run.
    resetComponentInstances();
    flushEffects();
    const writes: number[] = [];
    storeB.subscribe((key) => writes.push(key === null ? -1 : 1));
    storeB.set("k", "b4");
    expect(writes).toEqual([1]);
  });
});

// ---------------------------------------------------------------------------
// Typed settings
// ---------------------------------------------------------------------------

describe("createSettings and useSetting", () => {
  test("applies defaults, validates stored values, and persists typed updates", () => {
    const store = createStorage({ namespace: "settings-basic", backend: createMemoryStorageBackend() });
    const schema = {
      theme: { default: "light" as "light" | "dark", validate: (value: unknown): value is "light" | "dark" => value === "light" || value === "dark" },
      fontSize: { default: 14, validate: (value: unknown): value is number => typeof value === "number" && value >= 8 && value <= 32 },
      recent: { default: [] as string[], validate: (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string") },
    } satisfies SettingsSchema;
    const settings = createSettings(schema, { storage: store });

    expect(settings.storage).toBe(store);
    expect(settings.prefix).toBe("");
    expect(settings.storageKey("fontSize")).toBe("fontSize");
    expect(settings.get("theme")).toBe("light");
    expect(settings.get("fontSize")).toBe(14);
    expect(settings.get("recent")).toEqual([]);
    expect(settings.values()).toEqual({ theme: "light", fontSize: 14, recent: [] });

    expect(settings.set("theme", "dark")).toBe(true);
    expect(settings.set("fontSize", 18)).toBe(true);
    expect(settings.set("recent", ["a.md", "b.md"])).toBe(true);
    expect(settings.get("theme")).toBe("dark");
    expect(settings.get("fontSize")).toBe(18);
    expect(settings.get("recent")).toEqual(["a.md", "b.md"]);
    expect(settings.values()).toEqual({ theme: "dark", fontSize: 18, recent: ["a.md", "b.md"] });
    expect(store.keys()).toEqual(["theme", "fontSize", "recent"]);

    // A second group over the same store sees the saved values.
    const reopened = createSettings(schema, { storage: store });
    expect(reopened.values()).toEqual({ theme: "dark", fontSize: 18, recent: ["a.md", "b.md"] });

    // Invalid stored values fall back to defaults.
    store.set("theme", "neon");
    store.set("fontSize", "huge");
    store.set("recent", "not-an-array");
    expect(reopened.values()).toEqual({ theme: "light", fontSize: 14, recent: [] });
    expect(storageDiagnostics().length).toBe(3);
    expect(storageDiagnostics().every((entry) => entry.message.includes("is not valid"))).toBe(true);
  });

  test("reset restores one default, resetAll restores every default, and unknown keys throw", () => {
    const store = createStorage({ namespace: "settings-reset", backend: createMemoryStorageBackend() });
    const schema = {
      theme: { default: "light", validate: (value: unknown): value is string => typeof value === "string" },
      count: { default: 0, validate: (value: unknown): value is number => typeof value === "number" },
    } satisfies SettingsSchema;
    const settings = createSettings(schema, { storage: store });
    settings.set("theme", "dark");
    settings.set("count", 3);

    expect(settings.reset("theme")).toBe(true);
    expect(settings.get("theme")).toBe("light");
    expect(settings.get("count")).toBe(3);
    expect(settings.reset("theme")).toBe(true);
    expect(store.has("theme")).toBe(false);

    settings.set("theme", "dark");
    settings.set("count", 9);
    expect(settings.resetAll()).toBe(true);
    expect(settings.values()).toEqual({ theme: "light", count: 0 });
    expect(store.keys()).toEqual([]);
    expect(settings.resetAll()).toBe(true);

    expect(() => settings.get("missing" as any)).toThrow(/unknown setting/);
    expect(() => settings.set("missing" as any, 1)).toThrow(/unknown setting/);
    expect(() => settings.reset("missing" as any)).toThrow(/unknown setting/);
  });

  test("subscribe reports schema keys, ignores other store keys, and forwards clear as null", () => {
    const store = createStorage({ namespace: "settings-subs", backend: createMemoryStorageBackend() });
    const schema = {
      theme: { default: "light", validate: (value: unknown): value is string => typeof value === "string" },
      count: { default: 0, validate: (value: unknown): value is number => typeof value === "number" },
    } satisfies SettingsSchema;
    const settings = createSettings(schema, { storage: store });
    const events: Array<string | null> = [];
    const unsubscribe = settings.subscribe((key) => events.push(key));

    settings.set("theme", "dark");
    settings.set("theme", "dark"); // no change
    store.set("foreign", 1);
    settings.set("count", 2);
    settings.reset("theme");
    store.clear();
    expect(events).toEqual(["theme", "count", "theme", null]);
    unsubscribe();
    settings.set("count", 5);
    expect(events).toEqual(["theme", "count", "theme", null]);
  });

  test("namespace and prefix options keep settings groups separate", () => {
    const namespaceA = createStorage({ namespace: "settings-a", backend: createMemoryStorageBackend() });
    const namespaceB = createStorage({ namespace: "settings-b", backend: createMemoryStorageBackend() });
    const schema = { volume: { default: 50, validate: (value: unknown): value is number => typeof value === "number" } };

    // Explicit storage + prefix.
    const prefixed = createSettings(schema, { storage: namespaceA, prefix: "audio." });
    expect(prefixed.prefix).toBe("audio.");
    expect(prefixed.storageKey("volume")).toBe("audio.volume");
    prefixed.set("volume", 80);
    expect(namespaceA.get("audio.volume")).toBe(80);
    expect(prefixed.get("volume")).toBe(80);

    // A sibling group on another prefix shares the store without collisions.
    const other = createSettings(schema, { storage: namespaceA, prefix: "video." });
    expect(other.get("volume")).toBe(50);
    other.set("volume", 20);
    expect(prefixed.get("volume")).toBe(80);
    expect(other.values()).toEqual({ volume: 20 });
    expect(namespaceA.keys()).toEqual(["audio.volume", "video.volume"]);

    // Two groups in different namespaces do not see each other.
    const groupA = createSettings(schema, { namespace: "settings-a" });
    const groupB = createSettings(schema, { namespace: "settings-b" });
    groupA.set("volume", 10);
    groupB.set("volume", 90);
    expect(groupA.get("volume")).toBe(10);
    expect(groupB.get("volume")).toBe(90);
    expect(namespaceB.has("volume")).toBe(false);
  });

  test("useSetting binds a component to one typed setting", () => {
    const store = createStorage({ namespace: "settings-hook", backend: createMemoryStorageBackend() });
    const schema = {
      theme: { default: "light" as "light" | "dark", validate: (value: unknown): value is "light" | "dark" => value === "light" || value === "dark" },
      fontSize: { default: 14, validate: (value: unknown): value is number => typeof value === "number" && value >= 8 && value <= 32 },
    } satisfies SettingsSchema;
    const settings = createSettings(schema, { storage: store });
    const element = <SettingProbe settings={settings} name="theme" />;

    mount(element);
    expect(settingProbe!.value).toBe("light");
    expect(settingProbe!.set("dark")).toBe(true);
    expect(store.get("theme")).toBe("dark");
    mount(element);
    expect(settingProbe!.value).toBe("dark");

    // Writes through settings.set update the mounted hook; unrelated keys do not.
    settings.set("theme", "light");
    mount(element);
    expect(settingProbe!.value).toBe("light");
    settings.set("fontSize", 20);
    mount(element);
    expect(settingProbe!.value).toBe("light");

    // Switching the bound key resubscribes in the effect, so settle with two renders.
    const sizeElement = <SettingProbe settings={settings} name="fontSize" />;
    mount(sizeElement);
    mount(sizeElement);
    expect(settingProbe!.value).toBe(20);

    // Validation still applies to useSetting, and reset returns to the default.
    store.set("theme", "neon");
    mount(element);
    mount(element);
    expect(settingProbe!.value).toBe("light");
    settings.set("theme", "dark");
    mount(element);
    expect(settingProbe!.value).toBe("dark");
    settings.reset("theme");
    mount(element);
    expect(settingProbe!.value).toBe("light");

    expect(() => mount(<SettingProbe settings={settings} name="missing" />)).toThrow(/unknown setting/);
  });
});
