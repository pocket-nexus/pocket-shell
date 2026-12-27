// SPDX-License-Identifier: GPL-3.0-or-later
// bun run zero [apps|program|install|shot|sim] [--host user@address] [--script "…"]
//   — Pocket Shell for the CardputerZero (a Raspberry Pi CM0) and its HDMI touch
// panel: the launcher and every applet the program's host contract admits
// (devices/cardputer-zero/pocket.host.json), and the program that runs them
// (devices/cardputer-zero/program).
//
//   apps     dist/zero/apps: apps.json and one bundle per app
//   program  dist/zero/application: the program and its systemd unit, built by
//            the board's target (devices/cardputer-zero/pocket.host.config.ts)
//   install  both, then /opt/pocketjs/pocket-shell-zero on the device, and the
//            unit started. --enable also starts it at boot
//   shot     asks the running program for the picture: dist/zero/shot.png
//   sim      runs the apps on this computer without a panel (program/src/shot.rs):
//            --script taps, and dist/zero/sim/<frame>.png per `shot`
//
// Without a command: apps and program. The device's address comes from --host or
// POCKET_ZERO_HOST; POCKET_ZERO_SSH_CONFIG names an ssh config file for it.

import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { admissionHost, describeRejection, selectVariant } from "../../../runtime/spec/admission.ts";
import { decodePocketPackage } from "../../../runtime/spec/pocket-package.ts";
import { readPocketManifest } from "../../../runtime/manifest/load.ts";
import type { ResolvedBuildPlan } from "../../../runtime/manifest/plan.ts";
import { shellRegistry } from "../../../runtime/manifest/registry.ts";
import { validateAndResolveBuildPlan } from "../../../runtime/manifest/resolve.ts";
import { bundleOfVariant } from "../../../runtime/package/bundle.ts";
import { hashPocketProfile } from "../../../vendor/pocketjs/framework/src/profile.ts";
import { POCKET_BINDING_GENERATION } from "../../../vendor/pocketjs/contracts/spec/binding-generation.ts";
import type { RuntimeBuildContext } from "../../../vendor/pocketjs/framework/src/host-config.ts";
import { exportProfile } from "../../../vendor/pocketjs/tools/profile-export.ts";
import { loadProfileDocument } from "../../../vendor/pocketjs/tools/profile-resolver.ts";
import { stageLinuxProject } from "../../../vendor/pocket-targets/kits/linux/adapter.ts";
import { zeroTarget } from "../../../devices/cardputer-zero/pocket.host.config.ts";
import { APPS, appContract, LAUNCHER, projectRoot } from "./apps.ts";
import { DIST_ZERO, PLAN_DIR_ZERO, POCKET_SHELL_CLI, ROOT, VENDOR } from "./paths.ts";

export const ZERO_DEVICE = resolve(ROOT, "devices/cardputer-zero");
export const ZERO_HOST_CONFIG = resolve(ZERO_DEVICE, "pocket.host.config.ts");
export const ZERO_HOST_CONTRACT = resolve(ZERO_DEVICE, "pocket.host.json");
const PROGRAM = resolve(ZERO_DEVICE, "program");
const OUTPUT = "pocket-shell-zero";
const APPS_DIR = resolve(DIST_ZERO, "apps");
const APPLICATION = resolve(DIST_ZERO, "application");
const CAPTURE = "/tmp/pocket-shell-zero.ppm";
/** App compiles at once. Each is a bun process with its own bundler. */
const JOBS = 3;

/** Applets whose service runs in Pocket Hub on a Mac. The Zero has no link to
 *  one, so the contract admits them and every request they make fails. */
const NEEDS_HUB = new Set(["discord", "homeassistant", "maps", "podcasts", "x", "youtube"]);

export const zeroProfile = () => loadProfileDocument(ZERO_HOST_CONTRACT);

/** `app`'s plan for the Zero, or the reasons it does not resolve. */
export function resolveZero(app: string): { plan: ResolvedBuildPlan } | { reasons: string } {
  const profile = zeroProfile();
  const resolution = validateAndResolveBuildPlan(readPocketManifest(appContract(app)).manifest, { target: profile.id }, shellRegistry(profile));
  if (!resolution.ok) return { reasons: resolution.diagnostics.map((item) => `${item.path || "/"}: ${item.message}`).join("; ") };
  return { plan: resolution.plan };
}

