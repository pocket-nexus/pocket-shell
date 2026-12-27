// SPDX-License-Identifier: GPL-3.0-or-later
// native/image.ts and the Tab5's image reader (pocket_guest_native/src/image.c)
// on a module this file writes as an ELF file: what the encoder stores is
// what the reader places, for a module of every relocation the encoder takes.
// The reader is compiled for the build machine under ASan and UBSan.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { encodeImage, exportedNames, NATIVE_MAGIC, NATIVE_VERSION } from "../image.ts";

const ROOT = resolve(import.meta.dir, "../..");
const LOADER = join(ROOT, "devices/m5stack/platforms/esp-idf/pocket_guest_native/src");
const EXPORTED = new Set(["memcpy", "pocket_runtime_op"]);
const WORD = 1, RELATIVE = 3, JUMP_SLOT = 5;

interface Symbol { name: string; value?: number; weak?: boolean }
interface Relocation { slot: number; kind: number; symbol?: string; addend?: number }
interface Module { code?: number; data?: number; bss?: number; symbols: Symbol[]; relocations: Relocation[]; machine?: number }

/** A linked module as `ld -shared -T module/link.ld` leaves it: code of
 *  0x13 bytes at 0, zeroed data after it, .bss at the end. */
function elf({ code = 64, data = 512, bss = 32, symbols, relocations, machine = 243 }: Module): Uint8Array {
  const table = (names: string[]) => {
    const at = new Map<string, number>(); let text = "\0";
    for (const name of names) { at.set(name, text.length); text += `${name}\0`; }
    return { at, bytes: new TextEncoder().encode(text) };
  };
  const words = (...values: number[]) => new Uint8Array(new Uint32Array(values).buffer);
  const strings = table(symbols.map(({ name }) => name));
  const stored = code + data;
  const block = new Uint8Array(stored).fill(0x13, 0, code);
  const dynsym = [words(0, 0, 0, 0), ...symbols.map(({ name, value, weak }) => {
    const entry = words(strings.at.get(name)!, value ?? 0, 0, 0);
    entry[12] = (weak ? 2 : 1) << 4;
    entry[14] = value === undefined ? 0 : 1;
    return entry;
  })];
  const rela = relocations.map(({ slot, kind, symbol, addend }) => words(slot, kind | (symbol ? symbols.findIndex(({ name }) => name === symbol) + 1 : 0) << 8, addend ?? 0));
  const join_ = (parts: Uint8Array[]) => new Uint8Array(parts.flatMap((part) => [...part]));
  const sections = [
    { name: ".text", type: 1, addr: 0, bytes: block.subarray(0, code) },
    { name: ".data.rel.ro", type: 1, addr: code, bytes: block.subarray(code) },
    { name: ".bss", type: 8, addr: stored, bytes: new Uint8Array(0), size: bss },
    { name: ".dynsym", type: 11, addr: 0, bytes: join_(dynsym) },
    { name: ".dynstr", type: 3, addr: 0, bytes: strings.bytes },
    { name: ".rela.dyn", type: 4, addr: 0, bytes: join_(rela) },
  ];
  const names = table([...sections.map(({ name }) => name), ".shstrtab"]);
  const all = [...sections, { name: ".shstrtab", type: 3, addr: 0, bytes: names.bytes }];
  const out: Uint8Array[] = []; let at = 52 + 64;
  const headers = [new Uint8Array(40)];
  for (const section of all) {
    headers.push(words(names.at.get(section.name)!, section.type, 0, section.addr, at, "size" in section ? section.size! : section.bytes.length, 0, 0, 0, 0));
    out.push(section.bytes); at += section.bytes.length;
  }
  const file = join_([new Uint8Array(52 + 64), ...out, ...headers]);
  const view = new DataView(file.buffer);
  view.setUint32(0, 0x464c457f, true); file[4] = 1; file[5] = 1;
  view.setUint16(18, machine, true); view.setUint32(28, 52, true); view.setUint32(32, at, true);
  view.setUint16(42, 32, true); view.setUint16(44, 2, true); view.setUint16(46, 40, true); view.setUint16(48, all.length + 1, true); view.setUint16(50, all.length, true);
  view.setUint32(52, 1, true); view.setUint32(56, 52 + 64, true);
  view.setUint32(84, 1, true); view.setUint32(84 + 8, 0x10000, true);
  return file;
}

/** One of each relocation, an entry with room for the module record. */
const MODULE: Module = {
  symbols: [{ name: "pocket_native_entry", value: 256 }, { name: "helper", value: 16 }, { name: "memcpy" }, { name: "pocket_runtime_op" }, { name: "absent", weak: true }],
  relocations: [
    { slot: 72, kind: JUMP_SLOT, symbol: "memcpy" },
    { slot: 64, kind: RELATIVE, addend: 0x24 },
    { slot: 568, kind: RELATIVE, addend: 0x250 },
    { slot: 68, kind: WORD, symbol: "helper" },
    { slot: 76, kind: WORD, symbol: "pocket_runtime_op" },
    { slot: 80, kind: WORD, symbol: "memcpy" },
    { slot: 84, kind: WORD, symbol: "absent" },
  ],
};

