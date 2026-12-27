// SPDX-License-Identifier: GPL-3.0-or-later
// cli/applet.ts — `pocket-shell applet`: an applet's source, as its author
// published it, to a package for one device (docs/APPLETS.md, "Installing from
// source"). Pocket Hub runs it for `pocket-hub applet install`.
//
//   bun cli/pocket-shell.ts applet --source DIR --target tab5-home --output app.pocket
//
// An applet does not bring its compiler. The one that fits is the checkout the
// device's program was built from, which is this one, and it holds the host
// contracts of the devices it builds. So the caller names a device's target
// and a folder, and this program does what a repository's own setup does:
//
//   1. the host contract whose id is the target (`devices/**/pocket.host.json`);
//   2. links to this checkout's runtime, PocketJS and Solid in the source
//      tree's `node_modules`, which imports find by walking up. One copy of
//      Solid serves the framework and the applet. A submodule of the tree that
//      is Pocket Shell becomes a link to this checkout too;
//   3. `compile`, with machine code where the device and the applet allow it.
//
// `--root` is the tree the applet's imports stay in and `app.entry` is relative
// to: a repository of several applets, where `--source` is one's folder. It is
// the applet's folder without the option. The tree is written to: the caller
// gives a copy.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

export class UsageError extends Error {}

const ROOT = resolve(import.meta.dir, "..");
const POCKETJS = join(ROOT, "vendor/pocketjs");

/** What an applet imports without declaring it, and where this checkout has it. */
const RUNTIME: ReadonlyMap<string, string> = new Map([
  ["@pocketjs/framework", POCKETJS],
  ["@pocket-shell/runtime", join(ROOT, "runtime")],
  ...["solid-js", "bun-types", "typescript", "@types/bun", "@napi-rs/canvas", "opentype.js"].map(
    (name) => [name, join(POCKETJS, "node_modules", name)] as const,
  ),
]);

/** The host contracts of the devices this checkout builds, by id. */
export function hostContracts(): Map<string, string> {
  const contracts = new Map<string, string>();
  const files = new Bun.Glob("devices/**/pocket.host.json").scanSync({ cwd: ROOT, followSymlinks: false });
  for (const file of [...files].filter((file) => !file.includes("node_modules/")).sort()) {
    const path = join(ROOT, file);
    contracts.set((JSON.parse(readFileSync(path, "utf8")) as { id: string }).id, path);
  }
  return contracts;
}

/** The submodules of `root` that are Pocket Shell, by their paths. */
function shellSubmodules(root: string): string[] {
  const file = join(root, ".gitmodules");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split(/^\s*\[submodule /m).slice(1).flatMap((section) => {
    const value = (key: string) => section.match(new RegExp(`^\\s*${key}\\s*=\\s*(.+?)\\s*$`, "m"))?.[1];
    const path = value("path");
    return path && /[/:]pocket-nexus\/pocket-shell(\.git)?$/.test(value("url") ?? "") ? [path] : [];
  });
}

/** Links this checkout into the source tree, in place of what is there. */
export function linkRuntime(root: string): void {
  for (const path of shellSubmodules(root)) {
    const link = resolve(root, path);
    if (relative(root, link).startsWith("..")) throw new Error(`.gitmodules names ${path}, outside the source`);
    mkdirSync(dirname(link), { recursive: true });
    rmSync(link, { recursive: true, force: true });
    symlinkSync(ROOT, link, "dir");
  }
  for (const [name, target] of RUNTIME) {
    if (!existsSync(target)) throw new Error(`${target} is missing: run \`bun run setup\` in ${ROOT}`);
    const link = join(root, "node_modules", name);
    mkdirSync(dirname(link), { recursive: true });
    rmSync(link, { recursive: true, force: true });
    symlinkSync(target, link, "dir");
  }
}

export async function compileApplet(argv: string[]): Promise<void> {
  let options;
  try {
    options = parseArgs({
      args: argv,
      options: {
        source: { type: "string" }, root: { type: "string" }, target: { type: "string" },
        output: { type: "string" }, work: { type: "string" }, "no-native": { type: "boolean", default: false },
      },
    }).values;
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { target, output } = options;
  if (!options.source || !target || !output) throw new UsageError("applet requires --source, --target and --output");
  if (!existsSync(options.source)) throw new UsageError(`no folder ${options.source}`);
  const source = realpathSync(options.source);
  const root = options.root ? realpathSync(options.root) : source;
  const within = relative(root, source);
  if (within.startsWith("..") || isAbsolute(within)) throw new UsageError(`--source is not inside --root ${root}`);
  const manifest = join(source, "pocket.app.json");
  if (!existsSync(manifest)) throw new Error(`${options.source} is not an applet: it has no pocket.app.json`);
  const contracts = hostContracts();
  const contract = contracts.get(target);
  if (!contract) throw new Error(`no device here has the target ${target}; the targets are ${[...contracts.keys()].sort().join(", ")}`);

  linkRuntime(root);
  const work = resolve(options.work ?? join(source, ".pocket"));
  const child = Bun.spawn([
    process.execPath, join(ROOT, "cli/pocket-shell.ts"), "compile", "--manifest", manifest, "--project-root", root,
    "--target", contract, "--outdir", join(work, "build"), "--plan-dir", join(work, "plan"), "--output", resolve(output),
    ...(options["no-native"] ? [] : ["--native=auto"]),
    // An installed applet is a release build: without names and white space.
  ], { cwd: root, env: { ...process.env, POCKETJS_MINIFY: "1" }, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  const status = await child.exited;
  if (status !== 0 || child.signalCode) process.exit(status || 1);
}
