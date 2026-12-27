# pocket-shell CLI

`cli/pocket-shell.ts` compiles an application into a `.pocket` package. It
reads the app contract (`pocket.app.json`,
[docs/APP-CONTRACT.md](../docs/APP-CONTRACT.md)), resolves it against a host
contract into a build plan, runs PocketJS's compiler on the plan and encodes
the package ([docs/POCKET-PACKAGE.md](../docs/POCKET-PACKAGE.md)). **It runs on
Bun**, after `bun run setup` has initialized `vendor/pocketjs`. PocketJS has
no app contract and no `.pocket`: its own CLI compiles the `app` section of a
`pocket.host.config.ts` into a bundle (`.pkb`, PocketJS
`contracts/spec/bundle.ts`).

```sh
bun cli/pocket-shell.ts check   --manifest pocket.app.json --target psp
bun cli/pocket-shell.ts compile --manifest pocket.app.json --host-config pocket.host.config.ts --output dist/app.pocket
bun run pocket-shell compile …   # the root script, from the repository root
```

## check and compile

`check` runs the first five steps and prints the plan's hash. `compile` runs
all of them and writes one package with one variant.

| Step | Code |
| --- | --- |
| Select the host contract from `--target`, `POCKET_TARGET` or a host config | PocketJS `tools/profile-resolver.ts` |
| Read the app contract, validate it against the schema, load the `app.theme` module and the `icon` | `runtime/manifest/load.ts`, with PocketJS's validator `contracts/spec/json-schema.ts` |
| Resolve the build plan for the host contract | `runtime/manifest/resolve.ts` |
| Compare the framework runtime the application resolves with the one the compiler bundles | PocketJS `framework/compiler/runtime-packages.ts` |
| Type-check `app.entry` and the worker entry | PocketJS `framework/compiler/app-check.ts` |
| Write `<plan-dir>/<host id>/plan.json` | `cli/pocket-shell.ts` |
| Compile the plan into `<output>.js`, `<output>.pak` and, with `domains.worker`, `<output>.worker.js`; a Solid plan with `system.agent` gets the agent's overlay (`runtime/src/agent-layer.tsx`) as a system layer | PocketJS `tools/build.ts --plan=<plan.json> --project-root=<dir> --outdir=<dir>`, with `--layer=<module>` from `runtime/manifest/system-layers.ts`, then one for each `--layer <module>` the caller names: a product's own layer (a host that hands its pointer over as a contact turns it back into the frame's pointer there) |
| Check an applet's sources and bundle sizes | `runtime/package/applet-check.ts` |
| Assemble the variant's sections | `runtime/package/pocket-pack.ts` |
| Compile sections 6 and 9 when the host contract names `bytecode.engine` | `runtime/package/bytecode.ts`, PocketJS `tools/quickjs-bytecode.ts` |
| With `--native`, compile section 10 from the bundle | `native/build.ts` |
| Encode the `.pocket` file | `runtime/spec/pocket-package.ts` |

**The plan file is the interface to PocketJS's compiler.** The compiler
verifies the plan's checksum and host contract hash, then reads the entry,
framework, theme, features, raster density, tick rate and worker declaration
from it.

| Option | Default | Value |
| --- | --- | --- |
| `--manifest FILE` | `pocket.app.json` | The app contract, relative to the current directory. |
| `--target ID\|FILE` | `POCKET_TARGET`, then the one host contract of the host config | A PocketJS host id (`psp`, `vita`) or the path of a `pocket.host.json` (`devices/3ds/pocket.host.json` for the 3DS). With `--host-config`, the id of one of its host contracts. |
| `--host-config FILE` | Without `--target`, the nearest `pocket.host.config.ts` above the manifest | The host config whose host contract the application compiles against. A host config with several host contracts needs `--target`. |
| `--project-root DIR` | The manifest's directory | The directory `app.entry` and the worker entry are relative to, and the compiler's working directory. |
| `--outdir DIR` | `dist` | Compiler outputs, relative to the project root. |
| `--plan-dir DIR` | `.pocket` | The parent of `<host id>/plan.json`, relative to the project root. |
| `--output FILE` | `<outdir>/<app.output>.pocket` | The package, relative to the project root. |
| `--layer MODULE` | none | A system layer the compiler adds after the plan's own (`@pocketjs/framework/system-layers`), relative to the current directory; repeatable. |
| `--native` | off | Adds the UI as machine code of the device's processor ([native/README.md](../native/README.md)). The host contract is the Tab5's; tsn and ESP-IDF's compiler are installed. `--native=auto` leaves it out, with the reason on standard output, for a host or an application that cannot have it. |
| `--depfile FILE` | none | A Make depfile for the package, relative to the project root: the app contract, theme and icon, the host config and host contract, the type-checked modules, the compiler's inputs and the modules of this CLI. |
| `--compiler-receipt FILE` | none | An existing file added to the depfile's inputs. |

An option takes its value as `--name value` or `--name=value`. `check` reads
the first four options and `--native`, which it refuses as `compile` does.

**Exit code 0 means the command completed; 1 means it stopped**, with the
reason on standard error after `pocket-shell: `. A contract the host contract
refuses prints one line per diagnostic, `<code> <JSON pointer>: <message>`;
[docs/APP-CONTRACT.md](../docs/APP-CONTRACT.md#checking-an-app-contract)
lists the codes.

`--aot` and `--out DIR` are refused: AOT sources come from PocketJS's CLI,
`bun vendor/pocketjs/tools/pocket.ts compile --aot --out DIR`, which compiles
the `app` section of a `pocket.host.config.ts`, not an app contract.

## applet

`applet` compiles an applet's source as its author published it, for one
device: `check` and `compile` for a folder nobody set up. Pocket Hub runs it
when an applet is installed from source.

```sh
bun cli/pocket-shell.ts applet --source DIR --target tab5-home --output app.pocket
bun cli/pocket-shell.ts applet --root applets --source applets/hn --target 3ds-dev --output hn.pocket
```

| Option | Default | Value |
| --- | --- | --- |
| `--source DIR` | required | The applet's folder, with its `pocket.app.json`. |
| `--root DIR` | the applet's folder | The tree its imports stay in and `app.entry` is relative to. |
| `--target ID` | required | The id of a host contract under `devices/`, which a device gives in its link's `hello`. |
| `--output FILE` | required | The package, relative to the current directory. |
| `--work DIR` | `<source>/.pocket` | Compiler outputs and the plan. |
| `--no-native` | off | Leaves machine code out for a device that could run it. |

An applet does not bring its compiler: the one that fits a device is the
checkout its program was built from. `applet` links that checkout's PocketJS,
Runtime and Solid into `<root>/node_modules`, and itself at the path of every
submodule in `.gitmodules` that is Pocket Shell. **It writes into the source
tree**, so the caller gives a copy. It then runs `compile` with minified code
and `--native=auto`: machine code where the device loads it and the applet uses
nothing the device provides to QuickJS alone. A computer without tsn or the
RISC-V compiler gets an error that names what is missing, before the compile.

## Forwarded commands

Every command other than `check`, `compile` and `applet` runs
`vendor/pocketjs/tools/pocket.ts` with the same arguments, working directory,
environment and standard streams, and this CLI exits with that process's exit
code. PocketJS's commands at the pinned commit are `host export`, `host
fetch`, `build`, `pack`, `target`, `sdk`, `doctor`, `catalog`, `project` and
`status`. **`build` and `pack` take a compiled bundle, `--bundle FILE.pkb`,
and refuse `--pocket`**: a `.pocket` this CLI writes is not their input.
`runtime/package/bundle.ts` writes an admitted variant as a bundle, section
for section.

```sh
bun cli/pocket-shell.ts host export --config pocket.host.config.ts --out build/profile --depfile build/profile/pocket-profile.d
bun cli/pocket-shell.ts catalog --json
```

## Callers

- `bun run tab5` and `bun run psp` (`shells/3ds/scripts/tab5.ts`, `psp.ts`)
  compile each app with `compile --host-config`; `bun run psp` writes each
  admitted variant as a bundle (`runtime/package/bundle.ts`) for the PSP
  program to embed.
- The Tab5 firmware's CMake helpers
  (`devices/m5stack/programs/m5stack-tab5/components/pocket_system/project_include.cmake`)
  call `devices/m5stack/tools/pocket`, which runs this CLI:
  `pocket_shell_compile_app` runs `compile --manifest … --host-config …
  --depfile …` for the launcher and each bundled app into a `.pocket`, and
  `pocket_shell_embed_package` embeds a prebuilt `.pocket`. Both export the
  host contract through PocketJS's `pocketjs_profile_header` and check the
  package against it with `devices/m5stack/tools/embed-package.ts`. `bun run m5stack app build <pocket.app.json>`
  runs `compile` too.
- `bun run 3ds` does not start this CLI: `devices/3ds/build.ts` resolves the
  plan with `runtime/manifest`, runs PocketJS's compiler and encodes the
  package with the same modules.

## Package tools

```sh
bun runtime/package/pocket-pack.ts inspect app.pocket                    # variants, sections and sizes
bun runtime/package/pocket-pack.ts verify app.pocket                     # footer hash; each variant resolves from the embedded app contract to its embedded plan
bun runtime/package/pocket-pack.ts thin app.pocket --target 3ds-dev -o one.pocket
bun runtime/package/applet-check.ts pocket.app.json --project-root=<dir> # the applet rules outside a build
bun runtime/schema/generate.ts --check                                   # runtime/schema/pocket-2.json equals the schema in runtime/spec/pocket-manifest.ts
```
