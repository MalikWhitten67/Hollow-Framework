import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_GITHUB_SPEC,
  ScaffoldError,
  TEMPLATES,
  appDisplayName,
  appExecutableName,
  defaultHollowSpec,
  isValidPackageName,
  packageNameFromDir,
  renderTemplate,
  runCreateApp,
  scaffoldApp,
} from "../scripts/create-app";
import { runHollowCli } from "../scripts/cli";

const workspaceRoot = resolve(import.meta.dir, "..");

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hollow-create-app-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"));
}

describe("create-hollow-app naming", () => {
  test("derives package, display and executable names", () => {
    expect(packageNameFromDir("My Notes")).toBe("my-notes");
    expect(packageNameFromDir("Cool_App!")).toBe("cool_app");
    expect(packageNameFromDir("  --Hello   World-- ")).toBe("hello-world");
    expect(packageNameFromDir("!!!")).toBe("hollow-app");
    expect(packageNameFromDir("@acme/Tool")).toBe("tool");

    expect(appDisplayName("my-notes")).toBe("My Notes");
    expect(appDisplayName("@acme/my-tool")).toBe("My Tool");
    expect(appDisplayName("cool_app")).toBe("Cool App");
    expect(appDisplayName("app2")).toBe("App2");
    expect(appDisplayName("!!!")).toBe("Hollow App");

    expect(appExecutableName("my-notes")).toBe("MyNotes");
    expect(appExecutableName("@acme/my-tool")).toBe("MyTool");
    expect(appExecutableName("!!!")).toBe("HollowApp");

    expect(isValidPackageName("my-app")).toBe(true);
    expect(isValidPackageName("@acme/my-app")).toBe(true);
    expect(isValidPackageName("My-App")).toBe(false);
    expect(isValidPackageName("my app")).toBe(false);
    expect(isValidPackageName("@acme/")).toBe(false);
  });

  test("default dependency links a checkout and points installed CLIs at GitHub", () => {
    const root = makeTempDir();
    const target = join(root, "apps", "demo");
    const checkout = join(root, "framework");
    expect(defaultHollowSpec(target, checkout)).toBe("file:../../framework");

    const installed = join(root, "some-app", "node_modules", "@vaderjs", "hollow");
    expect(defaultHollowSpec(target, installed)).toBe(DEFAULT_GITHUB_SPEC);
    expect(DEFAULT_GITHUB_SPEC).toStartWith("github:");
  });
});