async function run(command: string[], options: { cwd?: string; env?: Record<string, string>; quiet?: boolean } = {}): Promise<string> {
  const child = Bun.spawn(command, {
    cwd: options.cwd ?? ROOT,
    env: { ...process.env, ...options.env },
    stdout: options.quiet ? "pipe" : "inherit",
    stderr: options.quiet ? "pipe" : "inherit",
  });
  const [stdout, stderr] = options.quiet ? await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]) : ["", ""];
  if ((await child.exited) !== 0) throw new Error(`pocket-shell zero: ${command.slice(0, 3).join(" ")} failed\n${stdout}${stderr}`);
  return stdout;
}

type Row = { output: string; id: string; title: string; version: string };

async function buildApp(app: string): Promise<Row | string> {
  if (NEEDS_HUB.has(app)) return "its service runs in Pocket Hub, and the Zero has no link to one";
  const resolved = resolveZero(app);
  if ("reasons" in resolved) return resolved.reasons;
  const { plan } = resolved;
  const output = resolve(DIST_ZERO, "packages", `${plan.app.output}.pocket`);
  await run(
    [
      process.execPath, POCKET_SHELL_CLI, "compile",
      "--manifest", appContract(app),
      "--project-root", projectRoot(app),
      "--host-config", ZERO_HOST_CONFIG,
      "--outdir", resolve(DIST_ZERO, "build", app),
      "--plan-dir", resolve(PLAN_DIR_ZERO, app),
      "--output", output,
    ],
    { cwd: projectRoot(app), quiet: true },
  );
  const profile = zeroProfile();
  const admission = selectVariant(decodePocketPackage(new Uint8Array(readFileSync(output))), admissionHost(profile, hashPocketProfile(profile)));
  if (!admission.ok) throw new Error(`pocket-shell zero: the Zero does not admit ${output}: ${describeRejection(admission)}`);
  writeFileSync(resolve(APPS_DIR, `${plan.app.output}.pkb`), bundleOfVariant(admission.variant));
  return { output: plan.app.output, id: plan.app.id, title: plan.app.title, version: plan.app.version };
}

export async function buildApps(): Promise<void> {
  for (const directory of ["packages", "apps"]) {
    rmSync(resolve(DIST_ZERO, directory), { recursive: true, force: true });
    mkdirSync(resolve(DIST_ZERO, directory), { recursive: true });
  }
  const built = new Map<string, Row | string>();
  const waiting = [...APPS];
  await Promise.all(
    Array.from({ length: JOBS }, async () => {
      for (let app = waiting.shift(); app; app = waiting.shift()) built.set(app, await buildApp(app));
    }),
  );
  const rows: Row[] = [];
  for (const app of APPS) {
    const row = built.get(app)!;
    if (typeof row !== "string") rows.push(row);
    else if (app === LAUNCHER) throw new Error(`pocket-shell zero: the launcher does not resolve: ${row}`);
    else console.log(`pocket-shell zero: ${app} left out (${row})`);
  }
  writeFileSync(resolve(APPS_DIR, "apps.json"), `${JSON.stringify({ apps: rows }, null, 2)}\n`);
  console.log(`pocket-shell zero: ${rows.map((row) => row.output).join(", ")} -> ${APPS_DIR}`);
}

/** The contract as the Rust module the program compiles in, and Cargo's environment. */
export function programEnvironment(directory: string): Record<string, string> {
  const profile = zeroProfile();
  const exported = exportProfile({ profile, profileHash: hashPocketProfile(profile), hostAbi: POCKET_BINDING_GENERATION, dependencies: [] }, resolve(directory, "profile"));
  return { POCKETJS_PROFILE_RS: exported.module };
}

/** The program's Cargo manifest for this computer: its tests, and `sim`. */
export const stageProgram = (directory: string) => resolve(stageLinuxProject({ outdir: directory, pocketjsRoot: VENDOR, program: { root: PROGRAM } }).projectDir, "Cargo.toml");

function buildContext(args: readonly string[]): RuntimeBuildContext {
  const profile = zeroProfile();
  const env = programEnvironment(DIST_ZERO);
  return {
    profile,
    profileHash: hashPocketProfile(profile),
    configDirectory: ZERO_DEVICE,
    appConfigDirectory: ZERO_DEVICE,
    outdir: DIST_ZERO,
    output: OUTPUT,
    args,
    env,
    toolchainPaths: {},
    run: async (command, options = {}) => void (await run([...command], { cwd: options.cwd, env: { ...env, ...options.env } })),
  };
}

