// SPDX-License-Identifier: GPL-3.0-or-later
// native/build.ts — an application's UI bundle as machine code for the
// ESP32-P4, the package's section 10 (native/README.md). `pocket-shell compile
// --native` calls it after it has compiled the source to a bundle; the package
// keeps its bytecode, which a host without a native loader runs.
//
// The work happens on this machine, never on the device: tsn (0.5.2) turns
// the bundle into C, ESP-IDF's GCC compiles that with tsn's runtime and
// native/module, and native/image.ts makes the linked module an image.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import ts from "../vendor/pocketjs/node_modules/typescript/lib/typescript.js";
import { POCKET_SECTION, type PocketPackageVariant } from "../runtime/spec/pocket-package.ts";
import { encodeImage, type NativeImage } from "./image.ts";

const HERE = import.meta.dir;
const ROOT = dirname(HERE);
const POCKETJS = join(ROOT, "vendor/pocketjs");
const TSN_VERSION = "0.5.2";
/** The hosts whose program loads images (docs/POCKET-PACKAGE.md). */
export const NATIVE_HOSTS: ReadonlySet<string> = new Set(["tab5-home"]);
/** PSRAM the collector reserves: the old generation and the nursery. */
export const HEAP_BYTES = 8 * 1024 * 1024;
export const NURSERY_BYTES = 1024 * 1024;

export interface NativeOptions {
  /** the compiled UI bundle, a classic script */
  readonly javaScript: string;
  /** where the intermediate files go; tsn's patched headers are reused */
  readonly work: string;
  readonly heapBytes?: number;
  readonly nurseryBytes?: number;
}

/** Why the application of a plan cannot run as machine code on `host`, or
 *  undefined. The device's program refuses the same features. The other UI
 *  frameworks mount timers a QuickJS realm lacks, which tsn has. */
export function nativeRefusal(host: string, framework: string, features: Readonly<Record<string, boolean>>): string | undefined {
  if (!NATIVE_HOSTS.has(host)) return `${host} loads no machine code; hosts that do: ${[...NATIVE_HOSTS].join(", ")}`;
  if (framework !== "solid") return `the application's framework is ${framework}; machine code is compiled from solid applications`;
  const realm = new Set([...readFileSync(join(HERE, "realm.h"), "utf8").matchAll(/^\s*X\("([\w.]+)"\)/gm)].map((match) => match[1]!));
  const used = Object.keys(features).filter((feature) => features[feature] && realm.has(feature));
  return used.length ? `the application uses ${used.join(", ")}, which the device provides to QuickJS alone` : undefined;
}

function run(command: string[], options: { cwd?: string; env?: Record<string, string> } = {}): string {
  const child = Bun.spawnSync(command, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdout: "pipe", stderr: "pipe" });
  if (child.exitCode !== 0) throw new Error(`${command.slice(0, 2).join(" ")} failed\n${child.stdout}${child.stderr}`.slice(0, 6000));
  return child.stdout.toString();
}

function gcc(): string | undefined {
  const named = process.env.POCKET_NATIVE_CC ?? Bun.which("riscv32-esp-elf-gcc");
  if (named) return named;
  const versions = join(homedir(), ".espressif/tools/riscv32-esp-elf");
  const latest = existsSync(versions) ? readdirSync(versions).filter((name) => name.startsWith("esp-")).sort().at(-1) : undefined;
  return latest && join(versions, latest, "riscv32-esp-elf/bin/riscv32-esp-elf-gcc");
}

/** The two programs machine code needs beside this checkout. Throws with every
 *  one that is missing. */
export function nativeTools(): { tsn: string; cc: string } {
  const tsn = process.env.TSN_BIN ?? Bun.which("tsn") ?? join(homedir(), ".local/bin/tsn");
  const found = existsSync(tsn) ? run([tsn, "--version"], { env: QUIET }).trim() : "none";
  const cc = gcc();
  const missing = [
    ...(found === `tsn ${TSN_VERSION}` ? [] : [`tsn ${TSN_VERSION} is required, found ${found} (https://github.com/typenoon/tsn/releases/tag/v${TSN_VERSION}; TSN_BIN and TSN_HOME name another place)`]),
    ...(cc && existsSync(cc) ? [] : [`riscv32-esp-elf-gcc is required, found ${cc ?? "none"} (ESP-IDF's \`install.sh esp32p4\` installs it; POCKET_NATIVE_CC names another place)`]),
  ];
  if (missing.length) throw new Error(`machine code for the device cannot be compiled on this computer:\n${missing.map((line) => `  ${line}`).join("\n")}`);
  return { tsn, cc: cc! };
}

