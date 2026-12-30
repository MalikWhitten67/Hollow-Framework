import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { clearDiagnostics, getDiagnostics } from "../runtime/devtools";
import { createBunStorageBackend } from "../runtime/host-bun";
import { configureStorageAppName, createStorage, STORAGE_FORMAT_VERSION } from "../runtime/storage";

const savedEnv = {
  HOLLOW_STORAGE_DIR: process.env.HOLLOW_STORAGE_DIR,
  HOLLOW_APP_NAME: process.env.HOLLOW_APP_NAME,
};
const tempDirs: string[] = [];

function restoreEnv() {
  for (const key of ["HOLLOW_STORAGE_DIR", "HOLLOW_APP_NAME"] as const) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hollow-storage-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  configureStorageAppName(null);
  restoreEnv();
  clearDiagnostics();
});

afterAll(() => {
  configureStorageAppName(null);
  restoreEnv();
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("Bun storage backend", () => {
  test("persists namespace documents as JSON files that survive a fresh backend", () => {
    const dir = makeTempDir();
    const backend = createBunStorageBackend({ directory: dir });
    expect(backend.persistent).toBe(true);
    expect(backend.location).toBe(resolve(dir));

    const store = createStorage({ namespace: "settings", backend });
    expect(store.persistent).toBe(true);
    expect(store.location).toBe(resolve(dir));
    expect(store.set("theme", "dark")).toBe(true);
    expect(store.set("window", { width: 900, height: 600 })).toBe(true);
    expect(store.set("flag", false)).toBe(true);
    expect(store.set("count", 0)).toBe(true);
    expect(store.remove("flag")).toBe(true);

    const file = join(dir, "settings.json");
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      version: STORAGE_FORMAT_VERSION,
      values: { theme: "dark", window: { width: 900, height: 600 }, count: 0 },
    });
    // Only the document remains: no temp files are left behind.
    expect(readdirSync(dir)).toEqual(["settings.json"]);

    // A new backend object (as after an app restart) reads the same data.
    const fresh = createBunStorageBackend({ directory: dir });
    expect(fresh.read("missing")).toBeNull();
    const reopened = createStorage({ namespace: "settings", backend: fresh });
    expect(reopened.get("theme")).toBe("dark");
    expect(reopened.get("window")).toEqual({ width: 900, height: 600 });
    expect(reopened.get("count")).toBe(0);
    expect(reopened.has("flag")).toBe(false);

    // remove() deletes the document and ignores missing files.
    const temp = createStorage({ namespace: "temp", backend });
    temp.set("x", 1);
    const tempFile = join(dir, "temp.json");
    expect(existsSync(tempFile)).toBe(true);
    expect(() => backend.remove("temp")).not.toThrow();
    expect(existsSync(tempFile)).toBe(false);
    expect(() => backend.remove("temp")).not.toThrow();
  });

  test("keeps namespaces in separate, filesystem-safe files", () => {
    const dir = makeTempDir();
    const backend = createBunStorageBackend({ directory: dir });
    const namespaces = [
      "settings",
      "team/alpha",
      "dots.and spaces",
      ".",
      "..",
      "CON",
      "nul",
      "a*b?c",
      "__proto__",
      "x".repeat(200),
    ];
    for (let i = 0; i < namespaces.length; i++) {
      const store = createStorage({ namespace: namespaces[i], backend });
      expect(store.set("i", i)).toBe(true);
    }

    const files = readdirSync(dir);
    expect(files.length).toBe(namespaces.length);
    expect(new Set(files).size).toBe(namespaces.length);
    for (const file of files) {
      expect(file.endsWith(".json")).toBe(true);
      expect(/[<>:"/\\|?*]/.test(file)).toBe(false);
      const stem = file.replace(/\.json$/, "");
      expect(stem).not.toMatch(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i);
    }

    const again = createBunStorageBackend({ directory: dir });
    for (let i = 0; i < namespaces.length; i++) {
      expect(createStorage({ namespace: namespaces[i], backend: again }).get("i")).toBe(i);
    }
  });

  test("resolves the data folder from appName, configuration, env, or HOLLOW_STORAGE_DIR", () => {
    delete process.env.HOLLOW_STORAGE_DIR;
    delete process.env.HOLLOW_APP_NAME;

    // The app name becomes the last folder segment, sanitized for the filesystem.
    const named = createBunStorageBackend({ appName: "My:App*Name. " });
    expect(basename(named.location!)).toBe("My_App_Name");
    expect(named.location).not.toBe(createBunStorageBackend({ appName: "Other App" }).location);
    expect(named.location).toContain("Hollow");

    // A build-injected / configured name wins over HOLLOW_APP_NAME, which wins over the default.
    configureStorageAppName("Pinned App");
    process.env.HOLLOW_APP_NAME = "Env App";
    expect(basename(createBunStorageBackend().location!)).toBe("Pinned App");
    configureStorageAppName("   ");
    expect(basename(createBunStorageBackend().location!)).toBe("Env App");
    configureStorageAppName(null);
    delete process.env.HOLLOW_APP_NAME;
    // Default: the executable name, or the package name when running from source.
    const fallback = basename(createBunStorageBackend().location!);
    expect(fallback.length).toBeGreaterThan(0);
    expect(fallback).not.toMatch(/[<>:"/\\|?*]/);

    // HOLLOW_STORAGE_DIR overrides the whole folder and is used verbatim.
    const dir = makeTempDir();
    process.env.HOLLOW_STORAGE_DIR = dir;
    const overridden = createBunStorageBackend({ appName: "Ignored App" });
    expect(overridden.location).toBe(resolve(dir));
    const store = createStorage({ namespace: "overridden", backend: overridden });
    expect(store.set("ok", true)).toBe(true);
    expect(existsSync(join(dir, "overridden.json"))).toBe(true);
  });

  test("read and write failures return null/false instead of throwing", () => {
    const root = makeTempDir();
    // A file where the data folder should be makes mkdir/read fail.
    const blocked = join(root, "blocked");
    writeFileSync(blocked, "not a directory");

    const backend = createBunStorageBackend({ directory: blocked });
    expect(backend.read("settings")).toBeNull();
    expect(backend.write("settings", "{}")).toBe(false);
    expect(() => backend.remove("settings")).not.toThrow();

    const store = createStorage({ namespace: "settings", backend });
    const events: Array<string | null> = [];
    store.subscribe((key) => events.push(key));
    expect(store.set("a", 1)).toBe(false);
    expect(store.get("a")).toBe(1);
    expect(events).toEqual(["a"]);
    expect(store.remove("a")).toBe(false);
    expect(store.keys()).toEqual([]);
  });

  test("a corrupted file warns once, starts empty, and is replaced by the next write", () => {
    const dir = makeTempDir();
    const backend = createBunStorageBackend({ directory: dir });
    expect(backend.write("settings", "{broken")).toBe(true);
    clearDiagnostics();

    const store = createStorage({ namespace: "settings", backend });
    expect(store.keys()).toEqual([]);
    expect(store.get("theme", "light")).toBe("light");
    const warnings = getDiagnostics().filter((entry) => entry.source === "storage");
    expect(warnings.length).toBe(1);
    expect(warnings[0].level).toBe("warn");
    expect(warnings[0].message).toContain("not valid JSON");

    expect(store.set("recovered", true)).toBe(true);
    const reopened = createStorage({
      namespace: "settings",
      backend: createBunStorageBackend({ directory: dir }),
    });
    expect(reopened.get("recovered")).toBe(true);
  });
});