function option(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
}
function device(): { host: string; config: string[] } {
  const host = option("--host") ?? process.env.POCKET_ZERO_HOST;
  if (!host) throw new Error("pocket-shell zero: name the device with --host user@address or POCKET_ZERO_HOST");
  const file = process.env.POCKET_ZERO_SSH_CONFIG;
  return { host, config: file ? ["-F", file] : [] };
}
const ssh = (command: string, quiet = false) => run(["ssh", ...device().config, "-o", "ConnectTimeout=20", device().host, command], { quiet });
const scp = (from: string[], to: string) => run(["scp", "-q", ...device().config, ...from, to], { quiet: true });

export async function buildProgram(): Promise<void> {
  // The program's own dependencies name vendor/pocketjs by this path.
  process.env.POCKETJS_ROOT = VENDOR;
  await zeroTarget.build.run!(buildContext([]));
  console.log(`pocket-shell zero: ${APPLICATION}`);
}

export async function install(): Promise<void> {
  const { host } = device();
  rmSync(resolve(APPLICATION, "apps"), { recursive: true, force: true });
  cpSync(APPS_DIR, resolve(APPLICATION, "apps"), { recursive: true });
  const file = process.env.POCKET_ZERO_SSH_CONFIG;
  await zeroTarget.build.deploy!(buildContext(["--host", host, ...(file ? ["--ssh-config", file] : []), ...(process.argv.includes("--enable") ? ["--enable"] : [])]));
}

/** A binary PPM (P6, 8-bit) as a PNG. */
export function pngOfPpm(ppm: Uint8Array): Uint8Array {
  const header = /^P6\n(\d+) (\d+)\n255\n/.exec(new TextDecoder("latin1").decode(ppm.subarray(0, 32)));
  if (!header) throw new Error("not a P6 picture");
  const [width, height] = [Number(header[1]), Number(header[2])];
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) rows.set(ppm.subarray(header[0].length + y * width * 3, header[0].length + (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
    return out;
  };
  const size = Buffer.alloc(13);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  size.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", size), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())]);
}

async function shot(): Promise<void> {
  await ssh(`rm -f ${CAPTURE}; systemctl kill -s USR1 ${OUTPUT}.service; for i in 1 2 3 4 5 6 7 8 9 10; do [ -f ${CAPTURE} ] && exit 0; sleep 0.2; done; exit 1`, true);
  const ppm = resolve(DIST_ZERO, "shot.ppm");
  await scp([`${device().host}:${CAPTURE}`], ppm);
  writeFileSync(resolve(DIST_ZERO, "shot.png"), pngOfPpm(readFileSync(ppm)));
  rmSync(ppm);
  console.log(`pocket-shell zero: ${resolve(DIST_ZERO, "shot.png")}`);
}

async function sim(): Promise<void> {
  const directory = resolve(DIST_ZERO, "sim");
  const host = resolve(DIST_ZERO, "host");
  rmSync(directory, { recursive: true, force: true });
  await run(
    ["cargo", "run", "--release", "--quiet", "--manifest-path", stageProgram(host), "--", "--apps", APPS_DIR, "--data", resolve(DIST_ZERO, "sim-data"), "--shot", directory, "--script", option("--script") ?? "90:shot"],
    { cwd: VENDOR, env: { ...programEnvironment(host), CARGO_TARGET_DIR: resolve(host, "target") } },
  );
  for (const name of readdirSync(directory).filter((name) => name.endsWith(".ppm"))) {
    writeFileSync(resolve(directory, name.replace(/ppm$/, "png")), pngOfPpm(readFileSync(resolve(directory, name))));
    rmSync(resolve(directory, name));
  }
  console.log(`pocket-shell zero: ${directory}`);
}

if (import.meta.main) {
  const command = process.argv[2]?.startsWith("--") ? undefined : process.argv[2];
  if (command === undefined || command === "apps" || command === "install") await buildApps();
  if (command === undefined || command === "program" || command === "install") await buildProgram();
  if (command === "install") await install();
  if (command === "shot") await shot();
  if (command === "sim") await sim();
  if (command !== undefined && !["apps", "program", "install", "shot", "sim"].includes(command)) {
    console.error(`pocket-shell zero: no command ${command}; apps, program, install, shot or sim`);
    process.exit(1);
  }
}
