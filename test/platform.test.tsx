import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setHollowHost, type HollowNative } from "../runtime/host";
import { pickNativeFolder } from "../runtime/native";
import {
  hideTrayIcon,
  onTrayEvent,
  openFileDialog,
  pollTrayEvents,
  saveFileDialog,
  serializeFileDialogFilters,
  showNotification,
  showTrayIcon,
} from "../runtime/platform";

type Call = { name: string; args: unknown[] };

let calls: Call[] = [];
let results = {
  folder: null as string | null,
  open: null as string | null,
  save: null as string | null,
  notify: 0,
  trayShow: 0,
};
let unsubs: Array<() => void> = [];

function createNativeStub(): HollowNative {
  const record = (name: string, args: unknown[]) => {
    calls.push({ name, args });
  };
  return {
    hollow_pick_folder: () => {
      record("hollow_pick_folder", []);
      return results.folder;
    },
    hollow_open_file_dialog: (title: string, filters: string) => {
      record("hollow_open_file_dialog", [title, filters]);
      return results.open;
    },
    hollow_save_file_dialog: (title: string, defaultName: string, filters: string) => {
      record("hollow_save_file_dialog", [title, defaultName, filters]);
      return results.save;
    },
    hollow_notify: (title: string, body: string) => {
      record("hollow_notify", [title, body]);
      return results.notify;
    },
    hollow_tray_show: (tooltip: string, iconPath: string) => {
      record("hollow_tray_show", [tooltip, iconPath]);
      return results.trayShow;
    },
    hollow_tray_hide: () => {
      record("hollow_tray_hide", []);
    },
    hollow_tray_get_event: () => 0,
  } as unknown as HollowNative;
}

function installHost(platform = "win32") {
  setHollowHost({
    name: "test",
    platform,
    initNative: async () => createNativeStub(),
    setTimeout: () => 0,
    clearTimeout: () => {},
    queueMicrotask: (callback) => callback(),
    now: () => 0,
  });
}

function trayNative(events: number[]): HollowNative {
  return {
    hollow_tray_get_event: () => events.shift() ?? 0,
  } as unknown as HollowNative;
}

beforeEach(() => {
  calls = [];
  results = { folder: null, open: null, save: null, notify: 0, trayShow: 0 };
  unsubs = [];
  installHost();
});

afterEach(() => {
  for (const unsubscribe of unsubs) unsubscribe();
  unsubs = [];
});

describe("file dialog filters", () => {
  test("serializes labels and extensions into the ABI format", () => {
    expect(serializeFileDialogFilters([
      { name: "Images", extensions: ["png", ".jpg", "*.JPEG"] },
      { name: "All files", extensions: ["*"] },
    ])).toBe("Images|*.png;*.jpg;*.jpeg|All files|*.*");
    expect(serializeFileDialogFilters([{ name: "Text", extensions: ["*.*"] }])).toBe("Text|*.*");
  });

  test("drops empty filters and returns an empty string without filters", () => {
    expect(serializeFileDialogFilters()).toBe("");
    expect(serializeFileDialogFilters([])).toBe("");
    expect(serializeFileDialogFilters([
      { name: "  ", extensions: ["png"] },
      { name: "Broken", extensions: ["", "."] },
    ])).toBe("");
  });
});

