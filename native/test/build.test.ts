// SPDX-License-Identifier: GPL-3.0-or-later
// native/build.ts: the text it changes in a bundle and in tsn's C, the
// applications it refuses, the section it writes, and, where tsn and ESP-IDF's
// compiler are installed, one small program from source to image.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { POCKET_SECTION, type PocketPackageVariant } from "../../runtime/spec/pocket-package.ts";
import { bundleText, compileNative, HEAP_BYTES, moduleUnit, nativeRefusal, NURSERY_BYTES, prepareTsn, withNative } from "../build.ts";

const MAIN = `#include "tsn2_node.h"
#define TSN2_NET 1
static TsnV f(void) __attribute__((section("__DATA,tsn2_fns")));
static TsnV g_1a = ((uint64_t)(uintptr_t)&so_2b.hc + (TSN2_OBJ << 48));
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
  expect(bundleText('if(typeof{a:"}",b:{c:1}}=="object")typeof x;')).toBe('if( "object" =="object")typeof x;');
  expect(bundleText("x = typeof { a: `{`, b: '\\'}' } + typeof\n{};")).toBe('x =  "object"  +  "object" ;');
});

test("the globals of Node that QuickJS lacks are hidden", () => {
  expect(bundleText("(()=>{function fetch(){}typeof process;queueMicrotask(f);$URL;performance.now()})()")).toBe(
    "const fetch: any = undefined, process: any = undefined;\n(()=>{function fetch(){}typeof process;queueMicrotask(f);$URL;performance.now()})()");
  expect(bundleText("ui.setText(1,'prefetch')")).toBe("ui.setText(1,'prefetch')");
});

test("words and properties of those names keep their value in two parts", () => {
  const source = `((o)=>["No Response, 'Request'".length, '/fetch', 1+"fetch", \`/fetch?url=\${"File"}&fetch\`, "\\fetch", o.fetch, o?.Response, {"Headers":1,Event:2}, String.raw\`fetch \${1} fetch\`])({fetch:7,Response:8})`;
  const text = bundleText(source);
  const program = text.slice(text.indexOf("\n") + 1);
  expect(program).toContain(`("No R"+"esponse, 'R"+"equest'").length, ('/f'+'etch'), 1+("f"+"etch"), \`/f\${""}etch?url=\${("F"+"ile")}&f\${""}etch\``);
  expect(program).toContain('o["f"+"etch"], o?.["R"+"esponse"]');
  expect((0, eval)(program)).toEqual((0, eval)(source));
});

test("tsn's C becomes a unit of a module", () => {
  const c = moduleUnit(MAIN);
  expect(c).toStartWith("#define TSN2_MULTI 1\n#include \"tsn2_console_host.h\"\n");
  expect(c).not.toContain("TSN2_NET");
  expect(c).toContain('section("tsn2_fns")');
  // A closure's cells hold 64-bit values, whichever way a slot was captured.
  expect(c).toContain("TsnV C_[2];");
  expect(c).toContain("(C_[0] = v0, C_[1] = (uintptr_t)v12, ");
  expect(c).toContain("static TsnV g_1a;\n__attribute__((constructor)) static void init_g_1a(void) { g_1a = ((uint64_t)(uintptr_t)&so_2b.hc + (TSN2_OBJ << 48)); }");
  expect(c).toContain("int aot_start(int argc, char **argv, void *stack) {\n  tsn2_gc_stack_base(stack);");
  expect(c).toEndWith("  if (tsn2_pend) tsn2_uncaught();\n  return 0;\n}\n");
  expect(() => moduleUnit("int other(void) {}")).toThrow("tsn's C has no single");
});

test("an application of another host or of a QuickJS realm's objects is refused", () => {
  expect(nativeRefusal("tab5-home", "solid", { "net.http": true, "data.fs": false })).toBeUndefined();
  expect(nativeRefusal("tab5-home", "solid", { "net.http": true, "data.fs": true, "camera.qr": true })).toContain("data.fs, camera.qr");
  expect(nativeRefusal("3ds-dev", "solid", {})).toContain("3ds-dev loads no machine code");
  expect(nativeRefusal("tab5-home", "vue-vapor", {})).toContain("framework is vue-vapor");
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

  // The desktop's collector grows the heap; this one's ends. The program runs
  // on this computer with the collector's console settings alone.
  test.skipIf(!installed || !Bun.which("clang"))("half a heap of live data outlives the garbage of a service's answers", async () => {
    const { tsn, rt, lib } = prepareTsn(work);
    const own = join(work, "heap");
    mkdirSync(join(own, "rt"), { recursive: true });
    for (const name of ["tsn2_gc.h", "tsn2_gc_impl.h"]) {
      writeFileSync(join(own, "rt", name), `#include <sys/mman.h>\n#include <sys/resource.h>\n#define TSN2_CONSOLE 1\n${readFileSync(join(rt, name), "utf8")}\n#undef TSN2_CONSOLE\n`);
    }
    if (process.platform === "darwin") writeFileSync(join(own, "rt/malloc.h"), "#pragma once\n#include <stdlib.h>\nstatic inline void *memalign(size_t a, size_t n) { void *p = 0; return posix_memalign(&p, a, n) ? 0 : p; }\n");
    writeFileSync(join(own, "none.c"), 'const char tsn2_fnsrc_none[1] = "";\n');
    writeFileSync(join(own, "heap.ts"), readFileSync(join(import.meta.dir, "fixtures/heap.ts")));
    const run = (command: string[], env: Record<string, string> = {}) => {
      const { exitCode, stdout, stderr } = Bun.spawnSync(command, { cwd: own, env: { ...process.env, TSN_NO_TELEMETRY: "1", DO_NOT_TRACK: "1", ...env } });
      return { exitCode, text: stdout.toString(), errors: stderr.toString() };
    };
    expect(run([tsn, "build", "heap.ts"], { TSN_LIB: lib, TSN_OUT: "heap.c", TSN_NO_TYPECHECK: "1" }).exitCode).toBe(0);
    const includes = [join(own, "rt"), rt, join(rt, "third_party/libregexp"), join(rt, "third_party/llhttp")].map((path) => `-I${path}`);
    const built = run(["clang", "-w", "-O1", "-std=gnu11", `-DTSN2_CONSOLE_HEAP=${HEAP_BYTES}u`, `-DTSN2_CONSOLE_NURSERY=${NURSERY_BYTES}u`, ...includes, "heap.c", "none.c", "-o", "heap", "-lm"]);
    expect(built.errors).toBe("");
    const settings = Object.fromEntries([...readFileSync(join(import.meta.dir, "../module/libc.c"), "utf8").matchAll(/\{"(TSN2_GC_\w+)", "(\w+)"\}/g)].map((match) => [match[1]!, match[2]!]));
    expect(settings.TSN2_GC_NURSERY).toBeDefined();
    const { exitCode, text, errors } = run(["./heap"], settings);
    expect(errors).not.toContain("out of memory");
    expect(text).toStartWith("6000 ");
    expect(exitCode).toBe(0);
  }, 180_000);
});
