// SPDX-License-Identifier: GPL-3.0-or-later
// devices/cardputer-zero/test/host.test.ts — the CardputerZero program's own
// tests (../program: app switching, the home ball, the store service, nmcli's
// rows), built for this machine with the exported contract.

import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { programEnvironment, stageProgram } from "../../../shells/3ds/scripts/zero.ts";
import { STABLE_RUST_TOOLCHAIN } from "../../../vendor/pocketjs/tools/build/toolchains/rust.ts";

/** Scratch below the repository's ignored .pocket-build. */
const VALIDATION = resolve(import.meta.dir, "../../../.pocket-build/validation/cardputer-zero-host-test");
const cargo = Bun.which("cargo");

test.skipIf(!cargo)("the program passes its host tests", () => {
  const result = Bun.spawnSync([cargo!, `+${STABLE_RUST_TOOLCHAIN}`, "test", "--manifest-path", stageProgram(VALIDATION)], {
    env: { ...process.env, ...programEnvironment(VALIDATION), CARGO_TARGET_DIR: resolve(VALIDATION, "target") },
    stdout: "pipe", stderr: "pipe",
  });
  const output = result.stdout.toString() + result.stderr.toString();
  expect(result.success, output).toBe(true);
  expect(output).toMatch(/test result: ok\. [1-9]\d* passed/);
}, 600_000);
