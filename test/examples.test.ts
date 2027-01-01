import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const workspaceRoot = resolve(import.meta.dir, "..");
const examplesDir = join(workspaceRoot, "examples");
const galleryPath = join(workspaceRoot, "docs", "examples.html");
const REPO_TREE_URL = "https://github.com/MalikWhitten67/Hollow-Framework/tree/main/examples/";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hollow-examples-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function listExamples(): string[] {
  return readdirSync(examplesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function readGallery(): string {
  return readFileSync(galleryPath, "utf8");
}

describe("examples gallery", () => {
  test("every example folder has main.ts + app.tsx and is listed on docs/examples.html", () => {
    const examples = listExamples();
    expect(examples.length).toBeGreaterThanOrEqual(3);
    expect(examples).toContain("atelier");
    expect(examples).toContain("notes");
    expect(examples).toContain("dashboard");

    const gallery = readGallery();
    for (const name of examples) {
      const dir = join(examplesDir, name);
      expect(existsSync(join(dir, "main.ts")), `${name}/main.ts`).toBe(true);
      expect(existsSync(join(dir, "app.tsx")), `${name}/app.tsx`).toBe(true);
      expect(gallery).toContain(`bun run examples/${name}/main.ts`);
      expect(gallery).toContain(`${REPO_TREE_URL}${name}"`);
    }

    // The gallery links every example's source folder and nothing that does not exist.
    const linked = Array.from(gallery.matchAll(/https:\/\/github\.com\/MalikWhitten67\/Hollow-Framework\/tree\/main\/examples\/([a-z0-9-]+)/g)).map(
      (match) => match[1],
    );
    expect(new Set(linked)).toEqual(new Set(examples));

    // Atelier is the flagship and must come first on the page.
    const atelierIndex = gallery.indexOf('id="atelier"');
    const notesIndex = gallery.indexOf('id="notes"');
    const dashboardIndex = gallery.indexOf('id="dashboard"');
    expect(atelierIndex).toBeGreaterThan(-1);
    expect(atelierIndex).toBeLessThan(notesIndex);
    expect(atelierIndex).toBeLessThan(dashboardIndex);

    // The gallery is linked from the primary navigation of every page.
    for (const page of ["index.html", "components.html", "guides.html", "api.html", "examples.html"]) {
      expect(readFileSync(join(workspaceRoot, "docs", page), "utf8"), page).toContain('href="examples.html"');
    }
  });

  test("each example entrypoint bundles with Bun.build and opens a window", async () => {
    const examples = listExamples();
    const outdir = makeTempDir();
    for (const name of examples) {
      const build = await Bun.build({
        entrypoints: [join(examplesDir, name, "main.ts")],
        outdir: join(outdir, name),
        target: "bun",
        format: "esm",
        tsconfig: join(workspaceRoot, "tsconfig.json"),
        plugins: [
          {
            name: "examples-hollow-alias",
            setup(build) {
              build.onResolve({ filter: /^@vaderjs\/hollow$/ }, () => ({ path: join(workspaceRoot, "index.ts") }));
              build.onResolve({ filter: /^@vaderjs\/hollow\/jsx-(dev-)?runtime$/ }, () => ({
                path: join(workspaceRoot, "runtime", "jsx-runtime.ts"),
              }));
            },
          },
        ],
      });
      const messages = build.logs.map((entry) => String((entry as { message?: string }).message ?? entry)).join("\n");
      expect(build.success, `${name}: ${messages}`).toBe(true);
      const outputs = build.outputs.map((output) => output.path);
      const entry = outputs.find((path) => path.endsWith("main.js")) ?? outputs[0];
      const bundleText = readFileSync(entry, "utf8");
      expect(bundleText, name).toContain("createWindow");
      expect(bundleText, name).toContain("hollow_");
    }
  });
});