import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  QUICKJS_FACADE_OMISSIONS,
  checkBinaryExports,
  collectSourceParity,
  extractExports,
  parseBinaryExports,
  runCli,
} from "../scripts/abi-check";

const ROOT = resolve(import.meta.dir, "..");

/* ------------------------------------------------------------------ */
/* Synthetic binary builders                                           */
/* ------------------------------------------------------------------ */

function bytesOf(size: number): Uint8Array {
  return new Uint8Array(size);
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function writeAscii(bytes: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
}

function buildPe(names: string[]): Uint8Array {
  const peOffset = 0x40;
  const optionalSize = 240;
  const sectionTable = peOffset + 24 + optionalSize;
  const rawPointer = 0x200;
  const sectionVa = 0x1000;

  const dirSize = 40;
  const nameTableOffset = dirSize;
  const nameTableSize = names.length * 4;
  const stringsOffset = nameTableOffset + nameTableSize;
  const strings = names.map((name) => name + "\0").join("");
  const sectionSize = stringsOffset + strings.length;
  const bytes = bytesOf(rawPointer + sectionSize + 16);
  const dv = view(bytes);

  bytes[0] = 0x4d; // M
  bytes[1] = 0x5a; // Z
  dv.setUint32(0x3c, peOffset, true);
  bytes[peOffset] = 0x50;
  bytes[peOffset + 1] = 0x45;
  dv.setUint16(peOffset + 6, 1, true); // NumberOfSections
  dv.setUint16(peOffset + 20, optionalSize, true); // SizeOfOptionalHeader
  const optional = peOffset + 24;
  dv.setUint16(optional, 0x20b, true); // PE32+
  dv.setUint32(optional + 112, sectionVa, true); // Export directory RVA
  dv.setUint32(optional + 116, dirSize, true); // Export directory size
  const section = sectionTable;
  dv.setUint32(section + 8, sectionSize, true); // VirtualSize
  dv.setUint32(section + 12, sectionVa, true); // VirtualAddress
  dv.setUint32(section + 16, sectionSize, true); // SizeOfRawData
  dv.setUint32(section + 20, rawPointer, true); // PointerToRawData

  const dir = rawPointer;
  dv.setUint32(dir + 24, names.length, true); // NumberOfNames
  dv.setUint32(dir + 32, sectionVa + nameTableOffset, true); // AddressOfNames
  let cursor = stringsOffset;
  names.forEach((name, index) => {
    dv.setUint32(rawPointer + nameTableOffset + index * 4, sectionVa + cursor, true);
    cursor += name.length + 1;
  });
  writeAscii(bytes, rawPointer + stringsOffset, strings);
  return bytes;
}

interface ElfSymbol {
  name: string;
  bind?: number; // 1 global, 2 weak, 0 local
  type?: number; // 2 func
  visibility?: number; // 0 default, 2 hidden
  shndx?: number; // 0 undefined
}

function buildElf(symbols: ElfSymbol[], is64 = true): Uint8Array {
  const strtab = "\0" + symbols.map((symbol) => symbol.name + "\0").join("");
  const entrySize = is64 ? 24 : 16;
  const headerSize = is64 ? 64 : 52;
  const strOffset = 0x80;
  const symOffset = strOffset + strtab.length;
  const symSize = symbols.length * entrySize;
  const sectionOffset = Math.ceil((symOffset + symSize) / 8) * 8;
  const sectionEntrySize = is64 ? 64 : 40;
  const bytes = bytesOf(sectionOffset + 3 * sectionEntrySize);
  const dv = view(bytes);

  bytes[0] = 0x7f;
  bytes[1] = 0x45; // E
  bytes[2] = 0x4c; // L
  bytes[3] = 0x46; // F
  bytes[4] = is64 ? 2 : 1;
  bytes[5] = 1; // little endian
  if (is64) {
    dv.setBigUint64(0x28, BigInt(sectionOffset), true);
    dv.setUint16(0x3a, sectionEntrySize, true);
    dv.setUint16(0x3c, 3, true);
  } else {
    dv.setUint32(0x20, sectionOffset, true);
    dv.setUint16(0x2e, sectionEntrySize, true);
    dv.setUint16(0x30, 3, true);
  }

  const writeSection = (index: number, type: number, offset: number, size: number, link: number, entSize: number) => {
    const base = sectionOffset + index * sectionEntrySize;
    dv.setUint32(base + 4, type, true);
    if (is64) {
      dv.setBigUint64(base + 24, BigInt(offset), true);
      dv.setBigUint64(base + 32, BigInt(size), true);
      dv.setUint32(base + 40, link, true);
      dv.setBigUint64(base + 56, BigInt(entSize), true);
    } else {
      dv.setUint32(base + 16, offset, true);
      dv.setUint32(base + 20, size, true);
      dv.setUint32(base + 24, link, true);
      dv.setUint32(base + 36, entSize, true);
    }
  };

  writeAscii(bytes, strOffset, strtab);
  let nameOffset = 1;
  symbols.forEach((symbol, index) => {
    const base = symOffset + index * entrySize;
    dv.setUint32(base, nameOffset, true);
    nameOffset += symbol.name.length + 1;
    const bind = symbol.bind ?? 1;
    const type = symbol.type ?? 2;
    const visibility = symbol.visibility ?? 0;
    const shndx = symbol.shndx ?? 1;
    bytes[base + 4] = (bind << 4) | type;
    bytes[base + 5] = visibility;
    dv.setUint16(base + 6, shndx, true);
  });

  writeSection(0, 0, 0, 0, 0, 0);
  writeSection(1, 3, strOffset, strtab.length, 0, 0); // SHT_STRTAB
  writeSection(2, 11, symOffset, symSize, 1, entrySize); // SHT_DYNSYM
  return bytes;
}

interface MachSymbol {
  name: string;
  type: number; // n_type
  sect?: number;
}

function buildMachOSlice(symbols: MachSymbol[], is64 = true): Uint8Array {
  const headerSize = is64 ? 32 : 28;
  const commandSize = 24;
  const entrySize = is64 ? 16 : 12;
  const symOffset = headerSize + commandSize;
  const strOffset = symOffset + symbols.length * entrySize;
  const strtab = "\0" + symbols.map((symbol) => symbol.name + "\0").join("");
  const bytes = bytesOf(strOffset + strtab.length);
  const dv = view(bytes);

  dv.setUint32(0, is64 ? 0xfeedfacf : 0xfeedface, true);
  dv.setUint32(16, 1, true); // ncmds
  dv.setUint32(20, commandSize, true); // sizeofcmds
  const command = headerSize;
  dv.setUint32(command, 0x2, true); // LC_SYMTAB
  dv.setUint32(command + 4, commandSize, true);
  dv.setUint32(command + 8, symOffset, true);
  dv.setUint32(command + 12, symbols.length, true);
  dv.setUint32(command + 16, strOffset, true);
  dv.setUint32(command + 20, strtab.length, true);

  writeAscii(bytes, strOffset, strtab);
  let nameOffset = 1;
  symbols.forEach((symbol, index) => {
    const base = symOffset + index * entrySize;
    dv.setUint32(base, nameOffset, true);
    nameOffset += symbol.name.length + 1;
    bytes[base + 4] = symbol.type;
    bytes[base + 5] = symbol.sect ?? 1;
  });
  return bytes;
}

function align4(value: number): number {
  return Math.ceil(value / 4) * 4;
}

function buildFatMachO(slices: Uint8Array[]): Uint8Array {
  const tableEnd = 8 + slices.length * 20;
  let cursor = align4(tableEnd);
  const offsets: number[] = [];
  for (const slice of slices) {
    offsets.push(cursor);
    cursor = align4(cursor + slice.length);
  }
  const bytes = bytesOf(cursor);
  const dv = view(bytes);
  dv.setUint32(0, 0xcafebabe, false); // big-endian FAT_MAGIC
  dv.setUint32(4, slices.length, false);
  slices.forEach((slice, index) => {
    const base = 8 + index * 20;
    dv.setUint32(base, index === 0 ? 0x01000007 : 0x0100000c, false);
    dv.setUint32(base + 4, 3, false);
    dv.setUint32(base + 8, offsets[index], false);
    dv.setUint32(base + 12, slice.length, false);
    dv.setUint32(base + 16, 2, false);
    bytes.set(slice, offsets[index]);
  });
  return bytes;
}

/* ------------------------------------------------------------------ */
/* Binary parsing                                                      */
/* ------------------------------------------------------------------ */

describe("binary export table parsers", () => {
  test("parses a synthetic PE export table", () => {
    const parsed = parseBinaryExports(buildPe(["hollow_alpha", "hollow_beta"]));
    expect(parsed.format).toBe("pe");
    expect(parsed.symbols).toEqual(["hollow_alpha", "hollow_beta"]);
  });

  test("PE with no export directory returns no symbols", () => {
    const bytes = buildPe([]);
    // Zero the export directory RVA/size.
    const dv = view(bytes);
    dv.setUint32(0x40 + 24 + 112, 0, true);
    dv.setUint32(0x40 + 24 + 116, 0, true);
    const parsed = parseBinaryExports(bytes);
    expect(parsed.format).toBe("pe");
    expect(parsed.symbols).toEqual([]);
  });

  test("parses ELF64 dynamic symbols and skips local, hidden and undefined entries", () => {
    const bytes = buildElf([
      { name: "hollow_exported" },
      { name: "hollow_weak", bind: 2 },
      { name: "hollow_local", bind: 0 },
      { name: "hollow_hidden", visibility: 2 },
      { name: "hollow_internal", visibility: 1 },
      { name: "hollow_undefined", shndx: 0 },
      { name: "hollow_object", type: 1 },
      { name: "hollow_ifunc", type: 10 },
      { name: "hollow_section", type: 3 },
    ]);
    const parsed = parseBinaryExports(bytes);
    expect(parsed.format).toBe("elf");
    expect(parsed.symbols).toEqual(["hollow_exported", "hollow_ifunc", "hollow_object", "hollow_weak"]);
  });

  test("parses ELF32 dynamic symbols", () => {
    const bytes = buildElf([{ name: "hollow_thirtytwo" }, { name: "hollow_hidden", visibility: 2 }], false);
    const parsed = parseBinaryExports(bytes);
    expect(parsed.format).toBe("elf");
    expect(parsed.symbols).toEqual(["hollow_thirtytwo"]);
  });

  test("parses Mach-O 64 and 32 symbol tables, stripping the C underscore", () => {
    const symbols: MachSymbol[] = [
      { name: "_hollow_exported", type: 0x0f }, // N_SECT | N_EXT
      { name: "_hollow_private", type: 0x0e }, // N_SECT without N_EXT
      { name: "_hollow_undef", type: 0x01 }, // N_UNDF | N_EXT
      { name: "_hollow_absolute", type: 0x03 }, // N_ABS | N_EXT
      { name: "_hollow_stab", type: 0x24 },
    ];
    for (const is64 of [true, false]) {
      const parsed = parseBinaryExports(buildMachOSlice(symbols, is64));
      expect(parsed.format).toBe("macho");
      expect(parsed.symbols).toEqual(["hollow_exported"]);
    }
  });

  test("parses fat Mach-O binaries as the union of their slices", () => {
    const first = buildMachOSlice([{ name: "_hollow_x64", type: 0x0f }], true);
    const second = buildMachOSlice([{ name: "_hollow_arm64", type: 0x0f }, { name: "_hollow_x64", type: 0x0f }], true);
    const parsed = parseBinaryExports(buildFatMachO([first, second]));
    expect(parsed.format).toBe("macho");
    expect(parsed.symbols).toEqual(["hollow_arm64", "hollow_x64"]);
  });

  test("rejects truncated and unrecognized binaries with useful errors", () => {
    expect(() => parseBinaryExports(bytesOf(2))).toThrow(/too small/);
    expect(() => parseBinaryExports(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(/Unrecognized binary format/);
    const pe = buildPe(["hollow_a"]);
    expect(() => parseBinaryExports(pe.subarray(0, 0x60))).toThrow();
    const elf = buildElf([{ name: "hollow_a" }]);
    expect(() => parseBinaryExports(elf.subarray(0, 0x40))).toThrow();
    // Corrupt the ELF section count so the section table runs past EOF.
    const badElf = buildElf([{ name: "hollow_a" }]);
    view(badElf).setUint16(0x3c, 500, true);
    expect(() => parseBinaryExports(badElf)).toThrow(/Truncated/);
    const macho = buildMachOSlice([{ name: "_hollow_a", type: 0x0f }]);
    expect(() => parseBinaryExports(macho.subarray(0, 20))).toThrow();
  });

  test("checkBinaryExports reports missing, unexpected and helper exports", () => {
    const expected = ["hollow_present", "hollow_missing"];
    const bytes = buildElf([
      { name: "hollow_present" },
      { name: "hollow_missing" },
      { name: "hollow_extra" },
      { name: "hollow_cmd_internal" },
      { name: "not_hollow" },
    ]);
    const report = checkBinaryExports(bytes, expected, "test.so");
    expect(report.ok).toBe(false);
    expect(report.format).toBe("elf");
    expect(report.missing).toEqual([]);
    expect(report.unexpected).toEqual(["hollow_extra"]);
    expect(report.helpers).toEqual(["hollow_cmd_internal"]);

    const partial = checkBinaryExports(buildPe(["hollow_present"]), expected, "test.dll");
    expect(partial.ok).toBe(false);
    expect(partial.missing).toEqual(["hollow_missing"]);
    expect(partial.helpers).toEqual([]);

    const bad = checkBinaryExports(bytesOf(8), expected, "bad.bin");
    expect(bad.ok).toBe(false);
    expect(bad.format).toBe("unknown");
    expect(bad.error).toMatch(/Unrecognized/);
  });
});

/* ------------------------------------------------------------------ */
/* Source-level parity on the real repository                          */
/* ------------------------------------------------------------------ */

describe("ABI source parity", () => {
  test("header, SCHEMA, shared core, all backends and QuickJS agree", () => {
    const report = collectSourceParity(ROOT);
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.header.length).toBe(133);
    expect(report.schema.length).toBe(133);
    expect(report.shared.length).toBe(66);
    expect(report.platform.length).toBe(67);
    expect(report.quickjsRegistered.length).toBe(133 - QUICKJS_FACADE_OMISSIONS.length);
    expect(report.quickjsUnregistered).toEqual([]);
    for (const backend of report.backends) {
      expect(backend.missing).toEqual([]);
      expect(backend.unexpected).toEqual([]);
      expect(backend.defined.length).toBe(67);
    }
  });

  test("extractExports handles declarations, macros and pointer returns", () => {
    const source = [
      "HOLLOW_EXPORT int hollow_one(void);",
      "HOLLOW_EXPORT const char *hollow_two(int a, void *b);",
      "HOLLOW_EXPORT void",
      "hollow_three(void);",
      "static int not_exported(void);",
      "HOLLOW_EXPORT int (*hollow_four_callback)(void);",
    ].join("\n");
    expect(extractExports(source)).toEqual(["hollow_one", "hollow_two", "hollow_three"]);
  });
});

describe("ABI source parity mutation detection", () => {
  let base: string;

  const FILES = [
    "Core/hollow.h",
    "runtime/native-bun.ts",
    "Core/common/hollow_core.c",
    "Core/common/hollow_css.c",
    "Core/quickjs/hollow_quickjs.c",
    "Core/win32/windows.c",
    "Core/win32/windows_media.c",
    "Core/win32/uia_bridge.c",
    "Core/linux/linux.c",
    "Core/linux/linux_media.c",
    "Core/android/android.c",
    "Core/macos/macos.m",
    "test/quickjs_stub_backend.c",
  ];

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), "hollow-abi-"));
    for (const file of FILES) {
      const source = resolve(ROOT, file);
      if (!existsSync(source)) throw new Error("Missing ABI source " + file);
      cpSync(source, join(base, file));
    }
  });

  afterAll(() => {
    if (base) rmSync(base, { recursive: true, force: true });
  });

  function mutate(file: string, transform: (text: string) => string): string {
    const dir = mkdtempSync(join(tmpdir(), "hollow-abi-mut-"));
    cpSync(base, dir, { recursive: true });
    const path = join(dir, file);
    const before = readFileSync(path, "utf8");
    const after = transform(before);
    if (after === before) throw new Error("Mutation did not change " + file);
    writeFileSync(path, after);
    return dir;
  }

  test("removing a symbol from Core/hollow.h is reported everywhere it is still declared", () => {
    const dir = mutate("Core/hollow.h", (text) => text.replace(/HOLLOW_EXPORT[^\n]*hollow_set_soft_keyboard\([^\n]*\n/, ""));
    try {
      const report = collectSourceParity(dir);
      expect(report.ok).toBe(false);
      expect(report.issues.join("\n")).toMatch(/declares 132 symbols, expected 133/);
      expect(report.issues.join("\n")).toMatch(/SCHEMA has symbols not in Core\/hollow.h: hollow_set_soft_keyboard/);
      expect(report.issues.join("\n")).toMatch(/QuickJS bridge registers symbols not in Core\/hollow.h: hollow_set_soft_keyboard/);
      expect(report.backends.find((backend) => backend.name === "windows")?.unexpected).toContain("hollow_set_soft_keyboard");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("removing a SCHEMA key is reported", () => {
    const dir = mutate("runtime/native-bun.ts", (text) => text.replace(/^\s+hollow_set_soft_keyboard\s*:.*\n/m, ""));
    try {
      const report = collectSourceParity(dir);
      expect(report.ok).toBe(false);
      expect(report.issues.join("\n")).toMatch(/SCHEMA is missing: hollow_set_soft_keyboard/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("removing a platform export from the Linux backend is reported", () => {
    const dir = mutate("Core/linux/linux.c", (text) =>
      text.replace(/HOLLOW_EXPORT[^\n]*hollow_set_soft_keyboard\([^\n]*\n/, ""),
    );
    try {
      const report = collectSourceParity(dir);
      expect(report.ok).toBe(false);
      const linux = report.backends.find((backend) => backend.name === "linux");
      expect(linux?.missing).toContain("hollow_set_soft_keyboard");
      expect(report.issues.join("\n")).toMatch(/linux backend is missing: .*hollow_set_soft_keyboard/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("removing a shared export from hollow_core.c is reported", () => {
    const dir = mutate("Core/common/hollow_core.c", (text) =>
      text.replace(/HOLLOW_EXPORT[^\n]*hollow_clear_commands\([^\n]*\n/, ""),
    );
    try {
      const report = collectSourceParity(dir);
      expect(report.ok).toBe(false);
      expect(report.issues.join("\n")).toMatch(/linux backend is missing: .*hollow_clear_commands/);
      const linux = report.backends.find((backend) => backend.name === "linux");
      expect(linux?.missing).toContain("hollow_clear_commands");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("removing a QuickJS registration is reported unless it is a documented omission", () => {
    const dir = mutate("Core/quickjs/hollow_quickjs.c", (text) =>
      text.replace(/add_fn\(ctx, native, "hollow_set_soft_keyboard"[^\n]*\n/, ""),
    );
    try {
      const report = collectSourceParity(dir);
      expect(report.ok).toBe(false);
      expect(report.issues.join("\n")).toMatch(/QuickJS bridge does not register: hollow_set_soft_keyboard/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("dropping the documented facade omission is reported", () => {
    const dir = mutate("Core/quickjs/hollow_quickjs.c", (text) =>
      text.replace(/add_fn\(ctx, native, "hollow_get_client_width"[^\n]*\n/, ""),
    );
    try {
      const report = collectSourceParity(dir);
      expect(report.ok).toBe(false);
      expect(report.issues.join("\n")).toMatch(/QuickJS bridge does not register: hollow_get_client_width/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CLI returns 0 on a conforming source tree and 1 when a library is missing symbols", () => {
    const logs: string[] = [];
    const errors: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args: unknown[]) => logs.push(args.join(" "));
    console.error = (...args: unknown[]) => errors.push(args.join(" "));
    try {
      expect(runCli(["--root", ROOT])).toBe(0);
      expect(logs.join("\n")).toMatch(/Source conformance OK/);
      expect(logs.join("\n")).toMatch(/ABI conformance OK/);

      const libDir = mkdtempSync(join(tmpdir(), "hollow-abi-lib-"));
      try {
        const lib = join(libDir, "partial.so");
        writeFileSync(lib, buildElf([{ name: "hollow_present" }]));
        expect(runCli(["--root", ROOT, "--lib", lib])).toBe(1);
        expect(logs.join("\n")).toMatch(/0\/133 ABI symbols exported/);
        expect(logs.join("\n")).toMatch(/ABI conformance FAILED/);
        expect(runCli(["--root", ROOT, "--lib", join(libDir, "does-not-exist.so")])).toBe(1);
        expect(errors.join("\n")).toMatch(/Cannot read/);
      } finally {
        rmSync(libDir, { recursive: true, force: true });
      }
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
  });
});
