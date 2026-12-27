// SPDX-License-Identifier: GPL-3.0-or-later
// native/build.ts: the text it changes in a bundle and in tsn's C, the
// applications it refuses, the section it writes, and, where tsn and ESP-IDF's
// compiler are installed, one small program from source to image.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { POCKET_SECTION, type PocketPackageVariant } from "../../runtime/spec/pocket-package.ts";
import { compileNative, foldTypeofLiterals, moduleUnit, nativeRefusal, withNative } from "../build.ts";

const MAIN = `#include "tsn2_node.h"
#define TSN2_NET 1
static TsnV f(void) __attribute__((section("__DATA,tsn2_fns")));
static TsnV f(void) {
  TsnV *C_[2];
  v3 = (C_[0] = (TsnV *)(uintptr_t)v0, C_[1] = v12, tsn2_closure_u(e, 2, C_));
}
__attribute__((hot)) int main(int argc, char **argv) {
  tsn2_gc_stack_base(__builtin_frame_address(0));
  top();
  return tsn2_exit();
}
`;

test("typeof of an object literal becomes its value", () => {
  expect(foldTypeofLiterals('if(typeof{a:"}",b:{c:1}}=="object")typeof x;')).toBe('if( "object" =="object")typeof x;');
  expect(foldTypeofLiterals("typeof { a: `{`, b: '\\'}' } + typeof\n{}")).toBe(' "object"  +  "object" ');
  expect(foldTypeofLiterals("typeof value")).toBe("typeof value");
});

test("tsn's C becomes a unit of a module", () => {
  const c = moduleUnit(MAIN);
  expect(c).toStartWith("#define TSN2_MULTI 1\n#include \"tsn2_console_host.h\"\n");
  expect(c).not.toContain("TSN2_NET");
  expect(c).toContain('section("tsn2_fns")');
  // A closure's cells hold 64-bit values, whichever way a slot was captured.
  expect(c).toContain("TsnV C_[2];");
  expect(c).toContain("(C_[0] = v0, C_[1] = (uintptr_t)v12, ");
  expect(c).toContain("int aot_start(int argc, char **argv, void *stack) {\n  tsn2_gc_stack_base(stack);");
  expect(c).toEndWith("  if (tsn2_pend) tsn2_uncaught();\n  return 0;\n}\n");
  expect(() => moduleUnit("int other(void) {}")).toThrow("tsn's C has no single");
});

test("an application of another host or of a QuickJS realm's objects is refused", () => {
  expect(nativeRefusal("tab5-home", { "net.http": true, "data.fs": false })).toBeUndefined();
  expect(nativeRefusal("tab5-home", { "net.http": true, "data.fs": true, "camera.qr": true })).toContain("data.fs, camera.qr");
  expect(nativeRefusal("3ds-dev", {})).toContain("3ds-dev loads no machine code");
});

test("the section goes beside the bundle, once", () => {
  const image = { bytes: new Uint8Array(16), codeBytes: 0, dataBytes: 0, zeroBytes: 0, fixups: 0, imports: [] };
  const variant = (...kinds: number[]): PocketPackageVariant => ({ target: "tab5-home", hostAbi: 12, profileHash: `sha256:${"00".repeat(32)}`, sections: kinds.map((kind) => ({ kind, bytes: new Uint8Array(1) })) });
  const { bytecode, native, pak } = POCKET_SECTION;
  const added = withNative(withNative(variant(pak, bytecode), image), image);
  expect(added.sections.map(({ kind }) => kind)).toEqual([pak, bytecode, native]);
  expect(() => withNative(variant(pak), image)).toThrow("no bundle for hosts that cannot load machine code");
});

describe("with tsn and ESP-IDF's compiler", () => {
  const installed = (process.env.TSN_BIN ?? Bun.which("tsn") ?? (existsSync(join(homedir(), ".local/bin/tsn")) ? "tsn" : null)) !== null &&
    (process.env.POCKET_NATIVE_CC ?? Bun.which("riscv32-esp-elf-gcc") ?? (existsSync(join(homedir(), ".espressif/tools/riscv32-esp-elf")) ? "gcc" : null)) !== null;
  const work = mkdtempSync(join(tmpdir(), "pocket-native-build-"));
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  test.skipIf(!installed)("a program compiles to an image that imports what the device exports", async () => {
    const image = await compileNative({ javaScript: 'const seen=[];globalThis.frame=(buttons)=>{seen.push({buttons,at:Date.now()});if(seen.length>9)seen.length=0;ui.setText(1,`${seen.length} "frames"`);};', work });
    expect(image.imports).toContain("pocket_runtime_op");
    expect(image.codeBytes).toBeGreaterThan(100_000);
    expect(image.fixups).toBeGreaterThan(100);
  }, 180_000);
});
