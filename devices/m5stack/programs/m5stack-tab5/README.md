# M5Stack Tab5

Firmware for the M5Stack Tab5: an ESP32-P4 with a 720x1280 MIPI-DSI panel,
a GT911 touch controller and an ESP32-C6 Wi-Fi coprocessor. The program
composes the runtime with `pocket_guest_quickjs`, two `pocket_render_esp_ppa`
renderers split across the cores (`pocketjs_esp32p4_ppa_lanes`), the
`pocket_display_esp_dpi` output and `pocket_runner`. Those components and the
IDF archive come from `vendor/pocketjs`, and the portable host services from
`devices/services`; the program, its components and its host contract live
here.

The program was imported from pocket-nexus/pocketjs#616 (`df0d434a`), whose
platform and engine changes reached pocketjs `main` through
pocket-nexus/pocketjs#617.

| Host contract | Launcher | Picture |
| --- | --- | --- |
| `tab5-home` (`pocket.host.json`, through `pocket.host.config.ts`) | Pocket Shell from `shells/3ds/shell` | the auxiliary surface, 640x360 at raster density 2, turned: one raster pixel is one panel pixel |

`pocket.host.json` (format `pocket-host/2`) states the facts: one cadence,
30 Hz; a 400x240 primary viewport and the 640x360 auxiliary surface, both
`native` at raster density 2; animation class `repaint`; the capabilities;
and a worker table of one `http`, one `mqtt`, two `i2c` and one `uart` node, the nodes
`main.c` gives every app's worker domain.

**An application whose package has a native section runs its UI as machine
code** (section 10, [native/README.md](../../../../native/README.md)): `boot_app`
loads the image with `pocket_guest_native` in place of the QuickJS guest, gives
the section's part of the package's PSRAM copy back, and logs `booted native
code`. When the image does not fit this firmware, or the application uses a
capability of `native/realm.h`, it logs the reason and runs the bytecode. With
a native guest running, the log of every five seconds adds the image, the heap
and the collections. A package the `apps` partition has no pages for stays a
file where the install staged it, on the microSD card when one is in the slot.

The firmware is a launcher console: `components/pocket_system`
keeps the installed packages on the 1.9 MiB `apps` flash partition, read in
place through one mapping, and the launcher's cached facts, each app's
`data.fs` tree and an install that is staged in a file on the microSD card (SDSPI; the
`storage` flash partition without a card); it also keeps the Pocket Link 2
client to a paired Hub, the Wi-Fi radio on the ESP32-C6 (esp_hosted) and the
wall clock from SNTP. The build compiles Pocket Shell
(`shells/3ds/shell`, project root `shells/3ds`; it imports the kit from
`ui/` at the repository root, and its `shell/art/icons` is a link to
`ui/art/icons`)
with `pocket.host.config.ts`, embeds it as the
launcher and boots one runtime per app; SELECT from the home control returns
to the launcher. The build also compiles the apps that
`POCKETJS_TAB5_BUNDLED_APPS` lists (default
`apps/tab5-demo;apps/unit-swap`)
and embeds them; `pocketjs_system_start` admits each once and serves it from
flash as an installed app, so a bundled app is never copied to the card or
into PSRAM. `POCKETJS_TAB5_BUNDLED_PACKAGES` lists prebuilt packages
(`.pocket` files the host contract admits, such as the applets that
`bun run tab5` at the repository root builds) that are embedded and served
the same way.
`-DPOCKETJS_TAB5_SHELL_PACKAGE=<package.pocket>` embeds a package
the host contract admits in place of Pocket Shell. The primary surface is
drawn into one 16-row PSRAM strip that nothing reads.

