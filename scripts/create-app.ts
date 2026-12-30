#!/usr/bin/env bun
/**
 * create-hollow-app: scaffold a new Hollow project.
 *
 *   bun run create-app <dir>          from a Hollow checkout (links that checkout)
 *   bunx create-hollow-app <dir>      installed CLI (the package's bin)
 *   hollow create <dir>               through the hollow bin
 *
 * Options:
 *   --template=<name>    starter (default)
 *   --name=<pkg-name>    package name (default: the folder name)
 *   --hollow=<spec>      dependency spec for @vaderjs/hollow. Default: the
 *                        checkout this CLI runs from ("file:<relative path>"),
 *                        or the GitHub branch when run as an installed package.
 *   --force              scaffold into a directory that already has files
 *                        (unrelated files are kept; template files are overwritten)
 *   --no-install         skip "bun install" after scaffolding
 *   --help, -h           show this help
 *
 * The generated project depends on @vaderjs/hollow and runs through its CLI:
 *   bun run dev            -> hollow dev           (hot-reload window)
 *   bun run build          -> hollow build         (single-file executable)
 *   bun run build:android  -> hollow build --platform=android
 *   bun run typecheck      -> tsc --noEmit
 */
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const TEMPLATES = ["starter"] as const;
export type TemplateName = (typeof TEMPLATES)[number];

/** Dependency spec used when the CLI runs from an installed package (no checkout to link). */
export const DEFAULT_GITHUB_SPEC = "github:MalikWhitten67/VaderJS-Hollow#feature/hollow-bun-framework";

export interface ScaffoldOptions {
  /** Directory to create (or write into with force). */
  targetDir: string;
  /** npm package name; derived from the folder name when omitted. */
  name?: string;
  /** Template name; "starter" when omitted. */
  template?: string;
  /** Dependency spec for @vaderjs/hollow; derived from the framework location when omitted. */
  hollowSpec?: string;
  /** Hollow framework root (defaults to the parent of this scripts/ folder). */
  frameworkRoot?: string;
  /** Allow scaffolding into a non-empty directory (unrelated files are kept). */
  force?: boolean;
  /** Run "bun install" afterwards (default true; set false to skip). */
  install?: boolean;
  log?: (message: string) => void;
}

export interface ScaffoldResult {
  targetDir: string;
  packageName: string;
  appName: string;
  executableName: string;
  template: TemplateName;
  dependencySpec: string;
  /** Paths created inside targetDir, relative and forward-slashed. */
  files: string[];
  /** True when "bun install" ran and succeeded. */
  installed: boolean;
}

/** A user-facing scaffolding problem (bad name, non-empty directory, unknown template). */
export class ScaffoldError extends Error {}

// --- Naming -------------------------------------------------------------------

const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

export function isValidPackageName(name: string): boolean {
  return PACKAGE_NAME_RE.test(name);
}

/** Turns a folder name into a valid, unscoped, lowercase package name. */
export function packageNameFromDir(dirName: string): string {
  const cleaned = dirName
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/^@[^/]*\//, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[._-]+$/, "");
  return cleaned || "hollow-app";
}

