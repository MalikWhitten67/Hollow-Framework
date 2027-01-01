/**
 * Generates the API reference from the exported TypeScript declarations.
 *
 * `bun run api:docs` reads `runtime/api.ts`, resolves every re-export with the
 * TypeScript compiler API, and writes:
 *
 *   docs/assets/api-data.js   grouped entries (name, kind, source module, docs,
 *                             signature, type text and interface members)
 *   docs/api.html             the static reference page, rendered by site.js
 *
 * The output is deterministic: there are no timestamps, so the test suite can
 * compare the committed files with a fresh build.
 */
import ts from "typescript";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type ApiKind =
  | "component"
  | "hook"
  | "function"
  | "constant"
  | "variable"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "namespace";

export interface ApiMember {
  name: string;
  type: string;
  optional: boolean;
  description: string;
}

export interface ApiEntry {
  id: string;
  name: string;
  kind: ApiKind;
  group: string;
  module: string;
  summary: string;
  deprecated: boolean;
  aliasOf?: string;
  signature?: string;
  typeText?: string;
  members?: ApiMember[];
}

export interface ApiGroup {
  id: string;
  name: string;
  blurb: string;
}

export interface ApiReferenceData {
  source: string;
  groups: ApiGroup[];
  entries: ApiEntry[];
}

export const API_ENTRY = "runtime/api.ts";
export const API_DATA_FILE = "docs/assets/api-data.js";
export const API_HTML_FILE = "docs/api.html";

const GROUPS: readonly ApiGroup[] = [
  { id: "components", name: "Components", blurb: "Built-in components exported from <code>@vaderjs/hollow</code>: layout, controls, overlays, navigation, tables, pickers and media." },
  { id: "core", name: "Core framework", blurb: "Hooks, refs, portals, memoization, animation helpers and the JSX runtime." },
  { id: "forms", name: "Forms &amp; routing", blurb: "Headless form state and validation, semantic form fields, and the stack-based router." },
  { id: "layout", name: "Layout &amp; responsive", blurb: "Text wrapping, media queries, viewport and breakpoint helpers." },
  { id: "styling", name: "Styling &amp; theme", blurb: "Theme tokens, CSS variables, box shadows, color parsing and transitions." },
  { id: "motion", name: "Animation &amp; motion", blurb: "Paint-stage motion tracks, animations, gestures, spring helpers and fullscreen state." },
  { id: "windows", name: "Windows &amp; lifecycle", blurb: "Window creation and controls, app lifecycle, deep links, drag-and-drop, appearance and displays." },
  { id: "platform", name: "Platform, storage &amp; IO", blurb: "Dialogs, notifications, tray, storage, filesystem, fetch, media playback, images, SVG, fonts and native modules." },
  { id: "devtools", name: "Diagnostics &amp; devtools", blurb: "Diagnostics ring, debug overlay, inspector, runtime validation, error overlay and readable stack traces." },
];

const GROUP_BY_MODULE: Record<string, string> = {
  form: "forms",
  "form-context": "forms",
  layout: "layout",
  responsive: "layout",
  "styling/theme": "styling",
  shadow: "styling",
  transitions: "styling",
  motion: "motion",
  animation: "motion",
  gestures: "motion",
  fullscreen: "motion",
  hollow: "windows",
  window: "windows",
  lifecycle: "windows",
  deeplinks: "windows",
  dnd: "windows",
  appearance: "windows",
  display: "windows",
  platform: "platform",
  native: "platform",
  storage: "platform",
  fs: "platform",
  fetch: "platform",
  images: "platform",
  "image-info": "platform",
  svg: "platform",
  fonts: "platform",
  clipboard: "platform",
  "native-modules": "platform",
  media: "platform",
  devtools: "devtools",
  inspector: "devtools",
  "error-overlay": "devtools",
  "stack-trace": "devtools",
  validate: "devtools",
  "crash-log": "devtools",
};