/** tsn's runtime headers with the console port applied, and its library with
 *  host.ts as node:wasi, where tsn accepts native declarations. */
export function prepareTsn(work: string): { tsn: string; rt: string; lib: string } {
  const { tsn } = nativeTools();
  const home = process.env.TSN_HOME ?? join(homedir(), ".tsn");
  const patch = join(HERE, `tsn/tsn-${TSN_VERSION}.patch`);
  const rt = join(work, "tsn/rt"), lib = join(work, "tsn/lib"), stamp = join(work, "tsn/stamp");
  const key = Bun.hash(readFileSync(patch)).toString(16);
  if (!existsSync(stamp) || readFileSync(stamp, "utf8") !== key) {
    rmSync(join(work, "tsn"), { recursive: true, force: true });
    mkdirSync(rt, { recursive: true });
    cpSync(join(home, "rt"), rt, { recursive: true, filter: (path) => !path.endsWith("/prof") });
    cpSync(join(home, "lib"), lib, { recursive: true });
    run(["patch", "-s", "-p1", "-d", rt, "-i", patch]);
    writeFileSync(stamp, key);
  }
  cpSync(join(HERE, "tsn/tsn2_console_host.h"), join(rt, "tsn2_console_host.h"));
  cpSync(join(HERE, "module/natives.h"), join(rt, "aot_natives.h"));
  cpSync(join(HERE, "module/host.ts"), join(lib, "node/wasi.ts"));
  return { tsn, rt, lib };
}

const QUIET = { TSN_NO_TELEMETRY: "1", DO_NOT_TRACK: "1" };

/** What tsn, which follows Node, has on the global object and the realm of a
 *  QuickJS guest does not. */
const NODE_GLOBALS = `AbortController AbortSignal AsyncDisposableStack Blob BroadcastChannel Buffer ByteLengthQueuingStrategy
  CloseEvent CompressionStream CountQueuingStrategy Crypto CryptoKey CustomEvent DecompressionStream DisposableStack Event
  EventSource EventTarget File FormData Headers Intl MessageChannel MessageEvent MessagePort Navigator Performance
  PerformanceEntry PerformanceMark PerformanceMeasure PerformanceObserver PerformanceObserverEntryList
  PerformanceResourceTiming ReadableByteStreamController ReadableStream ReadableStreamBYOBReader ReadableStreamBYOBRequest
  ReadableStreamDefaultController ReadableStreamDefaultReader Request Response SubtleCrypto SuppressedError TextDecoder
  TextDecoderStream TextEncoder TextEncoderStream TransformStream TransformStreamDefaultController URL URLPattern
  URLSearchParams WebAssembly WebSocket WritableStream WritableStreamDefaultController WritableStreamDefaultWriter atob btoa
  clearImmediate clearInterval clearTimeout crypto exports fetch global module navigator process require setImmediate
  setInterval setTimeout structuredClone`.split(/\s+/);

const NODE_GLOBAL = new RegExp(`(?<![\\w$\\\\])(?:${NODE_GLOBALS.join("|")})(?![\\w$])`, "g");

/** The bundle as tsn takes it, after declarations for the module's top level.
 *
 *  - The names of Node's globals are hidden, the bundle's own functions of
 *    such a name included: they are undefined as in QuickJS.
 *  - tsn compiles its Node library for `fetch`, `Request` and others as soon
 *    as a string or a property has the word, a label on the screen included.
 *    Such a word is written in two parts, which join to the same value.
 *  - tsn's checker refuses `typeof {...}`, which the minifier leaves where a
 *    constant was inlined; the value is "object". */