describe("native file dialogs", () => {
  test("openFileDialog forwards title and serialized filters", async () => {
    results.open = "C:\\Users\\me\\photo.png";
    const path = await openFileDialog({
      title: "Open image",
      filters: [{ name: "Images", extensions: ["png"] }],
    });
    expect(path).toBe("C:\\Users\\me\\photo.png");
    expect(calls).toEqual([
      { name: "hollow_open_file_dialog", args: ["Open image", "Images|*.png"] },
    ]);
  });

  test("dialogs default optional fields and return null on cancel", async () => {
    expect(await openFileDialog()).toBeNull();
    expect(calls[0]).toEqual({ name: "hollow_open_file_dialog", args: ["", ""] });

    results.save = "C:\\out\\report.pdf";
    expect(await saveFileDialog({ defaultName: "report.pdf" })).toBe("C:\\out\\report.pdf");
    expect(calls[1]).toEqual({
      name: "hollow_save_file_dialog",
      args: ["", "report.pdf", ""],
    });

    results.save = null;
    expect(await saveFileDialog({ title: "Save report" })).toBeNull();
    expect(calls[2]).toEqual({
      name: "hollow_save_file_dialog",
      args: ["Save report", "", ""],
    });
  });

  test("dialogs throw on unsupported platforms without touching the native library", async () => {
    installHost("freebsd");
    await expect(openFileDialog()).rejects.toThrow("Windows, Linux and macOS");
    await expect(saveFileDialog()).rejects.toThrow("Windows, Linux and macOS");
    expect(calls).toEqual([]);
  });

  test("Linux forwards dialogs to the native GTK backend", async () => {
    installHost("linux");
    results.open = "/home/me/photo.png";
    expect(await openFileDialog({
      title: "Open image",
      filters: [{ name: "Images", extensions: ["png"] }],
    })).toBe("/home/me/photo.png");
    results.save = "/home/me/report.pdf";
    expect(await saveFileDialog({
      title: "Save report",
      defaultName: "report.pdf",
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    })).toBe("/home/me/report.pdf");
    results.open = null;
    expect(await openFileDialog()).toBeNull();
    expect(calls).toEqual([
      { name: "hollow_open_file_dialog", args: ["Open image", "Images|*.png"] },
      { name: "hollow_save_file_dialog", args: ["Save report", "report.pdf", "PDF|*.pdf"] },
      { name: "hollow_open_file_dialog", args: ["", ""] },
    ]);
  });
});

describe("native folder picker", () => {
  test("forwards on Linux and throws on unsupported platforms", async () => {
    installHost("linux");
    results.folder = "/home/me/project";
    expect(await pickNativeFolder()).toBe("/home/me/project");
    expect(calls).toEqual([{ name: "hollow_pick_folder", args: [] }]);

    calls = [];
    installHost("freebsd");
    await expect(pickNativeFolder()).rejects.toThrow("Windows, Linux, macOS and Android");
    expect(calls).toEqual([]);
  });
});