function groupFor(modulePath: string): string {
  const path = modulePath.replace(/^runtime\//, "").replace(/\.[cm]?[jt]sx?$/, "");
  if (path.startsWith("components/")) {
    if (path.startsWith("components/form") || path.startsWith("components/router")) return "forms";
    return "components";
  }
  return GROUP_BY_MODULE[path] ?? "core";
}

const TYPE_FLAGS =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;

// When printing the right-hand side of `type X = ...`, avoid resolving back to
// the alias name itself (`type ThemeInput = ThemeInput`).
const TYPE_ALIAS_FLAGS =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.InTypeAlias;

function cleanDoc(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function documentationOf(symbol: ts.Symbol, checker: ts.TypeChecker): { summary: string; deprecated: boolean } {
  const summary = cleanDoc(ts.displayPartsToString(symbol.getDocumentationComment(checker)));
  const tags = symbol.getJsDocTags(checker);
  return { summary, deprecated: tags.some((tag) => tag.name === "deprecated") };
}

function pickDeclarations(symbol: ts.Symbol): ts.Declaration[] {
  return (symbol.getDeclarations() ?? []).filter((decl) => !decl.getSourceFile().isDeclarationFile);
}

function isValueDeclaration(decl: ts.Declaration): boolean {
  return (
    ts.isFunctionDeclaration(decl) ||
    ts.isClassDeclaration(decl) ||
    ts.isEnumDeclaration(decl) ||
    ts.isVariableDeclaration(decl) ||
    ts.isModuleDeclaration(decl)
  );
}

function isTypeDeclaration(decl: ts.Declaration): boolean {
  return ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl) || ts.isClassDeclaration(decl) || ts.isEnumDeclaration(decl);
}

function isPrivateMember(decl: ts.Declaration): boolean {
  if (!ts.canHaveModifiers(decl)) return false;
  const modifiers = ts.getModifiers(decl);
  return Boolean(modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword));
}

function nameKind(name: string): ApiKind {
  if (/^use[A-Z0-9]/.test(name)) return "hook";
  if (/^[A-Z]/.test(name)) return "component";
  return "function";
}

function kindFor(
  name: string,
  symbol: ts.Symbol,
  valueDecl: ts.Declaration | undefined,
  typeDecl: ts.Declaration | undefined,
  checker: ts.TypeChecker,
): ApiKind {
  if (valueDecl) {
    if (ts.isFunctionDeclaration(valueDecl)) return nameKind(name);
    if (ts.isClassDeclaration(valueDecl)) return "class";
    if (ts.isEnumDeclaration(valueDecl)) return "enum";
    if (ts.isModuleDeclaration(valueDecl)) return "namespace";
    if (ts.isVariableDeclaration(valueDecl)) {
      const type = checker.getTypeOfSymbolAtLocation(symbol, valueDecl);
      if (type.getCallSignatures().length > 0) return nameKind(name);
      const list = valueDecl.parent;
      const isConst = ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0;
      return isConst ? "constant" : "variable";
    }
  }
  if (typeDecl) {
    if (ts.isInterfaceDeclaration(typeDecl)) return "interface";
    if (ts.isTypeAliasDeclaration(typeDecl)) return "type";
  }
  return "variable";
}

function typeParametersText(decl: ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.ClassDeclaration): string {
  if (!decl.typeParameters || decl.typeParameters.length === 0) return "";
  const sourceFile = decl.getSourceFile();
  return "<" + decl.typeParameters.map((param) => param.getText(sourceFile)).join(", ") + ">";
}

function functionSignature(
  name: string,
  symbol: ts.Symbol,
  decl: ts.Declaration,
  checker: ts.TypeChecker,
): string | undefined {
  const type = checker.getTypeOfSymbolAtLocation(symbol, decl);
  const signatures = type.getCallSignatures();
  if (signatures.length === 0) return undefined;
  return signatures
    .map((signature) =>
      ("function " + name + checker.signatureToString(signature, decl, TYPE_FLAGS)).replace(/,\s*}/g, " }"),
    )
    .join("\n");
}

function collectMembers(
  symbol: ts.Symbol,
  decl: ts.Declaration,
  checker: ts.TypeChecker,
): ApiMember[] {
  const type = checker.getDeclaredTypeOfSymbol(symbol);
  if (type.getCallSignatures().length > 0) return [];
  const anyType = type as ts.Type & { isUnion?: () => boolean; isIntersection?: () => boolean };
  if (anyType.isUnion?.() || anyType.isIntersection?.()) return [];
  if (!(type.flags & ts.TypeFlags.Object)) return [];
  const members: ApiMember[] = [];
  for (const property of type.getProperties()) {
    const propertyName = property.getName();
    // Skip well-known Symbol members: TypeScript gives their names a
    // program-unique suffix (\`__@iterator@1541\`), which is noise for docs and
    // would make the generated file differ between runs.
    if (propertyName.startsWith("__@")) continue;
    const propertyDecl = property.valueDeclaration ?? property.declarations?.[0];
    if (propertyDecl && isPrivateMember(propertyDecl)) continue;
    const propertyType = checker.typeToString(
      checker.getTypeOfSymbolAtLocation(property, decl),
      decl,
      TYPE_FLAGS,
    );
    const description = cleanDoc(ts.displayPartsToString(property.getDocumentationComment(checker)));
    members.push({
      name: propertyName,
      type: propertyType,
      optional: (property.flags & ts.SymbolFlags.Optional) !== 0,
      description,
    });
  }
  return members;
}

