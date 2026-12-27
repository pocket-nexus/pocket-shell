# pocket_guest_native

A PocketJS guest whose program is machine code: an image of
[`native/abi.h`](../../../../../native/README.md), section 10 of a `.pocket`
package. It stands behind the same `pocket_guest_v1` table as PocketJS's
`pocket_guest_idf` (QuickJS), so the runtime, the renderers, input and the
worker domain are the ones every application has.

`pocket_guest_native_accepts` reads the image without loading it and gives the
reason when this program cannot run it. `pocket_guest_native_create` copies
the block to PSRAM, aligned to a cache line, adds its address to the words the
image lists, writes the addresses of the imported functions, writes the block
back from the data cache and invalidates the instruction cache. The image is
not read afterwards.

**The code runs from PSRAM, and ESP-IDF decides whether that is allowed.** The
Tab5's firmware is built for chip revisions below 3.0, for which ESP-IDF 6.2
protects PSRAM only with `CONFIG_SPIRAM_XIP_FROM_PSRAM`; the firmware does not
set it. In a firmware for revision 3.0 or later the heap in PSRAM is not
executable unless `CONFIG_SPIRAM_PRE_CONFIGURE_MEMORY_PROTECTION` is off
(`esp_hw_support/port/esp32p4/cpu_region_protect.c`).

`src/exports.c` holds the table of `native/exports.h`. The memory services of
the module put every allocation on a list, in PSRAM, and
`pocket_guest_native_destroy` frees what the module left. One native guest
exists at a time.

`src/image.c` checks and places an image in portable C; `native/test` runs it
under ASan and UBSan on whole and damaged images. The rest needs the device.
The component builds for ESP32-P4 and is validated on the Tab5.