export function bundleText(source: string): string {
  const file = ts.createSourceFile("bundle.js", source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  const edits: { start: number; end: number; text: string }[] = [];
  const insert = (at: number, text: string) => edits.push({ start: at, end: at, text });
  const visit = (node: ts.Node): void => {
    if (ts.isTypeOfExpression(node) && ts.isObjectLiteralExpression(node.expression)) {
      edits.push({ start: node.getStart(file), end: node.end, text: ' "object" ' });
      return;
    }
    if (ts.isTaggedTemplateExpression(node)) {
      // The tag may read the text as it is written.
      visit(node.tag);
      if (ts.isTemplateExpression(node.template)) for (const span of node.template.templateSpans) visit(span.expression);
      return;
    }
    if (ts.isTemplateLiteralToken(node) || ts.isStringLiteral(node)) {
      const start = node.getStart(file), template = !ts.isStringLiteral(node);
      const words = [...source.slice(start, node.end).matchAll(NODE_GLOBAL)];
      if (words.length === 0) return;
      if (!template && (ts.isExpressionStatement(node.parent) || (ts.isPropertyName(node) && "name" in node.parent && node.parent.name === node))) return;
      if (!template) insert(start, "(");
      for (const { index } of words) insert(start + index + 1, template ? '${""}' : `${source[start]}+${source[start]}`);
      if (!template) insert(node.end, ")");
      return;
    }
    if (ts.isPropertyAccessExpression(node) && NODE_GLOBALS.includes(node.name.text)) {
      visit(node.expression);
      const { text } = node.name;
      edits.push({ start: node.expression.end, end: node.end, text: `${node.questionDotToken ? "?." : ""}["${text[0]}"+"${text.slice(1)}"]` });
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  let text = "", from = 0;
  for (const edit of edits) {
    text += source.slice(from, edit.start) + edit.text;
    from = edit.end;
  }
  text += source.slice(from);
  const named = [...new Set([...text.matchAll(NODE_GLOBAL)].map((match) => match[0]))].sort();
  return named.length ? `const ${named.map((name) => `${name}: any = undefined`).join(", ")};\n${text}` : text;
}

/** The C that tsn writes for this machine, as a unit of a module: main
 *  becomes aot_start, which returns after the program's top level. */
export function moduleUnit(c: string): string {
  const once = (from: string, to: string) => {
    if (c.split(from).length !== 2) throw new Error(`native: tsn's C has no single ${JSON.stringify(from.slice(0, 60))}`);
    c = c.replace(from, () => to);
  };
  for (const flag of ["ICU", "NET", "OSSL"]) c = c.replaceAll(`#define TSN2_${flag} 1\n`, "");
  c = `#define TSN2_MULTI 1\n${c}`;
  c = c.replaceAll('#include "tsn2_node.h"', '#include "tsn2_console_host.h"').replaceAll('section("__DATA,tsn2_', 'section("tsn2_');
  once(
    "__attribute__((hot)) int main(int argc, char **argv) {\n  tsn2_gc_stack_base(__builtin_frame_address(0));",
    "__attribute__((hot)) int aot_start(int argc, char **argv, void *stack) {\n  tsn2_gc_stack_base(stack);",
  );
  // tsn hands a closure its cells in an array of pointers, and stores a slot
  // captured by value there as if it were one. A 32-bit pointer cannot carry a
  // value: the array becomes one of 64-bit words.
  c = c.replace(/\bTsnV \*C_\[(\d+)\];/g, "TsnV C_[$1];")
    .replace(/\bC_\[(\d+)\] = (\(TsnV \*\)\(uintptr_t\))?(v\d+)\b/g, (_, i, value, name) => `C_[${i}] = ${value ? "" : "(uintptr_t)"}${name}`);
  // The address of an object is no constant of 64 bits here: a global that
  // starts as one is set before the program runs.
  c = c.replace(/^static TsnV (g_\w+) = (\(\(uint64_t\)\(uintptr_t\)&.*\));$/gm, "static TsnV $1;\n__attribute__((constructor)) static void init_$1(void) { $1 = $2; }");
  const end = c.lastIndexOf("  return tsn2_exit();\n}");
  if (end < 0) throw new Error("native: tsn's C has no end of main()");
  return `${c.slice(0, end)}  tsn2_ticks_and_rejections();\n  if (tsn2_pend) tsn2_uncaught();\n  return 0;\n}\n`;
}

export async function compileNative(options: NativeOptions): Promise<NativeImage> {
  const work = resolve(options.work);
  mkdirSync(work, { recursive: true });
  const { tsn, rt, lib } = prepareTsn(work);
  const cc = nativeTools().cc;

  writeFileSync(join(work, "app.ts"), `${readFileSync(join(HERE, "module/prelude.ts"), "utf8")}\n${bundleText(options.javaScript)}\n`);
  run([tsn, "build", "app.ts"], { cwd: work, env: { ...QUIET, TSN_LIB: lib, TSN_OUT: join(work, "app.raw.c"), TSN_NO_TYPECHECK: "1" } });
  writeFileSync(join(work, "app.c"), moduleUnit(readFileSync(join(work, "app.raw.c"), "utf8")));

  const target = ["-march=rv32imafc_zicsr_zifencei", "-mabi=ilp32f"];
  const code = [
    "-w", "-Os", ...target, "-mcmodel=medany", "-fPIC", "-fvisibility=hidden", "-ffunction-sections", "-fdata-sections",
    "-fno-math-errno", "-fno-trapping-math", "-fno-asynchronous-unwind-tables", "-fno-unwind-tables",
  ];
  const flags = [
    "--specs=picolibc.specs", "-std=gnu11", ...code,
    "-DTSN2_CONSOLE", `-DTSN2_CONSOLE_HEAP=${options.heapBytes ?? HEAP_BYTES}u`, `-DTSN2_CONSOLE_NURSERY=${options.nurseryBytes ?? NURSERY_BYTES}u`,
    "-include", join(HERE, "module/compat.h"),
    ...[HERE, rt, join(rt, "third_party/libregexp"), join(rt, "third_party/llhttp"), join(POCKETJS, "contracts/generated"), join(POCKETJS, "engine/guest-quickjs/src"), join(POCKETJS, "engine/worker/include")].map((path) => `-I${path}`),
  ];
  // The program is one translation unit of several hundred thousand lines. The
  // compiler reads it once and generates its code in parallel partitions when
  // linking, which takes a third of the time of one pass.
  const jobs = Math.max(1, Math.min(8, availableParallelism()));
  const units = [join(work, "app.c"), join(HERE, "module/guest.c"), join(HERE, "module/libc.c"), join(HERE, "tsn/tsn2_rt_console.c")];
  const objects = await Promise.all(units.map(async (source, index) => {
    const object = join(work, `${source.slice(source.lastIndexOf("/") + 1, -2)}.o`);
    const child = Bun.spawn([cc, ...flags, ...(index === 0 ? ["-flto", "-fno-fat-lto-objects"] : []), "-c", source, "-o", object], { stdout: "ignore", stderr: "pipe" });
    const errors = await new Response(child.stderr).text();
    if (await child.exited) throw new Error(`native: ${source} did not compile\n${errors.slice(0, 6000)}`);
    return object;
  }));
  const linked = join(work, "app.so");
  run([
    cc, ...code, `-flto=${jobs}`, "-flto-partition=balanced", "--param", "lto-partitions=32", "-nostdlib", "-shared", "-T", join(HERE, "module/link.ld"),
    "-Wl,-Bsymbolic,--gc-sections,--hash-style=sysv,-z,now,--no-warn-rwx-segments", ...objects, "-o", linked,
  ]);
  return encodeImage(readFileSync(linked));
}

/** The variant with its UI bundle as machine code beside the sections it has. */
export function withNative(variant: PocketPackageVariant, image: NativeImage): PocketPackageVariant {
  if (!variant.sections.some(({ kind }) => kind === POCKET_SECTION.js || kind === POCKET_SECTION.bytecode)) {
    throw new Error("native: the package has no bundle for hosts that cannot load machine code");
  }
  return { ...variant, sections: [...variant.sections.filter(({ kind }) => kind !== POCKET_SECTION.native), { kind: POCKET_SECTION.native, bytes: image.bytes }] };
}