function signatureForValue(
  name: string,
  symbol: ts.Symbol,
  decl: ts.Declaration,
  checker: ts.TypeChecker,
): string | undefined {
  if (ts.isFunctionDeclaration(decl)) return functionSignature(name, symbol, decl, checker);
  if (ts.isVariableDeclaration(decl)) {
    const callable = functionSignature(name, symbol, decl, checker);
    if (callable) return callable;
    const type = checker.getTypeOfSymbolAtLocation(symbol, decl);
    return "const " + name + ": " + checker.typeToString(type, decl, TYPE_FLAGS);
  }
  if (ts.isClassDeclaration(decl)) {
    let text = "class " + name + typeParametersText(decl);
    if (decl.heritageClauses?.length) {
      text += " " + decl.heritageClauses.map((clause) => clause.getText(decl.getSourceFile())).join(" ");
    }
    return text;
  }
  if (ts.isEnumDeclaration(decl)) {
    const sourceFile = decl.getSourceFile();
    const items = decl.members.map((member) =>
      member.initializer
        ? member.name.getText(sourceFile) + " = " + member.initializer.getText(sourceFile)
        : member.name.getText(sourceFile),
    );
    return "enum " + name + " {\n  " + items.join(",\n  ") + "\n}";
  }
  if (ts.isModuleDeclaration(decl)) return "namespace " + name;
  return undefined;
}

function typeAliasText(
  name: string,
  symbol: ts.Symbol,
  decl: ts.TypeAliasDeclaration,
  checker: ts.TypeChecker,
): string {
  const type = checker.getDeclaredTypeOfSymbol(symbol);
  const rendered = checker.typeToString(type, decl, TYPE_ALIAS_FLAGS);
  return "type " + name + typeParametersText(decl) + " = " + rendered;
}

function interfaceSignature(
  name: string,
  symbol: ts.Symbol,
  decl: ts.InterfaceDeclaration,
  checker: ts.TypeChecker,
): string {
  let text = "interface " + name + typeParametersText(decl);
  const type = checker.getDeclaredTypeOfSymbol(symbol) as ts.InterfaceType;
  const bases = type.getBaseTypes?.() ?? [];
  if (bases.length > 0) {
    text += " extends " + bases.map((base) => checker.typeToString(base, decl, TYPE_FLAGS)).join(", ");
  }
  return text;
}

interface RawSymbol {
  exportName: string;
  target: ts.Symbol;
}

function collectExportedSymbols(checker: ts.TypeChecker, sourceFile: ts.SourceFile): RawSymbol[] {
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) throw new Error("Could not resolve the symbol for " + API_ENTRY);
  const result: RawSymbol[] = [];
  for (const symbol of checker.getExportsOfModule(moduleSymbol)) {
    const exportName = symbol.getName();
    if (exportName === "default") continue;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    result.push({ exportName, target });
  }
  return result;
}

/**
 * Builds the API reference data straight from the TypeScript program of
 * `runtime/api.ts`. Throws when an export cannot be resolved or has no source
 * declaration, so a new export can never silently disappear from the docs.
 */
