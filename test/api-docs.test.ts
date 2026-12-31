import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import {
  buildApiReference,
  renderApiDataFile,
  renderApiPage,
  type ApiEntry,
  type ApiReferenceData,
} from "../scripts/api-docs";

const ROOT = resolve(import.meta.dir, "..");

function normalize(value: string): string {
  return value.replace(/\n/g, "\n");
}

function loadCommittedData(): ApiReferenceData {
  const source = readFileSync(join(ROOT, "docs/assets/api-data.js"), "utf8");
  const json = source.replace(/^[\s\S]*?window\.HOLLOW_API = /, "").replace(/;\s*$/, "");
  return JSON.parse(json) as ApiReferenceData;
}

function entry(data: ApiReferenceData, name: string): ApiEntry {
  const found = data.entries.find((candidate) => candidate.name === name);
  if (!found) throw new Error("Missing API entry: " + name);
  return found;
}

function exportedNames(): string[] {
  const entryFile = join(ROOT, "runtime/api.ts");
  const config = ts.readConfigFile(join(ROOT, "tsconfig.json"), ts.sys.readFile);
  if (config.error) throw new Error("tsconfig could not be read");
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
  const program = ts.createProgram({
    rootNames: [entryFile],
    options: { ...parsed.options, noEmit: true, skipLibCheck: true },
  });
  const sourceFile = program.getSourceFile(entryFile);
  if (!sourceFile) throw new Error("runtime/api.ts not found");
  const checker = program.getTypeChecker();
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) throw new Error("runtime/api.ts has no module symbol");
  return checker
    .getExportsOfModule(moduleSymbol)
    .map((symbol) => symbol.getName())
    .filter((name) => name !== "default")
    .sort();
}

describe("generated API reference", () => {
  test("covers every export of runtime/api.ts", () => {
    const data = loadCommittedData();
    const names = data.entries.map((item) => item.name).sort();
    expect(names).toEqual(exportedNames());
    expect(new Set(names).size).toBe(names.length);
  }, 30000);

  test("committed data and page match a fresh generation", () => {
    const fresh = buildApiReference(ROOT);
    const committedData = readFileSync(join(ROOT, "docs/assets/api-data.js"), "utf8");
    const committedPage = readFileSync(join(ROOT, "docs/api.html"), "utf8");
    expect(normalize(committedData)).toBe(normalize(renderApiDataFile(fresh)));
    expect(normalize(committedPage)).toBe(normalize(renderApiPage(fresh)));
  }, 30000);

  test("describes values, types, components and members from the declarations", () => {
    const data = loadCommittedData();

    const stack = entry(data, "normalizeStack");
    expect(stack.kind).toBe("function");
    expect(stack.group).toBe("devtools");
    expect(stack.module).toBe("runtime/stack-trace.ts");
    expect(stack.signature).toContain("function normalizeStack(");

    const button = entry(data, "Button");
    expect(button.kind).toBe("component");
    expect(button.group).toBe("components");
    expect(button.module).toBe("runtime/components/primitives.tsx");
    expect(button.signature).toContain("function Button(");
    expect(button.signature).toContain("ButtonProps");

    const useState = entry(data, "useState");
    expect(useState.kind).toBe("hook");
    expect(useState.group).toBe("core");
    expect(useState.signature).toContain("function useState<T>(");

    const theme = entry(data, "HollowTheme");
    expect(theme.kind).toBe("interface");
    expect(theme.group).toBe("styling");
    expect(theme.signature).toBe("interface HollowTheme");
    expect(theme.members?.map((member) => member.name)).toEqual(["colors", "radius"]);
    expect(theme.members?.find((member) => member.name === "colors")?.type).toBe("ThemeColors");

    const themeInput = entry(data, "ThemeInput");
    expect(themeInput.kind).toBe("type");
    expect(themeInput.typeText).toContain("type ThemeInput = {");
    expect(themeInput.members?.map((member) => member.name)).toEqual(["colors", "radius"]);
    expect(themeInput.members?.every((member) => member.optional)).toBe(true);

    const easing = entry(data, "Easing");
    expect(easing.typeText).toBe("type Easing = (t: number) => number");
    expect(easing.signature).toContain("const Easing:");

    const alias = entry(data, "createApp");
    expect(alias.aliasOf).toBe("createWindow");
    expect(alias.signature).toContain("function createApp(");

    for (const item of data.entries) {
      expect(["components", "core", "forms", "layout", "styling", "motion", "windows", "platform", "devtools"]).toContain(item.group);
      expect(Boolean(item.signature || item.typeText || item.members?.length)).toBe(true);
    }
  });

  test("the generated page exposes navigation, controls and fallback counts", () => {
    const data = loadCommittedData();
    const page = readFileSync(join(ROOT, "docs/api.html"), "utf8");
    expect(page).toContain('id="api-search"');
    expect(page).toContain('id="api-list"');
    expect(page).toContain('id="api-no-results"');
    expect(page).toContain('id="api-sidebar"');
    expect(page).toContain('src="assets/api-data.js"');
    expect(page).toContain('src="assets/site.js"');
    expect(page).toContain('<a class="nav-link" href="api.html" aria-current="page">api</a>');
    expect(page).toContain("<b data-api-total>" + data.entries.length + "</b> exports");
    expect(page).toContain("<b data-api-groups>" + data.groups.length + "</b> groups");
    for (const group of data.groups) {
      expect(group.blurb.length).toBeGreaterThan(0);
    }
    for (const group of data.groups.slice(0, 4)) {
      expect(page).toContain("#group-" + group.id);
    }
  });

  test("other docs pages link to the API reference", () => {
    for (const file of ["index.html", "components.html", "guides.html"]) {
      const html = readFileSync(join(ROOT, "docs", file), "utf8");
      expect(html).toContain('href="api.html"');
      expect(html).toContain('<a class="nav-link" href="api.html">api</a>');
    }
  });

  test("API data file is deterministic and declares its source", () => {
    const data = loadCommittedData();
    const first = renderApiDataFile(data);
    const second = renderApiDataFile(JSON.parse(JSON.stringify(data)) as ApiReferenceData);
    expect(first).toBe(second);
    expect(first.startsWith("/* Generated by scripts/api-docs.ts from runtime/api.ts.")).toBe(true);
    expect(data.source).toBe("runtime/api.ts");
  });
});
