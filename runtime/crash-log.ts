/**
 * Crash log for compiled desktop apps.
 *
 * A production Windows build is a GUI-subsystem executable: there is no
 * console, so an uncaught exception or a failed startup would otherwise
 * disappear. `scripts/build.ts` imports this module before the app in the
 * generated entry, so the handlers below are installed before any app code
 * runs. Fatal errors are written to a log file (and to stderr, which is visible
 * when the app is started from a terminal or with `--console`).
 *
 * Log location (first match):
 *   $HOLLOW_LOG_FILE
 *   Windows: %LOCALAPPDATA%\Hollow\logs\<App>.log
 *   macOS:   ~/Library/Logs/Hollow/<App>.log
 *   Linux:   $XDG_STATE_HOME/hollow/logs/<App>.log  (~/.local/state/...)
 * where <App> is the executable name without ".exe".
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { normalizeStack } from "./stack-trace";

const MAX_LOG_BYTES = 256 * 1024;

interface CrashLogOptions {
  appName?: string;
  version?: string;
  logFile?: string;
  /** Exit with code 1 after logging (default true). */
  exitOnError?: boolean;
}

interface ActiveOptions {
  appName: string;
  version: string;
  logFile: string;
  exitOnError: boolean;
}

let active: ActiveOptions | null = null;
let handlersInstalled = false;

function executableName(): string {
  try {
    return basename(process.execPath).replace(/\.exe$/i, "");
  } catch {
    return "app";
  }
}

function defaultLogDir(): string {
  const home = homedir();
  if (process.platform === "win32") {
    return join(process.env.LOCALAPPDATA || join(home, "AppData", "Local"), "Hollow", "logs");
  }
  if (process.platform === "darwin") {
    return join(home, "Library", "Logs", "Hollow");
  }
  const state = process.env.XDG_STATE_HOME || join(home, ".local", "state");
  return join(state, "hollow", "logs");
}

/** Where the crash log for this executable is written. */
export function crashLogPath(appName: string = executableName()): string {
  if (process.env.HOLLOW_LOG_FILE) return process.env.HOLLOW_LOG_FILE;
  return join(defaultLogDir(), `${appName}.log`);
}

export function formatError(value: unknown): string {
  if (value instanceof Error) {
    const text = value.stack || `${value.name}: ${value.message}`;
    return normalizeStack(text, { hideInternalFrames: true });
  }
  if (typeof value === "string") return normalizeStack(value, { hideInternalFrames: true });
  if (typeof value === "object" && value !== null) {
    const stack = (value as { stack?: unknown }).stack;
    if (typeof stack === "string") return normalizeStack(stack, { hideInternalFrames: true });
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Appends text to the log, rotating a previous log over 256 KB to `<file>.1`. */
export function appendCrashLog(text: string, logFile: string): void {
  try {
    mkdirSync(dirname(logFile), { recursive: true });
    try {
      if (statSync(logFile).size > MAX_LOG_BYTES) renameSync(logFile, `${logFile}.1`);
    } catch {
      // No log file yet.
    }
    appendFileSync(logFile, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  } catch {
    // Nowhere to write the file; stderr still gets the message.
  }
}

/** Logs one fatal error to the crash log and stderr. Returns the log path. */
export function reportCrash(kind: string, error: unknown, options: CrashLogOptions = {}): string {
  const appName = options.appName || executableName();
  const logFile = options.logFile || crashLogPath(appName);
  const runtime = process.versions?.bun ?? process.versions?.node ?? "?";
  const detail = formatError(error);
  const text = [
    `[${new Date().toISOString()}] ${appName}${options.version ? ` ${options.version}` : ""} (${process.platform} ${process.arch}, Bun ${runtime})`,
    `${kind}:`,
    detail,
    "",
  ].join("\n");
  appendCrashLog(text, logFile);
  try {
    console.error(`Hollow: ${kind}. Crash log: ${logFile}\n${detail}`);
  } catch {
    // console may be closed.
  }
  return logFile;
}

/**
 * Installs uncaught-exception and unhandled-rejection handlers. Calling it again
 * with options updates the app name / log file used by the existing handlers.
 * Returns the log file path.
 */
export function installCrashLog(options: CrashLogOptions = {}): string {
  const appName = options.appName || active?.appName || executableName();
  active = {
    appName,
    version: options.version ?? active?.version ?? "",
    logFile: options.logFile || crashLogPath(appName),
    exitOnError: options.exitOnError !== false,
  };
  if (!handlersInstalled) {
    handlersInstalled = true;
    process.on("uncaughtException", (error: unknown) => {
      const current = active;
      if (current) reportCrash("Uncaught exception", error, current);
      if (current?.exitOnError !== false) process.exit(1);
    });
    process.on("unhandledRejection", (reason: unknown) => {
      const current = active;
      if (current) reportCrash("Unhandled promise rejection", reason, current);
      if (current?.exitOnError !== false) process.exit(1);
    });
  }
  return active.logFile;
}

// Compiled desktop apps: the generated entry imports this module before the
// app, so startup failures are logged as well.
if (typeof process !== "undefined" && typeof process.on === "function") {
  installCrashLog();
}