export function buildApiReference(rootDir: string = resolve(import.meta.dir, "..")): ApiReferenceData {
  const entryFile = join(rootDir, API_ENTRY);
  const configPath = join(rootDir, "tsconfig.json");
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) {
    throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
  }
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, rootDir);
  const program = ts.createProgram({
    rootNames: [entryFile],
    options: { ...parsed.options, noEmit: true, skipLibCheck: true },
  });
  const sourceFile = program.getSourceFile(entryFile);
  if (!sourceFile) throw new Error("Could not load " + API_ENTRY);
  const checker = program.getTypeChecker();
  const references = collectExportedSymbols(checker, sourceFile);
  const entries: ApiEntry[] = [];
  const seen = new Set<string>();

  for (const { exportName, target } of references) {
    if (seen.has(exportName)) continue;
    seen.add(exportName);
    const declarations = pickDeclarations(target);
    const valueDecl = declarations.find(isValueDeclaration);
    const typeDecl = declarations.find(isTypeDeclaration);
    const primary = valueDecl ?? typeDecl ?? declarations[0];
    if (!primary) {
      throw new Error("Exported symbol `" + exportName + "` has no source declaration");
    }
    const sourcePath = primary.getSourceFile().fileName.replace(/\\/g, "/");
    const rootPath = rootDir.replace(/\\/g, "/").replace(/\/$/, "");
    const modulePath = sourcePath.startsWith(rootPath + "/") ? sourcePath.slice(rootPath.length + 1) : sourcePath;
    const kind = kindFor(exportName, target, valueDecl, typeDecl, checker);
    const docs = documentationOf(target, checker);
    const entry: ApiEntry = {
      id: exportName,
      name: exportName,
      kind,
      group: groupFor(modulePath),
      module: modulePath,
      summary: docs.summary,
      deprecated: docs.deprecated,
    };
    const targetName = target.getName();
    if (targetName && targetName !== exportName) entry.aliasOf = targetName;

    if (kind === "interface" && typeDecl && ts.isInterfaceDeclaration(typeDecl)) {
      entry.signature = interfaceSignature(exportName, target, typeDecl, checker);
      const members = collectMembers(target, typeDecl, checker);
      if (members.length > 0) entry.members = members;
    } else if (kind === "type" && typeDecl && ts.isTypeAliasDeclaration(typeDecl)) {
      entry.typeText = typeAliasText(exportName, target, typeDecl, checker);
      const members = collectMembers(target, typeDecl, checker);
      if (members.length > 0) entry.members = members;
    } else if (valueDecl) {
      const signature = signatureForValue(exportName, target, valueDecl, checker);
      if (signature) entry.signature = signature;
      // Declaration-merged exports such as `Easing` (type + const) also carry
      // their type alias.
      if (typeDecl && ts.isTypeAliasDeclaration(typeDecl)) {
        entry.typeText = typeAliasText(exportName, target, typeDecl, checker);
      }
      if (kind === "class") {
        const members = collectMembers(target, valueDecl, checker);
        if (members.length > 0) entry.members = members;
      }
    }

    entries.push(entry);
  }

  const groupOrder = new Map(GROUPS.map((group, index) => [group.id, index]));
  entries.sort((left, right) => {
    const groupDiff = (groupOrder.get(left.group) ?? 999) - (groupOrder.get(right.group) ?? 999);
    if (groupDiff !== 0) return groupDiff;
    return left.name.toLowerCase().localeCompare(right.name.toLowerCase()) || left.name.localeCompare(right.name);
  });

  for (const entry of entries) {
    if (!groupOrder.has(entry.group)) throw new Error("Entry " + entry.name + " has unknown group " + entry.group);
  }

  return {
    source: API_ENTRY,
    groups: GROUPS.map((group) => ({ ...group })),
    entries,
  };
}

