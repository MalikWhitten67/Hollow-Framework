#!/usr/bin/env bun
/**
 * Hollow CLI, exposed as the `hollow` bin of @vaderjs/hollow (and available in
 * this repository as `bun run hollow -- <command>`).
 *
 *   hollow dev [options]       Dev mode with hot reload (scripts/dev.ts)
 *   hollow build [options]     Desktop executable / Android project (scripts/build.ts)
 *                              `hollow build:android` is shorthand for --platform=android
 *   hollow package [options]   Desktop installers: NSIS/MSI and .deb/AppImage (scripts/installers.ts)
 *   hollow create [folder]     Scaffold a new project (scripts/create-app.ts)
 *   hollow --version           Print the CLI version
 *   hollow --help              Show this help
 *
 * `dev` and `build` run against the app in the current directory. The runtime,
 * native C sources and build scripts come from this package, so the same CLI
 * works inside a Hollow checkout and from an app's node_modules/.bin.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const HOLLOW_CLI_USAGE = `Usage: hollow <command> [options]

Commands:
  dev [options]            Open the app in a native window and hot-reload app edits.
                           Options: --entry=<path>, --app-root=<dir>
  build [options]          Compile a single-file desktop executable into dist/.
                           Options: --platform=win32|linux|android, --entry=<path>,
                           --name=<name>, --aot, --trim, --console, --no-gradle,
                           --windows-icon/-title/-description/-version/-publisher/-copyright
  build:android [options]  Same as "build --platform=android".
  package [options]        Build desktop installers into dist/: NSIS and WiX MSI on
                           Windows (.nsi/.wxs definitions always generated), .deb and
                           AppImage on Linux. Options: --target=win32|linux|all,
                           --format=nsis|msi|deb|appimage|all, --arch=x64|arm64,
                           --skip-build, --app-root=<dir>, --name=<name>, --version=<v>.
  create [folder]          Scaffold a new Hollow app (see "hollow create --help").
  --version, -v            Print the Hollow version.
  --help, -h               Show this help.

Options for dev/build:
  --app-root=<dir>         App folder to build or run (default: the current directory).

Inside a Hollow checkout the same scripts stay available as \`bun run dev\`,
\`bun run build\` and \`bun run create-app\`. Dev windows enable the debugging
tools: F12 opens the component and layout inspector, F3 toggles the performance
HUD, Esc closes the inspector.`;

function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dir, "..", "package.json"), "utf8"));
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/** Removes `--app-root=<dir>` from args and returns the directory (if any). */
function takeAppRoot(argv: string[]): { args: string[]; appRoot?: string } {
  let appRoot: string | undefined;
  const args: string[] = [];
  for (const arg of argv) {
    if (arg.startsWith("--app-root=")) appRoot = arg.slice("--app-root=".length);
    else args.push(arg);
  }
  return { args, appRoot };
}

/**
 * Runs the Hollow CLI. Returns the exit code for `create`, `--help` and
 * `--version`. For `dev` and `build` it resolves to undefined: those scripts
 * own the process from then on (dev keeps running until the window closes,
 * build exits on its own or calls process.exit(1) on failure), so the caller
 * must not exit after the import resolves.
 */
export async function runHollowCli(argv: string[], cwd: string = process.cwd()): Promise<number | undefined> {
  const [command, ...rest] = argv;

  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(HOLLOW_CLI_USAGE);
    return 0;
  }
  if (command === "--version" || command === "-v") {
    console.log(`hollow ${readVersion()}`);
    return 0;
  }

  if (command === "create" || command === "create-app" || command === "create-hollow-app") {
    const { runCreateApp } = await import("./create-app");
    return runCreateApp(rest, cwd).exitCode;
  }

  if (command === "package" || command === "installers" || command === "installer") {
    const { runInstallers } = await import("./installers");
    return await runInstallers(rest, cwd);
  }

  if (command === "dev" || command === "build" || command === "build:android") {
    const { args, appRoot } = takeAppRoot(rest);
    // scripts/dev.ts and scripts/build.ts read HOLLOW_APP_ROOT as the project to
    // run/build and treat the folder containing scripts/ as the framework root.
    if (appRoot) process.env.HOLLOW_APP_ROOT = resolve(cwd, appRoot);
    else if (!process.env.HOLLOW_APP_ROOT) process.env.HOLLOW_APP_ROOT = cwd;

    // Drop the command word so the scripts see only their own options.
    process.argv.splice(2, 1);
    if (command === "dev") {
      if (args.includes("--help") || args.includes("-h")) {
        console.log("Usage: hollow dev [--entry=<path>] [--app-root=<dir>]");
        console.log("  Bundles the app entry (package.json \"hollow\".entry, or a conventional path),");
        console.log("  opens the native window and hot-reloads app edits. F12 inspector, F3 performance HUD.");
        return 0;
      }
      await import("./dev");
      return undefined;
    }
    if (command === "build:android" && !args.some((arg) => arg.startsWith("--platform="))) {
      // build.ts reads process.argv.slice(2) for its options.
      process.argv.push("--platform=android");
    }
    await import("./build");
    return undefined;
  }

  console.error(`hollow: unknown command "${command}"\n`);
  console.error(HOLLOW_CLI_USAGE);
  return 1;
}

if (import.meta.main) {
  const code = await runHollowCli(process.argv.slice(2));
  // dev and build return undefined and keep the process alive themselves;
  // exiting here would kill the dev watcher and window as soon as it started.
  if (code !== undefined) process.exit(code);
}
