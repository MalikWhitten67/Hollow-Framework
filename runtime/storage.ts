/**
 * Persistent key-value storage and typed settings.
 *
 * Everything here is platform-neutral: hosts provide a synchronous
 * HollowStorageBackend on HollowHost.storage (the Bun host persists one JSON
 * document per namespace under the app's data folder). Hosts without a backend
 * (QuickJS/Android today, unit tests) fall back to an in-memory store with the
 * same API, so app code never branches on the platform.
 *
 * A stored document looks like:
 *   { "version": 1, "values": { "key": <json value>, ... } }
 *
 * Values are JSON-cloned on write and on read. set() throws TypeError for
 * values JSON cannot represent (functions, symbols, BigInt, circular objects).
 * set(key, undefined) removes the key. set/remove/clear return true when the
 * change was persisted; a false result still updates the in-memory state so
 * the app keeps working for the rest of the session.
 */
import { getCurrentComponent } from "./component";
import { reportDiagnostic } from "./devtools";
import { getHollowHostOrNull, type HollowStorageBackend } from "./host";
import { useEffect, useRef, useState } from "./hooks";

export const STORAGE_FORMAT_VERSION = 1;
export const DEFAULT_STORAGE_NAMESPACE = "settings";

/** Called after a key changes (the key name) or after clear() (null). */
export type StorageChangeListener = (key: string | null) => void;

export interface StorageOptions {
  /** Separate document; defaults to "settings". */
  namespace?: string;
  /**
   * Explicit backend. Omit to use the current host's backend (or a shared
   * in-memory fallback). Pass null for a fresh, isolated in-memory store.
   */
  backend?: HollowStorageBackend | null;
}

export interface HollowStorage {
  readonly namespace: string;
  /** True when writes survive a restart (a disk-backed host backend). */
  readonly persistent: boolean;
  /** Human-readable data location reported by the backend, when known. */
  readonly location: string | undefined;
  get<T = unknown>(key: string, fallback?: T): T | undefined;
  set<T = unknown>(key: string, value: T): boolean;
  remove(key: string): boolean;
  clear(): boolean;
  has(key: string): boolean;
  keys(): string[];
  all(): Record<string, unknown>;
  subscribe(listener: StorageChangeListener): () => void;
}

export interface MemoryStorageBackend extends HollowStorageBackend {
  readonly persistent: false;
  /** Copies of the raw namespace documents currently held in memory. */
  snapshot(): Record<string, string>;
}