function nameWords(packageName: string): string[] {
  return packageName
    .replace(/^@[^/]*\//, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

/** "my-todo-app" -> "My Todo App" (window title, appName, README heading). */
export function appDisplayName(packageName: string): string {
  const words = nameWords(packageName);
  if (words.length === 0) return "Hollow App";
  return words.map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
}

/** "my-todo-app" -> "MyTodoApp" (build "hollow".name, executable base name). */
export function appExecutableName(packageName: string): string {
  const words = nameWords(packageName);
  return words.length === 0 ? "HollowApp" : words.map((word) => word[0].toUpperCase() + word.slice(1)).join("");
}

/**
 * Default @vaderjs/hollow dependency. Scaffolding from a checkout links that
 * checkout (so the new project runs immediately, even offline); scaffolding
 * from an installed package uses the GitHub branch until a registry release exists.
 */
export function defaultHollowSpec(targetDir: string, frameworkRoot: string): string {
  if (frameworkRoot.split(sep).includes("node_modules")) return DEFAULT_GITHUB_SPEC;
  const rel = relative(resolve(targetDir), resolve(frameworkRoot)).split(sep).join("/");
  return "file:" + (rel.startsWith(".") || rel.startsWith("/") || isAbsolute(rel) ? rel : "./" + rel);
}

// --- Templates ----------------------------------------------------------------

interface TemplateContext {
  packageName: string;
  appName: string;
  executableName: string;
  dependencySpec: string;
}

function packageJson({ packageName, executableName, appName, dependencySpec }: TemplateContext): string {
  const pkg = {
    name: packageName,
    version: "0.1.0",
    private: true,
    type: "module",
    scripts: {
      dev: "hollow dev",
      build: "hollow build",
      "build:android": "hollow build --platform=android",
      package: "hollow package",
      typecheck: "tsc --noEmit",
    },
    hollow: {
      entry: "src/app.tsx",
      name: executableName,
      appName,
    },
    dependencies: {
      "@vaderjs/hollow": dependencySpec,
    },
    devDependencies: {
      "bun-types": "latest",
      typescript: "^5.7.0",
    },
  };
  return JSON.stringify(pkg, null, 2) + "\n";
}

function tsconfigJson(): string {
  const config = {
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      jsx: "react-jsx",
      jsxImportSource: "@vaderjs/hollow",
      types: ["bun-types"],
      strict: true,
      skipLibCheck: true,
      noEmit: true,
    },
    include: ["src/**/*.ts", "src/**/*.tsx"],
  };
  return JSON.stringify(config, null, 2) + "\n";
}

function starterApp({ appName }: TemplateContext): string {
  return `import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Router,
  RouterLink,
  launchApp,
  useParams,
  useRouter,
  useTheme,
  useState,
} from "@vaderjs/hollow";

function HomeScreen() {
  const { colors } = useTheme();
  const [count, setCount] = useState(0);
  const [name, setName] = useState("");
  const displayName = name.trim() || "Hollow";

  return (
    <column style={{ flexDirection: "column", gap: 16 }}>
      <Card>
        <CardHeader>
          <CardTitle>Starter app</CardTitle>
          <CardDescription>
            Edit src/app.tsx and save: dev mode hot reloads the window.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <column style={{ flexDirection: "column", gap: 12 }}>
            <column style={{ flexDirection: "column", gap: 4 }}>
              <Label>Your name</Label>
              <Input value={name} onChange={setName} placeholder="Ada" />
            </column>
            <text style={{ fontSize: 14, color: colors.foreground }}>
              {name ? "Hello, " + name + "!" : "Hello, Hollow!"}
            </text>
          </column>
        </CardContent>
        <CardFooter>
          <row style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Button onClick={() => setCount(count + 1)}>
              {count === 1 ? "Clicked 1 time" : "Clicked " + count + " times"}
            </Button>
            <Button variant="outline" onClick={() => setCount(0)}>
              Reset
            </Button>
          </row>
        </CardFooter>
      </Card>

      <row style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <RouterLink
          id="open-details"
          to="details"
          params={{ name: displayName }}
          style={{ paddingX: 4, paddingY: 2, fontSize: 14, fontWeight: 500, color: colors.primary }}
        >
          Open the second screen
        </RouterLink>
      </row>
    </column>
  );
}

function DetailsScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const params = useParams<{ name?: string }>();

  return (
    <column style={{ flexDirection: "column", gap: 16 }}>
      <Card>
        <CardHeader>
          <CardTitle>Second screen</CardTitle>
          <CardDescription>
            This screen is another route on the router's history stack.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <column style={{ flexDirection: "column", gap: 8 }}>
            <text style={{ fontSize: 14, color: colors.foreground }}>
              {"Hello, " + (params.name ?? "Hollow") + "!"}
            </text>
            <text style={{ fontSize: 12, color: colors.mutedForeground }}>
              {"History entry " + (router.history.index + 1) + " of " + router.history.entries.length}
            </text>
          </column>
        </CardContent>
        <CardFooter>
          <row style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Button variant="outline" onClick={() => router.back()}>
              Back
            </Button>
          </row>
        </CardFooter>
      </Card>
      <text style={{ fontSize: 12, color: colors.mutedForeground }}>
        Screens are registered in the routes map in src/app.tsx. Navigate with RouterLink or useRouter().navigate().
      </text>
    </column>
  );
}

const routes = { home: HomeScreen, details: DetailsScreen };

function App() {
  const { colors } = useTheme();

  return (
    <column
      style={{
        flexDirection: "column",
        background: colors.background,
        color: colors.foreground,
        fontFamily: "sans-serif",
      }}
    >
      <column
        style={{
          flex: 1,
          flexDirection: "column",
          gap: 16,
          padding: 24,
          paddingBottom: 28,
          overflow: "auto",
        }}
      >
        <row style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <text style={{ fontSize: 22, fontWeight: 700, color: colors.foreground }}>
            {${JSON.stringify(appName)}}
          </text>
          <Badge variant="secondary">Hollow</Badge>
        </row>

        <Router id="app-router" initial="home" routes={routes} style={{ flex: 1 }} screenStyle={{ gap: 16 }} />

        <text style={{ fontSize: 12, color: colors.mutedForeground }}>
          Dev mode: F12 opens the inspector, F3 toggles the performance HUD.
        </text>
      </column>
    </column>
  );
}

launchApp(() => <App />, {
  width: 520,
  height: 620,
  padding: 0,
});
`;
}

function gitignore(): string {
  return [
    "node_modules/",
    "build/",
    "dist/",
    "Core/build/",
    "*.log",
    "",
  ].join("\n");
}

function readme({ appName, executableName }: TemplateContext): string {
  return `# ${appName}

A [Hollow](https://github.com/MalikWhitten67/VaderJS-Hollow) desktop app, scaffolded with \`create-hollow-app\`.

## Requirements

- Bun 1.1+
- A C compiler for the native backend: MinGW-w64 GCC on Windows, or gcc with the X11 and Cairo development headers on Linux.

## Getting started

\`\`\`sh
bun install
bun run build     # compiles the native backend into Core/build/ and packages dist/
bun run dev       # opens the window and hot-reloads app edits
\`\`\`

Run \`bun run build\` once before the first \`bun run dev\`: it compiles the native library the window uses. After that, \`bun run dev\` only rebuilds the app on each save. Editing \`runtime/\` files in the framework package needs a restart of dev mode.

## Scripts

| Command | What it does |
| --- | --- |
| \`bun run dev\` | Dev mode: rebuilds and hot-swaps \`src/app.tsx\` on every save. Press F12 for the component and layout inspector, F3 for the performance HUD (Esc closes the inspector). |
| \`bun run build\` | Builds the single-file executable into \`dist/\` (\`${executableName}.exe\` on Windows, \`${executableName}\` on Linux). |
| \`bun run build:android\` | Generates the Android project in \`build/android/\` and bundles the app (APK when Gradle is available). |
| \`bun run package\` | Builds desktop installers into \`dist/\`: NSIS/WiX MSI definitions (and installers when \`makensis\`/\`wix\` are installed) on Windows, \`.deb\`/AppImage trees (and packages when \`dpkg-deb\`/\`appimagetool\` are installed) on Linux. |
| \`bun run typecheck\` | TypeScript check. |

All five scripts run the \`hollow\` CLI that ships with \`@vaderjs/hollow\`.

## Project layout

- \`src/app.tsx\` — the app entry. \`launchApp(() => <App />, options)\` opens the window with the given size; save the file to hot reload. It shows the component library and a two-screen \`Router\` stack: the home screen with the name input and counter, and a details screen that reads its \`name\` param, reports its place in history and goes back with \`router.back()\`. Register more screens in the \`routes\` map (declare them outside render so their state survives navigation) and navigate with \`RouterLink\` or \`useRouter().navigate()\`.
- \`package.json\` — the \`"hollow"\` section configures the build: \`entry\` is the app entry, \`name\` the executable name and \`appName\` the display name used in the build output and on Android. \`icon\`, \`description\`, \`publisher\`, \`copyright\` and \`version\` set the Windows executable metadata (\`assets/icon.ico\` is picked up automatically).
- \`tsconfig.json\` — JSX is typed through \`@vaderjs/hollow/jsx-runtime\`.

`;
}

/** Template name -> { relative path: contents }. */
export function renderTemplate(template: TemplateName, context: TemplateContext): Record<string, string> {
  switch (template) {
    case "starter":
      return {
        "package.json": packageJson(context),
        "tsconfig.json": tsconfigJson(),
        "src/app.tsx": starterApp(context),
        ".gitignore": gitignore(),
        "README.md": readme(context),
      };
  }
}

// --- Scaffolding --------------------------------------------------------------

export function scaffoldApp(options: ScaffoldOptions): ScaffoldResult {
  const log = options.log ?? ((message: string) => console.log(message));
  const frameworkRoot = resolve(options.frameworkRoot ?? resolve(import.meta.dir, ".."));
  const targetDir = resolve(options.targetDir);
  const templateName = options.template ?? "starter";
  if (!TEMPLATES.includes(templateName as TemplateName)) {
    throw new ScaffoldError(
      `Unknown template "${templateName}". Available: ${TEMPLATES.join(", ")}.`,
    );
  }
  const template = templateName as TemplateName;

  if (existsSync(targetDir) && !statSync(targetDir).isDirectory()) {
    throw new ScaffoldError(`Target exists and is not a folder: ${targetDir}`);
  }
  const existing = existsSync(targetDir) ? readdirSync(targetDir) : [];
  if (existing.length > 0 && !options.force) {
    throw new ScaffoldError(
      `Folder is not empty: ${targetDir}\n  Pick another folder, or pass --force to scaffold into it anyway (existing files that do not collide are kept).`,
    );
  }

  let packageName: string;
  if (options.name !== undefined) {
    if (!isValidPackageName(options.name)) {
      throw new ScaffoldError(
        `Invalid package name "${options.name}". Use lowercase letters, digits, "-", "_" and "." (optionally scoped as @scope/name).`,
      );
    }
    packageName = options.name;
  } else {
    packageName = packageNameFromDir(basename(targetDir));
  }
  const appName = appDisplayName(packageName);
  const executableName = appExecutableName(packageName);
  const dependencySpec = options.hollowSpec?.trim() || defaultHollowSpec(targetDir, frameworkRoot);

  const files = renderTemplate(template, { packageName, appName, executableName, dependencySpec });
  mkdirSync(targetDir, { recursive: true });
  const written: string[] = [];
  for (const [relPath, content] of Object.entries(files)) {
    const dest = join(targetDir, ...relPath.split("/"));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, content);
    written.push(relPath);
  }

  log(`Created ${appName} (${packageName}) in ${targetDir}`);
  for (const file of written) log(`  ${file}`);

  let installed = false;
  if (options.install !== false) {
    log("");
    log("Installing dependencies with bun install...");
    const result = Bun.spawnSync([process.execPath, "install"], {
      cwd: targetDir,
      stdout: "inherit",
      stderr: "inherit",
    });
    installed = result.exitCode === 0;
    if (!installed) {
      log("bun install failed - run it yourself in the new folder before starting the app.");
    }
  }

  log("");
  log("Next steps:");
  if (resolve(targetDir) !== resolve(process.cwd())) log(`  cd ${targetDir}`);
  if (!installed) log("  bun install        # install @vaderjs/hollow, bun-types and typescript");
  log("  bun run build      # compiles the native backend once (and packages dist/)");
  log("  bun run dev        # window with hot reload: F12 inspector, F3 performance HUD");

  return { targetDir, packageName, appName, executableName, template, dependencySpec, files: written, installed };
}