describe("encodeImage", () => {
  test("states the block, its fix-ups and its imports", () => {
    const image = encodeImage(elf(MODULE), EXPORTED);
    expect({ ...image, bytes: undefined }).toEqual({ bytes: undefined, codeBytes: 64, dataBytes: 512, zeroBytes: 32, fixups: 3, imports: ["memcpy", "pocket_runtime_op"] } as never);
    const header = new Uint32Array(image.bytes.slice(0, 64).buffer);
    expect([...header.slice(0, 8)]).toEqual([NATIVE_MAGIC, NATIVE_VERSION, 1, 64, 576, 608, 64, 256]);
    // 16 words to the first fix-up, 1 to the second, 125 to the third.
    expect([...image.bytes.subarray(header[8]!, header[8]! + header[10]!)]).toEqual([16, 1, 125]);
  });

  test("refuses what the loader does not do", () => {
    const with_ = (change: Partial<Module>) => () => encodeImage(elf({ ...MODULE, ...change }), EXPORTED);
    expect(with_({ relocations: [{ slot: 8, kind: RELATIVE }] })).toThrow("a relocation of the executed part at 0x8");
    expect(with_({ relocations: [{ slot: 576, kind: RELATIVE }] })).toThrow("a misplaced relocation at 0x240");
    expect(with_({ relocations: [{ slot: 64, kind: 2 }] })).toThrow("relocation type 2");
    expect(with_({ symbols: [...MODULE.symbols, { name: "fork" }], relocations: [{ slot: 64, kind: WORD, symbol: "fork" }] })).toThrow("fork, which exports.h does not list");
    expect(with_({ symbols: MODULE.symbols.slice(1), relocations: [] })).toThrow("no pocket_native_entry");
    expect(with_({ machine: 40 })).toThrow("not a 32-bit little-endian RISC-V ELF file");
  });

  test("reads the export list", () => {
    const names = exportedNames();
    for (const name of ["pocket_runtime_op", "pocket_native_malloc", "memcpy", "__adddf3"]) expect(names).toContain(name);
  });
});

describe("the Tab5's image reader", () => {
  let scratch = "", probe = "";
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), "pocket-native-"));
    probe = join(scratch, "image");
    const compile = Bun.spawnSync([
      "cc", "-std=gnu11", "-O1", "-g", "-Wall", "-Wextra", "-Werror", "-fsanitize=address,undefined", "-fno-sanitize-recover=all",
      `-I${LOADER}`, `-I${join(ROOT, "native")}`, `-I${join(ROOT, "vendor/pocketjs/contracts/generated")}`,
      join(import.meta.dir, "fixtures/image.c"), join(LOADER, "image.c"), "-o", probe,
    ]);
    expect(compile.exitCode, compile.stderr.toString()).toBe(0);
  }, 60_000);
  afterAll(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });

  let files = 0;
  const run = (command: string, bytes: Uint8Array, argument: string): string => {
    const path = join(scratch, `${files++}.image`);
    writeFileSync(path, bytes);
    const result = Bun.spawnSync([probe, command, path, argument]);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return result.stdout.toString().trim();
  };
  const edited = (at: number, value: number) => {
    const { bytes } = encodeImage(elf(MODULE), EXPORTED);
    new DataView(bytes.buffer).setUint32(at, value, true);
    return bytes;
  };

  test("places the block at its address", () => {
    const placed = Buffer.from(run("place", encodeImage(elf(MODULE), EXPORTED).bytes, "48000000"), "hex");
    expect(placed.length).toBe(608);
    expect(placed.subarray(0, 64).every((byte) => byte === 0x13)).toBe(true);
    expect([64, 68, 72, 76, 80, 84, 88, 568, 572, 604].map((at) => placed.readUInt32LE(at))).toEqual([0x48000024, 0x48000010, 0x1111, 0x2222, 0x1111, 0, 0, 0x48000250, 0, 0]);
  });

  test("refuses another version, a missing function and damage", () => {
    expect(run("place", edited(4, 2), "0")).toBe("the native section was compiled for another program");
    expect(run("place", edited(8, 2), "0")).toBe("the native section was compiled for another program");
    expect(run("place", edited(0, 0), "0")).toBe("the native section is damaged");
    expect(run("place", edited(28, 572), "0")).toBe("the native section is damaged"); // the entry
    expect(run("place", new Uint8Array(10), "0")).toBe("the native section is damaged");
    const unknown = encodeImage(elf({ ...MODULE, symbols: [...MODULE.symbols, { name: "fork" }], relocations: [{ slot: 64, kind: WORD, symbol: "fork" }] }), new Set(["fork"]));
    expect(run("place", unknown.bytes, "0")).toBe("this firmware has no fork");
  });

  test("stays inside a damaged image", () => {
    expect(Number(run("damage", encodeImage(elf(MODULE), EXPORTED).bytes, "40000"))).toBeGreaterThan(0);
  });
});