/** In-memory backend, handy for tests and for wiring a private store. */
export function createMemoryStorageBackend(initial?: Record<string, string>): MemoryStorageBackend {
  const documents = new Map<string, string>();
  if (initial) for (const key of Object.keys(initial)) documents.set(key, String(initial[key]));
  return {
    persistent: false,
    read: (namespace) => documents.get(namespace) ?? null,
    write: (namespace, contents) => {
      documents.set(namespace, contents);
      return true;
    },
    remove: (namespace) => { documents.delete(namespace); },
    snapshot: () => {
      const out: Record<string, string> = {};
      for (const [key, value] of documents) out[key] = value;
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// App identity (used by the Bun host to pick the per-app data folder)
// ---------------------------------------------------------------------------

let configuredAppName: string | null = null;

/**
 * Sets the app name used for the storage folder. A desktop build injects a
 * generated module that calls this with the build's app name; in development
 * the Bun host falls back to HOLLOW_APP_NAME, the package name, or the exe name.
 */
export function configureStorageAppName(name: string | null | undefined): void {
  const trimmed = typeof name === "string" ? name.trim() : "";
  configuredAppName = trimmed || null;
}

export function getConfiguredStorageAppName(): string | null {
  return configuredAppName;
}

// ---------------------------------------------------------------------------
// Document encoding
// ---------------------------------------------------------------------------

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function warnStorage(message: string): void {
  reportDiagnostic("warn", "storage", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function serializeValue(value: unknown, key: string): string {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    throw new TypeError(`Hollow storage: value for "${key}" is not JSON-serializable (${errorMessage(error)})`);
  }
  if (serialized === undefined) {
    throw new TypeError(`Hollow storage: value for "${key}" is not JSON-serializable`);
  }
  return serialized;
}

/** Serializes a value map; entries already hold valid JSON text. */
function encodeDocument(values: Map<string, string>): string {
  let body = "";
  for (const [key, serialized] of values) {
    if (body) body += ",";
    body += JSON.stringify(key) + ":" + serialized;
  }
  return `{"version":${STORAGE_FORMAT_VERSION},"values":{${body}}}`;
}

function decodeDocument(raw: string, namespace: string, warn: (message: string) => void): Map<string, string> {
  const values = new Map<string, string>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    warn(`Saved data for "${namespace}" is not valid JSON and was ignored (${errorMessage(error)})`);
    return values;
  }
  if (!isRecord(parsed)) {
    warn(`Saved data for "${namespace}" has an unexpected shape and was ignored`);
    return values;
  }
  if (parsed.version !== STORAGE_FORMAT_VERSION) {
    warn(`Saved data for "${namespace}" uses an unsupported format version and was ignored`);
    return values;
  }
  if (!isRecord(parsed.values)) {
    warn(`Saved data for "${namespace}" is missing its values and was ignored`);
    return values;
  }
  for (const key of Object.keys(parsed.values)) {
    const value = parsed.values[key];
    if (value === undefined) continue;
    try {
      const serialized = JSON.stringify(value);
      if (serialized !== undefined) values.set(key, serialized);
    } catch {
      // A value JSON cannot represent cannot have come from this module; skip it.
    }
  }
  return values;
}

// ---------------------------------------------------------------------------
// Storage instance
// ---------------------------------------------------------------------------

class StorageState implements HollowStorage {
  readonly namespace: string;
  private readonly backend: HollowStorageBackend | null;
  private readonly values: Map<string, string>;
  private readonly listeners = new Set<StorageChangeListener>();

  constructor(namespace: string, backend: HollowStorageBackend | null) {
    this.namespace = namespace;
    this.backend = backend;
    this.values = this.load();
  }

  get persistent(): boolean {
    return this.backend?.persistent === true;
  }

  get location(): string | undefined {
    return this.backend?.location;
  }

  private load(): Map<string, string> {
    const backend = this.backend;
    if (!backend) return new Map();
    let raw: string | null;
    try {
      raw = backend.read(this.namespace);
    } catch (error) {
      warnStorage(`Could not read saved data for "${this.namespace}" and started empty (${errorMessage(error)})`);
      return new Map();
    }
    if (raw === null || raw === undefined) return new Map();
    return decodeDocument(String(raw), this.namespace, warnStorage);
  }

  get<T = unknown>(key: string, fallback?: T): T | undefined {
    const serialized = this.values.get(String(key));
    if (serialized === undefined) return fallback;
    try {
      return JSON.parse(serialized) as T;
    } catch {
      return fallback;
    }
  }

  set<T = unknown>(key: string, value: T): boolean {
    const name = String(key);
    if (value === undefined) return this.remove(name);
    const serialized = serializeValue(value, name);
    if (this.values.get(name) === serialized) return true;
    this.values.set(name, serialized);
    const persisted = this.persist();
    this.notify(name);
    return persisted;
  }

  remove(key: string): boolean {
    const name = String(key);
    if (!this.values.has(name)) return true;
    this.values.delete(name);
    const persisted = this.persist();
    this.notify(name);
    return persisted;
  }

  clear(): boolean {
    if (this.values.size === 0) return true;
    this.values.clear();
    const persisted = this.persist();
    this.notify(null);
    return persisted;
  }

  has(key: string): boolean {
    return this.values.has(String(key));
  }

  keys(): string[] {
    return Array.from(this.values.keys());
  }

  all(): Record<string, unknown> {
    const out: Record<string, unknown> = Object.create(null);
    for (const key of this.values.keys()) out[key] = this.get(key);
    return out;
  }

  subscribe(listener: StorageChangeListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private persist(): boolean {
    const backend = this.backend;
    if (!backend) return true;
    let written = false;
    let failed = false;
    try {
      written = backend.write(this.namespace, encodeDocument(this.values)) === true;
    } catch (error) {
      failed = true;
      warnStorage(`Could not save "${this.namespace}" (${errorMessage(error)})`);
    }
    if (failed) return !backend.persistent;
    if (!backend.persistent) return true;
    if (!written) warnStorage(`Could not save "${this.namespace}"; changes stay in memory only`);
    return written;
  }

  private notify(key: string | null): void {
    if (this.listeners.size === 0) return;
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(key);
      } catch (error) {
        warnStorage(`A storage listener failed (${errorMessage(error)})`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Instances and the app-wide default store
// ---------------------------------------------------------------------------

function normalizeNamespace(namespace?: string): string {
  return typeof namespace === "string" && namespace.length > 0 ? namespace : DEFAULT_STORAGE_NAMESPACE;
}

const storagesByBackend = new WeakMap<HollowStorageBackend, Map<string, StorageState>>();
const fallbackStorages = new Map<string, StorageState>();

/**
 * Returns the storage for a namespace. Without an explicit backend the current
 * host's backend is used, falling back to one shared in-memory store per
 * namespace. Instances are cached per backend + namespace, so calling this
 * again returns the same object until the host backend changes.
 */
export function createStorage(options: StorageOptions = {}): HollowStorage {
  const namespace = normalizeNamespace(options.namespace);
  const explicit = Object.prototype.hasOwnProperty.call(options, "backend");
  if (explicit && (options.backend === null || options.backend === undefined)) {
    // Explicitly isolated in-memory store.
    return new StorageState(namespace, null);
  }
  const backend = explicit ? (options.backend as HollowStorageBackend) : getHollowHostOrNull()?.storage ?? null;
  if (!backend) {
    let store = fallbackStorages.get(namespace);
    if (!store) {
      store = new StorageState(namespace, null);
      fallbackStorages.set(namespace, store);
    }
    return store;
  }
  let byNamespace = storagesByBackend.get(backend);
  if (!byNamespace) {
    byNamespace = new Map();
    storagesByBackend.set(backend, byNamespace);
  }
  let store = byNamespace.get(namespace);
  if (!store) {
    store = new StorageState(namespace, backend);
    byNamespace.set(namespace, store);
  }
  return store;
}

/** The default app settings store ("settings" namespace on the current host). */
export function getStorage(namespace?: string): HollowStorage {
  return createStorage({ namespace });
}

/** Stable facade that always delegates to the current host's default store. */
export const storage: HollowStorage = {
  get namespace() { return getStorage().namespace; },
  get persistent() { return getStorage().persistent; },
  get location() { return getStorage().location; },
  get: <T = unknown>(key: string, fallback?: T) => getStorage().get<T>(key, fallback),
  set: <T = unknown>(key: string, value: T) => getStorage().set(key, value),
  remove: (key: string) => getStorage().remove(key),
  clear: () => getStorage().clear(),
  has: (key: string) => getStorage().has(key),
  keys: () => getStorage().keys(),
  all: () => getStorage().all(),
  subscribe: (listener: StorageChangeListener) => {
    const store = getStorage();
    return store.subscribe(listener);
  },
};

// ---------------------------------------------------------------------------
// Decoding stored values and the useStoredState hook
// ---------------------------------------------------------------------------

interface ValueDecoder<T> {
  validate?: (value: unknown) => value is T;
  parse?: (value: unknown) => T;
}

function decodeStoredValue<T>(raw: unknown, fallback: T, decoder: ValueDecoder<T> | undefined, label: string): T {
  if (raw === undefined) return fallback;
  if (decoder?.parse) {
    try {
      return decoder.parse(raw);
    } catch (error) {
      warnStorage(`Saved value for "${label}" could not be read; the default was used (${errorMessage(error)})`);
      return fallback;
    }
  }
  if (decoder?.validate && !decoder.validate(raw)) {
    warnStorage(`Saved value for "${label}" is not valid; the default was used`);
    return fallback;
  }
  return raw as T;
}

/** Compares decoded values so an unchanged store does not trigger a re-render. */
function sameStoredValue(previous: unknown, next: unknown): boolean {
  if (Object.is(previous, next)) return true;
  if (typeof previous !== "object" || typeof next !== "object" || previous === null || next === null) return false;
  try {
    return JSON.stringify(previous) === JSON.stringify(next);
  } catch {
    return false;
  }
}

export type StoredStateSetter<T> = (value: T | ((previous: T) => T)) => boolean;

export interface StoredStateOptions<T> {
  /** Store to use; defaults to getStorage() (the host's "settings" store). */
  storage?: HollowStorage;
  /** Accepts a stored value as T; rejected values fall back to the default. */
  validate?: (value: unknown) => value is T;
  /** Converts a raw stored value to T (runs before validate; may throw). */
  parse?: (value: unknown) => T;
}

interface StoredStateLatest<T> {
  key: string;
  defaultValue: T;
  options: StoredStateOptions<T> | undefined;
  store: HollowStorage;
}

/**
 * useState backed by persistent storage. The first render reads the stored
 * value (or defaultValue); later changes made through the setter or by anyone
 * else writing the same key update the component. The setter receives the
 * latest value from storage for functional updates and returns whether the
 * change was persisted.
 */
export function useStoredState<T>(
  key: string,
  defaultValue: T,
  options?: StoredStateOptions<T>,
): [T, StoredStateSetter<T>] {
  const store = options?.storage ?? getStorage();
  const latest = useRef<StoredStateLatest<T>>({ key, defaultValue, options, store });
  // Only capture on render; setters may run later from timers or event handlers.
  if (getCurrentComponent()) latest.current = { key, defaultValue, options, store };

  const readCurrent = (): T => {
    const current = latest.current;
    return decodeStoredValue(
      current.store.get<unknown>(current.key, undefined),
      current.defaultValue,
      current.options,
      current.key,
    );
  };

  const [value, setValue] = useState<T>(() => readCurrent());

  useEffect(() => {
    const { store: subscribedStore, key: subscribedKey } = latest.current;
    const sync = () => {
      const next = readCurrent();
      setValue((previous) => sameStoredValue(previous, next) ? previous : next);
    };
    const unsubscribe = subscribedStore.subscribe((changedKey) => {
      if (changedKey === null || changedKey === subscribedKey) sync();
    });
    // Subscribe first, then read: writes made between render and commit are
    // picked up here, and writes after this point arrive through the listener.
    sync();
    return unsubscribe;
  }, [store, key]);

  const setStored: StoredStateSetter<T> = (nextValue) => {
    const current = readCurrent();
    const next = typeof nextValue === "function" ? (nextValue as (previous: T) => T)(current) : nextValue;
    const persisted = latest.current.store.set(latest.current.key, next);
    const stored = readCurrent();
    setValue((previous) => sameStoredValue(previous, stored) ? previous : stored);
    return persisted;
  };

  return [value, setStored];
}

// ---------------------------------------------------------------------------
// Typed settings
// ---------------------------------------------------------------------------

export interface SettingDefinition<T> {
  default: T;
  /** Rejects stored values that do not match the setting's type. */
  validate?: (value: unknown) => value is T;
  /** Converts a raw stored value to T (e.g. an older format); may throw. */
  parse?: (value: unknown) => T;
}

export type SettingsSchema = Record<string, SettingDefinition<any>>;
export type SettingsKey<S extends SettingsSchema> = Extract<keyof S, string>;
export type SettingsValue<S extends SettingsSchema, K extends SettingsKey<S>> =
  S[K] extends SettingDefinition<infer T> ? T : never;
export type SettingsValues<S extends SettingsSchema> = { [K in SettingsKey<S>]: SettingsValue<S, K> };
export type SettingsChangeListener<S extends SettingsSchema> = (key: SettingsKey<S> | null) => void;

export interface SettingsOptions {
  /** Explicit store; otherwise getStorage(namespace) is used. */
  storage?: HollowStorage;
  /** Namespace used when no explicit storage is given. */
  namespace?: string;
  /** Prepended to schema keys in the underlying store; defaults to "". */
  prefix?: string;
}

export interface HollowSettings<S extends SettingsSchema> {
  readonly schema: S;
  readonly storage: HollowStorage;
  readonly prefix: string;
  /** The key this setting is stored under (prefix + schema key). */
  storageKey<K extends SettingsKey<S>>(key: K): string;
  get<K extends SettingsKey<S>>(key: K): SettingsValue<S, K>;
  set<K extends SettingsKey<S>>(key: K, value: SettingsValue<S, K>): boolean;
  /** Removes the stored value so the setting falls back to its default. */
  reset<K extends SettingsKey<S>>(key: K): boolean;
  resetAll(): boolean;
  values(): SettingsValues<S>;
  subscribe(listener: SettingsChangeListener<S>): () => void;
}

/**
 * Creates a typed settings group over a storage namespace. Each key declares a
 * default and optional validate/parse functions applied whenever a value is
 * read, so stale or hand-edited data falls back to the default.
 */
export function createSettings<S extends SettingsSchema>(
  schema: S,
  options: SettingsOptions = {},
): HollowSettings<S> {
  const store = options.storage ?? getStorage(options.namespace);
  const prefix = options.prefix ?? "";
  const keys = Object.keys(schema) as Array<SettingsKey<S>>;
  const storageKeys = new Map<SettingsKey<S>, string>();
  const schemaKeys = new Map<string, SettingsKey<S>>();
  for (const key of keys) {
    const storageKey = prefix + key;
    storageKeys.set(key, storageKey);
    schemaKeys.set(storageKey, key);
  }
  const definition = (key: SettingsKey<S>): SettingDefinition<unknown> => {
    if (!storageKeys.has(key)) throw new Error(`Hollow settings: unknown setting "${String(key)}".`);
    return schema[key] as SettingDefinition<unknown>;
  };
  const keyFor = (key: SettingsKey<S>): string => storageKeys.get(key) as string;

  const settings: HollowSettings<S> = {
    schema,
    storage: store,
    prefix,
    storageKey: (key) => keyFor(key),
    get: (key) => {
      const def = definition(key);
      const storageKey = keyFor(key);
      return decodeStoredValue(
        store.get<unknown>(storageKey, undefined),
        def.default,
        def,
        storageKey,
      ) as SettingsValue<S, typeof key>;
    },
    set: (key, value) => {
      definition(key);
      return store.set(keyFor(key), value);
    },
    reset: (key) => {
      definition(key);
      return store.remove(keyFor(key));
    },
    resetAll: () => {
      let persisted = true;
      for (const key of keys) persisted = store.remove(keyFor(key)) && persisted;
      return persisted;
    },
    values: () => {
      const out = {} as SettingsValues<S>;
      for (const key of keys) (out as Record<string, unknown>)[key] = settings.get(key);
      return out;
    },
    subscribe: (listener) => store.subscribe((changedKey) => {
      if (changedKey === null) {
        listener(null);
        return;
      }
      const key = schemaKeys.get(changedKey);
      if (key !== undefined) listener(key);
    }),
  };
  return settings;
}

/** useState for one setting of a settings group created by createSettings. */
export function useSetting<S extends SettingsSchema, K extends SettingsKey<S>>(
  settings: HollowSettings<S>,
  key: K,
): [SettingsValue<S, K>, StoredStateSetter<SettingsValue<S, K>>] {
  const definition = settings.schema[key] as SettingDefinition<SettingsValue<S, K>> | undefined;
  if (!definition) throw new Error(`Hollow settings: unknown setting "${String(key)}".`);
  return useStoredState<SettingsValue<S, K>>(settings.storageKey(key), definition.default, {
    storage: settings.storage,
    validate: definition.validate,
    parse: definition.parse,
  });
}
