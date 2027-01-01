/**
 * Hollow build script — one command for every platform.
 *
 *   bun run build            single-file executable in dist/
 *                              Windows -> dist/<Name>.exe  (embeds Core/build/hollow.dll)
 *                              Linux   -> dist/<Name>      (embeds Core/build/libhollow-linux-<arch>.so)
 *                              macOS   -> dist/<Name>      (embeds Core/build/libhollow-darwin-<arch>.dylib)
 *   bun run build:android    generates build/android/ from Core/android/template/, bundles
 *                            the app for QuickJS, and builds an APK if Gradle is available
 *
 * The app is detected from package.json:
 *
 *   "hollow": {
 *     "entry": "demo/app.tsx",
 *     "name": "HollowDemo",
 *     "appName": "Hollow Demo"
 *   }
 *
 * Without a "hollow" section the script looks for a conventional entry
 * (src/app.tsx, src/App.tsx, app/app.tsx, app.tsx, demo/app.tsx, ...).
 *
 * Options:
 *   --platform=win32|linux|darwin|android  Build for another platform (win32/linux/darwin
 *                                    are cross-compiled with the CC compiler)
 *   --entry=<path>                   Override the detected app entry
 *   --name=<name>                    Override the detected executable/app name
 *   --release                        (Android) run assembleRelease; signed when keystore.properties
 *                                    or HOLLOW_KEYSTORE* environment variables are configured
 *   --no-gradle                      (Android) generate the project and bundle only
 *   --console                        (Windows) keep the console window for debugging;
 *                                    production builds default to no console window
 *   --aot                            Use Bun's experimental AOT compiler (`bun compile`):
 *                                    TypeScript is compiled to machine code at build
 *                                    time, no JIT is shipped, the exe is roughly half
 *                                    the size. Native builds only — Bun cannot AOT
 *                                    cross-compile, so it is refused when the target
 *                                    differs from the host OS.
 *   --trim                           Drop Bun/Node APIs the app never calls from the
 *                                    executable (combines with --aot)
 *   --no-install-deps                (Linux) Do not auto-install missing build packages
 *                                    (X11/Cairo/GTK 3/GStreamer dev) or GStreamer
 *                                    runtime codec plugins via the system package
 *                                    manager. Auto-install asks for sudo when needed.
 *   --windows-icon=<file.ico>        (Windows) exe icon. Default: "hollow".icon in
 *                                    package.json, else the first of assets/icon.ico,
 *                                    icon.ico, build/icon.ico, resources/icon.ico.
 *                                    NOTE: all --windows-* metadata is applied by Bun
 *                                    only when building ON Windows; cross-builds keep
 *                                    Bun's defaults and print a note.
 *   --windows-title=<text>           (Windows) product name (default: appName)
 *   --windows-description=<text>     (Windows) file description (default:
 *                                    "hollow".description, package.json description)
 *   --windows-version=<a.b.c.d>      (Windows) exe version (default: "hollow".version
 *                                    or package.json version, padded to 4 parts)
 *   --windows-publisher=<text>       (Windows) company name (default:
 *                                    "hollow".publisher, package.json author)
 *   --windows-copyright=<text>       (Windows) copyright line (default:
 *                                    "hollow".copyright)
 * Environment:
 *   CC                               C compiler to use instead of auto-detection
 *   HOLLOW_NO_INSTALL_DEPS=1         Same as --no-install-deps on Linux
 *   ANDROID_HOME / ANDROID_SDK_ROOT  Android SDK location (written to local.properties)
 *   GRADLE                           Gradle executable to use for assembleDebug
 */
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { BunPlugin } from "bun";

// The Hollow framework (runtime/, Core/, this scripts/ folder) and the app
// project being built. The `hollow` CLI runs against the current directory and
// exports HOLLOW_APP_ROOT; `bun run build` inside the repository builds the
// repository's own app, where both roots are the same folder. Everything the
// app owns (package.json, entry, dist/, build/, Core/build/) lives under root;
// everything the framework provides (C sources, runtime/, Android template)
// comes from frameworkRoot.
const frameworkRoot = resolve(import.meta.dir, "..");
const root = process.env.HOLLOW_APP_ROOT ? resolve(process.env.HOLLOW_APP_ROOT) : frameworkRoot;
const args = process.argv.slice(2);

// Prefer the app's tsconfig (JSX through @vaderjs/hollow); fall back to the
// framework's for projects without one.
const tsconfigPath = [join(root, "tsconfig.json"), join(frameworkRoot, "tsconfig.json")].find(existsSync);

