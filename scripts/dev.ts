/**
 * Hollow dev mode: build, run and hot-reload an app in a native window.
 *
 *   bun run dev                      entry from package.json "hollow".entry
 *   bun run dev --entry=src/app.tsx  explicit entry
 *   hollow dev                       same, for the app in the current directory
 *                                    (the CLI sets HOLLOW_APP_ROOT to that folder)
 *
 * How it works:
 *   1. The app entry is bundled into build/dev/app-<n>.mjs with Bun.build.
 *      Everything under runtime/ (hooks, renderer, components, theme) stays
 *      external, so the app bundle and this runner share one runtime instance.
 *   2. The bundle is imported; its top-level launchApp(root, options) call is
 *      intercepted by the launch handler below instead of opening a window.
 *   3. A recursive directory watcher (fs.watch per directory, skipping build
 *      output, node_modules, .git, dist, Core) debounces edits and rebuilds.
 *      The new bundle's root is hot-swapped into the running window with
 *      win.reload(root): state resets, the window, its size and scroll
 *      positions stay. If launchApp options (size, padding, scrollbar,
 *      stylesheets) changed, the window is reopened with the new options.
 *   4. Dev windows enable the developer tools: F12 opens the component and
 *      layout inspector (hover highlights, click pins a node and shows its
 *      details), F3 toggles the non-modal debug HUD with frame timings,
 *      component render counts and recent diagnostics.
 *   5. Build or import errors are printed and shown in the window's error
 *      overlay; the watcher keeps running so the next save can recover.
 *
 * Closing the window or pressing Ctrl+C stops the dev session. Closing the
 * window also deletes build/dev/.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  watch,
  type FSWatcher,
} from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { BunPlugin } from "bun";
import type { HollowWindow, WindowOptions } from "../runtime/hollow";
import { createDetachedWindowController } from "../runtime/window";

// The Hollow framework (runtime/, Core/, this scripts/ folder) and the app
// project being run. The `hollow` CLI runs against the current directory and
// exports HOLLOW_APP_ROOT; `bun run dev` inside the repository runs the
// repository's own demo app, where both roots are the same folder.
const frameworkRoot = resolve(import.meta.dir, "..");
const root = process.env.HOLLOW_APP_ROOT ? resolve(process.env.HOLLOW_APP_ROOT) : frameworkRoot;
const args = process.argv.slice(2);

function argValue(name: string): string | undefined {
  const hit = args.find((arg) => arg.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

const ENTRY_CANDIDATES = [
  "src/app.tsx",
  "src/App.tsx",
  "src/app.ts",
  "app/app.tsx",
  "app.tsx",
  "app/index.tsx",
  "demo/app.tsx",
  "src/main.tsx",
  "main.tsx",
  "src/index.tsx",
];

function findEntry(): string {
  const entryArg = argValue("entry");
  if (entryArg) {
    const entry = resolve(root, entryArg);
    if (existsSync(entry)) return entry;
    console.error(`Hollow dev: entry not found: ${entryArg}`);
    process.exit(1);
  }
  let configured: string | undefined;
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (typeof pkg?.hollow?.entry === "string") configured = pkg.hollow.entry;
  } catch { /* no package.json: fall back to conventional entries */ }
  if (configured) {
    const entry = resolve(root, configured);
    if (existsSync(entry)) return entry;
  }
  const found = ENTRY_CANDIDATES.map((candidate) => resolve(root, candidate)).find((path) => existsSync(path));
  if (found) return found;
  console.error("Hollow dev: no app entry found. Set \"hollow\".entry in package.json or pass --entry=<path>.");
  process.exit(1);
}

const entry = findEntry();
const devDir = join(root, "build", "dev");

function log(message: string) {
  console.log(`[hollow dev] ${message}`);
}

// Register the Bun host and import the runtime BEFORE any app bundle loads so
// the bundle's external imports resolve to these exact module instances.
// These imports are relative to this script, so they always load the framework's
// runtime even when the app lives in another folder.
await import("../runtime/host-bun");
const hollow = await import("../runtime/hollow");
const { setLaunchHandler, createWindow } = hollow;

rmSync(devDir, { recursive: true, force: true });
mkdirSync(devDir, { recursive: true });

// --- Externalised runtime files ---------------------------------------------

const runtimeDir = resolve(frameworkRoot, "runtime");
const EXTERNAL_ALIASES: Record<string, string> = {
  "@vaderjs/hollow": resolve(frameworkRoot, "index.ts"),
  "@vaderjs/hollow/jsx-runtime": join(runtimeDir, "jsx-runtime.ts"),
  "@vaderjs/hollow/jsx-dev-runtime": join(runtimeDir, "jsx-runtime.ts"),
};

// Prefer the app's own tsconfig (jsxImportSource: "@vaderjs/hollow"); fall back
// to the framework's when the project does not have one.
const tsconfigPath = [join(root, "tsconfig.json"), join(frameworkRoot, "tsconfig.json")].find(existsSync);