describe("create-hollow-app scaffolding", () => {
  test("writes a starter project wired to the hollow CLI", () => {
    const root = makeTempDir();
    const target = join(root, "my-notes");
    const logs: string[] = [];
    const result = scaffoldApp({ targetDir: target, hollowSpec: "file:../hollow", install: false, log: (line) => logs.push(line) });

    expect(result).toMatchObject({
      targetDir: target,
      packageName: "my-notes",
      appName: "My Notes",
      executableName: "MyNotes",
      template: "starter",
      dependencySpec: "file:../hollow",
      installed: false,
    });
    expect(result.files).toEqual(["package.json", "tsconfig.json", "src/app.tsx", ".gitignore", "README.md"]);

    const pkg = readJson(join(target, "package.json"));
    expect(pkg.name).toBe("my-notes");
    expect(pkg.private).toBe(true);
    expect(pkg.type).toBe("module");
    expect(pkg.scripts).toEqual({
      dev: "hollow dev",
      build: "hollow build",
      "build:android": "hollow build --platform=android",
      package: "hollow package",
      typecheck: "tsc --noEmit",
    });
    expect(pkg.hollow).toEqual({ entry: "src/app.tsx", name: "MyNotes", appName: "My Notes" });
    expect(pkg.dependencies).toEqual({ "@vaderjs/hollow": "file:../hollow" });
    expect(pkg.devDependencies["bun-types"]).toBeDefined();
    expect(pkg.devDependencies.typescript).toBeDefined();

    const tsconfig = readJson(join(target, "tsconfig.json"));
    expect(tsconfig.compilerOptions).toMatchObject({
      jsx: "react-jsx",
      jsxImportSource: "@vaderjs/hollow",
      strict: true,
      noEmit: true,
    });
    expect(tsconfig.include).toEqual(["src/**/*.ts", "src/**/*.tsx"]);

    const app = readFileSync(join(target, "src/app.tsx"), "utf8");
    expect(app).toContain('from "@vaderjs/hollow"');
    expect(app).toContain("launchApp(() => <App />");
    expect(app).toContain('{"My Notes"}');
    expect(app).toContain("useState");
    // The starter demonstrates the router: two screens, a link and history.
    expect(app).toContain("Router,");
    expect(app).toContain("RouterLink,");
    expect(app).toContain("useRouter");
    expect(app).toContain("useParams<{ name?: string }>()");
    expect(app).toContain("const routes = { home: HomeScreen, details: DetailsScreen };");
    expect(app).toContain("routes={routes}");
    expect(app).toContain("to=\"details\"");
    expect(app).toContain("router.back()");
    // Kept ASCII-only so the starter also runs on QuickJS without a Unicode font.
    expect(/^[\x00-\x7f]*$/.test(app)).toBe(true);

    const gitignore = readFileSync(join(target, ".gitignore"), "utf8");
    for (const entry of ["node_modules/", "build/", "dist/", "Core/build/"]) expect(gitignore).toContain(entry);

    const readme = readFileSync(join(target, "README.md"), "utf8");
    expect(readme).toStartWith("# My Notes");
    expect(readme).toContain("bun run dev");
    expect(readme).toContain("MyNotes.exe");
    expect(readme).toContain("Router");
    expect(readme).toContain("RouterLink");

    // The log walks through the next steps without hiding the flags that did not run.
    const text = logs.join("\n");
    expect(text).toContain("Created My Notes (my-notes)");
    expect(text).toContain("bun install");
    expect(text).toContain("bun run build");
    expect(text).toContain("bun run dev");
    expect(text).not.toContain("Installing dependencies");
  });

  test("uses the folder name and links the framework checkout by default", () => {
    const root = makeTempDir();
    const framework = join(root, "framework");
    mkdirSync(framework, { recursive: true });
    const target = join(root, "apps", "todo-list");
    const result = scaffoldApp({ targetDir: target, frameworkRoot: framework, install: false, log: () => {} });

    expect(result.packageName).toBe("todo-list");
    expect(result.appName).toBe("Todo List");
    expect(result.executableName).toBe("TodoList");
    expect(result.dependencySpec).toBe("file:../../framework");
    expect(readJson(join(target, "package.json")).dependencies["@vaderjs/hollow"]).toBe("file:../../framework");
  });

  test("an installed CLI defaults to the GitHub spec unless --hollow overrides it", () => {
    const root = makeTempDir();
    const framework = join(root, "app", "node_modules", "@vaderjs", "hollow");
    mkdirSync(framework, { recursive: true });
    const target = join(root, "app", "sub");
    const result = scaffoldApp({ targetDir: target, frameworkRoot: framework, install: false, log: () => {} });
    expect(result.dependencySpec).toBe(DEFAULT_GITHUB_SPEC);

    const custom = join(root, "custom");
    const overridden = scaffoldApp({
      targetDir: custom,
      frameworkRoot: framework,
      hollowSpec: "  link:../hollow  ",
      install: false,
      log: () => {},
    });
    expect(overridden.dependencySpec).toBe("link:../hollow");
  });

  test("accepts --name and rejects invalid names, templates and targets", () => {
    const root = makeTempDir();
    const scoped = join(root, "folder");
    const scopedResult = scaffoldApp({ targetDir: scoped, name: "@acme/design-kit", install: false, log: () => {} });
    expect(scopedResult.packageName).toBe("@acme/design-kit");
    expect(scopedResult.appName).toBe("Design Kit");
    expect(scopedResult.executableName).toBe("DesignKit");
    expect(readJson(join(scoped, "package.json")).name).toBe("@acme/design-kit");

    expect(() => scaffoldApp({ targetDir: join(root, "bad-name"), name: "Bad Name", install: false, log: () => {} })).toThrow(ScaffoldError);
    expect(() => scaffoldApp({ targetDir: join(root, "bad-tpl"), template: "dashboard", install: false, log: () => {} })).toThrow(/Unknown template "dashboard"/);

    const fileTarget = join(root, "not-a-folder.txt");
    writeFileSync(fileTarget, "x");
    expect(() => scaffoldApp({ targetDir: fileTarget, install: false, log: () => {} })).toThrow(/not a folder/);

    expect(TEMPLATES).toEqual(["starter"]);
  });

  test("refuses a non-empty folder unless force is set, and force keeps unrelated files", () => {
    const root = makeTempDir();
    const target = join(root, "existing");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "notes.txt"), "keep me");
    writeFileSync(join(target, "README.md"), "old readme");

    expect(() => scaffoldApp({ targetDir: target, install: false, log: () => {} })).toThrow(/not empty/);
    expect(existsSync(join(target, "src"))).toBe(false);

    const result = scaffoldApp({ targetDir: target, force: true, hollowSpec: "file:../hollow", install: false, log: () => {} });
    expect(result.files).toContain("src/app.tsx");
    expect(readFileSync(join(target, "notes.txt"), "utf8")).toBe("keep me");
    expect(readFileSync(join(target, "README.md"), "utf8")).toStartWith("# Existing");
  });

  test("renderTemplate output is deterministic and the starter bundles against the workspace runtime", async () => {
    const context = { packageName: "bundle-check", appName: "Bundle Check", executableName: "BundleCheck", dependencySpec: "file:../hollow" };
    expect(renderTemplate("starter", context)).toEqual(renderTemplate("starter", context));
    expect(Object.keys(renderTemplate("starter", context))).toEqual(["package.json", "tsconfig.json", "src/app.tsx", ".gitignore", "README.md"]);

    const root = makeTempDir();
    const target = join(root, "bundle-check");
    scaffoldApp({ targetDir: target, hollowSpec: "file:../hollow", install: false, log: () => {} });
    const outdir = join(root, "out");
    const build = await Bun.build({
      entrypoints: [join(target, "src/app.tsx")],
      outdir,
      target: "bun",
      format: "esm",
      tsconfig: join(target, "tsconfig.json"),
      plugins: [
        {
          name: "test-hollow-alias",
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
    expect(build.success, messages).toBe(true);
    const bundleText = readFileSync(join(outdir, "app.js"), "utf8");
    expect(bundleText).toContain("launchApp");
    expect(bundleText).toContain("Bundle Check");
    expect(bundleText).toContain("Open the second screen");
    expect(bundleText).toContain("Second screen");
  });
});

describe("create-hollow-app CLI", () => {
  test("parses options and reports usage errors without exiting", () => {
    const root = makeTempDir();
    const target = join(root, "cli-app");

    expect(runCreateApp([], root).exitCode).toBe(1);
    expect(runCreateApp(["a", "b"], root).exitCode).toBe(1);
    expect(runCreateApp(["--bogus", target], root).exitCode).toBe(1);
    expect(runCreateApp(["--name"], root).exitCode).toBe(1);
    expect(runCreateApp(["--help"], root).exitCode).toBe(0);
    expect(existsSync(target)).toBe(false);

    const ok = runCreateApp([target, "--template=starter", "--name=cli-app", "--hollow=file:./hollow", "--no-install"], root);
    expect(ok.exitCode).toBe(0);
    expect(ok.result).toMatchObject({
      targetDir: target,
      packageName: "cli-app",
      appName: "Cli App",
      dependencySpec: "file:./hollow",
      installed: false,
    });
    expect(existsSync(join(target, "src/app.tsx"))).toBe(true);

    // Scaffolding twice into the same folder fails until --force is passed.
    expect(runCreateApp([target, "--no-install"], root).exitCode).toBe(1);
    expect(runCreateApp([target, "--no-install", "--force"], root).exitCode).toBe(0);

    // A trailing slash resolves to the same folder with the folder's own name.
    const slash = join(root, "second-app") + "/";
    const second = runCreateApp([slash, "--no-install"], root);
    expect(second.exitCode).toBe(0);
    expect(second.result?.packageName).toBe("second-app");
  });

  test("bins print help, version and scaffold through the hollow CLI", () => {
    const root = makeTempDir();

    const help = Bun.spawnSync([process.execPath, join(workspaceRoot, "scripts/create-app.ts"), "--help"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(help.exitCode).toBe(0);
    const helpText = new TextDecoder().decode(help.stdout);
    expect(helpText).toContain("Usage: create-hollow-app <folder>");
    expect(helpText).toContain("--no-install");

    const spawned = Bun.spawnSync(
      [process.execPath, join(workspaceRoot, "scripts/create-app.ts"), "spawned", "--no-install", "--hollow=file:../hollow"],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    expect(spawned.exitCode, new TextDecoder().decode(spawned.stderr)).toBe(0);
    expect(existsSync(join(root, "spawned", "src/app.tsx"))).toBe(true);
    expect(readJson(join(root, "spawned", "package.json")).dependencies["@vaderjs/hollow"]).toBe("file:../hollow");
    expect(readJson(join(root, "spawned", "package.json")).name).toBe("spawned");

    const version = Bun.spawnSync([process.execPath, join(workspaceRoot, "scripts/cli.ts"), "--version"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(version.exitCode).toBe(0);
    expect(new TextDecoder().decode(version.stdout).trim()).toBe(`hollow ${readJson(join(workspaceRoot, "package.json")).version}`);

    const cliHelp = Bun.spawnSync([process.execPath, join(workspaceRoot, "scripts/cli.ts"), "--help"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(cliHelp.exitCode).toBe(0);
    const cliHelpText = new TextDecoder().decode(cliHelp.stdout);
    expect(cliHelpText).toContain("hollow <command> [options]");
    expect(cliHelpText).toContain("build:android");

    const unknown = Bun.spawnSync([process.execPath, join(workspaceRoot, "scripts/cli.ts"), "frobnicate"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(unknown.exitCode).toBe(1);
    expect(new TextDecoder().decode(unknown.stderr)).toContain('unknown command "frobnicate"');

    // "hollow build --help" runs scripts/build.ts in the spawned process and
    // exits through build.ts's own help path (runHollowCli leaves the exit
    // code to the script for dev/build, so the CLI must not exit before it runs).
    const buildHelp = Bun.spawnSync([process.execPath, join(workspaceRoot, "scripts/cli.ts"), "build", "--help"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(buildHelp.exitCode).toBe(0);
    const buildHelpText = new TextDecoder().decode(buildHelp.stdout);
    expect(buildHelpText).toContain("--platform=win32|linux|darwin|android");
    expect(buildHelpText).toContain("bun run build:android");
  });

  test("the hollow CLI delegates create and help without spawning a window", async () => {
    const root = makeTempDir();
    expect(await runHollowCli(["create", "--help"], root)).toBe(0);
    expect(await runHollowCli(["create", "via-cli", "--no-install", "--hollow=file:../hollow"], root)).toBe(0);
    expect(existsSync(join(root, "via-cli", "package.json"))).toBe(true);
    expect(await runHollowCli(["create"], root)).toBe(1);
    expect(await runHollowCli(["--help"], root)).toBe(0);
    expect(await runHollowCli(["--version"], root)).toBe(0);
    expect(await runHollowCli(["nope"], root)).toBe(1);
  });
});
