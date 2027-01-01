/**
 * Readable stack traces for packaged builds.
 *
 * A desktop build compiles the app and the runtime into one executable. With an
 * inline source map, Bun resolves bundled frames back to the original files, so
 * a stack looks like `at boom (src/app.tsx:12:5)`. Frames that come from the
 * embedded bundle itself, or from a package without a map, still carry the
 * virtual path Bun uses inside the executable (`B:/~BUN/root/App.exe:4:18`,
 * `/$bunfs/root/...`). Stack traces also contain a few frames from the
 * generated build entry and from the error-reporting runtime itself.
 *
 * `normalizeStack` rewrites those virtual paths, drops the generated glue
 * frames, hides the error reporter's own frames and caps very deep stacks. It
 * is pure TypeScript so both the desktop crash log and the in-window error
 * overlay (including the QuickJS host) can use it.
 */

/** Default maximum number of stack frames kept by `normalizeStack`. */
export const STACK_FRAME_LIMIT = 30;

export interface NormalizeStackOptions {
  /** Maximum number of frames to keep (default 30; use Infinity for all). */
  maxFrames?: number;
  /** Drop frames from crash-log.ts, error-overlay.ts and stack-trace.ts. */
  hideInternalFrames?: boolean;
}

const BUNDLE_PREFIX = /^(?:[A-Za-z]:)?[\\/]?(?:~BUN|\$bunfs)[\\/]root[\\/]/i;
const GENERATED_ENTRY_FILE = /(?:^|[\\/])build[\\/]desktop[\\/](?:entry|hollow-app-info)\.ts$/i;
const GENERATED_INFO_FILE = /(?:^|[\\/])hollow-app-info\.ts$/i;
const INTERNAL_RUNTIME_FILE = /(?:^|[\\/])runtime[\\/](?:crash-log|error-overlay|stack-trace)\.ts$/i;
const FRAME_LINE = /^(\s*)at\s+(.*)$/;
const LOCATION_SUFFIX = /^(.*):(\d+):(\d+)(\)?)\s*$/;

function decodeFileUrl(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Normalises one path from a stack frame: decodes `file://` URLs and replaces
 * Bun's in-executable paths with `bundle/`.
 */
export function normalizeStackPath(value: string): string {
  let path = value.trim();
  if (/^file:\/\//i.test(path)) {
    path = decodeFileUrl(path.replace(/^file:\/\//i, ""));
    // file:///C:/Users/... -> C:/Users/...
    if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  }
  return path.replace(BUNDLE_PREFIX, "bundle/");
}

function isGeneratedEntry(path: string): boolean {
  return GENERATED_ENTRY_FILE.test(path) || GENERATED_INFO_FILE.test(path);
}

function isInternalRuntime(path: string): boolean {
  return INTERNAL_RUNTIME_FILE.test(path);
}

interface RewrittenFrame {
  keep: boolean;
  line: string;
}

function rewriteFrame(line: string, hideInternal: boolean): RewrittenFrame {
  const frame = FRAME_LINE.exec(line);
  if (!frame) return { keep: true, line };
  const indent = frame[1];
  const body = frame[2];
  const locationMatch = LOCATION_SUFFIX.exec(body);
  if (!locationMatch) return { keep: true, line };
  const beforeLocation = locationMatch[1];
  const lineNumber = locationMatch[2];
  const columnNumber = locationMatch[3];
  const closing = locationMatch[4];

  // Wrapped frames look like `fn (path:line:col)`; bare frames are just
  // `path:line:col`. A wrapped frame always ends with a closing parenthesis.
  let prefix = "";
  let rawPath = beforeLocation;
  if (closing) {
    const open = beforeLocation.indexOf("(");
    if (open !== -1) {
      prefix = beforeLocation.slice(0, open + 1);
      rawPath = beforeLocation.slice(open + 1);
    }
  } else {
    const asyncPrefix = /^((?:async|new)\s+)/.exec(beforeLocation);
    if (asyncPrefix) {
      prefix = asyncPrefix[1];
      rawPath = beforeLocation.slice(asyncPrefix[0].length);
    }
  }

  const path = normalizeStackPath(rawPath);
  if (isGeneratedEntry(path)) return { keep: false, line: "" };
  if (hideInternal && isInternalRuntime(path)) return { keep: false, line: "" };
  return {
    keep: true,
    line: indent + "at " + prefix + path + ":" + lineNumber + ":" + columnNumber + closing,
  };
}

/**
 * Rewrites a stack trace into readable form. Message lines are preserved, Bun
 * virtual paths become `bundle/...`, generated build-entry frames are removed
 * and frames beyond `maxFrames` are replaced with a count.
 */
export function normalizeStack(stack: string, options: NormalizeStackOptions = {}): string {
  const maxFrames = options.maxFrames ?? STACK_FRAME_LIMIT;
  const hideInternal = options.hideInternalFrames === true;
  const source = stack.replace(/\r\n?/g, "\n");
  const output: string[] = [];
  let frameCount = 0;
  let dropped = 0;
  for (const line of source.split("\n")) {
    if (!FRAME_LINE.test(line)) {
      output.push(line);
      continue;
    }
    const rewritten = rewriteFrame(line, hideInternal);
    if (!rewritten.keep) continue;
    if (frameCount >= maxFrames) {
      dropped++;
      continue;
    }
    frameCount++;
    output.push(rewritten.line);
  }
  while (output.length > 0 && output[output.length - 1] === "") output.pop();
  if (dropped > 0) {
    output.push(`    ... ${dropped} more frame${dropped === 1 ? "" : "s"}`);
  }
  return output.join("\n");
}
