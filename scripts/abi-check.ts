/**
 * Native backend ABI conformance checks.
 *
 * Verifies that the 133-symbol C ABI stays consistent across every place that
 * declares or implements it, and (with --lib) that a built shared library
 * actually exports those symbols:
 *
 *   - Core/hollow.h            the single source of truth (HOLLOW_EXPORT list)
 *   - runtime/native-bun.ts    the Bun FFI SCHEMA keys
 *   - Core/common/hollow_core.c + hollow_css.c   shared exports
 *   - Windows, Linux, Android, macOS and the QuickJS test stub backends
 *   - Core/quickjs/hollow_quickjs.c              JS bridge registrations
 *
 * Binary export tables are parsed in pure TypeScript (PE, ELF, Mach-O and fat
 * Mach-O), so the check needs no binutils/nm/objdump and runs identically on
 * every platform, including cross-built Android .so files.
 *
 * Usage:
 *   bun run abi:check
 *   bun run abi:check --lib Core/build/hollow.dll
 *   bun run abi:check --lib Core/build/libhollow-linux-x86_64.so --lib app.so
 */
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export type BinaryFormat = "pe" | "elf" | "macho";

export interface BinaryExports {
  format: BinaryFormat;
  /** Sorted unique exported symbol names (Mach-O leading underscore stripped). */
  symbols: string[];
}

export interface SourceParityReport {
  ok: boolean;
  root: string;
  header: string[];
  schema: string[];
  core: string[];
  css: string[];
  shared: string[];
  platform: string[];
  quickjsRegistered: string[];
  quickjsUnregistered: string[];
  backends: Array<{ name: string; files: string[]; defined: string[]; missing: string[]; unexpected: string[] }>;
  issues: string[];
}

export interface BinaryReport {
  path: string;
  format: BinaryFormat | "unknown";
  expected: number;
  exported: number;
  missing: string[];
  unexpected: string[];
  helpers: string[];
  ok: boolean;
  error?: string;
}

const NL = String.fromCharCode(10);

/** Symbols the header does not declare but platforms may export for internal bridges. */
const INTERNAL_HELPER_PREFIXES = ["hollow_cmd_", "hollow_platform_", "hollow_font_", "hollow_quickjs_"];

/** Internal shared helpers with external linkage that ELF builds expose by default. */
const INTERNAL_HELPER_NAMES = ["hollow_encode_png_rgba"];

/**
 * Header symbols the QuickJS bridge intentionally does not register: the JS
 * host reads hollow_get_client_width()/hollow_get_client_height() instead of
 * the two-pointer hollow_get_client_size().
 */
export const QUICKJS_FACADE_OMISSIONS = ["hollow_get_client_size"];

const EXPECTED_COUNT = 133;

/* ------------------------------------------------------------------ */
/* Source-level parity                                                 */
/* ------------------------------------------------------------------ */

const EXPORT_PATTERN = /HOLLOW_EXPORT[^(;]*\b(hollow_[a-z0-9_]+)\s*\(/g;

export function extractExports(source: string): string[] {
  const names: string[] = [];
  EXPORT_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EXPORT_PATTERN.exec(source))) names.push(match[1]);
  return names;
}

export function extractSchemaSymbols(source: string): string[] {
  const start = source.indexOf("const SCHEMA = {");
  if (start < 0) return [];
  const end = source.indexOf("} as const;", start);
  if (end < 0) return [];
  const block = source.slice(start, end);
  const names: string[] = [];
  const pattern = /^\s+(hollow_[a-z0-9_]+)\s*:/gm;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block))) names.push(match[1]);
  return names;
}

