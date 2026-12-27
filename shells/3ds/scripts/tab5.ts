// SPDX-License-Identifier: GPL-3.0-or-later
// bun run tab5 [app…] — build packages for the M5Stack Tab5 (ESP-IDF).
//
// The Tab5 program (devices/m5stack/programs/m5stack-tab5) compiles this
// launcher from shells/3ds/shell into its firmware and installs the applets
// from the linked Mac, like the 3DS; a package built here replaces the one it
// compiles in a firmware built with -DPOCKETJS_TAB5_SHELL_PACKAGE=<package.pocket>. Every
// package compiles against that program's host config (pocket.host.config.ts,
// which names its host contract pocket.host.json, host id tab5-home), and a
// package the host contract does not admit is an error: the check is
// runtime/spec/admission.ts (the rules the firmware's engine applies), so a
// package written here installs on that firmware. Each package is compiled
// by this repository's CLI (cli/pocket-shell.ts compile). The firmware tree
// is devices/m5stack; POCKET_M5_ROOT, relative to this repository's root,
// names another one. Outputs go to dist/tab5.
//
//   bun run tab5            -> every app: the launcher, and the applets of
//                              the pocket-nexus/applets checkout when there
//                              is one (scripts/apps.ts)
//   bun run tab5 shell hn   -> the named apps
//   bun run tab5 --native hn
//                           -> with the UI as machine code too, compiled on
//                              this machine from the app's source
//                              (native/README.md)

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { admissionHost, describeRejection, selectVariant, type VariantSelection } from "../../../runtime/spec/admission.ts";
import { decodePocketPackage } from "../../../runtime/spec/pocket-package.ts";
import { hashPocketProfile, readPocketProfile } from "../../../vendor/pocketjs/framework/src/profile.ts";
import { APPS, appContract, isShellApp, projectRoot, unknownApp } from "./apps.ts";
import { DIST_TAB5, PLAN_DIR_TAB5 as PLAN_DIR, POCKET_SHELL_CLI, ROOT } from "./paths.ts";

export const POCKET_M5_ROOT = resolve(ROOT, process.env.POCKET_M5_ROOT ?? "devices/m5stack");
export const TAB5_PROGRAM = resolve(POCKET_M5_ROOT, "programs/m5stack-tab5");
export const TAB5_HOST_CONFIG = resolve(TAB5_PROGRAM, "pocket.host.config.ts");
export const TAB5_HOST_CONTRACT = resolve(TAB5_PROGRAM, "pocket.host.json");

/** Whether the Tab5 host contract admits the package at `path`, and which
 *  variant: the same selection the firmware makes when it opens the file. */
export function tab5Admission(path: string): VariantSelection {
  const profile = readPocketProfile(TAB5_HOST_CONTRACT);
  return selectVariant(decodePocketPackage(new Uint8Array(readFileSync(path))), admissionHost(profile, hashPocketProfile(profile)));
}

/** Build `app` into dist/tab5/<output>.pocket, check that the Tab5 admits
 *  it, and return its path. `native` adds the UI as machine code. */
export async function buildTab5(app: string, options: { readonly native?: boolean } = {}): Promise<string> {
  for (const file of [TAB5_HOST_CONFIG, TAB5_HOST_CONTRACT]) {
    if (!existsSync(file)) {
      throw new Error(`pocket-shell tab5: no Tab5 firmware tree at ${POCKET_M5_ROOT} (POCKET_M5_ROOT, default devices/m5stack); it holds ${file}`);
    }
  }
  const manifestPath = appContract(app);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { app: { output: string } };
  mkdirSync(DIST_TAB5, { recursive: true });
  const output = resolve(DIST_TAB5, `${manifest.app.output}.pocket`);
  const child = Bun.spawn(
    [
      process.execPath,
      POCKET_SHELL_CLI,
      "compile",
      "--manifest",
      manifestPath,
      "--project-root",
      projectRoot(app),
      "--host-config",
      TAB5_HOST_CONFIG,
      "--outdir",
      resolve(DIST_TAB5, "build"),
      "--plan-dir",
      PLAN_DIR,
      "--output",
      output,
      ...(options.native ? ["--native"] : []),
    ],
    { cwd: projectRoot(app), stdout: "inherit", stderr: "inherit" },
  );
  if ((await child.exited) !== 0) throw new Error(`pocket-shell tab5: building ${app} failed`);
  const admission = tab5Admission(output);
  if (!admission.ok) throw new Error(`pocket-shell tab5: the Tab5 does not admit ${output}: ${describeRejection(admission)}`);
  console.log(`pocket-shell: ${output} (admitted by ${admission.variant.target}, ${admission.timing.tickHz} Hz at ${admission.timing.cadenceHz} Hz)`);
  return output;
}

if (import.meta.main) {
  const native = process.argv.includes("--native");
  const named = process.argv.slice(2).filter((argument) => argument !== "--native");
  for (const app of named) if (!isShellApp(app)) unknownApp("tab5", app);
  // Every app is built and checked; the failures are listed together.
  const failed: string[] = [];
  for (const app of named.length > 0 ? named : APPS) {
    try {
      await buildTab5(app, { native });
    } catch (error) {
      failed.push(error instanceof Error ? error.message : String(error));
    }
  }
  for (const message of failed) console.error(message);
  if (failed.length > 0) process.exit(1);
}
