#!/usr/bin/env bun
/**
 * Installer generation for Hollow desktop apps.
 *
 *   hollow package [options]      (or: bun run package)
 *
 * Windows targets write NSIS (.nsi) and WiX v4 (.wxs) definitions and run
 * `makensis` / `wix build` when those tools are on PATH. Linux targets stage a
 * Debian package tree and an AppDir and run `dpkg-deb` / `appimagetool` when
 * available. Generated definitions always stay under build/installers/ so an
 * installer can be produced later on a machine (or CI runner) with the tool
 * installed; finished artifacts go to dist/.
 *
 * Options:
 *   --target=win32|linux|all   Default: the current OS (win32 or linux).
 *   --format=nsis|msi|deb|appimage|all
 *                              Default: all formats for each target.
 *   --arch=x64|arm64           Default: the current architecture.
 *   --skip-build               Package an existing dist/ executable instead of
 *                              rebuilding it with scripts/build.ts.
 *   --no-install-tools         Do not install missing external tools. By
 *                              default missing tools (NSIS, WiX v4 + .NET SDK,
 *                              dpkg-deb, appimagetool) are installed through
 *                              winget/choco/scoop, apt/dnf/pacman/zypper,
 *                              dotnet tool or a GitHub download.
 *                              HOLLOW_NO_INSTALL_TOOLS=1 does the same.
 *   --install-tools            Accepted for compatibility; also accepts the
 *                              WiX v6+ Open Source Maintenance Fee EULA on
 *                              your behalf.
 *   --app-root=<dir>           App folder to package (default: current dir).
 *   --name=<name> --version=<v> Override package.json "hollow" metadata.
 *   --help, -h                 Show this help.
 *
 * App metadata comes from package.json "hollow" (name, appName, version,
 * description, publisher, copyright, homepage, icon) or package.json itself.
 * Icons: .ico for Windows, .png for Linux (auto-detected at assets/icon.*,
 * icon.*, build/icon.*, resources/icon.*); Linux falls back to a generated
 * 256x256 PNG so the .desktop entry and AppImage always have an icon.
 */
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { deflateSync } from "node:zlib";

const frameworkRoot = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);

export const PACKAGE_USAGE = `Usage: hollow package [options]   (or: bun run package)

Builds desktop installers into dist/ from the app's single-file executable.
With --skip-build an existing dist/<Name>[.exe] is packaged as-is.

  --target=win32|linux|all    Target OS (default: current platform)
  --format=<list>             nsis, msi (Windows); deb, appimage (Linux);
                              "all" (default) or a comma-separated list
  --arch=x64|arm64            Target architecture (default: current machine)
  --skip-build                Do not run "hollow build" first
  --no-install-tools          Do not install missing makensis / wix / dpkg-deb /
                              appimagetool (otherwise they are installed
                              automatically via winget/choco/scoop,
                              apt/dnf/pacman/zypper, dotnet tool, or a GitHub
                              download for appimagetool). HOLLOW_NO_INSTALL_TOOLS=1
                              also disables automatic installation.
  --install-tools             Accepted for compatibility; also accepts the WiX v6+
                              Open Source Maintenance Fee EULA ("wix eula accept
                              wix7") on your behalf.
  --app-root=<dir>            App folder to package (default: current directory)
  --name=<name>               Executable / package base name override
  --version=<version>         Version override (package.json "hollow".version)
  --help, -h                  Show this help

Windows: writes <Name>.nsi and <Name>.wxs definitions and runs makensis / wix.
Linux:   stages a .deb tree and <Name>.AppDir and runs dpkg-deb / appimagetool.
         Linux installers include the media stack: the .deb declares the GTK 3,
         GStreamer and codec packages as Depends/Recommends, and the AppImage
         bundles the GStreamer runtime, plugins and their codec libraries when
         the packaging host has them (AppRun points GStreamer at the bundle).
Definitions are kept under build/installers/ when a tool is missing; the exact
install commands for each missing tool are printed at the end of the run.
With --no-install-tools the definitions are staged without trying to install
the tools. On drives whose directory permissions are too open for dpkg-deb
(such as WSL's /mnt/c), the .deb is built from a temporary copy.`;

class PackageError extends Error {}

function fail(lines: string[]): never {
  throw new PackageError(lines.join("\n"));
}