export function extractQuickjsRegistrations(source: string): string[] {
  const names: string[] = [];
  const pattern = /add_fn\(\s*ctx\s*,\s*native\s*,\s*"(hollow_[a-z0-9_]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) names.push(match[1]);
  return names;
}

function uniqueSorted(names: string[]): string[] {
  return [...new Set(names)].sort();
}

function duplicatesOf(names: string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  return [...duplicates].sort();
}

function difference(left: string[], right: Iterable<string>): string[] {
  const rightSet = new Set(right);
  return left.filter((name) => !rightSet.has(name));
}

interface BackendSpec {
  name: string;
  files: string[];
}

const BACKENDS: BackendSpec[] = [
  // windows.c and linux.c #include their media translation units; windows.c
  // also #includes the UIA bridge, which defines no ABI exports of its own.
  { name: "windows", files: ["Core/win32/windows.c", "Core/win32/windows_media.c", "Core/win32/uia_bridge.c"] },
  { name: "linux", files: ["Core/linux/linux.c", "Core/linux/linux_media.c"] },
  { name: "android", files: ["Core/android/android.c"] },
  { name: "macos", files: ["Core/macos/macos.m"] },
  { name: "stub", files: ["test/quickjs_stub_backend.c"] },
];

export function collectSourceParity(root: string): SourceParityReport {
  const read = (relative: string) => readFileSync(join(root, relative), "utf8");
  const issues: string[] = [];

  const header = extractExports(read("Core/hollow.h"));
  const schema = extractSchemaSymbols(read("runtime/native-bun.ts"));
  const core = extractExports(read("Core/common/hollow_core.c"));
  const css = extractExports(read("Core/common/hollow_css.c"));
  const quickjsRegistered = extractQuickjsRegistrations(read("Core/quickjs/hollow_quickjs.c"));

  const headerDuplicates = duplicatesOf(header);
  if (headerDuplicates.length) issues.push("Core/hollow.h declares duplicates: " + headerDuplicates.join(", "));
  const schemaDuplicates = duplicatesOf(schema);
  if (schemaDuplicates.length) issues.push("runtime/native-bun.ts SCHEMA has duplicate keys: " + schemaDuplicates.join(", "));
  const quickjsDuplicates = duplicatesOf(quickjsRegistered);
  if (quickjsDuplicates.length) issues.push("QuickJS bridge registers duplicates: " + quickjsDuplicates.join(", "));

  if (header.length !== EXPECTED_COUNT) {
    issues.push("Core/hollow.h declares " + header.length + " symbols, expected " + EXPECTED_COUNT);
  }

  const missingInSchema = difference(header, schema);
  const extraInSchema = difference(schema, header);
  if (missingInSchema.length) issues.push("SCHEMA is missing: " + missingInSchema.join(", "));
  if (extraInSchema.length) issues.push("SCHEMA has symbols not in Core/hollow.h: " + extraInSchema.join(", "));

  const shared = uniqueSorted([...core, ...css]);
  const headerSet = new Set(header);
  const sharedExtras = shared.filter((name) => !headerSet.has(name));
  if (sharedExtras.length) issues.push("Core/common defines symbols not in Core/hollow.h: " + sharedExtras.join(", "));
  const sharedOverlap = core.filter((name) => css.includes(name));
  if (sharedOverlap.length) issues.push("hollow_core.c and hollow_css.c both define: " + sharedOverlap.join(", "));
  const platform = header.filter((name) => !shared.includes(name));

  const coreDuplicates = duplicatesOf(core);
  const cssDuplicates = duplicatesOf(css);
  if (coreDuplicates.length) issues.push("hollow_core.c defines duplicates: " + coreDuplicates.join(", "));
  if (cssDuplicates.length) issues.push("hollow_css.c defines duplicates: " + cssDuplicates.join(", "));

  const backends: SourceParityReport["backends"] = [];
  for (const spec of BACKENDS) {
    const defined = uniqueSorted(spec.files.flatMap((file) => extractExports(read(file))));
    const missing = difference(platform, defined);
    const unexpected = difference(defined, platform);
    backends.push({ name: spec.name, files: spec.files, defined, missing, unexpected });
    if (missing.length) issues.push(spec.name + " backend is missing: " + missing.join(", "));
    if (unexpected.length) issues.push(spec.name + " backend defines non-platform exports: " + unexpected.join(", "));
  }

  const unknownRegistered = difference(quickjsRegistered, header);
  if (unknownRegistered.length) issues.push("QuickJS bridge registers symbols not in Core/hollow.h: " + unknownRegistered.join(", "));
  const quickjsUnregistered = difference(header, quickjsRegistered).filter(
    (name) => !QUICKJS_FACADE_OMISSIONS.includes(name),
  );
  if (quickjsUnregistered.length) issues.push("QuickJS bridge does not register: " + quickjsUnregistered.join(", "));

  return {
    ok: issues.length === 0,
    root,
    header,
    schema,
    core,
    css,
    shared,
    platform,
    quickjsRegistered,
    quickjsUnregistered,
    backends,
    issues,
  };
}

export function formatSourceReport(report: SourceParityReport): string {
  const lines: string[] = [];
  lines.push(
    "ABI symbols: " + report.header.length + " declared (" + report.shared.length + " shared + " +
      report.platform.length + " platform/media)",
  );
  lines.push("  schema keys: " + report.schema.length + ", QuickJS registrations: " + report.quickjsRegistered.length);
  for (const backend of report.backends) {
    lines.push(
      "  " + backend.name.padEnd(8) + backend.defined.length + "/" + report.platform.length + " platform exports" +
        (backend.missing.length ? " MISSING " + backend.missing.length : "") +
        (backend.unexpected.length ? " UNEXPECTED " + backend.unexpected.length : ""),
    );
  }
  if (report.issues.length) {
    lines.push("Source conformance FAILED (" + report.issues.length + " issue" + (report.issues.length === 1 ? "" : "s") + "):");
    for (const issue of report.issues) lines.push("  - " + issue);
  } else {
    lines.push("Source conformance OK");
  }
  return lines.join(NL);
}

/* ------------------------------------------------------------------ */
/* Binary export tables (PE, ELF, Mach-O)                              */
/* ------------------------------------------------------------------ */

class ByteReader {
  readonly view: DataView;
  readonly bytes: Uint8Array;
  private readonly decoder = new TextDecoder("utf-8");

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get length(): number {
    return this.bytes.byteLength;
  }

  ensure(offset: number, size: number, what: string): void {
    if (!Number.isInteger(offset) || !Number.isInteger(size) || offset < 0 || size < 0 || offset + size > this.length) {
      throw new Error("Truncated " + what + " (need " + size + " bytes at offset " + offset + ", file is " + this.length + " bytes)");
    }
  }

  u8(offset: number): number {
    this.ensure(offset, 1, "byte");
    return this.view.getUint8(offset);
  }

  u16(offset: number, littleEndian: boolean): number {
    this.ensure(offset, 2, "u16");
    return this.view.getUint16(offset, littleEndian);
  }

  u32(offset: number, littleEndian: boolean): number {
    this.ensure(offset, 4, "u32");
    return this.view.getUint32(offset, littleEndian);
  }

  u64(offset: number, littleEndian: boolean): number {
    this.ensure(offset, 8, "u64");
    const low = this.view.getUint32(offset + (littleEndian ? 0 : 4), littleEndian);
    const high = this.view.getUint32(offset + (littleEndian ? 4 : 0), littleEndian);
    if (high > 0x1fffff) throw new Error("Offset/value in the binary exceeds 2^53");
    return high * 0x100000000 + low;
  }

  ascii(offset: number, size: number): string {
    this.ensure(offset, size, "string");
    let out = "";
    for (let i = 0; i < size; i++) out += String.fromCharCode(this.bytes[offset + i]);
    return out;
  }

  cstring(offset: number, end: number): string {
    const limit = Math.min(end, this.length);
    this.ensure(offset, 0, "string");
    let cursor = offset;
    while (cursor < limit && this.bytes[cursor] !== 0) cursor++;
    if (cursor >= this.length) throw new Error("Unterminated string at offset " + offset);
    return this.decoder.decode(this.bytes.subarray(offset, cursor));
  }
}

function parsePe(reader: ByteReader): string[] {
  const peOffset = reader.u32(0x3c, true);
  reader.ensure(peOffset, 24, "PE header");
  if (reader.ascii(peOffset, 2) !== "PE" || reader.u8(peOffset + 2) !== 0 || reader.u8(peOffset + 3) !== 0) {
    throw new Error("Missing PE signature");
  }
  const sectionCount = reader.u16(peOffset + 6, true);
  const optionalSize = reader.u16(peOffset + 20, true);
  const optionalStart = peOffset + 24;
  reader.ensure(optionalStart, optionalSize, "PE optional header");
  const magic = reader.u16(optionalStart, true);
  const is64 = magic === 0x20b;
  if (!is64 && magic !== 0x10b) throw new Error("Unknown PE optional header magic 0x" + magic.toString(16));
  const dataDirOffset = optionalStart + (is64 ? 112 : 96);
  reader.ensure(dataDirOffset, 8, "PE data directories");
  const exportRva = reader.u32(dataDirOffset, true);
  const exportSize = reader.u32(dataDirOffset + 4, true);

  const sectionTable = optionalStart + optionalSize;
  reader.ensure(sectionTable, sectionCount * 40, "PE section table");
  const sections: Array<{ virtualAddress: number; virtualSize: number; rawSize: number; rawPointer: number }> = [];
  for (let i = 0; i < sectionCount; i++) {
    const base = sectionTable + i * 40;
    sections.push({
      virtualSize: reader.u32(base + 8, true),
      virtualAddress: reader.u32(base + 12, true),
      rawSize: reader.u32(base + 16, true),
      rawPointer: reader.u32(base + 20, true),
    });
  }

  const rvaToOffset = (rva: number): number => {
    for (const section of sections) {
      const span = Math.max(section.virtualSize, section.rawSize);
      if (rva >= section.virtualAddress && rva < section.virtualAddress + span) {
        const delta = rva - section.virtualAddress;
        if (delta >= section.rawSize) throw new Error("PE RVA 0x" + rva.toString(16) + " is outside raw section data");
        return section.rawPointer + delta;
      }
    }
    throw new Error("PE RVA 0x" + rva.toString(16) + " is not mapped by any section");
  };

  if (!exportRva || !exportSize) return [];
  const directory = rvaToOffset(exportRva);
  reader.ensure(directory, 40, "PE export directory");
  const nameCount = reader.u32(directory + 24, true);
  const namesRva = reader.u32(directory + 32, true);
  if (nameCount === 0) return [];
  if (!namesRva) throw new Error("PE export directory has names but no name table");
  const namesOffset = rvaToOffset(namesRva);
  reader.ensure(namesOffset, nameCount * 4, "PE export name pointer table");
  const names: string[] = [];
  for (let i = 0; i < nameCount; i++) {
    const nameRva = reader.u32(namesOffset + i * 4, true);
    const nameOffset = rvaToOffset(nameRva);
    names.push(reader.cstring(nameOffset, reader.length));
  }
  return names;
}

function parseElf(reader: ByteReader): string[] {
  if (reader.u8(0) !== 0x7f || reader.ascii(1, 3) !== "ELF") throw new Error("Missing ELF magic");
  const elfClass = reader.u8(4);
  const encoding = reader.u8(5);
  if (elfClass !== 1 && elfClass !== 2) throw new Error("Unsupported ELF class " + elfClass);
  if (encoding !== 1 && encoding !== 2) throw new Error("Unsupported ELF data encoding " + encoding);
  const le = encoding === 1;
  const is64 = elfClass === 2;
  reader.ensure(0, is64 ? 64 : 52, "ELF header");
  const sectionOffset = is64 ? reader.u64(0x28, le) : reader.u32(0x20, le);
  const sectionEntrySize = reader.u16(is64 ? 0x3a : 0x2e, le);
  const sectionCount = reader.u16(is64 ? 0x3c : 0x30, le);
  if (!sectionOffset || !sectionCount) throw new Error("ELF file has no section header table");
  const minimumEntry = is64 ? 64 : 40;
  if (sectionEntrySize < minimumEntry) throw new Error("ELF section header entry size " + sectionEntrySize + " is too small");
  reader.ensure(sectionOffset, sectionCount * sectionEntrySize, "ELF section header table");

  interface Section {
    type: number;
    offset: number;
    size: number;
    link: number;
    entrySize: number;
  }
  const SHT_STRTAB = 3;
  const SHT_DYNSYM = 11;
  const sections: Section[] = [];
  for (let i = 0; i < sectionCount; i++) {
    const base = sectionOffset + i * sectionEntrySize;
    sections.push({
      type: reader.u32(base + 4, le),
      offset: is64 ? reader.u64(base + 24, le) : reader.u32(base + 16, le),
      size: is64 ? reader.u64(base + 32, le) : reader.u32(base + 20, le),
      link: reader.u32(base + (is64 ? 40 : 24), le),
      entrySize: is64 ? reader.u64(base + 56, le) : reader.u32(base + 36, le),
    });
  }

  const names: string[] = [];
  for (const section of sections) {
    if (section.type !== SHT_DYNSYM) continue;
    const strtab = sections[section.link];
    if (!strtab || strtab.type !== SHT_STRTAB) throw new Error("ELF dynamic symbol table has no linked string table");
    const defaultEntry = is64 ? 24 : 16;
    const entrySize = section.entrySize || defaultEntry;
    if (entrySize < defaultEntry) throw new Error("ELF .dynsym entry size " + entrySize + " is too small");
    const count = Math.floor(section.size / entrySize);
    reader.ensure(section.offset, count * entrySize, "ELF dynamic symbol table");
    for (let i = 0; i < count; i++) {
      const base = section.offset + i * entrySize;
      const nameOffset = reader.u32(base, le);
      const info = reader.u8(base + 4);
      const other = reader.u8(base + 5);
      const shndx = reader.u16(base + 6, le);
      if (shndx === 0 || nameOffset === 0) continue; // undefined
      const bind = info >> 4;
      const type = info & 0x0f;
      const visibility = other & 0x03;
      if (bind === 0) continue; // STB_LOCAL
      if (visibility !== 0 && visibility !== 3) continue; // STV_HIDDEN / STV_INTERNAL
      if (type !== 0 && type !== 1 && type !== 2 && type !== 10) continue; // notype/object/func/ifunc
      names.push(reader.cstring(strtab.offset + nameOffset, strtab.offset + strtab.size));
    }
  }
  return names;
}

function parseMachOSymbolTable(reader: ByteReader, le: boolean, is64: boolean): string[] {
  const headerSize = is64 ? 32 : 28;
  reader.ensure(0, headerSize, "Mach-O header");
  const commandCount = reader.u32(16, le);
  const commandBytes = reader.u32(20, le);
  reader.ensure(headerSize, commandBytes, "Mach-O load commands");
  const end = headerSize + commandBytes;
  const names: string[] = [];
  const LC_SYMTAB = 0x2;
  let cursor = headerSize;
  for (let c = 0; c < commandCount; c++) {
    reader.ensure(cursor, 8, "Mach-O load command");
    const command = reader.u32(cursor, le);
    const commandSize = reader.u32(cursor + 4, le);
    if (commandSize < 8 || cursor + commandSize > end) throw new Error("Invalid Mach-O load command size");
    if (command === LC_SYMTAB) {
      reader.ensure(cursor, 24, "Mach-O LC_SYMTAB");
      const symbolOffset = reader.u32(cursor + 8, le);
      const symbolCount = reader.u32(cursor + 12, le);
      const stringOffset = reader.u32(cursor + 16, le);
      const stringSize = reader.u32(cursor + 20, le);
      const entrySize = is64 ? 16 : 12;
      reader.ensure(symbolOffset, symbolCount * entrySize, "Mach-O symbol table");
      for (let i = 0; i < symbolCount; i++) {
        const base = symbolOffset + i * entrySize;
        const nameIndex = reader.u32(base, le);
        const type = reader.u8(base + 4);
        if ((type & 0x0e) !== 0x0e) continue; // N_SECT only (defined in a section)
        if ((type & 0x01) === 0) continue; // N_EXT only
        if (nameIndex === 0) continue;
        if (nameIndex >= stringSize) throw new Error("Mach-O symbol name index out of range");
        const name = reader.cstring(stringOffset + nameIndex, stringOffset + stringSize);
        // C symbols carry a leading underscore in Mach-O.
        names.push(name.startsWith("_") ? name.slice(1) : name);
      }
    }
    cursor += commandSize;
  }
  return names;
}

function parseMachOSlice(reader: ByteReader): string[] {
  const leMagic = reader.u32(0, true);
  if (leMagic === 0xfeedfacf) return parseMachOSymbolTable(reader, true, true);
  if (leMagic === 0xfeedface) return parseMachOSymbolTable(reader, true, false);
  const beMagic = reader.u32(0, false);
  if (beMagic === 0xfeedfacf) return parseMachOSymbolTable(reader, false, true);
  if (beMagic === 0xfeedface) return parseMachOSymbolTable(reader, false, false);
  throw new Error("Missing Mach-O magic");
}

function parseMachO(reader: ByteReader): string[] {
  const FAT_MAGIC = 0xcafebabe;
  const FAT_CIGAM = 0xbebafeca;
  const bigEndianMagic = reader.u32(0, false);
  if (bigEndianMagic === FAT_MAGIC || bigEndianMagic === FAT_CIGAM) {
    const le = bigEndianMagic === FAT_CIGAM;
    const count = reader.u32(4, le);
    if (count === 0 || count > 64) throw new Error("Invalid Mach-O fat architecture count " + count);
    reader.ensure(8, count * 20, "Mach-O fat architecture table");
    const names: string[] = [];
    for (let i = 0; i < count; i++) {
      const base = 8 + i * 20;
      const offset = reader.u32(base + 8, le);
      const size = reader.u32(base + 12, le);
      reader.ensure(offset, size, "Mach-O fat slice");
      names.push(...parseMachOSlice(new ByteReader(reader.bytes.subarray(offset, offset + size))));
    }
    return names;
  }
  return parseMachOSlice(reader);
}

/** Parses the exported symbol table of a PE, ELF or Mach-O binary. */
export function parseBinaryExports(bytes: Uint8Array): BinaryExports {
  const reader = new ByteReader(bytes);
  if (reader.length < 4) throw new Error("File is too small to be a shared library");
  let format: BinaryFormat;
  let names: string[];
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) {
    format = "pe";
    names = parsePe(reader);
  } else if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
    format = "elf";
    names = parseElf(reader);
  } else {
    const le = reader.u32(0, true);
    const be = reader.u32(0, false);
    const machoMagics = new Set([0xfeedfacf, 0xfeedface, 0xcafebabe, 0xbebafeca]);
    if (!machoMagics.has(le) && !machoMagics.has(be)) throw new Error("Unrecognized binary format (not PE, ELF or Mach-O)");
    format = "macho";
    names = parseMachO(reader);
  }
  return { format, symbols: uniqueSorted(names.filter((name) => name.length > 0)) };
}