export function renderApiDataFile(data: ApiReferenceData): string {
  return (
    "/* Generated by scripts/api-docs.ts from " + data.source + ". Do not edit by hand; run \`bun run api:docs\`. */\n" +
    "window.HOLLOW_API = " + JSON.stringify(data, null, 2) + ";\n"
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderApiPage(data: ApiReferenceData): string {
  const total = data.entries.length;
  const groupCount = data.groups.length;
  const lines: string[] = [];
  lines.push("<!doctype html>");
  lines.push('<html lang="en">');
  lines.push("<head>");
  lines.push('<meta charset="utf-8">');
  lines.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
  lines.push("<title>API reference &middot; Hollow</title>");
  lines.push('<meta name="description" content="Generated API reference for every value and type exported from @vaderjs/hollow, built from the exported TypeScript declarations.">');
  lines.push('<meta name="color-scheme" content="dark light">');
  lines.push("<link rel=\"icon\" href=\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cpath d='M32 2 44 18 58 14 52 30 60 40 44 42 40 60 32 48 24 60 20 42 4 40 12 30 6 14 20 18Z' fill='%237dd3fc'/%3E%3C/svg%3E\">");
  lines.push('<link rel="stylesheet" href="assets/styles.css">');
  lines.push('<script src="assets/api-data.js" defer></script>');
  lines.push('<script src="assets/site.js" defer></script>');
  lines.push("</head>");
  lines.push("<body>");
  lines.push('<a class="skip-link" href="#main">Skip to content</a>');
  lines.push("");
  lines.push('<header class="topbar">');
  lines.push('  <div class="container topbar-inner">');
  lines.push('    <a class="brand" href="index.html" aria-label="Hollow docs home">');
  lines.push('      <span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 64 64"><path d="M32 2 44 18 58 14 52 30 60 40 44 42 40 60 32 48 24 60 20 42 4 40 12 30 6 14 20 18Z" fill="#7dd3fc"/><path d="M32 14 36 24 32 32 28 24Z" fill="#04121f"/></svg></span>');
  lines.push('      Hollow <span class="brand-tag">docs</span>');
  lines.push("    </a>");
  lines.push('    <nav class="site-nav" id="site-nav" aria-label="Primary">');
  lines.push('      <a class="nav-link" href="index.html">overview</a>');
  lines.push('      <a class="nav-link" href="components.html">components</a>');
  lines.push('      <a class="nav-link" href="guides.html">guides</a>');
  lines.push('      <a class="nav-link" href="examples.html">examples</a>');
  lines.push('      <a class="nav-link" href="api.html" aria-current="page">api</a>');
  lines.push("    </nav>");
  lines.push('    <div class="nav-actions">');
  lines.push('      <a class="repo-link" href="../README.md" title="Project README">');
  lines.push('        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5V6a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 1.5Z"/><path d="M8 8h7M8 12h7"/></svg>');
  lines.push("        <span>README</span>");
  lines.push("      </a>");
  lines.push('      <button class="icon-btn" type="button" data-theme-toggle aria-label="Switch to light theme" title="Switch to light theme">');
  lines.push('        <svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>');
  lines.push('        <svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>');
  lines.push("      </button>");
  lines.push('      <button class="icon-btn menu-btn" type="button" data-menu-toggle aria-controls="site-nav" aria-expanded="false" aria-label="Toggle navigation">');
  lines.push('        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>');
  lines.push("      </button>");
  lines.push("    </div>");
  lines.push("  </div>");
  lines.push("</header>");
  lines.push("");
  lines.push('<main id="main">');
  lines.push("");
  lines.push('  <section class="page-head">');
  lines.push('    <div class="container">');
  lines.push('      <span class="kicker">// generated API</span>');
  lines.push('      <h1>TypeScript <span class="ice">API</span></h1>');
  lines.push("      <p>Every value and type exported from <code>@vaderjs/hollow</code>, generated from the declarations in <code>runtime/api.ts</code> with <code>bun run api:docs</code>. Signatures, type aliases and interface members come straight from the TypeScript compiler, so they match the source types.</p>");
  lines.push('      <div class="head-stats">');
  lines.push("        <span><b data-api-total>" + total + "</b> exports</span>");
  lines.push("        <span><b data-api-groups>" + groupCount + "</b> groups</span>");
  lines.push("        <span>source <b>runtime/api.ts</b></span>");
  lines.push("        <span>press <b>/</b> to search</span>");
  lines.push("      </div>");
  lines.push("    </div>");
  lines.push("  </section>");
  lines.push("");
  lines.push('  <div class="search-bar">');
  lines.push('    <div class="container">');
  lines.push('      <div class="search-wrap">');
  lines.push('        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg>');
  lines.push('        <input class="search-input" id="api-search" type="search" placeholder="Search exports, types, signatures, members..." autocomplete="off" spellcheck="false" aria-label="Search API exports" aria-controls="api-list">');
  lines.push('        <span class="search-kbd" aria-hidden="true"><kbd>/</kbd><kbd>Ctrl K</kbd></span>');
  lines.push("      </div>");
  lines.push('      <p class="search-meta" id="api-search-meta" role="status" aria-live="polite"><b>' + total + "</b> exports &middot; <b>" + groupCount + "</b> groups &mdash; search by name, kind, signature, member or description</p>");
  lines.push("    </div>");
  lines.push("  </div>");
  lines.push("");
  lines.push('  <div class="container docs-layout">');
  lines.push('    <aside class="docs-sidebar" id="api-sidebar" aria-label="API groups">');
  lines.push('      <noscript><p class="muted" style="font-size:.8rem">Enable JavaScript to browse the API reference.</p></noscript>');
  lines.push("    </aside>");
  lines.push("");
  lines.push('    <div class="ref-main">');
  lines.push("      <noscript>");
  lines.push('        <div class="callout warn"><p><strong>JavaScript is required.</strong> The API reference is rendered from <code>assets/api-data.js</code> by <code>assets/site.js</code>. Enable scripts for this page, or read the declarations in <code>runtime/api.ts</code>.</p></div>');
  lines.push("      </noscript>");
  lines.push('      <div id="api-list"></div>');
  lines.push('      <div class="no-results" id="api-no-results" role="status">');
  lines.push("        <strong>No matches</strong>");
  lines.push("        Nothing here matches &ldquo;<code data-empty-query></code>&rdquo;. Try an export name, a kind like <code>interface</code>, or a member like <code>onClick</code>.");
  lines.push("      </div>");
  lines.push("    </div>");
  lines.push("  </div>");
  lines.push("");
  lines.push("</main>");
  lines.push("");
  lines.push('<footer class="footer">');
  lines.push('  <div class="container">');
  lines.push('    <div class="footer-inner">');
  lines.push('      <div class="footer-about">');
  lines.push('        <a class="brand" href="index.html" aria-label="Hollow docs home">');
  lines.push('          <span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 64 64"><path d="M32 2 44 18 58 14 52 30 60 40 44 42 40 60 32 48 24 60 20 42 4 40 12 30 6 14 20 18Z" fill="#7dd3fc"/></svg></span>');
  lines.push('          Hollow <span class="brand-tag">docs</span>');
  lines.push("        </a>");
  lines.push("        <p>Generated from <code>runtime/api.ts</code> by <code>scripts/api-docs.ts</code>. Do not edit <code>docs/api.html</code> or <code>docs/assets/api-data.js</code> by hand; run <code>bun run api:docs</code> after changing exports.</p>");
  lines.push("      </div>");
  lines.push('      <div class="footer-cols">');
  lines.push('        <div class="footer-col">');
  lines.push("          <h4>Docs</h4>");
  lines.push('          <a href="index.html">Overview</a>');
  lines.push('          <a href="components.html">Component reference</a>');
  lines.push('          <a href="api.html">API reference</a>');
  lines.push('          <a href="guides.html">Guides</a>');
  lines.push('          <a href="examples.html">Examples</a>');
  lines.push("        </div>");
  lines.push('        <div class="footer-col">');
  lines.push("          <h4>Repository</h4>");
  lines.push('          <a href="../README.md">README</a>');
  lines.push('          <a href="../docs-md/DESKTOP.md">Desktop guide</a>');
  lines.push('          <a href="../docs-md/ANDROID-POC.md">Android guide</a>');
  lines.push('          <a href="../docs-md/CSS-COMPATIBILITY.md">CSS compatibility</a>');
  lines.push("        </div>");
  lines.push('        <div class="footer-col">');
  lines.push("          <h4>Groups</h4>");
  for (const group of data.groups.slice(0, 4)) {
    lines.push('          <a href="#group-' + group.id + '">' + group.name + "</a>");
  }
  lines.push("        </div>");
  lines.push("      </div>");
  lines.push("    </div>");
  lines.push('    <div class="footer-bottom">');
  lines.push("      <span>Hollow docs &middot; API reference</span>");
  lines.push("      <span>" + total + " exports &middot; " + groupCount + " groups &middot; generated from " + escapeHtml(data.source) + "</span>");
  lines.push("    </div>");
  lines.push("  </div>");
  lines.push("</footer>");
  lines.push("");
  lines.push("</body>");
  lines.push("</html>");
  return lines.join("\n") + "\n";
}

/** Writes the generated data and page under `docs/`. Returns their absolute paths. */
export function writeApiReference(rootDir: string = resolve(import.meta.dir, "..")): {
  data: string;
  html: string;
  reference: ApiReferenceData;
} {
  const reference = buildApiReference(rootDir);
  const dataPath = join(rootDir, API_DATA_FILE);
  const htmlPath = join(rootDir, API_HTML_FILE);
  mkdirSync(dirname(dataPath), { recursive: true });
  mkdirSync(dirname(htmlPath), { recursive: true });
  writeFileSync(dataPath, renderApiDataFile(reference), "utf8");
  writeFileSync(htmlPath, renderApiPage(reference), "utf8");
  return { data: dataPath, html: htmlPath, reference };
}

if (import.meta.main) {
  const written = writeApiReference();
  const count = written.reference.entries.length;
  console.log("Generated API reference: " + count + " exports in " + written.reference.groups.length + " groups");
  console.log("  " + API_HTML_FILE);
  console.log("  " + API_DATA_FILE);
}
