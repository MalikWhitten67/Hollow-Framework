import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { STACK_FRAME_LIMIT, normalizeStack, normalizeStackPath } from "../runtime/stack-trace";
import { describeError } from "../runtime/error-overlay";

describe("readable stack traces", () => {
  test("shortens Bun virtual paths and decodes file URLs", () => {
    expect(normalizeStackPath("B:/~BUN/root/HollowDemo.exe")).toBe("bundle/HollowDemo.exe");
    expect(normalizeStackPath("C:\\~BUN\\root\\App.exe")).toBe("bundle/App.exe");
    expect(normalizeStackPath("/$bunfs/root/app.js")).toBe("bundle/app.js");
    expect(normalizeStackPath("file:///C:/Users/me/app/src/main.ts")).toBe("C:/Users/me/app/src/main.ts");
    expect(normalizeStackPath("file:///home/me/my%20app/src/main.ts")).toBe("/home/me/my app/src/main.ts");
    expect(normalizeStackPath("src/app.tsx")).toBe("src/app.tsx");
  });

  test("keeps mapped frames and rewrites bundled frames", () => {
    const stack = [
      "TypeError: boom",
      "    at boom (B:/~BUN/root/HollowDemo.exe:4:18)",
      "    at src/app.tsx:12:5",
      "    at async handler (/$bunfs/root/app.js:9:2)",
    ].join("\n");
    expect(normalizeStack(stack)).toBe([
      "TypeError: boom",
      "    at boom (bundle/HollowDemo.exe:4:18)",
      "    at src/app.tsx:12:5",
      "    at async handler (bundle/app.js:9:2)",
    ].join("\n"));
  });

  test("drops generated entry frames and can hide error reporter frames", () => {
    const stack = [
      "Error: boom",
      "    at render (runtime/renderer.ts:201:14)",
      "    at C:/work/app/build/desktop/entry.ts:4:1",
      "    at Object.<anonymous> (C:/work/app/build/desktop/hollow-app-info.ts:2:1)",
      "    at formatError (runtime/crash-log.ts:80:10)",
      "    at src/app.tsx:10:3",
    ].join("\n");

    const visible = normalizeStack(stack);
    expect(visible).not.toContain("entry.ts");
    expect(visible).not.toContain("hollow-app-info.ts");
    expect(visible).toContain("runtime/renderer.ts:201:14");
    expect(visible).toContain("runtime/crash-log.ts:80:10");
    expect(visible).toContain("src/app.tsx:10:3");

    const hidden = normalizeStack(stack, { hideInternalFrames: true });
    expect(hidden).not.toContain("runtime/crash-log.ts");
    expect(hidden).toContain("runtime/renderer.ts:201:14");
    expect(hidden).toContain("src/app.tsx:10:3");
  });

  test("caps deep stacks and reports omitted frame counts", () => {
    const frames = Array.from({ length: 5 }, (_, index) => `    at fn${index} (src/file${index}.ts:${index + 1}:2)`);
    const capped = normalizeStack(["Error: deep", ...frames].join("\n"), { maxFrames: 2 });
    expect(capped.split("\n")).toEqual([
      "Error: deep",
      "    at fn0 (src/file0.ts:1:2)",
      "    at fn1 (src/file1.ts:2:2)",
      "    ... 3 more frames",
    ]);

    const single = normalizeStack(["Error: x", ...frames.slice(0, 2)].join("\n"), { maxFrames: 1 });
    expect(single).toContain("... 1 more frame");
    expect(single).not.toContain("more frames");

    expect(normalizeStack(frames.join("\n"), { maxFrames: Infinity }).split("\n")).toHaveLength(5);
    expect(STACK_FRAME_LIMIT).toBe(30);
  });

  test("keeps non-frame messages untouched and trims trailing blank lines", () => {
    expect(normalizeStack("plain failure")).toBe("plain failure");
    expect(normalizeStack("Error: boom\n\n")).toBe("Error: boom");
  });

  test("describeError returns a readable stack", () => {
    const error = new Error("boom");
    error.stack = [
      "Error: boom",
      "    at fail (B:/~BUN/root/App.exe:3:9)",
      "    at src/app.tsx:7:1",
      "    at report (runtime/crash-log.ts:10:2)",
    ].join("\n");
    const details = describeError(error);
    expect(details.message).toBe("Error: boom");
    expect(details.stack).toContain("at fail (bundle/App.exe:3:9)");
    expect(details.stack).toContain("at src/app.tsx:7:1");
    expect(details.stack).not.toContain("crash-log.ts");
  });

  test("the crash log formatter normalises stacks too", () => {
    const moduleUrl = new URL("../runtime/crash-log.ts", import.meta.url).href;
    const script = [
      `import { formatError } from ${JSON.stringify(moduleUrl)};`,
      'const error = new Error("boom");',
      'error.stack = "Error: boom\\n    at fail (B:/~BUN/root/App.exe:3:9)\\n    at src/app.tsx:7:1\\n    at report (runtime/crash-log.ts:10:2)";',
      "console.log(formatError(error));",
    ].join("\n");
    const child = Bun.spawnSync([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
    expect(child.exitCode).toBe(0);
    const output = child.stdout.toString();
    expect(output).toContain("at fail (bundle/App.exe:3:9)");
    expect(output).toContain("at src/app.tsx:7:1");
    expect(output).not.toContain("crash-log.ts");
  });

  test("desktop builds embed inline source maps and remove the sidecar", () => {
    const source = readFileSync(resolve(import.meta.dir, "..", "scripts", "build.ts"), "utf8");
    expect(source).toContain('"--sourcemap=inline"');
    expect(source).toContain('rmSync(outfile + ".map", { force: true })');
  });
});