function argValue(argv: string[], name: string): string | undefined {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

function flag(argv: string[], name: string): boolean {
  return argv.includes(`--${name}`);
}

function rel(root: string, path: string): string {
  return path.startsWith(root) ? path.slice(root.length + 1).split(sep).join("/") : path;
}

function toolExtraPaths(name: string): string[] {
  const home = homedir();
  const win = process.platform === "win32";
  const out: string[] = [];
  if (name === "makensis") {
    const bases = [
      process.env["ProgramFiles(x86)"],
      process.env.ProgramFiles,
      process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs") : undefined,
      "C:\\Program Files (x86)",
      "C:\\Program Files",
    ];
    for (const base of bases) if (base) out.push(join(base, "NSIS", "makensis.exe"));
  }
  if (name === "dotnet") {
    out.push(join(process.env.ProgramFiles ?? "C:\\Program Files", "dotnet", "dotnet.exe"));
    out.push(join(home, ".dotnet", "dotnet"));
  }
  if (name === "wix") out.push(join(home, ".dotnet", "tools", win ? "wix.exe" : "wix"));
  if (name === "appimagetool") out.push(join(home, ".local", "bin", "appimagetool"), join(home, "bin", "appimagetool"));
  return out;
}

function findTool(name: string): string | null {
  try {
    const hit = Bun.which(name);
    if (hit) return hit;
  } catch {
    // fall through to the known install locations
  }
  for (const candidate of toolExtraPaths(name)) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function toolLabel(tool: string): string {
  switch (tool) {
    case "makensis": return "NSIS (makensis)";
    case "wix": return "WiX v4+ (wix)";
    case "dpkg-deb": return "dpkg-deb";
    case "appimagetool": return "appimagetool";
    default: return tool;
  }
}

function appImageArch(): string {
  return process.arch === "arm64" ? "aarch64" : "x86_64";
}

function toolInstallSteps(tool: string): string[] {
  const win = process.platform === "win32";
  if (tool === "makensis") {
    return win
      ? [
          "winget install --id NSIS.NSIS -e --accept-package-agreements --accept-source-agreements",
          "or: choco install nsis -y   (or: scoop install nsis)",
          "or download from https://nsis.sourceforge.io/Download",
        ]
      : [
          "Debian/Ubuntu: sudo apt-get install -y nsis",
          "Fedora:        sudo dnf install -y nsis",
          "Arch:          sudo pacman -S --noconfirm nsis",
        ];
  }
  if (tool === "wix") {
    return win
      ? [
          "winget install --id Microsoft.DotNet.SDK.8 -e   (only if 'dotnet' is missing)",
          "dotnet tool install --global wix",
        ]
      : [
          "sudo apt-get install -y dotnet-sdk-8.0   (or your distro's .NET SDK package)",
          "dotnet tool install --global wix",
        ];
  }
  if (tool === "dpkg-deb") {
    return [
      "Debian/Ubuntu: sudo apt-get install -y dpkg-dev",
      "Fedora:        sudo dnf install -y dpkg",
      "Arch:          sudo pacman -S --noconfirm dpkg",
    ];
  }
  if (tool === "wix" && !win) {
    return [
      "sudo apt-get install -y dotnet-sdk-8.0   (or your distro's .NET SDK package)",
      "dotnet tool install --global wix",
      "wix eula accept wix7   (WiX v7+ only; accepts the Open Source Maintenance Fee EULA)",
    ];
  }
  if (tool === "wix") {
    return [
      "winget install --id Microsoft.DotNet.SDK.8 -e   (only if 'dotnet' is missing)",
      "dotnet tool install --global wix",
      "wix eula accept wix7   (WiX v7+ only; accepts the Open Source Maintenance Fee EULA)",
    ];
  }
  if (tool === "appimagetool") {
    const arch = appImageArch();
    return [
      "mkdir -p ~/.local/bin",
      `curl -L -o ~/.local/bin/appimagetool https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-${arch}.AppImage`,
      "chmod +x ~/.local/bin/appimagetool",
    ];
  }
  return [];
}

const LINUX_PACKAGES: Record<string, Record<string, string>> = {
  makensis: { "apt-get": "nsis", dnf: "nsis", pacman: "nsis", zypper: "nsis" },
  "dpkg-deb": { "apt-get": "dpkg-dev", dnf: "dpkg", pacman: "dpkg", zypper: "dpkg" },
  dotnet: { "apt-get": "dotnet-sdk-8.0", dnf: "dotnet-sdk-8.0", pacman: "dotnet-sdk", zypper: "dotnet-sdk-8.0" },
};

function installWithPackageManager(tool: string): boolean {
  for (const manager of ["apt-get", "dnf", "pacman", "zypper"]) {
    const pkg = LINUX_PACKAGES[tool]?.[manager];
    const managerPath = findTool(manager);
    if (!pkg || !managerPath) continue;
    const base =
      manager === "apt-get" ? ["install", "-y", pkg] :
      manager === "dnf" ? ["install", "-y", pkg] :
      manager === "pacman" ? ["-S", "--noconfirm", pkg] :
      ["--non-interactive", "install", pkg];
    const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
    let sudo: string | null = null;
    if (!isRoot) {
      try { sudo = Bun.which("sudo"); } catch { sudo = null; }
      if (!sudo) continue;
    }
    const cmd = isRoot ? [managerPath, ...base] : [sudo!, "-n", managerPath, ...base];
    console.log(`    $ ${cmd.join(" ")}`);
    if (runTool(cmd) === 0) return true;
  }
  return false;
}

function installWithWindowsManagers(ids: { winget: string; choco: string; scoop: string }): boolean {
  const attempts: string[][] = [];
  const winget = findTool("winget");
  if (winget) {
    attempts.push([winget, "install", "--id", ids.winget, "-e", "--accept-package-agreements", "--accept-source-agreements", "--silent"]);
  }
  const choco = findTool("choco");
  if (choco) attempts.push([choco, "install", ids.choco, "-y"]);
  const scoop = findTool("scoop");
  if (scoop) attempts.push([scoop, "install", ids.scoop]);
  for (const cmd of attempts) {
    console.log(`    $ ${cmd.join(" ")}`);
    if (runTool(cmd) === 0) return true;
  }
  return false;
}

function ensureDotnet(): boolean {
  if (findTool("dotnet")) return true;
  console.log("  dotnet: .NET SDK not found; installing it...");
  const ok = process.platform === "win32"
    ? installWithWindowsManagers({ winget: "Microsoft.DotNet.SDK.8", choco: "dotnet-sdk", scoop: "dotnet-sdk" })
    : installWithPackageManager("dotnet");
  return ok && Boolean(findTool("dotnet"));
}

async function installAppImageTool(): Promise<boolean> {
  const arch = appImageArch();
  const destDir = join(homedir(), ".local", "bin");
  const dest = join(destDir, "appimagetool");
  const url = `https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-${arch}.AppImage`;
  try {
    mkdirSync(destDir, { recursive: true });
    console.log(`  appimagetool: downloading ${url}`);
    const response = await fetch(url, { redirect: "follow" });
    if (!response.ok) {
      console.warn(`  appimagetool: download failed (HTTP ${response.status})`);
      return false;
    }
    writeFileSync(dest, new Uint8Array(await response.arrayBuffer()));
    chmodSync(dest, 0o755);
    return Boolean(findTool("appimagetool"));
  } catch (error) {
    console.warn(`  appimagetool: download failed (${error instanceof Error ? error.message : String(error)})`);
    return false;
  }
}

async function autoInstallTool(tool: string, acceptEula = false): Promise<boolean> {
  if (findTool(tool)) return true;
  console.log(`  ${tool}: installing ${toolLabel(tool)} automatically...`);
  if (tool === "makensis") {
    const ok = process.platform === "win32"
      ? installWithWindowsManagers({ winget: "NSIS.NSIS", choco: "nsis", scoop: "nsis" })
      : installWithPackageManager("makensis");
    return ok && Boolean(findTool(tool));
  }
  if (tool === "dpkg-deb") {
    const ok = installWithPackageManager("dpkg-deb");
    return ok && Boolean(findTool(tool));
  }
  if (tool === "appimagetool") return await installAppImageTool();
  if (tool === "wix") {
    if (!ensureDotnet()) return false;
    const dotnet = findTool("dotnet");
    if (!dotnet) return false;
    const install = [dotnet, "tool", "install", "--global", "wix"];
    console.log(`    $ ${install.join(" ")}`);
    if (runTool(install) !== 0) {
      const update = [dotnet, "tool", "update", "--global", "wix"];
      console.log(`    $ ${update.join(" ")}`);
      runTool(update);
    }
    const wix = findTool("wix");
    if (!wix) return false;
    // Accepting the WiX EULA on the user's behalf requires the explicit --install-tools flag.
    if (acceptEula) acceptWixEula(wix);
    return true;
  }
  return false;
}

// WiX v6+ ships the Open Source Maintenance Fee EULA; v7+ refuses to build
// until "wix eula accept <eulaId>" has been run once for the machine/user.
function wixEulaId(wix: string): string | null {
  const { output } = runToolCapture([wix, "--version"]);
  const match = output.match(/\b(\d+)\.\d+/);
  if (!match) return null;
  const major = Number(match[1]);
  return major >= 6 ? `wix${major}` : null;
}

function acceptWixEula(wix: string): boolean {
  const id = wixEulaId(wix);
  if (!id) return true;
  const cmd = [wix, "eula", "accept", id];
  console.log(`    $ ${cmd.join(" ")}`);
  const result = runToolCapture(cmd);
  if (result.code !== 0) {
    if (result.output.trim()) console.warn(result.output.trim());
    return false;
  }
  return true;
}

function printInstallAdvice(tools: string[], autoInstallAttempted: boolean): void {
  if (!tools.length) return;
  console.log("  To install the missing tools:");
  for (const tool of tools) {
    console.log(`    ${toolLabel(tool)}:`);
    for (const step of toolInstallSteps(tool)) console.log(`      ${step}`);
  }
  console.log(
    autoInstallAttempted
      ? "  Automatic installation did not succeed for the tools above; install them manually, then re-run the same command."
      : "  Or re-run the same command without --no-install-tools to let Hollow install them automatically.",
  );
}

function toolForFormat(format: string): string {
  if (format === "nsis") return "makensis";
  if (format === "msi") return "wix";
  if (format === "deb") return "dpkg-deb";
  return "appimagetool";
}

function runToolCapture(
  cmd: string[],
  opts: { cwd?: string; env?: Record<string, string> } = {},
): { code: number; output: string } {
  try {
    const result = Bun.spawnSync(cmd, {
      cwd: opts.cwd,
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const decoder = new TextDecoder();
    const output = (result.stdout ? decoder.decode(result.stdout) : "") + (result.stderr ? decoder.decode(result.stderr) : "");
    return { code: result.exitCode ?? 1, output };
  } catch (error) {
    return { code: 1, output: error instanceof Error ? error.message : String(error) };
  }
}

function runTool(
  cmd: string[],
  opts: { cwd?: string; env?: Record<string, string> } = {},
): number {
  try {
    const result = Bun.spawnSync(cmd, {
      cwd: opts.cwd,
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    });
    return result.exitCode ?? 1;
  } catch {
    return 1;
  }
}

// ---------------------------------------------------------------------------
// Project metadata
// ---------------------------------------------------------------------------

interface AppInfo {
  root: string;
  name: string;
  appName: string;
  version: string;
  description: string;
  publisher: string;
  copyright: string;
  homepage: string | null;
  maintainer: string;
  debPackage: string;
  iconIco: string | null;
  iconPng: string | null;
  distDir: string;
}

const ICO_CANDIDATES = [
  "assets/icon.ico", "icon.ico", "build/icon.ico", "resources/icon.ico",
  "assets/app.ico", "app.ico",
];
const PNG_CANDIDATES = [
  "assets/icon.png", "icon.png", "build/icon.png", "resources/icon.png",
  "assets/app.png", "app.png", "assets/icon-256.png", "assets/icon-512.png",
];

function authorName(author: unknown): string | null {
  const raw = typeof author === "string"
    ? author
    : typeof (author as { name?: unknown })?.name === "string"
      ? (author as { name: string }).name
      : "";
  const name = raw.replace(/\s*<[^>]*>/g, "").replace(/\s*\([^)]*\)/g, "").trim();
  return name || null;
}

function authorEmail(author: unknown): string | null {
  const raw = typeof author === "string"
    ? author
    : typeof (author as { email?: unknown })?.email === "string"
      ? (author as { email: string }).email
      : "";
  const match = /<([^<>\s]+@[^<>\s]+)>/.exec(raw);
  return match ? match[1] : null;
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

function debianPackageName(input: string): string {
  const base = input.replace(/^@[^/]+\//, "").toLowerCase();
  const cleaned = base.replace(/[^a-z0-9+.-]+/g, "-").replace(/^[^a-z0-9]+/, "").replace(/-+$/g, "");
  return cleaned || "hollow-app";
}

function detectApp(root: string, argv: string[]): AppInfo {
  let pkg: Record<string, any> = {};
  const pkgPath = join(root, "package.json");
  if (existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    } catch (error) {
      fail([`Hollow package: could not parse package.json: ${(error as Error).message}`]);
    }
  }
  const config = typeof pkg.hollow === "object" && pkg.hollow !== null ? pkg.hollow : {};
  const rawName =
    argValue(argv, "name") ??
    (typeof config.name === "string" && config.name.trim() ? config.name.trim() : undefined) ??
    (typeof pkg.name === "string" ? toPascal(pkg.name) : "");
  const name = rawName.replace(/[^A-Za-z0-9._-]/g, "");
  if (!name) {
    fail([
      "Hollow package: could not work out the app name.",
      '  Set "hollow": { "name": "MyApp", "appName": "My App" } in package.json or pass --name=MyApp.',
    ]);
  }
  const appName =
    (typeof config.appName === "string" && config.appName.trim()) || humanize(name) || name;
  const version =
    argValue(argv, "version") ||
    (typeof config.version === "string" && config.version.trim()) ||
    (typeof pkg.version === "string" && pkg.version.trim()) ||
    "0.1.0";
  const description =
    (typeof config.description === "string" && config.description.trim()) ||
    (typeof pkg.description === "string" && pkg.description.trim()) ||
    appName;
  const publisher =
    (typeof config.publisher === "string" && config.publisher.trim()) ||
    authorName(pkg.author) ||
    "";
  const copyright =
    (typeof config.copyright === "string" && config.copyright.trim()) ||
    (publisher ? `Copyright (c) ${publisher}` : "");
  const homepage =
    (typeof config.homepage === "string" && config.homepage.trim()) ||
    (typeof pkg.homepage === "string" && pkg.homepage.trim()) ||
    null;
  const email =
    (typeof config.email === "string" && config.email.trim()) ||
    authorEmail(pkg.author) ||
    "noreply@localhost";
  const maintainer = `${publisher || appName} <${email}>`;

  const settingIcon =
    typeof config.icon === "string" && config.icon.trim() ? resolve(root, config.icon.trim()) : null;
  const iconIco =
    (settingIcon && settingIcon.toLowerCase().endsWith(".ico") && existsSync(settingIcon) ? settingIcon : null) ??
    ICO_CANDIDATES.map((candidate) => resolve(root, candidate)).find(existsSync) ?? null;
  const iconPng =
    (settingIcon && settingIcon.toLowerCase().endsWith(".png") && existsSync(settingIcon) ? settingIcon : null) ??
    PNG_CANDIDATES.map((candidate) => resolve(root, candidate)).find(existsSync) ?? null;

  return {
    root, name, appName, version, description, publisher, copyright, homepage, maintainer,
    debPackage: debianPackageName(typeof pkg.name === "string" && pkg.name ? pkg.name : name),
    iconIco, iconPng,
    distDir: join(root, "dist"),
  };
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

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

function msiVersion(version: string): string {
  const [major, minor, patch] = windowsVersionNumber(version).split(".");
  return `${major}.${minor}.${patch}`;
}

function safeFileVersion(version: string): string {
  return version.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "0.0.0";
}

function debVersion(version: string): string {
  const cleaned = version.trim().replace(/[^0-9A-Za-z.+~:-]+/g, "-");
  if (!cleaned) return "0.0.0";
  return /^[0-9]/.test(cleaned) ? cleaned : `0.${cleaned}`;
}

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** NSIS double-quoted string escaping. */
function nsiEscape(text: string): string {
  return text
    .replace(/\$/g, "$$")
    .replace(/"/g, '$\\"')
    .replace(/[\r\n]+/g, " ")
    .trim();
}

// NSIS File commands treat "/" as an option prefix, so Windows source paths
// in the generated .nsi must use backslashes. Native makensis on Linux expects
// POSIX paths, so only convert when the script is generated on Windows.
function nsiSourcePath(path: string): string {
  return process.platform === "win32" ? path.replace(/\//g, "\\") : path;
}

function forwardSlashes(path: string): string {
  return path.replace(/\\/g, "/");
}

function deterministicGuid(seed: string): string {
  const chunk = (index: number): string => {
    let hash = 0x811c9dc5 ^ (index * 0x9e3779b1);
    const text = `${seed}#${index}`;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
      hash ^= hash >>> 13;
      hash = Math.imul(hash, 0x5bd1e995) >>> 0;
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  };
  const hex = (chunk(0) + chunk(1) + chunk(2) + chunk(3)).slice(0, 32).split("");
  hex[12] = "4";
  hex[16] = "8";
  const joined = hex.join("");
  return `{${joined.slice(0, 8)}-${joined.slice(8, 12)}-${joined.slice(12, 16)}-${joined.slice(16, 20)}-${joined.slice(20, 32)}}`.toUpperCase();
}

// ---------------------------------------------------------------------------
// Fallback icon (256x256 PNG) so Linux entries always have an icon
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function createFallbackIcon(size = 256): Uint8Array {
  // Rounded blue square on transparent background with a white inner mark.
  const raw = new Uint8Array((size * 4 + 1) * size);
  const radius = size * 0.22;
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const dx = Math.max(radius - x, 0, x - (size - 1 - radius));
      const dy = Math.max(radius - y, 0, y - (size - 1 - radius));
      const distance = Math.hypot(dx, dy);
      const alpha = distance <= radius ? 255 : distance <= radius + 1 ? Math.round((radius + 1 - distance) * 255) : 0;
      const inner = Math.abs(x - size / 2) < size * 0.11 || Math.abs(y - size / 2) < size * 0.11;
      const col = row + 1 + x * 4;
      if (inner) {
        raw[col] = 255; raw[col + 1] = 255; raw[col + 2] = 255;
      } else {
        const shade = Math.round((y / size) * 36);
        raw[col] = 37 + shade; raw[col + 1] = 99 + shade; raw[col + 2] = 235 - shade;
      }
      raw[col + 3] = alpha;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const total = chunks.reduce((sum, part) => sum + part.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) { png.set(part, offset); offset += part.length; }
  return png;
}

// ---------------------------------------------------------------------------
// Desktop executable
// ---------------------------------------------------------------------------

type Target = "win32" | "linux";

function executableName(info: AppInfo, target: Target): string {
  return target === "win32" ? `${info.name}.exe` : info.name;
}

function ensureExecutable(info: AppInfo, target: Target, skipBuild: boolean): string {
  const exePath = join(info.distDir, executableName(info, target));
  if (skipBuild) {
    if (!existsSync(exePath)) {
      fail([
        `Hollow package: ${rel(info.root, exePath)} does not exist (--skip-build).`,
        `  Run "hollow build --platform=${target}" first, or drop --skip-build.`,
      ]);
    }
    return exePath;
  }
  console.log(`Hollow package: building ${target} executable first (use --skip-build to reuse dist/)...`);
  const code = runTool(
    [process.execPath, join(frameworkRoot, "scripts", "build.ts"), `--platform=${target}`],
    { cwd: info.root, env: { HOLLOW_APP_ROOT: info.root } },
  );
  if (code !== 0 || !existsSync(exePath)) {
    if (existsSync(exePath)) {
      console.warn(`Hollow package: build exited with code ${code}; packaging the existing ${rel(info.root, exePath)}.`);
      return exePath;
    }
    fail([
      `Hollow package: the ${target} build did not produce ${rel(info.root, exePath)}.`,
      `  Run "hollow build --platform=${target}" to see the error, then package again.`,
    ]);
  }
  return exePath;
}

// ---------------------------------------------------------------------------
// Windows: NSIS + WiX
// ---------------------------------------------------------------------------

function buildNsis(info: AppInfo, exePath: string, workDir: string, outDir: string): string | null {
  const dir = join(workDir, "windows", "nsis");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const scriptPath = join(dir, `${info.name}.nsi`);
  const outFile = join(outDir, `${info.name}-${safeFileVersion(info.version)}-setup.exe`);
  const installDirName = info.name;
  const publisher = info.publisher || info.appName;
  const lines = [
    `; Generated by Hollow (hollow package). Do not edit; regenerate instead.`,
    `Unicode true`,
    `!include "MUI2.nsh"`,
    ``,
    `!define APP_NAME "${nsiEscape(info.appName)}"`,
    `!define APP_EXE "${nsiEscape(executableName(info, "win32"))}"`,
    `!define APP_VERSION "${nsiEscape(info.version)}"`,
    `!define APP_PUBLISHER "${nsiEscape(publisher)}"`,
    `!define APP_KEY "Software\\${nsiEscape(info.name)}"`,
    `!define UNINSTALL_KEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${nsiEscape(info.name)}"`,
    ``,
    `Name "\${APP_NAME}"`,
    `OutFile "${nsiEscape(forwardSlashes(outFile))}"`,
    `InstallDir "$LOCALAPPDATA\\Programs\\${nsiEscape(installDirName)}"`,
    `InstallDirRegKey HKCU "\${APP_KEY}" "InstallDir"`,
    `RequestExecutionLevel user`,
    `ShowInstDetails show`,
    `ShowUninstDetails show`,
    ``,
    `VIProductVersion "${windowsVersionNumber(info.version)}"`,
    `VIAddVersionKey "ProductName" "${nsiEscape(info.appName)}"`,
    `VIAddVersionKey "CompanyName" "${nsiEscape(publisher)}"`,
    `VIAddVersionKey "FileDescription" "${nsiEscape(info.description)}"`,
    `VIAddVersionKey "FileVersion" "${nsiEscape(windowsVersionNumber(info.version))}"`,
    `VIAddVersionKey "ProductVersion" "${nsiEscape(info.version)}"`,
    info.copyright ? `VIAddVersionKey "LegalCopyright" "${nsiEscape(info.copyright)}"` : `; no copyright metadata`,
    ``,
    `!insertmacro MUI_PAGE_WELCOME`,
    `!insertmacro MUI_PAGE_DIRECTORY`,
    `!insertmacro MUI_PAGE_INSTFILES`,
    `!insertmacro MUI_PAGE_FINISH`,
    `!insertmacro MUI_UNPAGE_CONFIRM`,
    `!insertmacro MUI_UNPAGE_INSTFILES`,
    `!insertmacro MUI_LANGUAGE "English"`,
    ``,
    `Section "Install"`,
    `  SetOutPath "$INSTDIR"`,
    `  File "/oname=\${APP_EXE}" "${nsiEscape(nsiSourcePath(exePath))}"`,
    `  WriteUninstaller "$INSTDIR\\Uninstall.exe"`,
    `  WriteRegStr HKCU "\${APP_KEY}" "InstallDir" "$INSTDIR"`,
    `  CreateDirectory "$SMPROGRAMS\\\${APP_NAME}"`,
    `  CreateShortcut "$SMPROGRAMS\\\${APP_NAME}\\\${APP_NAME}.lnk" "$INSTDIR\\\${APP_EXE}" "" "$INSTDIR\\\${APP_EXE}" 0`,
    `  CreateShortcut "$DESKTOP\\\${APP_NAME}.lnk" "$INSTDIR\\\${APP_EXE}" "" "$INSTDIR\\\${APP_EXE}" 0`,
    `  WriteRegStr HKCU "\${UNINSTALL_KEY}" "DisplayName" "\${APP_NAME}"`,
    `  WriteRegStr HKCU "\${UNINSTALL_KEY}" "DisplayVersion" "\${APP_VERSION}"`,
    `  WriteRegStr HKCU "\${UNINSTALL_KEY}" "Publisher" "\${APP_PUBLISHER}"`,
    `  WriteRegStr HKCU "\${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\\\${APP_EXE}"`,
    `  WriteRegStr HKCU "\${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"`,
    `  WriteRegStr HKCU "\${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\\Uninstall.exe"'`,
    `  WriteRegDWORD HKCU "\${UNINSTALL_KEY}" "NoModify" 1`,
    `  WriteRegDWORD HKCU "\${UNINSTALL_KEY}" "NoRepair" 1`,
    `  WriteRegDWORD HKCU "\${UNINSTALL_KEY}" "EstimatedSize" ${Math.max(1, Math.round(statSync(exePath).size / 1024))}`,
    info.homepage ? `  WriteRegStr HKCU "\${UNINSTALL_KEY}" "URLInfoAbout" "${nsiEscape(info.homepage)}"` : `  ; no homepage`,
    `SectionEnd`,
    ``,
    `Section "Uninstall"`,
    `  Delete "$DESKTOP\\\${APP_NAME}.lnk"`,
    `  Delete "$SMPROGRAMS\\\${APP_NAME}\\\${APP_NAME}.lnk"`,
    `  RMDir "$SMPROGRAMS\\\${APP_NAME}"`,
    `  Delete "$INSTDIR\\\${APP_EXE}"`,
    `  Delete "$INSTDIR\\Uninstall.exe"`,
    `  RMDir "$INSTDIR"`,
    `  DeleteRegKey HKCU "\${APP_KEY}"`,
    `  DeleteRegKey HKCU "\${UNINSTALL_KEY}"`,
    `SectionEnd`,
    ``,
  ];
  writeFileSync(scriptPath, lines.join("\r\n"));
  console.log(`  nsis: wrote ${rel(info.root, scriptPath)}`);

  const makensis = findTool("makensis");
  if (!makensis) {
    console.log(`  nsis: makensis not found. Install NSIS, then run:`);
    console.log(`        makensis "${scriptPath}"`);
    return null;
  }
  const code = runTool([makensis, "/V2", scriptPath], { cwd: dir });
  if (code !== 0 || !existsSync(outFile)) {
    console.warn(`  nsis: makensis failed (exit ${code}); definition kept at ${rel(info.root, scriptPath)}`);
    return null;
  }
  console.log(`  nsis: built ${rel(info.root, outFile)}`);
  return outFile;
}

function buildMsi(info: AppInfo, exePath: string, workDir: string, outDir: string, arch: "x64" | "arm64", autoAcceptEula = false): string | null {
  const dir = join(workDir, "windows", "msi");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const scriptPath = join(dir, `${info.name}.wxs`);
  const outFile = join(outDir, `${info.name}-${safeFileVersion(info.version)}-${arch}.msi`);
  const publisher = info.publisher || info.appName;
  const upgradeCode = deterministicGuid(`${info.name}:upgrade`);
  const exeComponentGuid = deterministicGuid(`${info.name}:exe:${info.version}`);
  const shortcutComponentGuid = deterministicGuid(`${info.name}:shortcut`);
  const xws = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Generated by Hollow (hollow package). Do not edit; regenerate instead. -->
<Wix xmlns="http://wixtoolset.org/schemas/v4/wxs">
  <Package Name="${xmlEscape(info.appName)}" Manufacturer="${xmlEscape(publisher)}" Version="${xmlEscape(msiVersion(info.version))}" UpgradeCode="${upgradeCode}" Scope="perUser" Compressed="yes">
    <SummaryInformation Description="${xmlEscape(info.description)}" />
    <MajorUpgrade DowngradeErrorMessage="A newer version of ${xmlEscape(info.appName)} is already installed." />
    <MediaTemplate EmbedCab="yes" />
    <StandardDirectory Id="LocalAppDataFolder">
      <Directory Id="ProgramsFolder" Name="Programs">
        <Directory Id="INSTALLFOLDER" Name="${xmlEscape(info.name)}" />
      </Directory>
    </StandardDirectory>
    <Feature Id="Main" Title="${xmlEscape(info.appName)}" Level="1">
      <ComponentGroupRef Id="AppFiles" />
    </Feature>
    <ComponentGroup Id="AppFiles">
      <Component Id="MainExecutable" Directory="INSTALLFOLDER" Guid="${exeComponentGuid}">
        <File Id="AppExe" Source="${xmlEscape(exePath)}" KeyPath="yes" />
      </Component>
      <Component Id="StartMenuShortcut" Directory="ProgramMenuFolder" Guid="${shortcutComponentGuid}">
        <Shortcut Id="StartMenuShortcut" Name="${xmlEscape(info.appName)}" Target="[INSTALLFOLDER]${xmlEscape(executableName(info, "win32"))}" WorkingDirectory="INSTALLFOLDER" />
        <RegistryValue Root="HKCU" Key="Software\\${xmlEscape(info.name)}" Name="StartMenuShortcut" Type="integer" Value="1" KeyPath="yes" />
      </Component>
    </ComponentGroup>
  </Package>
</Wix>
`;
  writeFileSync(scriptPath, xws);
  console.log(`  msi:  wrote ${rel(info.root, scriptPath)}`);

  const wix = findTool("wix");
  if (!wix) {
    console.log(`  msi:  WiX v4+ (wix) not found. Install it (dotnet tool install --global wix), then run:`);
    console.log(`        wix build "${scriptPath}" -arch ${arch} -o "${outFile}"`);
    return null;
  }
  const eulaPattern = /WIX7015|Open Source Maintenance Fee|OSMF|EULA/i;
  const buildCmd = [wix, "build", scriptPath, "-arch", arch, "-o", outFile];
  let result = runToolCapture(buildCmd, { cwd: dir });
  if (result.code !== 0 && eulaPattern.test(result.output) && autoAcceptEula) {
    if (acceptWixEula(wix)) result = runToolCapture(buildCmd, { cwd: dir });
  }
  if (result.code !== 0 || !existsSync(outFile)) {
    if (eulaPattern.test(result.output)) {
      const id = wixEulaId(wix) ?? "wix7";
      console.warn(`  msi:  WiX requires accepting the Open Source Maintenance Fee EULA first.`);
      console.log(`        Run once: wix eula accept ${id}`);
      console.log(`        (accepting the WiX EULA is up to you; "hollow package --install-tools" also accepts it), then:`);
      console.log(`        wix build "${scriptPath}" -arch ${arch} -o "${outFile}"`);
    } else {
      if (result.output.trim()) console.warn(result.output.trim());
      console.warn(`  msi:  wix build failed (exit ${result.code}); definition kept at ${rel(info.root, scriptPath)}`);
    }
    return null;
  }
  console.log(`  msi:  built ${rel(info.root, outFile)}`);
  return outFile;
}

// ---------------------------------------------------------------------------
// Linux: .deb + AppImage
// ---------------------------------------------------------------------------

function desktopEntry(info: AppInfo, execName: string, iconName: string): string {
  const categories = "Utility;";
  return [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${info.appName}`,
    `Comment=${info.description.replace(/[\r\n]+/g, " ")}`,
    `Exec=${execName}`,
    `Icon=${iconName}`,
    "Terminal=false",
    `Categories=${categories}`,
    info.homepage ? `Homepage=${info.homepage}` : null,
    "",
  ].filter((line): line is string => line !== null).join("\n");
}

function ensurePngIcon(info: AppInfo, workDir: string): string {
  if (info.iconPng) return info.iconPng;
  const dir = join(workDir, "icons");
  mkdirSync(dir, { recursive: true });
  const fallback = join(dir, "icon.png");
  writeFileSync(fallback, createFallbackIcon(256));
  return fallback;
}

function linuxArch(arch: "x64" | "arm64"): string {
  return arch === "arm64" ? "arm64" : "amd64";
}

// GStreamer / desktop runtime dependencies for Linux installers -------------

/** Debian/Ubuntu runtime packages for the GUI stack the Linux backend links. */
const DEB_RUNTIME_DEPENDS = ["libx11-6", "libcairo2", "libgtk-3-0"];
/** GStreamer runtime libraries and the plugins a playbin pipeline needs. */
const DEB_GST_DEPENDS = [
  "libgstreamer1.0-0",
  "libgstreamer-plugins-base1.0-0",
  "gstreamer1.0-plugins-base",
  "gstreamer1.0-plugins-good",
];
/** Extra codecs are recommends (apt installs them by default); libav has H.264/AAC. */
const DEB_GST_RECOMMENDS = [
  "gstreamer1.0-plugins-bad",
  "gstreamer1.0-plugins-ugly",
  "gstreamer1.0-libav",
];

/** GStreamer plugins copied into AppImages (by file name; missing ones are skipped). */
const APPIMAGE_GST_PLUGIN_FILES = [
  "libgstcoreelements.so",
  "libgstplayback.so",
  "libgstapp.so",
  "libgstautodetect.so",
  "libgstaudioconvert.so",
  "libgstaudioresample.so",
  "libgstaudiorate.so",
  "libgstvolume.so",
  "libgstvideoconvert.so",
  "libgstvideoscale.so",
  "libgstvideoconvertscale.so",
  "libgstvideorate.so",
  "libgsttypefindfunctions.so",
  "libgstrawparse.so",
  "libgstaudioparsers.so",
  "libgstvideoparsersbad.so",
  "libgstdeinterlace.so",
  "libgstsubparse.so",
  "libgstisomp4.so",
  "libgstmatroska.so",
  "libgstogg.so",
  "libgstvorbis.so",
  "libgsttheora.so",
  "libgstopus.so",
  "libgstvpx.so",
  "libgstflac.so",
  "libgstwavparse.so",
  "libgstmpg123.so",
  "libgstid3demux.so",
  "libgsticydemux.so",
  "libgstapetag.so",
  "libgstsoup.so",
  "libgstlibav.so",
  "libgstpulseaudio.so",
  "libgstalsa.so",
  "libgstossaudio.so",
];

/** Plugins whose absence on the packaging host is worth a note. */
const APPIMAGE_GST_EXPECTED_PLUGINS = [
  "libgstcoreelements.so",
  "libgstplayback.so",
  "libgstisomp4.so",
  "libgstmatroska.so",
  "libgstvpx.so",
  "libgstsoup.so",
  "libgstlibav.so",
];

/**
 * Libraries an AppImage takes from the host desktop instead of bundling:
 * glibc/compiler runtime, the X11/GL/Wayland stack, GTK 3 + fonts/cairo,
 * glib and basic plumbing. Everything else a bundled plugin needs (codec,
 * demuxer, audio and network libraries) is copied into the AppDir.
 */
const APPIMAGE_SYSTEM_LIB = new RegExp(
  "^(?:" +
    [
      "ld-linux.*",
      "linux-vdso.*",
      "libc",
      "libm",
      "libdl",
      "libpthread",
      "librt",
      "libresolv",
      "libutil",
      "libnsl",
      "libanl",
      "libgcc_s",
      "libstdc\\+\\+",
      "libatomic",
      "libX11.*",
      "libXau",
      "libXdmcp",
      "libXext",
      "libXfixes",
      "libXi",
      "libXrender",
      "libXtst",
      "libXv",
      "libxcb.*",
      "libGL",
      "libGLX",
      "libGLdispatch",
      "libEGL",
      "libGLESv2",
      "libdrm",
      "libgbm",
      "libwayland.*",
      "libxkbcommon",
      "libepoxy",
      "libgtk-3",
      "libgdk-3",
      "libatk.*",
      "libgdk_pixbuf",
      "libpango.*",
      "libcairo.*",
      "libfontconfig",
      "libfreetype",
      "libharfbuzz",
      "libgraphite2",
      "libthai",
      "libdatrie",
      "libfribidi",
      "libpng16",
      "libjpeg",
      "libpixman-1",
      "libgraphene-1.0",
      "libglib-2.0",
      "libgobject-2.0",
      "libgio-2.0",
      "libgmodule-2.0",
      "libgthread-2.0",
      "libz",
      "libbz2",
      "liblzma",
      "liblz4",
      "libzstd",
      "libexpat",
      "libffi",
      "libpcre2-8",
      "libselinux",
      "libmount",
      "libblkid",
      "libcap",
      "libsystemd",
      "libudev",
      "libgudev-1.0",
      "libdbus-1",
      "libapparmor",
      "libgcrypt",
      "libgpg-error",
      "libbsd",
      "libmd",
      "libicu.*",
      "libncurses.*",
      "libtinfo",
      "libslang",
      "libaa",
    ].join("|") +
    ")\\.so(?:\\.|$)",
);

interface GStreamerRuntime {
  pluginDir: string;
  libDir: string;
  scanner: string | null;
}

/** Locates the GStreamer runtime (plugins, libraries, scanner) on this Linux host. */
function findGStreamerRuntime(): GStreamerRuntime | null {
  if (process.platform !== "linux") return null;
  const pluginDirCandidates: string[] = [];
  const pkgConfig = findTool("pkg-config");
  if (pkgConfig) {
    const captured = runToolCapture([pkgConfig, "--variable=pluginsdir", "gstreamer-1.0"]);
    const dir = captured.code === 0 ? captured.output.trim() : "";
    if (dir) pluginDirCandidates.push(dir);
  }
  for (const multiarch of ["x86_64-linux-gnu", "aarch64-linux-gnu", "arm-linux-gnueabihf"]) {
    pluginDirCandidates.push(`/usr/lib/${multiarch}/gstreamer-1.0`);
  }
  pluginDirCandidates.push("/usr/lib64/gstreamer-1.0", "/usr/lib/gstreamer-1.0", "/usr/local/lib/gstreamer-1.0");
  const pluginDir = pluginDirCandidates.find((dir) => existsSync(join(dir, "libgstcoreelements.so")));
  if (!pluginDir) return null;
  const libDir = dirname(pluginDir);
  const scannerCandidates = [
    join(libDir, "gstreamer1.0", "gstreamer-1.0", "gst-plugin-scanner"),
    "/usr/libexec/gstreamer-1.0/gst-plugin-scanner",
    "/usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner",
  ];
  const scanner = scannerCandidates.find((path) => existsSync(path)) ?? null;
  return { pluginDir, libDir, scanner };
}

/** Resolves a file's shared-library closure with `ldd`. */
function sharedLibraryClosure(file: string): { libs: Map<string, string>; missing: string[] } | null {
  const ldd = findTool("ldd") ?? (existsSync("/usr/bin/ldd") ? "/usr/bin/ldd" : null);
  if (!ldd) return null;
  const { code, output } = runToolCapture([ldd, file]);
  if (code !== 0 && !output.trim()) return null;
  const libs = new Map<string, string>();
  const missing: string[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.includes("linux-vdso")) continue;
    const notFound = /^(\S+)\s*=>\s*not found/.exec(line);
    if (notFound) {
      missing.push(notFound[1]);
      continue;
    }
    const arrow = /^(\S+)\s*=>\s*(\/\S+)/.exec(line);
    if (arrow) {
      libs.set(arrow[1], arrow[2]);
      continue;
    }
    const direct = /^(\/\S+)/.exec(line);
    if (direct) libs.set(basename(direct[1]), direct[1]);
  }
  return { libs, missing };
}


/**
 * Copies the GStreamer runtime (selected plugins, GStreamer libraries, the
 * plugin scanner and the non-system libraries they link) into the AppDir.
 * Returns null when no GStreamer runtime is installed on this host.
 */
function bundleGStreamerForAppImage(
  appDir: string,
): { plugins: number; libs: number; bytes: number; skipped: string[]; missingPlugins: string[] } | null {
  const runtime = findGStreamerRuntime();
  if (!runtime) return null;
  const bundleRoot = join(appDir, "usr", "lib", "hollow-gstreamer");
  const bundleLibDir = join(bundleRoot, "lib");
  const bundlePluginDir = join(bundleLibDir, "gstreamer-1.0");
  mkdirSync(bundlePluginDir, { recursive: true });

  const libs = new Map<string, string>();
  const skipped: string[] = [];
  const addClosure = (file: string): boolean => {
    const closure = sharedLibraryClosure(file);
    if (!closure || closure.missing.length > 0) return false;
    for (const [name, source] of closure.libs) {
      if (APPIMAGE_SYSTEM_LIB.test(name)) continue;
      if (!libs.has(name)) libs.set(name, source);
    }
    return true;
  };

  // The Hollow library itself links libgstreamer + libgstapp; copy them even
  // when no selected plugin happens to depend on them.
  for (const name of ["libgstreamer-1.0.so.0", "libgstapp-1.0.so.0"]) {
    const source = join(runtime.libDir, name);
    if (!existsSync(source)) continue;
    addClosure(source);
    libs.set(name, source);
  }

  let bytes = 0;
  let plugins = 0;
  for (const plugin of APPIMAGE_GST_PLUGIN_FILES) {
    const source = join(runtime.pluginDir, plugin);
    if (!existsSync(source)) continue;
    if (!addClosure(source)) {
      skipped.push(plugin);
      continue;
    }
    const dest = join(bundlePluginDir, plugin);
    copyFileSync(source, dest);
    bytes += statSync(dest).size;
    plugins++;
  }

  // Every library goes flat into the bundle lib dir: LD_LIBRARY_PATH is
  // searched before a library's own RUNPATH, so private helpers such as
  // libpulsecommon are found from the bundle even when RUNPATH names a
  // system directory.
  for (const [name, source] of libs) {
    const dest = join(bundleLibDir, name);
    copyFileSync(source, dest);
    bytes += statSync(dest).size;
  }

  if (runtime.scanner) {
    const scannerDest = join(bundleRoot, "libexec", "gst-plugin-scanner");
    mkdirSync(dirname(scannerDest), { recursive: true });
    copyFileSync(runtime.scanner, scannerDest);
    chmodSync(scannerDest, 0o755);
    bytes += statSync(scannerDest).size;
  }

  const missingPlugins = APPIMAGE_GST_EXPECTED_PLUGINS.filter((plugin) => !existsSync(join(runtime.pluginDir, plugin)));
  return { plugins, libs: libs.size, bytes, skipped, missingPlugins };
}

/** dpkg-deb insists the DEBIAN control folder is 0755..0775; DrvFs/NTFS shows 0777. */
function debControlPermissionsOk(stage: string): boolean {
  try {
    const mode = statSync(join(stage, "DEBIAN")).mode & 0o777;
    return (mode & 0o755) === 0o755 && (mode & 0o002) === 0;
  } catch {
    return false;
  }
}

/** Copies a staged .deb tree to a temp folder with dpkg-deb-safe permissions. */
function copyDebStageForBuild(stage: string): string | null {
  try {
    const tempRoot = mkdtempSync(join(tmpdir(), "hollow-deb-"));
    const copy = join(tempRoot, basename(stage));
    cpSync(stage, copy, { recursive: true });
    const binDir = join(copy, "usr", "bin") + sep;
    const fix = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          chmodSync(full, 0o755);
          fix(full);
        } else if (entry.isFile()) {
          chmodSync(full, full.startsWith(binDir) ? 0o755 : 0o644);
        }
      }
    };
    fix(copy);
    chmodSync(copy, 0o755);
    return copy;
  } catch (error) {
    console.warn(`  deb:  could not copy the staging tree to a temporary folder (${error instanceof Error ? error.message : String(error)}); building in place`);
    return null;
  }
}

function buildDeb(info: AppInfo, exePath: string, workDir: string, outDir: string, arch: "x64" | "arm64"): string | null {
  const archName = linuxArch(arch);
  const version = debVersion(info.version);
  const stage = join(workDir, "linux", "deb", `${info.debPackage}_${version}_${archName}`);
  rmSync(stage, { recursive: true, force: true });
  const binDir = join(stage, "usr", "bin");
  const appDir = join(stage, "usr", "share", "applications");
  const iconDir = join(stage, "usr", "share", "pixmaps");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(appDir, { recursive: true });
  mkdirSync(iconDir, { recursive: true });
  mkdirSync(join(stage, "DEBIAN"), { recursive: true });

  const installedExe = join(binDir, info.name);
  copyFileSync(exePath, installedExe);
  chmodSync(installedExe, 0o755);
  const iconSource = ensurePngIcon(info, workDir);
  const installedIcon = join(iconDir, `${info.debPackage}.png`);
  copyFileSync(iconSource, installedIcon);
  writeFileSync(join(appDir, `${info.debPackage}.desktop`), desktopEntry(info, info.name, info.debPackage));

  const installedKb = Math.max(1, Math.round((statSync(installedExe).size + statSync(installedIcon).size) / 1024));
  const descriptionLines = info.description.replace(/[\r\n]+/g, " ").trim();
  const control = [
    `Package: ${info.debPackage}`,
    `Version: ${version}`,
    `Section: utils`,
    `Priority: optional`,
    `Architecture: ${archName}`,
    `Maintainer: ${info.maintainer.replace(/[\r\n]+/g, " ")}`,
    `Depends: ${[...DEB_RUNTIME_DEPENDS, ...DEB_GST_DEPENDS].join(", ")}`,
    `Recommends: ${DEB_GST_RECOMMENDS.join(", ")}`,
    `Installed-Size: ${installedKb}`,
    ...(info.homepage ? [`Homepage: ${info.homepage}`] : []),
    `Description: ${descriptionLines}`,
    ` ${info.appName} desktop application built with Hollow.`,
    "",
  ].join("\n");
  writeFileSync(join(stage, "DEBIAN", "control"), control);
  console.log(`  deb:  staged ${rel(info.root, stage)}`);

  const debianArch = archName === "arm64" ? "arm64" : "amd64";
  const outFile = join(outDir, `${info.debPackage}_${version}_${debianArch}.deb`);
  const dpkgDeb = findTool("dpkg-deb");
  if (!dpkgDeb) {
    console.log(`  deb:  dpkg-deb not found. On Debian/Ubuntu run:`);
    console.log(`        dpkg-deb --build --root-owner-group "${stage}" "${outFile}"`);
    return null;
  }
  let buildStage = stage;
  let buildOut = outFile;
  let tempRoot: string | null = null;
  if (!debControlPermissionsOk(stage)) {
    const tempStage = copyDebStageForBuild(stage);
    if (tempStage) {
      tempRoot = dirname(tempStage);
      buildStage = tempStage;
      buildOut = join(tempRoot, "out.deb");
      console.log("  deb:  build folder has open directory permissions (e.g. a Windows drive); building from a temporary copy");
    }
  }
  let code = 1;
  try {
    code = runTool([dpkgDeb, "--build", "--root-owner-group", buildStage, buildOut], { cwd: workDir });
    if (code === 0 && buildOut !== outFile && existsSync(buildOut)) copyFileSync(buildOut, outFile);
  } finally {
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  }
  if (code !== 0 || !existsSync(outFile)) {
    console.warn(`  deb:  dpkg-deb failed (exit ${code}); tree kept at ${rel(info.root, stage)}`);
    return null;
  }
  console.log(`  deb:  built ${rel(info.root, outFile)}`);
  return outFile;
}

function buildAppImage(info: AppInfo, exePath: string, workDir: string, outDir: string, arch: "x64" | "arm64"): string | null {
  const appDir = join(workDir, "linux", "appimage", `${info.name}.AppDir`);
  rmSync(appDir, { recursive: true, force: true });
  const binDir = join(appDir, "usr", "bin");
  mkdirSync(binDir, { recursive: true });

  const installedExe = join(binDir, info.name);
  copyFileSync(exePath, installedExe);
  chmodSync(installedExe, 0o755);
  copyFileSync(ensurePngIcon(info, workDir), join(appDir, `${info.debPackage}.png`));
  writeFileSync(join(appDir, `${info.debPackage}.desktop`), desktopEntry(info, info.name, info.debPackage));

  const bundled = bundleGStreamerForAppImage(appDir);
  if (bundled) {
    console.log(
      `  appimage: bundled GStreamer (${bundled.plugins} plugins, ${bundled.libs} libraries, ${(bundled.bytes / 1024 / 1024).toFixed(1)} MB)`,
    );
    if (bundled.skipped.length) {
      console.log(`  appimage: skipped plugins with unresolved dependencies: ${bundled.skipped.join(", ")}`);
    }
    if (bundled.missingPlugins.length) {
      console.log(`  appimage: note: not installed on this host: ${bundled.missingPlugins.join(", ")}`);
      console.log("            install the GStreamer codec packages (e.g. gstreamer1.0-plugins-bad, gstreamer1.0-libav) and package again to include them.");
    }
  } else {
    console.log("  appimage: note: no GStreamer 1.0 runtime found on this host; the AppImage uses the system GStreamer when present.");
    console.log("            Run \"hollow package --target=linux --format=appimage\" on Linux with gstreamer1.0-plugins-base/-good installed to bundle it.");
  }

  const appRun = join(appDir, "AppRun");
  writeFileSync(
    appRun,
    [
      "#!/bin/sh",
      'HERE="$(dirname "$(readlink -f "$0")")"',
      'GST_HOME="$HERE/usr/lib/hollow-gstreamer"',
      'if [ -d "$GST_HOME/lib/gstreamer-1.0" ]; then',
      '  export LD_LIBRARY_PATH="$GST_HOME/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"',
      '  export GST_PLUGIN_SYSTEM_PATH_1_0="$GST_HOME/lib/gstreamer-1.0"',
      '  if [ -x "$GST_HOME/libexec/gst-plugin-scanner" ]; then',
      '    export GST_PLUGIN_SCANNER="$GST_HOME/libexec/gst-plugin-scanner"',
      "  fi",
      `  export GST_REGISTRY_1_0="\${XDG_CACHE_HOME:-$HOME/.cache}/${info.debPackage}-gstreamer-registry.bin"`,
      "fi",
      `exec "$HERE/usr/bin/${info.name}" "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(appRun, 0o755);
  console.log(`  appimage: staged ${rel(info.root, appDir)}`);

  const outFile = join(outDir, `${info.name}-${safeFileVersion(info.version)}-${arch}.AppImage`);
  const tool = findTool("appimagetool");
  if (!tool) {
    console.log(`  appimage: appimagetool not found. Download it from the AppImage project, then run:`);
    console.log(`        ARCH=${arch === "arm64" ? "aarch64" : "x86_64"} appimagetool -n "${appDir}" "${outFile}"`);
    return null;
  }
  const code = runTool([tool, "-n", appDir, outFile], {
    cwd: workDir,
    env: { ARCH: arch === "arm64" ? "aarch64" : "x86_64", APPIMAGE_EXTRACT_AND_RUN: "1" },
  });
  if (code !== 0 || !existsSync(outFile)) {
    console.warn(`  appimage: appimagetool failed (exit ${code}); AppDir kept at ${rel(info.root, appDir)}`);
    return null;
  }
  console.log(`  appimage: built ${rel(info.root, outFile)}`);
  return outFile;
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

const WINDOWS_FORMATS = ["nsis", "msi"] as const;
const LINUX_FORMATS = ["deb", "appimage"] as const;

export async function runInstallers(argv: string[], cwd: string = process.cwd()): Promise<number> {
  if (flag(argv, "help") || argv.includes("-h")) {
    console.log(PACKAGE_USAGE);
    return 0;
  }
  try {
    const appRootArg = argValue(argv, "app-root") ?? process.env.HOLLOW_APP_ROOT ?? cwd;
    const root = resolve(cwd, appRootArg);
    const info = detectApp(root, argv);

    const currentTarget: Target | null =
      process.platform === "win32" || process.platform === "linux" ? process.platform : null;
    const targetArg = (argValue(argv, "target") ?? currentTarget ?? "all").toLowerCase();
    const targets: Target[] =
      targetArg === "all" ? ["win32", "linux"] :
      targetArg === "win32" || targetArg === "linux" ? [targetArg] :
      fail([`Hollow package: unknown --target=${targetArg}. Use win32, linux or all.`]);

    const archArg = (argValue(argv, "arch") ?? (process.arch === "arm64" ? "arm64" : "x64")).toLowerCase();
    const arch: "x64" | "arm64" =
      archArg === "x64" || archArg === "arm64" ? archArg :
      fail([`Hollow package: unknown --arch=${archArg}. Use x64 or arm64.`]);

    const formatArg = (argValue(argv, "format") ?? "all").toLowerCase();
    const requested = formatArg === "all" ? null : formatArg.split(",").map((part) => part.trim()).filter(Boolean);
    const known = new Set<string>([...WINDOWS_FORMATS, ...LINUX_FORMATS]);
    if (requested) {
      const unknown = requested.filter((format) => !known.has(format));
      if (unknown.length) {
        fail([`Hollow package: unknown --format=${unknown.join(",")}. Use nsis, msi, deb, appimage or all.`]);
      }
      for (const target of targets) {
        const allowed = target === "win32" ? WINDOWS_FORMATS : LINUX_FORMATS;
        const inapplicable = requested.filter((format) => !(allowed as readonly string[]).includes(format));
        if (inapplicable.length) {
          fail([
            `Hollow package: format ${inapplicable.join(", ")} does not apply to target ${target}.`,
            `  ${target} formats: ${allowed.join(", ")}.`,
          ]);
        }
      }
    }

    const skipBuild = flag(argv, "skip-build");
    // Missing tools are installed automatically unless explicitly disabled.
    // --install-tools still works and additionally accepts the WiX EULA.
    const explicitInstallTools = flag(argv, "install-tools");
    const installTools = !flag(argv, "no-install-tools") && process.env.HOLLOW_NO_INSTALL_TOOLS !== "1";
    const workDir = join(root, "build", "installers");
    mkdirSync(info.distDir, { recursive: true });
    const formatsFor = (target: Target): string[] =>
      requested ?? (target === "win32" ? [...WINDOWS_FORMATS] : [...LINUX_FORMATS]);
    const neededTools = [...new Set(targets.flatMap((target) => formatsFor(target).map(toolForFormat)))];

    console.log(
      `Hollow package: ${info.name} ("${info.appName}") ${info.version} -> ${[targets.join(", ")]} (${arch}, ${requested ? requested.join(", ") : "all formats"})`,
    );

    if (installTools) {
      for (const tool of neededTools) {
        if (findTool(tool)) continue;
        const ok = await autoInstallTool(tool, explicitInstallTools);
        console.log(ok ? `  ${tool}: installed` : `  ${tool}: automatic install did not succeed; see the manual steps below.`);
      }
    } else {
      const missingTools = neededTools.filter((tool) => !findTool(tool));
      if (missingTools.length) {
        console.log(
          `  missing tools: ${missingTools.map(toolLabel).join(", ")} — automatic install is disabled (--no-install-tools); see the manual steps at the end.`,
        );
      }
    }
    if (explicitInstallTools && neededTools.includes("wix")) {
      const wix = findTool("wix");
      if (wix) acceptWixEula(wix);
    }

    const produced: string[] = [];
    const missing: Array<{ format: string; detail: string; failed: boolean }> = [];

    for (const target of targets) {
      const exePath = ensureExecutable(info, target, skipBuild);
      console.log(`  executable: ${rel(info.root, exePath)} (${(statSync(exePath).size / 1024 / 1024).toFixed(1)} MB)`);
      const formats = formatsFor(target);
      for (const format of formats) {
        let result: string | null = null;
        if (target === "win32" && format === "nsis") {
          result = buildNsis(info, exePath, workDir, info.distDir);
        } else if (target === "win32" && format === "msi") {
          result = buildMsi(info, exePath, workDir, info.distDir, arch, explicitInstallTools);
        } else if (target === "linux" && format === "deb") {
          result = buildDeb(info, exePath, workDir, info.distDir, arch);
        } else if (target === "linux" && format === "appimage") {
          result = buildAppImage(info, exePath, workDir, info.distDir, arch);
        }
        if (result) produced.push(result);
        else {
          const tool = toolForFormat(format);
          missing.push({ format, detail: tool, failed: Boolean(findTool(tool)) });
        }
      }
    }

    if (produced.length) {
      console.log(`Hollow package: ${produced.length} installer(s) built:`);
      for (const path of produced) console.log(`  ${rel(info.root, path)}`);
    }
    if (missing.length) {
      console.log(
        `Hollow package: ${missing.length} installer(s) not built (definitions are in ${rel(info.root, workDir)}): ` +
        missing
          .map((entry) => entry.failed ? `${entry.format} failed (see the ${entry.detail} message above)` : `${entry.format} needs ${entry.detail}`)
          .join("; "),
      );
      printInstallAdvice([...new Set(missing.filter((entry) => !entry.failed).map((entry) => entry.detail))], installTools);
      return 1;
    }
    return 0;
  } catch (error) {
    if (error instanceof PackageError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exit(await runInstallers(args));
}