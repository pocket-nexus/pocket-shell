# Machine code for an application's UI

`pocket-shell compile --native` adds the UI of an application to its
`.pocket` package as machine code: section 10, for the RISC-V cores of the
M5Stack Tab5 (ESP32-P4). The device loads the section into PSRAM and runs it in
place of the QuickJS bytecode, which stays in the package. An application is
still a file on the card: installing one or a new version of it needs no
firmware update.

```sh
bun run tab5 --native hn                       # an applet, into dist/tab5
bun cli/pocket-shell.ts compile --manifest pocket.app.json --native \
  --host-config devices/m5stack/programs/m5stack-tab5/pocket.host.config.ts
```

**The computer compiles, never the device.** The build needs tsn 0.5.2
(`TSN_BIN`, `TSN_HOME`, else `~/.local/bin/tsn` and `~/.tsn`) and
`riscv32-esp-elf-gcc` as ESP-IDF 6.2 installs it (`POCKET_NATIVE_CC`, the
`PATH`, else `~/.espressif`). It runs on the files on this computer; tsn's
telemetry is switched off.

## What the build does

| Step | Code |
| --- | --- |
| Refuse a host that loads no machine code, an application of another framework than Solid, and one that uses a capability of `realm.h` | `build.ts` |
| Hide the names tsn's Node library puts on the global object, which a QuickJS guest lacks | `build.ts`, `bundleText` |
| Put `module/prelude.ts` in front of the compiled UI bundle: `ui`, the asset pack and the worker's channels as the bundle expects them on `globalThis` | `build.ts` |
| Translate the text to C | `tsn build` |
| Make the C a unit of a module: its `main` becomes a function that returns, and the cells of a closure become 64-bit words | `build.ts`, `moduleUnit` |
| Compile it with tsn's runtime (`tsn/`), the glue to PocketJS (`module/guest.c`) and the few C library functions a module has to itself (`module/libc.c`), position independent, `-Os` | ESP-IDF's GCC |
| Link one block at address 0: code and constants, writable data, zeroed memory | `module/link.ld` |
| Write the block, its relocations and its imports as an image | `image.ts` |

The build stops with a list when the module needs something the device does not
give it: an import that `exports.h` does not name, or a relocation the loader
does not apply.

## The image

`abi.h` defines the image and the record the program calls the module
through. The image names every function it imports; `exports.h` lists the ones
a program gives: PocketJS's `pocket_runtime_op`, the loader's memory, log and
clock, and parts of the C library, the mathematics library and the compiler's
helpers. Binding goes by name, so an image does not depend on the addresses of
one firmware build. **Entries are added to `exports.h`, never removed, within
one `POCKET_NATIVE_VERSION`.** A change of the header, the record or the
meaning of an imported function raises the version.

The Tab5's loader is
[`pocket_guest_native`](../devices/m5stack/platforms/esp-idf/pocket_guest_native/README.md).
It reads the bytecode instead, and logs why, when:

- the image has another version or instruction set, or is damaged;
- the image imports a function the firmware does not have, as one compiled for
  a newer firmware may;
- the application's plan has a capability of `realm.h`, which the program
  provides through objects in a QuickJS realm (`fs`, `media`, the camera).

The application's worker domain runs in QuickJS either way.

## tsn on a 32-bit machine

tsn's runtime is written for 64-bit computers with an operating system.
`tsn/tsn-0.5.2.patch` applies to a copy of tsn's own headers (`rt/`), and
`tsn/tsn2_console_host.h` answers for the files, processes and sockets that are
absent. The patch started as the one of ThreeRT's PlayStation 3 port, a console
with 64-bit pointers. What 32-bit pointers changed:

- The collector looks for pointers in the stack, in static data and in its
  temporary roots at every 4 bytes. At every 8 it missed half of them.
- An object that holds plain pointers is scanned as pairs of 4-byte words,
  each of which may be one.
- A closure's cells are 64-bit words. A captured number does not fit a pointer.
- The largest byte array is 256 MiB; the limit of 4 GiB was 0 in a 32-bit
  `size_t`.

The collector moves objects: a nursery of 768 KiB inside a 1 MiB block and an
old generation of 8 MiB, collected when it has grown past 3 MiB
(`module/libc.c`).

## Measurements

Lody 0.1.0 (a UI bundle of 304 KB) on one Tab5, the same firmware and the same
data for both, scrolling the list without pause beside an open session:

| | Bytecode | Machine code |
| --- | --- | --- |
| Frames per second | 21.5 | 29 |
| Frame, average | 46 ms | 34 ms |
| of which the UI's code | 17.6 to 18.5 ms | 6.2 to 6.7 ms |
| Boot | 870 to 880 ms | 395 to 399 ms |
| Package | 668 KiB | 4,803 KiB |
| PSRAM the UI holds | not measured | 4.1 MiB of image, 11.7 MiB of heap |

The Tab5's cadence is 30 Hz, so a frame has 33 ms; without an open session it
takes 26 to 28 ms and every one is on time. The rest of a frame, about 28 ms
here, is layout and drawing, which machine code does not change. A minor
collection takes about 12 ms and a major one 77 to 137 ms, in one frame. The
build adds 19 s (Apple M3 Max, 8 jobs).

## Applications

Of the applets in pocket-nexus/applets on 2026-12-27, seven compile: Discord,
GitHub, Hacker News, Home Assistant, Maps, Weather and X (images of 2.3 to
3.4 MiB). YouTube, Podcasts, Notes, Camera and Photos use a capability of
`realm.h` and are refused. The seven ran in an emulator on their sample data
beside the bundle in PocketJS's simulator, two random sessions of 2,000 frames
each. Five made the same operations. GitHub and Maps differed where they show
the text of an engine's own error, and Maps in the last digits of a latitude.
Only Lody has run on a device.

## Limits

- The text of an engine's error (`TypeError`, a JSON syntax error) is tsn's,
  not QuickJS's.
- The launcher runs as bytecode: it installs, pairs and joins networks through
  objects of its realm.
- One native UI is loaded at a time, the running application's.
- Nothing signs an image. A device runs the machine code of any package its
  paired computer installs, with the rights of the firmware. Packages with a
  native section are therefore built for one's own device and not published
  ([docs/APPLETS.md](../docs/APPLETS.md#source-and-machine-code)).
