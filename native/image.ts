// SPDX-License-Identifier: GPL-3.0-or-later
// native/image.ts — a linked module (module/link.ld, -shared) as the image
// the loader takes (abi.h). It refuses what the loader does not do: a
// relocation other than "add the block's address" and "address of an
// imported function", an import the program does not export, and a
// relocation of the executed part.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const NATIVE_MAGIC = 0x54414e50; // "PNAT" as LE u32
export const NATIVE_VERSION = 1;
export const NATIVE_RV32IMAFC_ILP32F = 1;
const HEADER = 64;

const EM_RISCV = 243;
const PT_LOAD = 1;
const SHT_RELA = 4;
const R_RISCV = { word: 1, relative: 3, jumpSlot: 5 } as const;

/** The functions a program gives to modules, from exports.h. */
export function exportedNames(path = join(import.meta.dir, "exports.h")): ReadonlySet<string> {
  return new Set([...readFileSync(path, "utf8").matchAll(/^\s*X\((\w+)\)/gm)].map((match) => match[1]!));
}

export interface NativeImage {
  readonly bytes: Uint8Array;
  readonly codeBytes: number;
  readonly dataBytes: number;
  readonly zeroBytes: number;
  readonly fixups: number;
  readonly imports: readonly string[];
}

interface Section { name: string; type: number; offset: number; size: number; link: number; addr: number }

function align(value: number, to: number): number {
  return Math.ceil(value / to) * to;
}

export function encodeImage(elf: Uint8Array, exported: ReadonlySet<string> = exportedNames()): NativeImage {
  const view = new DataView(elf.buffer, elf.byteOffset, elf.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  if (u32(0) !== 0x464c457f || elf[4] !== 1 || elf[5] !== 1 || u16(18) !== EM_RISCV) throw new Error("native image: not a 32-bit little-endian RISC-V ELF file");
  const text = (at: number) => { let end = at; while (elf[end]) end++; return new TextDecoder().decode(elf.subarray(at, end)); };

  const sectionTable = u32(32), sectionSize = u16(46), sectionCount = u16(48), names = u32(sectionTable + u16(50) * sectionSize + 16);
  const sections: Section[] = Array.from({ length: sectionCount }, (_, i) => {
    const at = sectionTable + i * sectionSize;
    return { name: text(names + u32(at)), type: u32(at + 4), addr: u32(at + 12), offset: u32(at + 16), size: u32(at + 20), link: u32(at + 24) };
  });
  const section = (name: string): Section => {
    const found = sections.find((entry) => entry.name === name);
    if (!found) throw new Error(`native image: the module has no ${name}`);
    return found;
  };

  const loads = Array.from({ length: u16(44) }, (_, i) => u32(28) + i * u16(42)).filter((at) => u32(at) === PT_LOAD);
  if (loads.length !== 2 || u32(loads[0]! + 8) !== 0) throw new Error("native image: expected a block linked at 0 and its link tables");
  const bss = section(".bss");
  const stored = bss.addr;
  const memory = align(bss.addr + bss.size, 16);
  // A copy: slice() of a Node Buffer would share the file's bytes.
  const block = new Uint8Array(elf.subarray(u32(loads[0]! + 4), u32(loads[0]! + 4) + stored));
  const patch = new DataView(block.buffer);
  const code = section(".data.rel.ro").addr;

  const symbols = section(".dynsym"), strings = section(".dynstr");
  const symbol = (index: number) => {
    const at = symbols.offset + index * 16;
    return { name: text(strings.offset + u32(at)), value: u32(at + 4), defined: u16(at + 14) !== 0, weak: elf[at + 12]! >> 4 === 2 };
  };
  let entry = -1;
  for (let i = 0; i < symbols.size / 16; i++) {
    const found = symbol(i);
    if (found.defined && found.name === "pocket_native_entry") entry = found.value;
  }
  if (entry < 0) throw new Error("native image: the module defines no pocket_native_entry");

  const fixups: number[] = [];
  const imports: { slot: number; name: string }[] = [];
  const problems = new Set<string>();
  for (const table of sections.filter((entry) => entry.type === SHT_RELA && (entry.name === ".rela.dyn" || entry.name === ".rela.plt"))) {
    for (let at = table.offset; at < table.offset + table.size; at += 12) {
      const slot = u32(at), kind = u32(at + 4) & 0xff, index = u32(at + 4) >>> 8, addend = u32(at + 8);
      if (slot < code) problems.add(`a relocation of the executed part at 0x${slot.toString(16)}`);
      if (slot % 4 !== 0 || slot + 4 > stored) problems.add(`a misplaced relocation at 0x${slot.toString(16)}`);
      else if (kind === R_RISCV.relative) {
        fixups.push(slot);
        patch.setUint32(slot, addend, true);
      } else if ((kind === R_RISCV.word || kind === R_RISCV.jumpSlot) && addend === 0) {
        const target = symbol(index);
        if (target.defined) {
          fixups.push(slot);
          patch.setUint32(slot, target.value, true);
        } else if (exported.has(target.name)) imports.push({ slot, name: target.name });
        else if (target.weak) patch.setUint32(slot, 0, true);
        else problems.add(`${target.name}, which exports.h does not list`);
      } else problems.add(`relocation type ${kind}`);
    }
  }
  if (problems.size) throw new Error(`native image: the module needs\n  ${[...problems].slice(0, 40).join("\n  ")}`);

  // Distances between fix-ups in words, 7 bits a byte: tables of pointers cost one byte each.
  fixups.sort((a, b) => a - b);
  const stream: number[] = [];
  let previous = 0;
  for (const slot of fixups) {
    let distance = (slot - previous) / 4;
    previous = slot;
    do {
      const low = distance & 0x7f;
      distance >>>= 7;
      stream.push(distance ? low | 0x80 : low);
    } while (distance);
  }

  const nameOffsets = new Map<string, number>();
  let nameBytes = 0;
  for (const { name } of imports) if (!nameOffsets.has(name)) { nameOffsets.set(name, nameBytes); nameBytes += name.length + 1; }

  const relocOffset = align(HEADER + stored, 4);
  const importOffset = align(relocOffset + stream.length, 4);
  const nameOffset = importOffset + imports.length * 8;
  const out = new Uint8Array(align(nameOffset + nameBytes, 16));
  const header = new DataView(out.buffer);
  [NATIVE_MAGIC, NATIVE_VERSION, NATIVE_RV32IMAFC_ILP32F, HEADER, stored, memory, code, entry, relocOffset, fixups.length, stream.length, importOffset, imports.length, nameOffset, nameBytes, 0]
    .forEach((word, i) => header.setUint32(i * 4, word, true));
  out.set(block, HEADER);
  out.set(stream, relocOffset);
  imports.forEach(({ slot, name }, i) => {
    header.setUint32(importOffset + i * 8, slot, true);
    header.setUint32(importOffset + i * 8 + 4, nameOffsets.get(name)!, true);
  });
  for (const [name, at] of nameOffsets) out.set(new TextEncoder().encode(name), nameOffset + at);
  return { bytes: out, codeBytes: code, dataBytes: stored - code, zeroBytes: memory - stored, fixups: fixups.length, imports: [...nameOffsets.keys()].sort() };
}