// --- CLI ----------------------------------------------------------------------

export const CREATE_APP_USAGE = `Usage: create-hollow-app <folder> [options]

Scaffold a new Hollow app: a package.json wired to the hollow CLI, a strict
tsconfig for JSX, a starter src/app.tsx and a README.

Options:
  --template=<name>   Template to use (available: ${TEMPLATES.join(", ")}; default: starter)
  --name=<pkg-name>   Package name (default: derived from the folder name)
  --hollow=<spec>     Dependency spec for @vaderjs/hollow. Default: this checkout
                      as "file:<relative path>", or the GitHub branch when the CLI
                      runs from an installed package
  --force             Scaffold into a non-empty folder (unrelated files are kept)
  --no-install        Do not run "bun install" after scaffolding
  --help, -h          Show this help

Examples:
  bun run create-app ../my-notes
  bun run create-app dashboard --template=starter --no-install
  bunx create-hollow-app my-notes`;

export interface CreateAppCliResult {
  exitCode: number;
  result?: ScaffoldResult;
}

/** Runs the create-hollow-app CLI with the given arguments (no process.exit). */
export function runCreateApp(argv: string[], cwd: string = process.cwd()): CreateAppCliResult {
  const rest: string[] = [];
  let template: string | undefined;
  let name: string | undefined;
  let hollowSpec: string | undefined;
  let force = false;
  let install = true;
  let help = false;

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--force" || arg === "-f") force = true;
    else if (arg === "--no-install") install = false;
    else if (arg.startsWith("--template=")) template = arg.slice("--template=".length);
    else if (arg.startsWith("--name=")) name = arg.slice("--name=".length);
    else if (arg.startsWith("--hollow=")) hollowSpec = arg.slice("--hollow=".length);
    else if (arg === "--template" || arg === "--name" || arg === "--hollow") {
      console.error(`create-hollow-app: ${arg} needs a value (${arg}=<value>)`);
      return { exitCode: 1 };
    } else if (arg.startsWith("-")) {
      console.error(`create-hollow-app: unknown option ${arg}\n\n${CREATE_APP_USAGE}`);
      return { exitCode: 1 };
    } else rest.push(arg);
  }

  if (help) {
    console.log(CREATE_APP_USAGE);
    return { exitCode: 0 };
  }
  if (rest.length === 0) {
    console.error(`create-hollow-app: missing target folder\n\n${CREATE_APP_USAGE}`);
    return { exitCode: 1 };
  }
  if (rest.length > 1) {
    console.error(`create-hollow-app: expected one target folder, got: ${rest.join(" ")}`);
    return { exitCode: 1 };
  }

  try {
    const result = scaffoldApp({
      targetDir: resolve(cwd, rest[0]),
      name,
      template,
      hollowSpec,
      force,
      install,
    });
    return { exitCode: 0, result };
  } catch (error) {
    if (error instanceof ScaffoldError) {
      console.error(`create-hollow-app: ${error.message}`);
      return { exitCode: 1 };
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exit(runCreateApp(process.argv.slice(2)).exitCode);
}