function isInside(parent: string, candidate: string): boolean {
  const rel = relative(parent, candidate);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function resolveRuntimeFile(base: string): string | null {
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null;
}

/** Specifier of `target` relative to the bundle in build/dev/. */
function externalSpecifier(target: string): string {
  let rel = relative(devDir, target).split(sep).join("/");
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

/**
 * Leaves the runtime (index.ts and runtime/**) out of the app bundle. The
 * bundle then imports the live runtime modules, so hooks, component
 * instances, refs and the window all come from a single copy.
 */
const devRuntimePlugin: BunPlugin = {
  name: "hollow-dev-external-runtime",
  setup(build) {
    build.onResolve({ filter: /.*/ }, (bargs) => {
      const alias = EXTERNAL_ALIASES[bargs.path];
      if (alias) return { path: externalSpecifier(alias), external: true };
      if (bargs.path.startsWith("@runtime/")) {
        const target = resolveRuntimeFile(resolve(runtimeDir, bargs.path.slice("@runtime/".length)));
        if (target) return { path: externalSpecifier(target), external: true };
        return undefined;
      }
      // Relative imports that start inside runtime/ (for example a component
      // importing ../hooks) must stay external as well.
      if (bargs.importer && bargs.path.startsWith(".") && isInside(runtimeDir, bargs.importer)) {
        const target = resolveRuntimeFile(resolve(dirname(bargs.importer), bargs.path));
        if (target && isInside(runtimeDir, target)) {
          return { path: externalSpecifier(target), external: true };
        }
      }
      return undefined;
    });
  },
};

// --- Build, import and hot-swap ---------------------------------------------

let buildCounter = 0;
let previousBundle: string | null = null;
let pendingLaunch: { root: () => any; options: WindowOptions } | null = null;
let windowHandle: HollowWindow | null = null;
let windowToken = 0;
let optionsSignature = "";
let shuttingDown = false;

type BuildLog = {
  level?: string;
  message: string;
  position?: { file: string; line: number; column: number } | null;
};

function formatLogs(logs: BuildLog[]): string {
  return logs
    .map((message) => {
      const position = message.position;
      const where = position ? `${relative(root, position.file)}:${position.line}:${position.column} ` : "";
      const kind = message.level === "error" ? "error" : "warning";
      return `  ${kind}: ${where}${message.message}`;
    })
    .join("\n");
}

async function buildApp(): Promise<string> {
  const outName = `app-${++buildCounter}.mjs`;
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: devDir,
    naming: {
      entry: outName,
      chunk: `chunk-${buildCounter}-[hash].js`,
      asset: `asset-${buildCounter}-[hash].[ext]`,
    },
    format: "esm",
    target: "bun",
    splitting: false,
    minify: false,
    sourcemap: "none",
    tsconfig: tsconfigPath,
    plugins: [devRuntimePlugin],
  });
  const problems = formatLogs(result.logs);
  if (!result.success) throw new Error(problems || "Bun.build failed.");
  if (problems) console.warn(problems);
  return join(devDir, outName);
}

async function loadBundle(): Promise<{ root: () => any; options: WindowOptions }> {
  const bundle = await buildApp();
  pendingLaunch = null;
  await import(`${pathToFileURL(bundle).href}?v=${buildCounter}`);
  if (previousBundle && previousBundle !== bundle) rmSync(previousBundle, { force: true });
  previousBundle = bundle;
  if (!pendingLaunch) {
    throw new Error(
      "The app did not call launchApp() at the top level. Dev mode needs a launchApp(() => <App />, options) call.",
    );
  }
  return pendingLaunch;
}

/** Dev windows always enable the inspector and debug HUD unless the app opts out. */
function normalizeOptions(options: WindowOptions): WindowOptions {
  return { ...options, inspector: options.inspector ?? true, devtools: options.devtools ?? true };
}

async function openWindow(rootFactory: () => any, rawOptions: WindowOptions): Promise<HollowWindow> {
  const token = ++windowToken;
  const options = normalizeOptions(rawOptions);
  const win = await createWindow(rootFactory, options);
  optionsSignature = JSON.stringify(options);
  windowHandle = win;
  void Promise.resolve(win.run())
    .catch((error: unknown) => {
      console.error("[hollow dev] window loop failed:", error);
    })
    .then(() => {
      // Only the window the user sees closing ends the session; replaced
      // windows (option changes) have already bumped the token.
      if (token === windowToken && !shuttingDown) shutdown(true);
    });
  return win;
}

