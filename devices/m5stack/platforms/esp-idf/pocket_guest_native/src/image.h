/* SPDX-License-Identifier: GPL-3.0-or-later */
#pragma once

/* Reading and placing an image of native/abi.h. Portable C: the host tests
 * run it on damaged images (devices/m5stack/tests/native-image.c). */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "abi.h"

/* The address of a function the program gives to modules (exports.h), or
 * NULL. */
const void *pocket_native_export(const char *name);

/* Whether `image` is whole, compiled for this program, and imports only what
 * the program exports. Fills `header`; otherwise the reason is in `error`. */
bool pocket_native_image_check(const uint8_t *image, size_t length,
                               pocket_native_header *header, char *error,
                               size_t capacity);

/* Write the block of a checked image to `memory`, which the module will see
 * at address `base`: copied, its end zeroed, its addresses and imports
 * filled in. False when the relocation stream leaves the block. */
bool pocket_native_image_place(const uint8_t *image,
                               const pocket_native_header *header,
                               uint8_t *memory, size_t memory_bytes,
                               uintptr_t base);
