/* SPDX-License-Identifier: GPL-3.0-or-later */
#pragma once

/*
 * A guest whose program is machine code: an image of native/abi.h, compiled
 * on the machine that built the package for this device and run from PSRAM.
 * It takes the place of pocket_guest_idf (QuickJS) behind the same
 * pocket_guest_v1 table, so the runtime, renderers, input and the worker
 * domain do not differ.
 *
 * One native guest exists at a time. Its memory, the image and everything
 * the program allocated, is released with it.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "pocket/worker.h"
#include "pocket_runtime.h"

typedef struct pocket_guest_native pocket_guest_native;

typedef struct {
  /* PSRAM of the image, of the program's allocations now, and their peak. */
  size_t image_bytes, heap_bytes, heap_peak;
  /* The program's collections, the time they took and the longest of each. */
  uint32_t minor_collections, major_collections;
  uint32_t live_bytes, longest_minor_us, longest_major_us;
  uint64_t minor_us, major_us;
} pocket_guest_native_stats;

/* Whether this program can load `image`: the format, its version and the
 * instruction set, and that it exports every function the image imports. The
 * reason goes to `error` otherwise. */
bool pocket_guest_native_accepts(const uint8_t *image, size_t length,
                                 char *error, size_t capacity);

/* Copy the image to PSRAM and bind it. `image` is not read afterwards. NULL
 * when memory lacks or accepts would refuse it. */
pocket_guest_native *pocket_guest_native_create(const uint8_t *image,
                                                size_t length);

/* The guest's table for pocket_runtime_set_guest; the context is the guest.
 * evaluate and evaluate_bytecode run the image and ignore the code they are
 * given. */
const pocket_guest_v1 *pocket_guest_native_vtable(void);

/* The channels of the application's worker, before the runtime boots; then
 * once a tick before the guest's frame (pocket/worker_ui.h). */
int32_t pocket_guest_native_attach_worker(pocket_guest_native *guest,
                                          pocket_worker *worker);
int32_t pocket_guest_native_latch_worker(pocket_guest_native *guest);

const char *pocket_guest_native_error(const pocket_guest_native *guest);
void pocket_guest_native_get_stats(const pocket_guest_native *guest,
                                   pocket_guest_native_stats *out);

/* After pocket_runtime_destroy. */
void pocket_guest_native_destroy(pocket_guest_native *guest);