async function startOrReload(): Promise<void> {
  const started = performance.now();
  try {
    const { root: rootFactory, options } = await loadBundle();
    const elapsed = Math.round(performance.now() - started);
    if (!windowHandle) {
      await openWindow(rootFactory, options);
      log(`started ${relative(root, entry)} in ${elapsed} ms`);
      log("dev tools: F12 inspector, F3 performance HUD and diagnostics (Esc closes the inspector)");
    } else if (JSON.stringify(normalizeOptions(options)) !== optionsSignature) {
      // Size, padding, scrollbar, stylesheets and inspector only apply to a new window.
      const old = windowHandle;
      windowToken++;
      windowHandle = null;
      try { old.close(); } catch { /* already closed */ }
      await openWindow(rootFactory, options);
      log(`window options changed - reopened window in ${elapsed} ms`);
    } else {
      windowHandle.reload(rootFactory);
      log(`hot reloaded in ${elapsed} ms`);
    }
  } catch (error) {
    console.error(`[hollow dev] build failed:\n${error instanceof Error ? error.message : String(error)}`);
    if (windowHandle) {
      try { windowHandle.reportError(error); } catch { /* window already gone */ }
    }
  }
}

// --- File watching -----------------------------------------------------------

const IGNORED_DIRS = new Set([
  "node_modules", ".git", "build", "dist", "Core", ".cache", ".turbo", ".next", ".svelte-kit", "coverage",
]);
const WATCHED_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css", ".scss", ".html",
  ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".ttf", ".otf", ".woff", ".woff2",
]);

const watchers = new Map<string, FSWatcher>();

function isIgnored(fullPath: string): boolean {
  const rel = relative(root, fullPath);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return true;
  return rel.split(sep).some((part) => IGNORED_DIRS.has(part));
}

function isRelevant(fullPath: string): boolean {
  if (isIgnored(fullPath)) return false;
  if (resolve(fullPath) === entry) return true;
  return WATCHED_EXTENSIONS.has(extname(fullPath).toLowerCase());
}

function watchDirectory(dir: string): void {
  if (watchers.has(dir) || isIgnored(dir)) return;
  try {
    const watcher = watch(dir, (_event, filename) => {
      if (!filename) { scheduleRebuild(); return; }
      const changed = join(dir, filename.toString());
      if (isRelevant(changed)) scheduleRebuild();
      // A new directory may contain files the watcher should follow.
      if (existsSync(changed)) {
        try {
          if (statSync(changed).isDirectory()) scheduleRescan();
        } catch { /* vanished between the event and the stat */ }
      }
    });
    watcher.on("error", () => { watchers.delete(dir); try { watcher.close(); } catch { /* ignore */ } });
    watchers.set(dir, watcher);
  } catch { /* directory vanished or is not watchable */ }
}

function scanDirectories(dir: string): void {
  watchDirectory(dir);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const item of entries) {
    if (!item.isDirectory()) continue;
    const child = join(dir, item.name);
    if (isIgnored(child)) continue;
    scanDirectories(child);
  }
}

let rebuildTimer: ReturnType<typeof setTimeout> | null = null;
let rescanTimer: ReturnType<typeof setTimeout> | null = null;
let rebuilding = false;
let rebuildQueued = false;

function scheduleRebuild(): void {
  if (shuttingDown) return;
  if (rebuildTimer) clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => {
    rebuildTimer = null;
    void runRebuild();
  }, 60);
}

async function runRebuild(): Promise<void> {
  if (shuttingDown) return;
  if (rebuilding) { rebuildQueued = true; return; }
  rebuilding = true;
  try {
    do {
      rebuildQueued = false;
      await startOrReload();
    } while (rebuildQueued && !shuttingDown);
  } finally {
    rebuilding = false;
  }
}

function scheduleRescan(): void {
  if (shuttingDown || rescanTimer) return;
  rescanTimer = setTimeout(() => {
    rescanTimer = null;
    scanDirectories(root);
  }, 120);
}

function shutdown(fromWindow: boolean): void {
  if (shuttingDown) return;
  shuttingDown = true;
  log("stopping dev session");
  for (const watcher of watchers.values()) {
    try { watcher.close(); } catch { /* ignore */ }
  }
  watchers.clear();
  if (rebuildTimer) clearTimeout(rebuildTimer);
  if (rescanTimer) clearTimeout(rescanTimer);
  if (!fromWindow) {
    try { windowHandle?.close(); } catch { /* already closed */ }
  }
  windowHandle = null;
  try { rmSync(devDir, { recursive: true, force: true }); } catch { /* best effort */ }
  process.exit(0);
}

process.on("SIGINT", () => shutdown(false));
process.on("SIGTERM", () => shutdown(false));

// --- Go ----------------------------------------------------------------------

// Capture the app's launchApp(root, options) call instead of opening a window.
setLaunchHandler((rootFactory, options) => {
  pendingLaunch = { root: rootFactory, options };
  return Promise.resolve({
    ...createDetachedWindowController(),
    close() {},
    requestRedraw() {},
    reload() {},
    reportError() {},
    run: async () => {},
  } satisfies HollowWindow);
});

log(`watching ${relative(root, entry)} (press Ctrl+C or close the window to stop)`);
await startOrReload();
scanDirectories(root);