export function isInternalHelperSymbol(name: string): boolean {
  return (
    INTERNAL_HELPER_NAMES.includes(name) ||
    INTERNAL_HELPER_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

/** Checks a built library against the header's symbol list. */
export function checkBinaryExports(bytes: Uint8Array, expected: string[], path: string): BinaryReport {
  const expectedSet = new Set(expected);
  let exports: BinaryExports;
  try {
    exports = parseBinaryExports(bytes);
  } catch (error) {
    return {
      path,
      format: "unknown",
      expected: expected.length,
      exported: 0,
      missing: [...expected],
      unexpected: [],
      helpers: [],
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const exportedSet = new Set(exports.symbols);
  const missing = expected.filter((name) => !exportedSet.has(name));
  const hollowExports = exports.symbols.filter((name) => name.startsWith("hollow_"));
  const unexpected = hollowExports.filter((name) => !expectedSet.has(name) && !isInternalHelperSymbol(name));
  const helpers = hollowExports.filter((name) => !expectedSet.has(name) && isInternalHelperSymbol(name));
  return {
    path,
    format: exports.format,
    expected: expected.length,
    exported: exports.symbols.length,
    missing,
    unexpected,
    helpers,
    ok: missing.length === 0 && unexpected.length === 0,
  };
}

export function formatBinaryReport(report: BinaryReport): string {
  const head =
    report.path + " [" + report.format + "]: " + (report.expected - report.missing.length) + "/" +
    report.expected + " ABI symbols exported (" + report.exported + " total exports)";
  const lines = [head];
  if (report.error) lines.push("  error: " + report.error);
  if (report.missing.length) lines.push("  missing: " + report.missing.join(", "));
  if (report.unexpected.length) lines.push("  unexpected hollow_* exports: " + report.unexpected.join(", "));
  if (report.ok) lines.push("  binary conformance OK");
  return lines.join(NL);
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

function parseArgs(argv: string[]): { root: string; libs: string[]; help: boolean } {
  let root = process.cwd();
  const libs: string[] = [];
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--root") root = resolve(argv[++i] ?? ".");
    else if (arg.startsWith("--root=")) root = resolve(arg.slice("--root=".length));
    else if (arg === "--lib") {
      const value = argv[++i];
      if (!value) throw new Error("--lib requires a path");
      libs.push(value);
    } else if (arg.startsWith("--lib=")) libs.push(arg.slice("--lib=".length));
    else throw new Error("Unknown argument: " + arg);
  }
  return { root, libs, help };
}

const USAGE = [
  "Usage: bun run abi:check [--lib <shared-library>]... [--root <repo>]",
  "",
  "Without --lib only the source-level declarations are checked. Each --lib",
  "path is parsed (PE, ELF, Mach-O or fat Mach-O) and its exports are compared",
  "with the HOLLOW_EXPORT list in Core/hollow.h.",
].join(NL);

export function runCli(argv: string[]): number {
  let args: { root: string; libs: string[]; help: boolean };
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  const source = collectSourceParity(args.root);
  console.log(formatSourceReport(source));
  let ok = source.ok;
  for (const lib of args.libs) {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(readFileSync(resolve(lib)));
    } catch (error) {
      console.error("Cannot read " + lib + ": " + (error instanceof Error ? error.message : String(error)));
      ok = false;
      continue;
    }
    const report = checkBinaryExports(bytes, source.header, basename(lib));
    console.log(formatBinaryReport(report));
    if (!report.ok) ok = false;
  }
  console.log(ok ? "ABI conformance OK" : "ABI conformance FAILED");
  return ok ? 0 : 1;
}

if (import.meta.main) {
  process.exit(runCli(process.argv.slice(2)));
}