function argValue(name: string): string | undefined {
  const hit = args.find((arg) => arg.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

function fail(lines: string[]): never {
  for (const line of lines) console.error(line);
  process.exit(1);
}

function run(
  cmd: string[],
  opts: { capture?: boolean; cwd?: string } = {},
): { code: number; out: string } {
  try {
    const result = Bun.spawnSync(cmd, {
      cwd: opts.cwd ?? root,
      stdout: opts.capture ? "pipe" : "inherit",
      stderr: opts.capture ? "pipe" : "inherit",
    });
    const out = opts.capture ? new TextDecoder().decode(result.stdout ?? new Uint8Array()).trim() : "";
    return { code: result.exitCode ?? 1, out };
  } catch {
    return { code: 1, out: "" };
  }
}

function relToRoot(path: string): string {
  return path.startsWith(root) ? path.slice(root.length + 1).split(sep).join("/") : path;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

// ---------------------------------------------------------------------------
// Project detection
// ---------------------------------------------------------------------------

interface Project {
  entry: string;
  name: string;
  appName: string;
  version: string;
  /** Windows exe metadata (only used when building for win32). */
  icon: string | null;
  description: string;
  publisher: string | null;
  copyright: string | null;
}

const ICON_CANDIDATES = [
  "assets/icon.ico",
  "icon.ico",
  "build/icon.ico",
  "resources/icon.ico",
  "assets/app.ico",
  "app.ico",
];

/** "1.2.3" -> "1.2.3.0", "v2.0" -> "2.0.0.0", "1.2.3-beta.1" -> "1.2.3.0". */
function windowsVersionNumber(version: string): string {
  const parts = version
    .trim()
    .replace(/^v/i, "")
    .split(/[.+-]/)
    .slice(0, 4)
    .map((part) => {
      const n = Number.parseInt(part.replace(/[^0-9].*$/, ""), 10);
      return Number.isFinite(n) ? Math.min(Math.max(n, 0), 65535) : 0;
    });
  while (parts.length < 4) parts.push(0);
  return parts.join(".");
}

function authorName(author: unknown): string | null {
  const raw = typeof author === "string" ? author : typeof (author as any)?.name === "string" ? (author as any).name : "";
  const name = raw.replace(/\s*<[^>]*>/g, "").replace(/\s*\([^)]*\)/g, "").trim();
  return name || null;
}

function toPascal(input: string): string {
  return input
    .replace(/^@[^/]+\//, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join("");
}

function humanize(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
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

function detectProject(): Project {
  let pkg: any = {};
  const pkgPath = join(root, "package.json");
  if (existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    } catch (error) {
      fail([`Hollow: could not parse package.json: ${(error as Error).message}`]);
    }
  }
  const config = typeof pkg.hollow === "object" && pkg.hollow !== null ? pkg.hollow : {};

  const entryArg = argValue("entry");
  const entry = entryArg
    ? resolve(root, entryArg)
    : typeof config.entry === "string"
      ? resolve(root, config.entry)
      : ENTRY_CANDIDATES.map((candidate) => resolve(root, candidate)).find((path) => existsSync(path));

  if (!entry || !existsSync(entry)) {
    fail([
      "Hollow: no app entry found.",
      entryArg || config.entry
        ? `  Looked for: ${entryArg ?? config.entry}`
        : `  Looked for: ${ENTRY_CANDIDATES.join(", ")}`,
      "",
      "Point the build at your app in package.json:",
      '  "hollow": { "entry": "src/app.tsx", "name": "MyApp", "appName": "My App" }',
      "or pass --entry=<path> --name=<name>.",
    ]);
  }

  const base = basename(entry).replace(/\.[^.]+$/, "");
  const generic = /^(app|main|index)$/i.test(base);
  const packageName = typeof pkg.name === "string" ? toPascal(pkg.name) : "";

  const rawName = argValue("name") ?? (typeof config.name === "string" && config.name.trim()) ?? (generic ? packageName : toPascal(base)) ?? "";
  const name = rawName.replace(/[^A-Za-z0-9._-]/g, "");
  if (!name) {
    fail([
      "Hollow: could not work out a name for the app build.",
      "  Set it in package.json:  \"hollow\": { \"name\": \"MyApp\", \"appName\": \"My App\" }",
      "  or pass --name=MyApp.",
    ]);
  }

  const appName =
    (typeof config.appName === "string" && config.appName.trim()) || humanize(name) || name;
  const version =
    (typeof config.version === "string" && config.version.trim()) ||
    (typeof pkg.version === "string" && pkg.version.trim()) ||
    "0.1.0";

  const iconSetting =
    argValue("windows-icon") ??
    (typeof config.icon === "string" && config.icon.trim() ? config.icon : undefined) ??
    (typeof config.windowsIcon === "string" && config.windowsIcon.trim() ? config.windowsIcon : undefined);
  const icon = iconSetting
    ? resolve(root, iconSetting)
    : ICON_CANDIDATES.map((candidate) => resolve(root, candidate)).find((path) => existsSync(path)) ?? null;

  const description =
    argValue("windows-description") ||
    (typeof config.description === "string" && config.description.trim()) ||
    (typeof pkg.description === "string" && pkg.description.trim()) ||
    appName;
  const publisher =
    argValue("windows-publisher") ||
    (typeof config.publisher === "string" && config.publisher.trim()) ||
    authorName(pkg.author) ||
    null;
  const copyright =
    argValue("windows-copyright") || (typeof config.copyright === "string" && config.copyright.trim()) || null;

  return { entry, name, appName, version, icon, description, publisher, copyright };
}

// ---------------------------------------------------------------------------
// Native backend (Windows DLL / Linux shared library)
// ---------------------------------------------------------------------------

type DesktopTarget = "win32" | "linux" | "darwin";

function findCompiler(paths: string[], names: string[]): string | null {
  const cc = process.env.CC?.trim();
  if (cc) return cc;
  for (const name of names) {
    const hit = Bun.which(name);
    if (hit) return hit;
  }
  for (const path of paths) {
    if (path && existsSync(path)) return path;
  }
  return null;
}

function linuxArchName(arch: string): string {
  if (arch === "arm64") return "aarch64";
  if (arch === "x64") return "x86_64";
  fail([`Hollow: unsupported Linux architecture "${arch}" (x64 and arm64 are supported).`]);
}

const LINUX_BUILD_PC_FILES = ["x11", "cairo", "gtk+-3.0", "gstreamer-1.0", "gstreamer-app-1.0"] as const;

const LINUX_BUILD_PACKAGES: Record<string, string[]> = {
  "apt-get": [
    "build-essential",
    "pkg-config",
    "libx11-dev",
    "libcairo2-dev",
    "libgtk-3-dev",
    "libgstreamer1.0-dev",
    "libgstreamer-plugins-base1.0-dev",
  ],
  dnf: [
    "gcc",
    "pkgconf-pkg-config",
    "libX11-devel",
    "cairo-devel",
    "gtk3-devel",
    "gstreamer1-devel",
    "gstreamer1-plugins-base-devel",
  ],
  pacman: ["gcc", "pkgconf", "libx11", "cairo", "gtk3", "gstreamer", "gst-plugins-base"],
  zypper: [
    "gcc",
    "pkg-config",
    "libX11-devel",
    "cairo-devel",
    "gtk3-devel",
    "gstreamer1-devel",
    "gstreamer1-plugins-base-devel",
  ],
};

/** GStreamer runtime plugins checked before building; libav carries H.264/AAC. */
const LINUX_GST_RUNTIME_PLUGINS = ["libgstisomp4.so", "libgstsoup.so", "libgstlibav.so"] as const;

/** Runtime GStreamer codec packages, installed in best-effort groups per package manager. */
const LINUX_GST_RUNTIME_PACKAGES: Record<string, string[][]> = {
  "apt-get": [
    ["gstreamer1.0-plugins-good", "gstreamer1.0-plugins-bad", "gstreamer1.0-libav"],
    ["gstreamer1.0-plugins-ugly"],
  ],
  dnf: [["gstreamer1-plugins-good", "gstreamer1-plugins-bad-free"]],
  pacman: [
    ["gst-plugins-good", "gst-plugins-bad", "gst-libav"],
    ["gst-plugins-ugly"],
  ],
  zypper: [
    ["gstreamer-plugins-good", "gstreamer-plugins-bad", "gstreamer-plugins-libav"],
    ["gstreamer-plugins-ugly"],
  ],
};

function missingLinuxBuildPackages(): string[] {
  return LINUX_BUILD_PC_FILES.filter((name) => run(["pkg-config", "--exists", name], { capture: true }).code !== 0);
}

function missingLinuxGstRuntimePlugins(): string[] {
  const dir = run(["pkg-config", "--variable=pluginsdir", "gstreamer-1.0"], { capture: true });
  if (dir.code !== 0 || !dir.out) return [];
  return LINUX_GST_RUNTIME_PLUGINS.filter((name) => !existsSync(join(dir.out, name)));
}

function linuxGstRuntimeHint(): string[] {
  return [
    "  Install the GStreamer runtime codec packages so formats like MP4 (H.264/AAC) and WebM play:",
    "    Debian/Ubuntu: sudo apt-get install -y gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly gstreamer1.0-libav",
    "    Fedora:        sudo dnf install -y gstreamer1-plugins-good gstreamer1-plugins-bad-free   (gstreamer1-libav and gstreamer1-plugins-ugly are in RPM Fusion)",
    "    Arch:          sudo pacman -S --noconfirm gst-plugins-good gst-plugins-bad gst-plugins-ugly gst-libav",
    "  Pass --no-install-deps (or set HOLLOW_NO_INSTALL_DEPS=1) to skip automatic installation.",
  ];
}

function linuxInstallHint(): string[] {
  return [
    "  Install the X11/Cairo/GTK 3/GStreamer development packages:",
    "    Debian/Ubuntu: sudo apt-get install -y build-essential pkg-config libx11-dev libcairo2-dev libgtk-3-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev",
    "    Fedora:        sudo dnf install -y gcc pkgconf-pkg-config libX11-devel cairo-devel gtk3-devel gstreamer1-devel gstreamer1-plugins-base-devel",
    "    Arch:          sudo pacman -S --noconfirm gcc pkgconf libx11 cairo gtk3 gstreamer gst-plugins-base",
    "  Pass --no-install-deps (or set HOLLOW_NO_INSTALL_DEPS=1) to skip automatic installation.",
  ];
}

let aptCacheUpdated = false;

/** Installs Linux packages with the system package manager (sudo prompts if needed). */
function installLinuxPackages(manager: string, packages: string[]): boolean {
  const managerPath = Bun.which(manager);
  if (!managerPath) return false;
  const baseArgs =
    manager === "apt-get"
      ? ["install", "-y", ...packages]
      : manager === "dnf"
        ? ["install", "-y", ...packages]
        : manager === "pacman"
          ? ["-S", "--noconfirm", ...packages]
          : ["--non-interactive", "install", ...packages];

  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  let prefix: string[];
  if (isRoot) {
    prefix = [managerPath];
  } else {
    const sudo = Bun.which("sudo");
    if (!sudo) return false;
    const passwordless = spawnSync(sudo, ["-n", "true"], { stdio: "ignore" }).status === 0;
    // Without passwordless sudo we can still prompt for the password, but only
    // when the build is running in an interactive terminal.
    if (!passwordless && !process.stdin.isTTY) return false;
    prefix = passwordless ? [sudo, "-n", managerPath] : [sudo, managerPath];
  }

  const env = { ...process.env, ...(manager === "apt-get" ? { DEBIAN_FRONTEND: "noninteractive" } : {}) };
  if (manager === "apt-get" && !aptCacheUpdated) {
    // Refresh package lists once per run (silently); a stale cache is the usual
    // reason a fresh container or WSL image cannot find a package.
    aptCacheUpdated = true;
    spawnSync(prefix[0], [...prefix.slice(1), "update"], { stdio: "ignore", env });
  }
  const cmd = [...prefix, ...baseArgs];
  console.log(`  $ ${cmd.join(" ")}`);
  const result = spawnSync(cmd[0], cmd.slice(1), { stdio: "inherit", env });
  return result.status === 0;
}

/** Checks Linux build + GStreamer runtime dependencies and auto-installs what is missing. */
function ensureLinuxBuildDeps(): void {
  const disabled =
    process.platform !== "linux" ||
    args.includes("--no-install-deps") ||
    process.env.HOLLOW_NO_INSTALL_DEPS === "1";
  const manager = ["apt-get", "dnf", "pacman", "zypper"].find((name) => Bun.which(name));

  const missing = missingLinuxBuildPackages();
  if (missing.length > 0) {
    console.log(`Hollow: missing Linux build dependencies (${missing.join(", ")}).`);
    let installed = false;
    if (!disabled && manager) {
      console.log("  Installing them with the system package manager...");
      if (installLinuxPackages(manager, LINUX_BUILD_PACKAGES[manager])) {
        installed = missingLinuxBuildPackages().length === 0;
      }
      if (installed) {
        console.log("  Linux build dependencies installed.");
      } else {
        console.log("  Automatic installation was not possible or incomplete (no sudo, failed, or the package is unavailable).");
      }
    } else if (disabled) {
      console.log("  Skipped because --no-install-deps / HOLLOW_NO_INSTALL_DEPS=1 is set.");
    } else {
      console.log("  Automatic installation was not possible (no supported package manager).");
    }
    if (!installed) {
      for (const line of linuxInstallHint()) console.log(line);
    }
  }

  // Runtime GStreamer codec plugins: best-effort, never fails the build.
  if (!manager || process.platform !== "linux") return;
  const missingPlugins = missingLinuxGstRuntimePlugins();
  if (missingPlugins.length === 0) return;
  console.log(`Hollow: missing GStreamer runtime plugins (${missingPlugins.join(", ")}).`);
  if (disabled) {
    for (const line of linuxGstRuntimeHint()) console.log(line);
    return;
  }
  console.log("  Installing the GStreamer runtime codec packages...");
  for (const group of LINUX_GST_RUNTIME_PACKAGES[manager] ?? []) {
    if (missingLinuxGstRuntimePlugins().length === 0) break;
    installLinuxPackages(manager, group);
  }
  const stillMissing = missingLinuxGstRuntimePlugins();
  if (stillMissing.length === 0) {
    console.log("  GStreamer runtime plugins installed.");
  } else {
    console.log(`  GStreamer runtime plugins still missing: ${stillMissing.join(", ")}.`);
    for (const line of linuxGstRuntimeHint()) console.log(line);
  }
}

interface LinuxBuildFlags {
  cflags: string[];
  libs: string[];
  /** True when gtk+-3.0 is available, enabling native dialogs and notifications. */
  gtk: boolean;
  /** True when gstreamer-1.0 + gstreamer-app-1.0 are available, enabling native audio/video. */
  gst: boolean;
}

/** X11 + Cairo flags via pkg-config, plus optional GTK 3 + GIO and GStreamer 1.0. */
function linuxBuildFlags(): LinuxBuildFlags {
  const split = (out: string) => out.split(/\s+/).filter(Boolean);
  const cflags = run(["pkg-config", "--cflags", "x11", "cairo"], { capture: true });
  const libs = run(["pkg-config", "--libs", "x11", "cairo"], { capture: true });
  const flags: LinuxBuildFlags =
    cflags.code === 0 && libs.code === 0
      ? { cflags: split(cflags.out), libs: split(libs.out), gtk: false, gst: false }
      : { cflags: [], libs: ["-lX11", "-lcairo"], gtk: false, gst: false };
  flags.libs = [...flags.libs, "-ldl"];

  const gtkCflags = run(["pkg-config", "--cflags", "gtk+-3.0"], { capture: true });
  const gtkLibs = run(["pkg-config", "--libs", "gtk+-3.0"], { capture: true });
  if (gtkCflags.code === 0 && gtkLibs.code === 0) {
    flags.gtk = true;
    flags.cflags = ["-DHOLLOW_HAVE_GTK3", ...flags.cflags, ...split(gtkCflags.out)];
    flags.libs = [...flags.libs, ...split(gtkLibs.out)];
  }

  const gstCflags = run(["pkg-config", "--cflags", "gstreamer-1.0", "gstreamer-app-1.0"], { capture: true });
  const gstLibs = run(["pkg-config", "--libs", "gstreamer-1.0", "gstreamer-app-1.0"], { capture: true });
  if (gstCflags.code === 0 && gstLibs.code === 0) {
    flags.gst = true;
    flags.cflags = ["-DHOLLOW_HAVE_GSTREAMER", ...flags.cflags, ...split(gstCflags.out)];
    flags.libs = [...flags.libs, ...split(gstLibs.out)];
  }
  return flags;
}

function nativeLibName(target: DesktopTarget, arch: string): string {
  if (target === "win32") return "hollow.dll";
  if (target === "darwin") return `libhollow-darwin-${arch === "arm64" ? "arm64" : "x64"}.dylib`;
  return `libhollow-linux-${linuxArchName(arch)}.so`;
}

/** Compiles the backend for `target` into Core/build/ and returns the file name. */
function buildNativeLibrary(target: DesktopTarget, arch: string): string {
  const outDir = join(root, "Core", "build");
  mkdirSync(outDir, { recursive: true });

  let output: string;
  let compile: string[];

  if (target === "win32") {
    const home = process.env.USERPROFILE ?? homedir();
    const gcc = findCompiler(
      [
        join(home, "mingw64", "bin", "gcc.exe"),
        "C:\\msys64\\mingw64\\bin\\gcc.exe",
        "C:\\msys64\\ucrt64\\bin\\gcc.exe",
        "C:\\mingw64\\bin\\gcc.exe",
        "C:\\TDM-GCC-64\\bin\\gcc.exe",
      ],
      process.platform === "win32"
        ? ["gcc"]
        : ["x86_64-w64-mingw32-gcc", "x86_64-w64-mingw32-gcc-posix", "gcc"],
    );
    if (!gcc) {
      fail([
        "Hollow: no C compiler found for Windows.",
        "  Looked for gcc on PATH and in %USERPROFILE%\\mingw64\\bin.",
        "  Install MinGW-w64 GCC (MSYS2: pacman -S mingw-w64-x86_64-gcc, or WinLibs),",
        "  add its bin folder to PATH, or set CC to the full path of gcc.exe.",
        "  Then run: bun run build",
      ]);
    }

    output = join(outDir, "hollow.dll");
    compile = [
      gcc,
      "-shared",
      "-O2",
      "-std=gnu11",
      "-static-libgcc",
      // Static-link MinGW runtime pieces (libgcc and libwinpthread) so hollow.dll
      // loads without the MinGW bin folder on PATH - otherwise dlopen fails with
      // error 126 when libwinpthread-1.dll cannot be found.
      "-static",
      join(frameworkRoot, "Core", "win32", "windows.c"),
      "-o",
      output,
      "-lgdiplus",
      "-lgdi32",
      "-luser32",
      "-lmsimg32",
      "-lshell32",
      "-lole32",
      "-luuid",
      "-lmfplat",
      "-lmfreadwrite",
      "-lmfuuid",
      "-lwinmm",
      "-lm",
    ];
  } else if (target === "darwin") {
    const cc = findCompiler([], ["clang", "cc"]);
    if (!cc) {
      fail([
        "Hollow: no Objective-C compiler found for macOS.",
        "  Install the Xcode command line tools: xcode-select --install",
        "  Then run: bun run build",
      ]);
    }

    output = join(outDir, nativeLibName("darwin", arch));
    compile = [
      cc,
      "-dynamiclib",
      "-fno-objc-arc",
      "-O2",
      "-std=gnu11",
      "-Wall",
      "-Wextra",
      "-Wno-unused-parameter",
      "-Wno-unused-function",
      "-Wno-sign-compare",
      "-Wno-deprecated-declarations",
      join(frameworkRoot, "Core", "common", "hollow_core.c"),
      join(frameworkRoot, "Core", "common", "hollow_css.c"),
      join(frameworkRoot, "Core", "macos", "macos.m"),
      "-o",
      output,
      "-framework",
      "Cocoa",
      "-framework",
      "CoreGraphics",
      "-framework",
      "Foundation",
      "-ldl",
      "-lm",
    ];
  } else {
    const cc = findCompiler([], ["gcc", "cc", "clang"]);
    if (!cc) {
      fail([
        "Hollow: no C compiler found for Linux.",
        "  Install gcc and the X11/Cairo/GTK 3 development headers:",
        "    Debian/Ubuntu: sudo apt install build-essential libx11-dev libcairo2-dev libgtk-3-dev pkg-config",
        "    Fedora:        sudo dnf install gcc libX11-devel cairo-devel gtk3-devel pkgconf-pkg-config",
        "    Arch:          sudo pacman -S gcc libx11 cairo gtk3 pkgconf",
        "  Then run: bun run build",
      ]);
    }

    ensureLinuxBuildDeps();
    const linuxFlags = linuxBuildFlags();
    if (!linuxFlags.gtk) {
      console.log("  note: gtk+-3.0 not found via pkg-config; Linux file dialogs and notifications are disabled.");
      console.log("        Install libgtk-3-dev (Debian/Ubuntu) or gtk3-devel (Fedora) to enable them.");
    }
    if (!linuxFlags.gst) {
      console.log("  note: gstreamer-1.0 + gstreamer-app-1.0 not found via pkg-config; Linux audio/video playback is disabled.");
      console.log("        Install libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev (Debian/Ubuntu)");
      console.log("        or gstreamer1-devel gstreamer1-plugins-base-devel (Fedora) to enable it.");
    }

    output = join(outDir, nativeLibName("linux", arch));
    compile = [
      cc,
      "-shared",
      "-fPIC",
      "-O2",
      "-std=gnu11",
      "-Wall",
      "-Wextra",
      "-Wno-unused-parameter",
      "-Wno-unused-function",
      "-Wno-sign-compare",
      "-Wno-deprecated-declarations",
      ...linuxFlags.cflags,
      join(frameworkRoot, "Core", "linux", "linux.c"),
      "-o",
      output,
      ...linuxFlags.libs,
      "-lm",
    ];
  }

  const result = run(compile);
  if (result.code !== 0 || !existsSync(output)) {
    fail(
      target === "linux"
        ? [
            "Hollow: Linux build failed (see the compiler output above).",
            "  Missing X11/Xlib.h, cairo/cairo.h, gtk/gtk.h or gst/gst.h means the dev packages are not installed:",
            "    sudo apt install build-essential libx11-dev libcairo2-dev libgtk-3-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev pkg-config",
          ]
        : target === "darwin"
          ? [
              "Hollow: macOS build failed (see the compiler output above).",
              "  Make sure the Xcode command line tools are installed (xcode-select --install) and try again.",
            ]
          : [
              "Hollow: Windows build failed (see the compiler output above).",
              "  Make sure MinGW-w64 gcc is installed and try again, or set CC to your gcc.exe.",
              "  When cross-compiling from Linux: CC=x86_64-w64-mingw32-gcc bun run build --platform=win32",
            ],
    );
  }
  return basename(output);
}

function desktopArch(target: DesktopTarget): string {
  // Cross-builds target x64; native builds follow the host CPU.
  if (target !== process.platform) return "x64";
  return process.arch === "arm64" ? "arm64" : "x64";
}

// ---------------------------------------------------------------------------
// Windows PE subsystem (console window on/off)
// ---------------------------------------------------------------------------

// IMAGE_SUBSYSTEM_WINDOWS_CUI = 3 (opens a console), IMAGE_SUBSYSTEM_WINDOWS_GUI = 2 (no console).
// The Subsystem field sits at offset 68 of the optional header in both PE32 and PE32+.
const PE_SUBSYSTEM_OFFSET = 24 + 68;

/** Returns the file offset of the PE Subsystem field, or null if not a PE file. */
function peSubsystemOffset(path: string): number | null {
  const fd = openSync(path, "r");
  try {
    const dos = Buffer.alloc(0x40);
    if (readSync(fd, dos, 0, dos.length, 0) !== dos.length) return null;
    if (dos[0] !== 0x4d || dos[1] !== 0x5a) return null; // "MZ"
    const pe = dos.readUInt32LE(0x3c);
    const head = Buffer.alloc(PE_SUBSYSTEM_OFFSET + 2);
    if (readSync(fd, head, 0, head.length, pe) !== head.length) return null;
    if (head.toString("latin1", 0, 4) !== "PE\0\0") return null;
    const magic = head.readUInt16LE(24);
    if (magic !== 0x10b && magic !== 0x20b) return null;
    return pe + PE_SUBSYSTEM_OFFSET;
  } finally {
    closeSync(fd);
  }
}

function readPeSubsystem(path: string): number | null {
  const offset = peSubsystemOffset(path);
  if (offset === null) return null;
  const fd = openSync(path, "r");
  try {
    const value = Buffer.alloc(2);
    if (readSync(fd, value, 0, 2, offset) !== 2) return null;
    return value.readUInt16LE(0);
  } finally {
    closeSync(fd);
  }
}

function writePeSubsystem(path: string, value: number): boolean {
  const offset = peSubsystemOffset(path);
  if (offset === null) return false;
  const fd = openSync(path, "r+");
  try {
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16LE(value, 0);
    return writeSync(fd, bytes, 0, 2, offset) === 2;
  } finally {
    closeSync(fd);
  }
}

// ---------------------------------------------------------------------------
// Desktop executable
// ---------------------------------------------------------------------------

/** Relative ESM specifier from `fromDir` to `target` (forward slashes, "./" prefix). */
function importSpecifier(fromDir: string, target: string): string {
  const rel = relative(fromDir, target).split(sep).join("/");
  if (/^[A-Za-z]:/.test(rel)) return target.split(sep).join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

function buildDesktop(target: DesktopTarget, project: Project): void {
  const started = Date.now();
  const arch = desktopArch(target);
  const lib = buildNativeLibrary(target, arch);
  const libPath = join(root, "Core", "build", lib);
  const libSize = statSync(libPath).size;

  // Stage the embedded asset and a tiny generated entry next to each other so the
  // imports are plain relative specifiers on every OS (no drive letters or spaces).
  const stageDir = join(root, "build", "desktop");
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });
  copyFileSync(libPath, join(stageDir, lib));

  // Make sure Bun actually bundles the app and not a stale copy of the stage dir.
  rmSync(join(stageDir, "entry.ts"), { force: true });

  const appSpecifier = importSpecifier(stageDir, project.entry);
  // Imported first so the crash-log handlers are installed before any app code
  // runs; a GUI-subsystem Windows exe has no console to show startup errors in.
  const crashLogSpecifier = importSpecifier(stageDir, join(frameworkRoot, "runtime", "crash-log.ts"));
  // The build's app name pins the storage folder, so a renamed exe keeps its data.
  const storageSpecifier = importSpecifier(stageDir, join(frameworkRoot, "runtime", "storage.ts"));
  writeFileSync(
    join(stageDir, "hollow-app-info.ts"),
    [
      "// Generated by scripts/build.ts. Do not edit.",
      `import { configureStorageAppName } from ${JSON.stringify(storageSpecifier)};`,
      `configureStorageAppName(${JSON.stringify(project.name)});`,
      "",
    ].join("\n"),
  );
  const entryFile = join(stageDir, "entry.ts");
  writeFileSync(
    entryFile,
    [
      "// Generated by scripts/build.ts. Do not edit.",
      `import ${JSON.stringify(crashLogSpecifier)};`,
      'import "./hollow-app-info";',
      `import "./${lib}" with { type: "file" };`,
      `import ${JSON.stringify(appSpecifier)};`,
      "",
    ].join("\n"),
  );

  const distDir = join(root, "dist");
  mkdirSync(distDir, { recursive: true });
  const exeName = target === "win32" ? `${project.name}.exe` : project.name;
  const outfile = join(distDir, exeName);
  if (target === "win32" && process.platform === "win32") {
    // A previous demo build may still be running and Windows will not allow
    // an executable to be replaced while it has open handles.
    spawnSync("taskkill", ["/IM", exeName, "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  }
  let removeError: unknown;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      rmSync(outfile, { force: true });
      removeError = undefined;
      break;
    } catch (error) {
      removeError = error;
      const code = (error as { code?: string }).code;
      if (process.platform !== "win32" || !["EACCES", "EBUSY", "EFAULT"].includes(code ?? "")) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  if (removeError) {
    const error = removeError;
    const code = (error as { code?: string }).code;
    if (target === "win32" && (code === "EACCES" || code === "EBUSY" || code === "EFAULT")) {
      fail([
        `Hollow: cannot replace ${relToRoot(outfile)} because Windows has it open.`,
        `Close any running ${exeName} windows or processes, then run the build again.`,
      ]);
    }
    throw error;
  }

  const bunPlat = target === "win32" ? "windows" : target === "darwin" ? "darwin" : "linux";
  const bunTarget = `bun-${bunPlat}-${arch === "arm64" ? "arm64" : "x64"}`;
  // A Windows GUI app should not open a console window in production. `--console`
  // keeps it (useful while debugging: console.log/console.error stay visible).
  const hideConsole = target === "win32" && !args.includes("--console");
  const useAot = args.includes("--aot");
  const useTrim = args.includes("--trim");
  if (useAot && target !== process.platform) {
    fail([
      `Hollow: --aot can only build for the platform it runs on (this machine: ${process.platform}, target: ${target}).`,
      "  Bun's AOT compiler does not cross-compile. Run `bun run build --aot` on that platform,",
      "  or drop --aot to keep the cross-compiled JIT build.",
    ]);
  }
  console.log(
    `Compiling ${relToRoot(project.entry)} into a ${target} executable (${bunTarget}${useAot ? ", AOT" : ""})...`,
  );
  const compileArgs = [
    process.execPath,
    "build",
    "--compile",
    `--target=${bunTarget}`,
    "--outfile",
    outfile,
    // Embed a source map in the executable so stack traces from the packaged
    // app point at the original .ts/.tsx files instead of Bun's internal
    // "/$bunfs/root/..." paths. Bun also writes a "<outfile>.map" sidecar
    // even for inline maps; it is removed below so dist/ stays one file.
    "--sourcemap=inline",
  ];
  if (useAot) compileArgs.push("--aot");
  if (useTrim) compileArgs.push("--trim");
  if (hideConsole) compileArgs.push("--windows-hide-console");
  const winVersion = windowsVersionNumber(project.version);
  const winTitle = argValue("windows-title") || project.appName;
  let metadataEmbedded = false;
  let iconEmbedded = false;
  if (target === "win32") {
    if (process.platform !== "win32") {
      // Bun 1.5 accepts the --windows-* metadata flags only when compiling on
      // Windows itself; a cross-build on Linux/macOS keeps Bun's defaults.
      console.log(
        `  note: Windows exe metadata (title, version, description, publisher, copyright, icon) is embedded only by a build on Windows; this cross-build from ${process.platform} keeps Bun's defaults.`,
      );
    } else {
      metadataEmbedded = true;
      if (project.icon) {
        if (!existsSync(project.icon)) {
          fail([
            `Hollow: Windows icon not found: ${project.icon}`,
            '  Fix "hollow".icon in package.json or pass --windows-icon=<file.ico>,',
            "  or remove assets/icon.ico to fall back to Bun's default icon.",
          ]);
        }
        if (!/\.ico$/i.test(project.icon)) {
          fail([
            `Hollow: --windows-icon needs a Windows .ico file (got ${relToRoot(project.icon)}).`,
            "  Convert a PNG with ImageMagick:",
            "    magick icon.png -define icon:auto-resize=256,128,64,48,32,16 icon.ico",
          ]);
        }
        iconEmbedded = true;
        compileArgs.push(`--windows-icon=${project.icon}`);
      }
      compileArgs.push(`--windows-title=${winTitle}`);
      compileArgs.push(`--windows-description=${project.description}`);
      compileArgs.push(`--windows-version=${winVersion}`);
      if (project.publisher) compileArgs.push(`--windows-publisher=${project.publisher}`);
      if (project.copyright) compileArgs.push(`--windows-copyright=${project.copyright}`);
    }
  }
  compileArgs.push(entryFile);
  const compiled = run(compileArgs);

  if (compiled.code !== 0 || !existsSync(outfile) || statSync(outfile).size === 0) {
    fail([
      "Hollow: compiling the executable failed (see the output above).",
      "  Run `bun build --compile` by hand to see the full Bun error.",
    ]);
  }
  // Bun 1.5 writes a sidecar even with `--sourcemap=inline`; the map is already
  // embedded in the executable, so remove the extra file.
  rmSync(outfile + ".map", { force: true });

  if (target === "win32" && hideConsole) {
    // Bun's --windows-hide-console marks the exe as a Windows GUI binary (PE
    // subsystem 2). Older Bun versions ignore the flag, so check and patch the
    // header directly — the same thing `editbin /SUBSYSTEM:WINDOWS` does.
    const subsystem = readPeSubsystem(outfile);
    if (subsystem === 3) {
      if (!writePeSubsystem(outfile, 2)) {
        fail([`Hollow: could not switch ${relToRoot(outfile)} to the Windows GUI subsystem.`]);
      }
    } else if (subsystem !== 2) {
      console.log("  note: could not read the PE subsystem of the executable; the console window may still show.");
    }
  }

  const size = statSync(outfile).size;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log("");
  console.log(`Built ${relToRoot(outfile)} (${formatSize(size)}) in ${seconds}s`);
  console.log(`  app:    ${relToRoot(project.entry)} ("${project.appName}")`);
  console.log(`  native: ${relToRoot(libPath)} (${formatSize(libSize)}, embedded — no extra files needed)`);
  console.log(
    `  mode:   ${useAot ? "AOT (machine code compiled at build time, no JIT)" : "JIT (JavaScript embedded, compiled while running)"}${
      useTrim ? ", trimmed" : ""
    }`,
  );
  console.log("  maps:   inline source map (stack traces point at the original .ts/.tsx files)");
  if (target === "win32") {
    console.log(
      hideConsole
        ? "  console: none (Windows GUI app; pass --console to keep a console window for debugging)"
        : "  console: attached (--console; remove it for production)",
    );
    if (metadataEmbedded) {
      console.log(
        `  info:   "${winTitle}" v${winVersion}${project.publisher ? ` by ${project.publisher}` : ""}, icon: ${
          iconEmbedded ? relToRoot(project.icon!) : "default (no icon.ico found)"
        }`,
      );
    } else {
      console.log("  info:   Bun defaults (metadata is embedded only by a build on Windows)");
    }
  }
  if (target !== process.platform) {
    console.log(`  cross-compiled on ${process.platform}; copy it to a ${target} machine to run it.`);
  }
  console.log(target === "win32" ? `Run it: dist\\${exeName} (double-click it, or run from any shell)` : `Run it: ./dist/${exeName}`);
}

// ---------------------------------------------------------------------------
// Android: generated Gradle project + QuickJS bundle (+ APK when Gradle exists)
// ---------------------------------------------------------------------------

const ANDROID_PACKAGE = "com.vaderjs.hollow";

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function findAndroidSdk(): string | null {
  const home = process.env.HOME || process.env.USERPROFILE || homedir();
  const localAppData = process.env.LOCALAPPDATA || (home ? join(home, "AppData", "Local") : "");
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    localAppData ? join(localAppData, "Android", "Sdk") : "",
    home ? join(home, "Android", "Sdk") : "",
    home ? join(home, "Android", "sdk") : "",
    home ? join(home, "Library", "Android", "sdk") : "",
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(join(candidate, "platforms"))) return candidate;
  }
  return null;
}

function findGradle(projectDir: string): string | null {
  const fromEnv = process.env.GRADLE?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const wrapper = process.platform === "win32"
    ? join(projectDir, "gradlew.bat")
    : join(projectDir, "gradlew");
  if (existsSync(wrapper)) return wrapper;
  for (const name of process.platform === "win32" ? ["gradle.bat", "gradle.cmd", "gradle"] : ["gradle"]) {
    const hit = Bun.which(name);
    if (hit) return hit;
  }
  return null;
}

/** Routes @vaderjs/hollow and @runtime/* to the QuickJS-safe runtime. */
function quickJsPlugin(): BunPlugin {
  const exactAliases: Record<string, string> = {
    "@vaderjs/hollow": resolve(frameworkRoot, "runtime", "quickjs-api.ts"),
    "@vaderjs/hollow/jsx-runtime": resolve(frameworkRoot, "runtime", "jsx-runtime.ts"),
    "@vaderjs/hollow/jsx-dev-runtime": resolve(frameworkRoot, "runtime", "jsx-runtime.ts"),
  };
  return {
    name: "hollow-quickjs-entry",
    setup(build) {
      build.onResolve({ filter: /^@vaderjs\/hollow(\/.*)?$/ }, (bargs) => {
        const target = exactAliases[bargs.path];
        return target ? { path: target } : undefined;
      });
      build.onResolve({ filter: /^@runtime\// }, (bargs) => {
        const sub = bargs.path.slice("@runtime/".length);
        const candidates = [
          resolve(frameworkRoot, "runtime", sub),
          resolve(frameworkRoot, "runtime", `${sub}.ts`),
          resolve(frameworkRoot, "runtime", `${sub}.tsx`),
          resolve(frameworkRoot, "runtime", sub, "index.ts"),
        ];
        const hit = candidates.find((candidate) => existsSync(candidate));
        return hit ? { path: hit } : undefined;
      });
    },
  };
}

async function buildAndroid(project: Project): Promise<void> {
  const started = Date.now();
  const androidDir = join(root, "build", "android");
  const templateDir = join(frameworkRoot, "Core", "android", "template");
  if (!existsSync(templateDir)) {
    fail([`Hollow: missing Android project template at ${relToRoot(templateDir)}.`]);
  }

  // 1. Generate the Gradle project from the template, keeping any existing
  //    build outputs or local.properties the user may have edited.
  // Gradle resolves externalNativeBuild.cmake.path relative to the app module
  // directory (build/android/app), not the project root.
  const cmakeRel = relative(join(androidDir, "app"), join(frameworkRoot, "Core", "android", "CMakeLists.txt"))
    .split(sep)
    .join("/");
  const replacements: Record<string, string> = {
    PROJECT_NAME: project.name,
    APP_NAME: xmlEscape(project.appName),
    VERSION_NAME: project.version,
    CMAKE_PATH: cmakeRel,
  };
  let generatorFiles = 0;
  for (const source of walkFiles(templateDir)) {
    const rel = relative(templateDir, source);
    const text = readFileSync(source, "utf8").replace(/\{\{([A-Z_]+)\}\}/g, (match, key: string) =>
      key in replacements ? replacements[key] : match,
    );
    const dest = join(androidDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, text);
    generatorFiles++;
  }

  const assetsDir = join(androidDir, "app", "src", "main", "assets");
  mkdirSync(assetsDir, { recursive: true });

  console.log(`Generated build/android (${relToRoot(templateDir)} -> ${generatorFiles} files)`);
  console.log(`  app:     "${project.appName}"  executable: ${project.name}  package: ${ANDROID_PACKAGE}`);

  const sdk = findAndroidSdk();
  if (sdk) {
    // Java properties: forward slashes work on every OS and need no escaping.
    writeFileSync(
      join(androidDir, "local.properties"),
      `# Generated by scripts/build.ts\nsdk.dir=${sdk.replace(/\\/g, "/")}\n`,
    );
    console.log(`  SDK:     ${sdk.replace(/\\/g, "/")} (written to build/android/local.properties)`);
  } else {
    console.log("  SDK:     not found (set ANDROID_HOME, or open the project in Android Studio and let it create local.properties)");
  }

  // 2. Bundle the app into a single IIFE for the embedded QuickJS runtime.
  const outfile = join(assetsDir, "hollow-app.js");
  rmSync(outfile, { force: true });
  const result = await Bun.build({
    entrypoints: [project.entry],
    outdir: assetsDir,
    naming: { entry: "hollow-app.js", chunk: "hollow-app-chunk-[hash].js", asset: "hollow-app-asset-[hash].[ext]" },
    format: "iife",
    target: "browser",
    minify: false,
    sourcemap: "none",
    tsconfig: tsconfigPath,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [quickJsPlugin()],
  });

  if (!result.success || !existsSync(outfile)) {
    for (const log of result.logs) console.error(log);
    fail(["Hollow: bundling the app for Android failed (see above)."]);
  }
  const extraOutputs = result.outputs
    .map((output) => output.path)
    .filter((path) => resolve(path) !== resolve(outfile));
  const chunkOutputs = extraOutputs.filter((path) => /\.js$/i.test(path));
  if (chunkOutputs.length > 0) {
    fail([
      "Hollow: the Android bundle must be a single IIFE file, but Bun also emitted JavaScript chunks:",
      ...chunkOutputs.map((path) => `  ${relToRoot(path)}`),
      "  Avoid dynamic import() / code splitting in the Android entry.",
    ]);
  }
  // Bundled file assets (import logo from "./logo.png" with { type: "file" })
  // land next to hollow-app.js as hollow-app-asset-<hash>.<ext> and are
  // packaged into the APK's assets/ directory; MainActivity extracts them to
  // the app's files directory for the QuickJS image host and native decoder.
  const assetOutputs = extraOutputs.filter((path) => !/\.js$/i.test(path));
  if (assetOutputs.length > 0) {
    console.log(`  assets:  ${assetOutputs.length} bundled file asset(s) packaged in assets/`);
    for (const path of assetOutputs) console.log(`    ${relToRoot(path)}`);
  }

  const bundleText = readFileSync(outfile, "utf8");
  if (/\bbun:ffi\b|__require\b/.test(bundleText)) {
    fail([
      "Hollow: the Android bundle references Bun-only code (bun:ffi / __require).",
      "  The app entry must only import \"@vaderjs/hollow\" and \"@runtime/*\" modules that are QuickJS-safe.",
      `  Entry: ${relToRoot(project.entry)}`,
    ]);
  }
  console.log(`  bundle:  ${relToRoot(outfile)} (${(statSync(outfile).size / 1024).toFixed(1)} KB, QuickJS IIFE)`);

  // 3. Build the APK when Gradle is available; otherwise explain how to finish.
  // --release runs assembleRelease (signed when keystore.properties or the
  // HOLLOW_KEYSTORE* environment variables are configured).
  const release = args.includes("--release");
  const variant = release ? "release" : "debug";
  const variantCap = release ? "Release" : "Debug";
  const distDir = join(root, "dist");
  const apkPath = join(distDir, `${project.name}-${variant}.apk`);
  const useGradle = !args.includes("--no-gradle");
  const gradle = useGradle ? findGradle(androidDir) : null;

  if (!useGradle) {
    console.log("\nSkipped Gradle (--no-gradle). The project and bundle are ready in build/android.");
    return;
  }

  if (!gradle) {
    console.log("");
    console.log("APK not built: Gradle is not installed on PATH (or set GRADLE to its full path).");
    console.log("Two ways to build it:");
    console.log("  1. Open the generated project in Android Studio and press Run:");
    console.log("       build/android");
    console.log("  2. Or install Gradle 8.7+ and run, inside build/android:");
    console.log(`       gradle assemble${variantCap}`);
    console.log(`     The APK then lands in build/android/app/build/outputs/apk/${variant}/app-${variant}.apk`);
    console.log(`     (re-run \`bun run build:android${release ? " --release" : ""}\` with gradle on PATH to copy it to dist/).`);
    return;
  }

  if (release) {
    const hasKeystore = Boolean(process.env.HOLLOW_KEYSTORE) || existsSync(join(androidDir, "keystore.properties"));
    if (!hasKeystore) {
      console.log("  signing: release build without a keystore (unsigned APK).");
      console.log("           Set HOLLOW_KEYSTORE / HOLLOW_KEYSTORE_PASSWORD / HOLLOW_KEY_ALIAS / HOLLOW_KEY_PASSWORD");
      console.log("           or create build/android/keystore.properties to sign it.");
    } else {
      console.log("  signing: release keystore configured.");
    }
  }

  console.log(`\nRunning Gradle assemble${variantCap} with ${gradle}`);
  console.log("(the first run downloads Gradle/AGP and compiles QuickJS + the NDK backend, so it can take a few minutes)");
  const res = Bun.spawnSync([gradle, `assemble${variantCap}`, "--console=plain"], {
    cwd: androidDir,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (res.exitCode !== 0) {
    fail([
      `Hollow: Gradle assemble${variantCap} failed (see the Gradle output above).`,
      "  Common causes: no Android SDK/NDK installed, ANDROID_HOME not set, or JDK 17 not on JAVA_HOME.",
    ]);
  }

  const builtApk = join(androidDir, "app", "build", "outputs", "apk", variant, `app-${variant}.apk`);
  if (!existsSync(builtApk)) {
    fail([`Hollow: Gradle finished but ${relToRoot(builtApk)} was not produced.`]);
  }
  mkdirSync(distDir, { recursive: true });
  copyFileSync(builtApk, apkPath);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\nBuilt ${relToRoot(apkPath)} (${formatSize(statSync(apkPath).size)}) in ${seconds}s`);
  console.log(`Install it with: adb install -r ${relToRoot(apkPath)}`);
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

const platformArg = argValue("platform") ?? "current";

if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: hollow build            (or: bun run build) [--platform=win32|linux|darwin|android] [--entry=<path>] [--name=<name>] [--aot] [--trim] [--console] [--no-gradle] [--app-root=<dir>]");
  console.log("  bun run build          -> dist/<Name>[.exe] for this OS (Windows: no console window; --console keeps it)");
  console.log("  bun run build --aot    -> same, compiled to machine code at build time (native OS only; ~half the size, no JIT)");
  console.log("  bun run build --trim   -> drop Bun/Node APIs the app never calls (smaller still with --aot)");
  console.log("  bun run build --console -> (Windows) keep the console window for debugging");
  console.log("  Windows exe metadata (product name, version, description, publisher, copyright, icon) comes from");
  console.log('    package.json "hollow": { "icon": "assets/icon.ico", "description": "...", "publisher": "...", "version": "1.2.3" }');
  console.log("    (icon also auto-detected at assets/icon.ico, icon.ico, build/icon.ico, resources/icon.ico)");
  console.log("    or override per build: --windows-icon=<file.ico> --windows-title=<text> --windows-version=<a.b.c.d>");
  console.log("                           --windows-description=<text> --windows-publisher=<text> --windows-copyright=<text>");
  console.log("  bun run build:android  -> build/android/ project + dist/<Name>-debug.apk (when Gradle is available)");
  console.log("  bun run build:android --release -> assembleRelease; dist/<Name>-release.apk (signed when a keystore is configured)");
  process.exit(0);
}

const project = detectProject();

if (platformArg === "android") {
  await buildAndroid(project);
} else if (platformArg === "win32" || platformArg === "linux" || platformArg === "darwin") {
  console.log(`Hollow project: ${project.name} ("${project.appName}") — entry ${relToRoot(project.entry)}`);
  buildDesktop(platformArg, project);
} else if (platformArg === "current" || platformArg === "") {
  if (process.platform !== "win32" && process.platform !== "linux" && process.platform !== "darwin") {
    fail([
      `Hollow: ${process.platform} has no desktop backend yet.`,
      "  Supported: Windows, Linux and macOS (`bun run build`) and Android (`bun run build:android`).",
    ]);
  }
  console.log(`Hollow project: ${project.name} ("${project.appName}") — entry ${relToRoot(project.entry)}`);
  buildDesktop(process.platform as DesktopTarget, project);
} else {
  fail([`Hollow: unknown --platform=${platformArg}. Use win32, linux, darwin or android.`]);
}