**The device holds one font for every app.** `components/pocket_fonts` maps the
`fonts` partition and gives its pack to each runtime as the system font
(docs/SYSTEM-FONT.md in pocketjs): any character of GB 2312, Latin, Greek and
Cyrillic, common signs and emoji (in the text's colour) are drawn in the first
frame that shows them, with no Hub and no network. The build bakes the pack
with `tools/system-font.ts`, which fetches the Noto fonts once and checks
their hashes; `-DPOCKET_FONT_PACK=<file>` flashes
another. A character outside the pack comes from `/fonts/extension.pack` on
the microSD card, read by a task on core 1 (`bun tools/system-font.ts
extension.pack --extension` bakes it: every character the fonts draw); a
text that waits for one keeps its room and is drawn whole. Without that file
the character is a box.

**Every package the firmware boots is a `.pocket` (format 2)**, the
container pocket-hub, the applet store and published packages carry; the
firmware does not boot PocketJS bundles (`.pkb`). `components/pocket_system`
verifies a package with the `.pocket` reader of `devices/services`
(`pocket_container.c`: layout, footer hash, every variant's payload hash),
then offers its variants to PocketJS's admission
(`pocket_idf_package_open_source`, the IDF archive), the variants compiled
against the host's profile hash first, then file order. Each offer is a
package source whose `sections` callback states that variant's plan, code,
asset pack and worker sections; admission checks them against the exported
host facts (`pocket_profile.facts`) and the first variant admitted is the
app's. This runs once at start for the embedded packages and the `apps`
partition, and at each load for a package read from the card. The runtime
boots the same source: `take` hands it the container in place, without a
copy, and with stated sections it reads the variant at those offsets and
checks no container hash. `pocket_runner` ticks at the cadence the runtime
reports for it. `components/pocket_camera` serves
`globalThis.camera` (the SC202CS on MIPI-CSI: a 320x240 preview at 15 fps,
QR decoding, JPEG stills on the card) and `components/pocket_media` serves
`globalThis.media` (the companion's stream on the ES8388 speaker) to a guest
whose plan declares those capabilities. The camera's capture task runs on
core 1 and opens the video device from a task on core 0: the CSI controller
takes a DW-GDMA channel interrupt, and the DPI panel holds the DW-GDMA source
on core 0 (a shared source routes to one core).

`components/pocket_audio` owns both codecs on one I2S port at 44.1 kHz and
serves `globalThis.audio` (`audio.pcm` streams mixed on the ES8388,
`audio.capture` inputs from the ES7210: the two microphones, a headset
microphone and the speaker loopback); the media stream plays through its
mixer. `components/pocket_device` serves `globalThis.device`
(`system.device`): backlight, speaker level, SoC temperature, the power rails
and plug detection on the two PI4IOE5V6408 IO expanders, 22 free header pins,
the card's directory listing and power off. At boot it sets the rails as
M5Stack's vendor firmware does (battery and QC charging, USB-A 5V and EXT 5V
on, the internal antenna) and starts the USB host that detects USB-A devices.
The codecs and the USB host install from a task on core 1, so their
interrupts are core 1's. The panel is read from the touch controller
(ST7121, ST7123 or ILI9881C). `globalThis.wifi` also serves an open access
point beside the station connection (APSTA), with an HTTP page at
192.168.4.1.

A UI realm has no network module. An app whose package carries a worker
domain (`domains.worker`, package section 8, or section 9 as bytecode) gets
its own worker runtime (`pocket_worker_esp`) with five nodes:

| Node | Kind | Driver |
| --- | --- | --- |
| `http` | `http` | `pocket_http_esp`: HTTP and HTTPS the Tab5 makes over Wi-Fi (ESP certificate bundle, mbedTLS buffers in PSRAM, certificate dates checked against the SNTP clock) |
| `mqtt` | `mqtt` | `pocket_mqtt_esp`: three MQTT 3.1.1 and 5.0 sessions over TCP, TLS, WebSocket and secure WebSocket (esp-mqtt from `espressif/mqtt` 1.1.0; buffers, task stacks and outbox in PSRAM; client tasks on core 1) |
| `sys` | `i2c` | `pocket_io_esp` on the BSP's system bus (G31 SDA, G32 SCL, 400 kHz): any address, shared with the board's drivers |
| `porta` | `i2c` | `pocket_io_esp` software bus on Port A (G53 SDA, G54 SCL, 100 kHz), both hardware controllers being taken |
| `rs485` | `uart` | `pocket_io_esp` on UART1 (TX G20, RX G21) in RS485 half duplex, driver enable on G34 |

The worker starts before the realm evaluates, its channels mirror into the
realm once per frame (`before_tick`), and it stops before the realm and the
package bytes are released. Its QuickJS heap (1 MiB) and its 24 KiB task
stack are in PSRAM; it runs on core 1 at priority 3, below the render lane,
the I2C executors at 4, and the two HTTP request tasks and the MQTT control
and client tasks at 2. An app whose
worker fails returns to the launcher with the failure shown. The `tab5-home`
host contract lists `runtime.worker`, `net.http`, `net.mqtt`, `io.i2c`, `io.uart`,
`audio.pcm`, `audio.capture` and `system.device`.
`pocket_worker_esp` requires ESP-IDF 6.2.x. `apps/unit-swap` drives one Port A
unit at a time (ENV III, RFID 2, Ultrasonic I2C) and switches drivers when the
unit changes. `apps/tab5-demo` exercises the I2C and UART nodes and the other
services; no bundled app requires `net.http` or `net.mqtt`.

A picture smaller than the screen sits between two equal black margins. The
display moves retained pixels for content that only scrolled
(`POCKET_DISPLAY_RETAINED_MOVE`): the runtime's damage planner finds those
moves, the DMA2D copies them from the framebuffer on screen into the other
while the renderers draw the rest (`POCKET_DISPLAY_SHOWN_COPY`). Each strip
holds a multiple of the rows that span whole 128-byte cache lines, and a
turned strip a multiple of 8 raster rows besides.

The panel scans one of two framebuffers (3.7 MB of PSRAM together) and
refreshes 57.8 times a second (a 70 MHz pixel clock over 802x1510). A drawn
frame is shown at the next refresh, and the frame after it starts drawing when
the panel has let go of the old framebuffer. The runner starts 30 frames a
second. Measured on a Tab5 with an ST7121 panel: the Lody applet, compiled
ahead of time, scrolls a transcript over 640x260 points at 30 frames a second
with 32 ms a frame, the wait for the panel included.

The launcher paints a 56-px translucent ball at the right edge of the
picture, halfway down, as two ARGB8888 faces (resting and pressed) in PSRAM
and hands the display the current face as its overlay
(`pocket_display_esp_dpi_set_overlay`), so the ball stays on the framebuffer
wherever the picture changes under it. A touch that lands on the ball never
reaches the guest, however far it travels. A tap (lifted within ten polls,
under 6 logical px of travel) sends one tick of SELECT to Pocket Shell, and
from an app it summons the launcher instead (`pocketjs_system_summon`); a
finger that moves at once drags the ball anywhere inside the picture; a
finger that rests longer and then travels 24 px makes a gesture, logged by
its direction (`ball gesture: up`) where an effect attaches later.

The Tab5 keyboard (M5Stack A164, `tab5_keyboard.c`) answers at I2C address
0x6D on Ext.Port1 (SDA GPIO 0, SCL GPIO 1, the program's second I2C bus).
The input source declares the TEXT class with or without a keyboard, so the
host contract's `input.text` holds and the firmware boots without one. The
program probes the bus for a keyboard at boot and every two seconds while
none answers, and lets one go after three polls it does not answer, so the
keyboard plugs in and out without a reboot. Each poll drains the keyboard's
character events into `pocket_text_event` records, a character as a commit
and a named key as a down and up pair named as `KeyboardEvent.key` names it
(`Enter`, `Backspace`, `ArrowLeft`). The keyboard keeps its own Sym and Aa
layers. Its
firmware 1 reports Ctrl in every event once the key was pressed and never
clears it, so the program reads no modifier from it; `Control+z` waits for
a firmware that releases the key.

The runner's task and the application task that boots the runtime each hold
a 192 KB stack in PSRAM (`task_stack_caps`), with the QuickJS stack limit at
144 KB: evaluating a deep Solid tree throws a RangeError before it reaches
the task's guard page.

From the repository root, after `bun run setup`:

```sh
cd devices/m5stack/programs/m5stack-tab5
idf.py -p /dev/cu.usbmodem1201 build flash monitor
```

Builds run the repository's CLI (`cli/pocket-shell.ts`) through `tools/pocket`
(`POCKETJS_CLI`): `pocket_shell_compile_app` in
`components/pocket_system/project_include.cmake` compiles Pocket Shell and
each bundled app with `compile --manifest --host-config --depfile` into a
`.pocket` in the build directory, so an edit to an app's sources, its
`pocket.app.json` or the host config compiles that app again, and
`pocket_shell_embed_package` takes a prebuilt `.pocket`. Both check the
package against the exported host contract with `tools/embed-package.ts`,
which fails the build for a package the firmware would refuse, and link it
into `.rodata` as `pocketjs_package_<name>`. PocketJS's
`pocketjs_profile_header` exports `pocket_profile.h` through the same CLI
(`host export`). With `POCKETJS_RUST_FROM_SOURCE=ON` (the default here),
builds need a Rust toolchain with the `riscv32imafc-unknown-none-elf` target
and run Cargo through `tools/cargo` (`POCKETJS_CARGO`), which compiles
PocketJS's software rasterizer at opt-level 2 in one codegen unit; at
PocketJS's own settings the image is 34 KiB larger than its partition. The
image with Pocket Shell and the two bundled apps is 7.9 MiB of the 8 MiB
`factory` partition. `-DPOCKETJS_TAB5_BUNDLED_APPS=` builds without
them. `partitions.csv` lays the 16 MiB flash out as `nvs`, `phy_init`, the
8 MiB `factory` app, the 5.5 MiB `fonts` partition at 0x810000 (the system
font, below), the 1.9 MiB `apps` data partition at 0xD90000 (installed
packages, 64 KiB pages) and the 512 KiB `storage` partition at 0xF80000,
which holds LittleFS. **A device with an earlier layout installs its apps
again**: `apps` and `storage` moved, and the first boot formats both. Apps and
app data on the microSD card stay, and `package.pocket` files on the card move
into `apps` while it has pages for them. An install
programs flash for a few seconds, during which the launcher does not
draw. The log reports the frame rate every five seconds.

`pocket.host.json` names `esp-idf-quickjs-ng-0.14.0` under `bytecode.engine`,
the QuickJS-NG build the `espressif/quickjs-ng` 0.14.0 component is, so the
CLI compiles every app it builds for this contract into bytecode sections (6
for the UI bundle, 9 for the worker bundle) and, as `bytecode.source` is
`drop`, leaves the source sections out: with the source kept beside the
bytecode the image is 8.15 MiB and does not fit `factory`. The compiler is
built on the build host from the component's own `quickjs-ng` sources
(`POCKETJS_QUICKJS_SOURCE`, set by `pocket_shell_compile_app` to
`managed_components/espressif__quickjs-ng/quickjs-ng`). The guest and the
worker read those objects instead of parsing source, which drops the
parser's peak and the function source text QuickJS otherwise keeps. A
package from another contract that carries both runs its source when its
bytecode names another engine (docs/PLATFORM.md in pocketjs, "Bytecode");
a package built for this contract has no source to fall back to, so a
bytecode that fails to load fails the app, and removing `bytecode` from the
contract builds source-only packages again.

The baked font atlases of a package stay in the package as well: the
runtime reads their coverage cells from flash where the package is, so the
100 KiB to 900 KiB of glyphs an app carries no longer occupy PSRAM. Its
images are decoded into PSRAM when a frame first draws them, and the
runtime keeps at most `TAB5_TEXTURE_BUDGET` (2 MiB) of them past a frame:
beyond that, a frame releases the least recently drawn ones the previous
frame did not draw, and decodes them from flash again when a frame draws
them.

The applets install from a paired Hub's catalog over Pocket Link 2
(`components/pocket_system`, "Pocket Link": a Hub writes the pairing onto
the microSD card), and an app installs from an install QR code that Pocket
Shell scans (`components/pocket_system`, "Installs from a code"). An applet compiled with
`--host-config programs/m5stack-tab5/pocket.host.config.ts` by a pocketjs at
or after pocket-nexus/pocketjs#631 installs here. `bun run tab5` at the
repository root and pocket-nexus/applets' `bun tools/build.ts tab5` compile against
this host config and check each package with the admission rules the firmware
applies. A UI realm has no network module: an app reaches the network through its worker's
`io.http`, and one that imports `@pocketjs/framework/net`, removed from
pocketjs, does not compile.
