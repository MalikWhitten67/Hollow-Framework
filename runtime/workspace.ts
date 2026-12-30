import {
  readdir,
  readFile,
  writeFile,
  mkdir,
  stat,
  realpath,
} from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

export interface WorkspaceEntry {
  name: string;
  path: string;
  kind: "folder" | "file";
  depth: number;
  size?: number;
}

const IGNORED = new Set([
  ".git", "node_modules", ".hollow", ".next", ".turbo",
  "dist", "build", ".cache", ".venv", "__pycache__",
]);
const MAX_SCAN_DEPTH = 7;
const MAX_ENTRIES = 4000;
const MAX_EDIT_SIZE = 2 * 1024 * 1024;

function resolveInside(root: string, relativePath: string): string {
  const absoluteRoot = resolve(root);
  const target = resolve(absoluteRoot, relativePath);
  const rel = relative(absoluteRoot, target);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
    throw new Error("Path escapes the opened workspace.");
  }
  return target;
}

async function resolveSafeTarget(root: string, relativePath: string): Promise<string> {
  const target = resolveInside(root, relativePath);
  const canonicalRoot = await realpath(root);
  let ancestor = target;
  while (true) {
    try {
      const canonicalAncestor = await realpath(ancestor);
      const rel = relative(canonicalRoot, canonicalAncestor);
      if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
        throw new Error("Path escapes the opened workspace through a symbolic link.");
      }
      return target;
    } catch (error: any) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
      const parent = dirname(ancestor);
      if (parent === ancestor) throw new Error("Could not resolve workspace path safely.");
      ancestor = parent;
    }
  }
}

export async function scanWorkspace(root: string): Promise<WorkspaceEntry[]> {
  const base = resolve(root);
  const result: WorkspaceEntry[] = [];

  async function walk(folder: string, depth: number): Promise<void> {
    if (depth > MAX_SCAN_DEPTH || result.length >= MAX_ENTRIES) return;
    let items;
    try {
      items = await readdir(folder, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });

    for (const item of items) {
      if (result.length >= MAX_ENTRIES) break;
      if (item.name.startsWith(".") && IGNORED.has(item.name)) continue;
      if (IGNORED.has(item.name)) continue;
      const absolute = join(folder, item.name);
      const path = relative(base, absolute).split(sep).join("/");
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        result.push({ name: item.name, path, kind: "folder", depth });
        await walk(absolute, depth + 1);
      } else if (item.isFile()) {
        let size = 0;
        try { size = (await stat(absolute)).size; } catch {}
        result.push({ name: item.name, path, kind: "file", depth, size });
      }
    }
  }

  await walk(base, 0);
  return result;
}

export async function readWorkspaceFile(root: string, relativePath: string): Promise<string> {
  const target = await resolveSafeTarget(root, relativePath);
  const info = await stat(target);
  if (!info.isFile()) throw new Error("Selected path is not a file.");
  if (info.size > MAX_EDIT_SIZE) throw new Error("File is larger than the 2 MB editor limit.");
  const ext = extname(target).toLowerCase();
  const binary = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".dll", ".exe", ".zip", ".woff", ".woff2", ".ttf", ".mp3", ".mp4"]);
  if (binary.has(ext)) throw new Error("Binary files cannot be edited as text.");
  return await readFile(target, "utf8");
}

export async function writeWorkspaceFile(root: string, relativePath: string, content: string): Promise<void> {
  const target = await resolveSafeTarget(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

export async function createWorkspaceFile(root: string, relativePath: string): Promise<void> {
  const target = await resolveSafeTarget(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  const file = await Bun.file(target);
  if (await file.exists()) throw new Error("A file or folder with that name already exists.");
  await writeFile(target, "", { flag: "wx" });
}

export async function createWorkspaceFolder(root: string, relativePath: string): Promise<void> {
  const target = await resolveSafeTarget(root, relativePath);
  await mkdir(target, { recursive: false });
}

export async function runWorkspaceCommand(
  command: string,
  cwd: string,
): Promise<{ output: string; exitCode: number }> {
  if (!command.trim()) return { output: "", exitCode: 0 };
  const executable = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
  const args = process.platform === "win32"
    ? ["/d", "/s", "/c", command]
    : ["-lc", command];
  const child = Bun.spawn([executable, ...args], {
    cwd: resolve(cwd),
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    env: process.env,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    output: [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n"),
    exitCode,
  };
}

export async function createWorkspaceProject(parentDirectory: string, projectName: string): Promise<string> {
  const name = projectName.trim();
  const invalidNameCharacters = '< >:"/\\\\|?*'.replace(" ", "");
  if (!name || name === "." || name === ".." || [...name].some(character => invalidNameCharacters.includes(character))) {
    throw new Error("Use a project name without filesystem-reserved characters.");
  }
  const canonicalParent = await realpath(parentDirectory);
  const root = resolve(canonicalParent, name);
  const rel = relative(canonicalParent, root);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
    throw new Error("Project must be created inside the selected parent folder.");
  }
  await mkdir(root, { recursive: false });
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({
    name: name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || "hollow-app",
    private: true,
    type: "module",
    scripts: { dev: "bun run src/main.tsx" },
    dependencies: { "@vaderjs/hollow": "file:" + resolve(import.meta.dir, "..").replace(/\\\\/g, "/") },
  }, null, 2) + "\n", "utf8");
  await writeFile(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "bundler",
      jsx: "react-jsx",
      jsxImportSource: "@vaderjs/hollow",
      strict: true,
      skipLibCheck: true,
    },
  }, null, 2) + "\n", "utf8");
  await writeFile(join(root, "src", "App.tsx"), `import { Column, Row, Text, Button, useState } from "@vaderjs/hollow";

export default function App() {
  const [count, setCount] = useState(0);

  return (
    <Column gap={16} style={{ padding: 28 }}>
      <Text style={{ fontSize: 28 }}>Your Hollow app</Text>
      <Text>A native desktop application, running locally.</Text>
      <Row gap={10}>
        <Button onClick={() => setCount(value => value + 1)}>
          Clicked {count} times
        </Button>
      </Row>
    </Column>
  );
}
`, "utf8");
  await writeFile(join(root, "src", "main.tsx"), `import { createWindow } from "@vaderjs/hollow";
import App from "./App";

const window = await createWindow(() => App(), {
  width: 1200,
  height: 800,
  padding: 0,
});

await window.run();
`, "utf8");
  await writeFile(join(root, "README.md"), `# ${name}

A native desktop app built with Project Hollow.

## Getting started

\`\`\`sh
bun install
bun run dev
\`\`\`
`, "utf8");
  return root;
}