describe("notifications and system tray", () => {
  test("showNotification forwards title and body and reports availability", async () => {
    results.notify = 1;
    expect(await showNotification("Build finished", "All tasks passed")).toBe(true);
    results.notify = 0;
    expect(await showNotification("Quiet")).toBe(false);
    expect(calls).toEqual([
      { name: "hollow_notify", args: ["Build finished", "All tasks passed"] },
      { name: "hollow_notify", args: ["Quiet", ""] },
    ]);
  });

  test("showTrayIcon and hideTrayIcon forward options", async () => {
    results.trayShow = 1;
    expect(await showTrayIcon({ tooltip: "Hollow Studio", icon: "C:\\app\\icon.ico" })).toBe(true);
    expect(await showTrayIcon()).toBe(true);
    results.trayShow = 0;
    expect(await showTrayIcon({ tooltip: "Nope" })).toBe(false);
    await hideTrayIcon();
    expect(calls).toEqual([
      { name: "hollow_tray_show", args: ["Hollow Studio", "C:\\app\\icon.ico"] },
      { name: "hollow_tray_show", args: ["", ""] },
      { name: "hollow_tray_show", args: ["Nope", ""] },
      { name: "hollow_tray_hide", args: [] },
    ]);
  });

  test("Linux notifications and tray use the native backend", async () => {
    installHost("linux");
    results.notify = 1;
    expect(await showNotification("Build finished", "All tasks passed")).toBe(true);
    results.notify = 0;
    expect(await showNotification("Quiet")).toBe(false);
    results.trayShow = 1;
    expect(await showTrayIcon({ tooltip: "Hollow" })).toBe(true);
    await hideTrayIcon();
    expect(calls).toEqual([
      { name: "hollow_notify", args: ["Build finished", "All tasks passed"] },
      { name: "hollow_notify", args: ["Quiet", ""] },
      { name: "hollow_tray_show", args: ["Hollow", ""] },
      { name: "hollow_tray_hide", args: [] },
    ]);
  });

  test("Android notifications use the native backend and the tray stays unavailable", async () => {
    installHost("android");
    results.notify = 1;
    expect(await showNotification("Hi", "There")).toBe(true);
    expect(await showTrayIcon({ tooltip: "Hollow" })).toBe(false);
    await hideTrayIcon();
    expect(calls).toEqual([{ name: "hollow_notify", args: ["Hi", "There"] }]);
  });

  test("notifications and tray degrade to false on unsupported platforms", async () => {
    installHost("freebsd");
    expect(await showNotification("Hi", "There")).toBe(false);
    expect(await showTrayIcon({ tooltip: "Hollow" })).toBe(false);
    await hideTrayIcon();
    expect(calls).toEqual([]);
  });

  test("pollTrayEvents drains the native queue and dispatches named events", () => {
    const seen: string[] = [];
    unsubs.push(onTrayEvent((event) => seen.push(event)));
    const native = trayNative([1, 2, 3, 4, 0]);
    pollTrayEvents(native);
    expect(seen).toEqual(["click", "right-click", "double-click", "notification-click"]);
    pollTrayEvents(native);
    expect(seen).toHaveLength(4);
  });

  test("pollTrayEvents ignores unknown codes, isolates listener errors and honors unsubscribe", () => {
    const seen: string[] = [];
    const errors: unknown[][] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => { errors.push(args); };
    try {
      const offBroken = onTrayEvent(() => { throw new Error("boom"); });
      const offGood = onTrayEvent((event) => seen.push(event));
      unsubs.push(offBroken, offGood);

      pollTrayEvents(trayNative([9, 1, 0]));
      expect(seen).toEqual(["click"]);
      expect(errors).toHaveLength(1);

      offGood();
      pollTrayEvents(trayNative([2, 0]));
      expect(seen).toEqual(["click"]);
    } finally {
      console.error = originalError;
    }
  });

  test("pollTrayEvents tolerates a native stub without tray support", () => {
    expect(() => pollTrayEvents({} as unknown as HollowNative)).not.toThrow();
  });
});

describe("ABI parity", () => {
  test("Core/hollow.h and the Bun FFI schema declare the same symbols", () => {
    const root = process.cwd();
    const header = readFileSync(join(root, "Core", "hollow.h"), "utf8");
    const headerSymbols = new Set<string>();
    for (const match of header.matchAll(/HOLLOW_EXPORT[^(]*\b(hollow_[a-z0-9_]+)\(/g)) {
      headerSymbols.add(match[1]);
    }

    const nativeSource = readFileSync(join(root, "runtime", "native-bun.ts"), "utf8");
    const blockStart = nativeSource.indexOf("const SCHEMA = {");
    const blockEnd = nativeSource.indexOf("} as const;", blockStart);
    expect(blockStart).toBeGreaterThanOrEqual(0);
    expect(blockEnd).toBeGreaterThan(blockStart);
    const schemaSymbols = new Set<string>();
    for (const match of nativeSource.slice(blockStart, blockEnd).matchAll(/^\s+(hollow_[a-z0-9_]+):/gm)) {
      schemaSymbols.add(match[1]);
    }

    expect([...headerSymbols].sort()).toEqual([...schemaSymbols].sort());
    for (const name of [
      "hollow_open_file_dialog",
      "hollow_save_file_dialog",
      "hollow_notify",
      "hollow_tray_show",
      "hollow_tray_hide",
      "hollow_tray_get_event",
      "hollow_media_create",
      "hollow_media_destroy",
      "hollow_media_play",
      "hollow_media_pause",
      "hollow_media_stop",
      "hollow_media_seek",
      "hollow_media_set_volume",
      "hollow_media_set_muted",
      "hollow_media_set_loop",
      "hollow_media_get_status",
      "hollow_media_draw",
      "hollow_set_fullscreen",
      "hollow_is_fullscreen",
    ]) {
      expect(headerSymbols.has(name)).toBe(true);
    }
  });
});
