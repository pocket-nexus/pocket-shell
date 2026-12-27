/* SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * What a native guest module and the program that loads it agree on. Both
 * sides compile this header: the module on the machine that builds the
 * package (native/build.ts), the loader in the device's program
 * (devices/m5stack/platforms/esp-idf/pocket_guest_native).
 *
 * An image is one position-independent block: code and constants, then
 * writable data, then zeroed memory. It holds no absolute address. The
 * loader copies it to memory it may execute, adds the block's address to
 * every word the relocation stream names, writes the address of every
 * imported function into its slot and calls through the module record.
 */
#ifndef POCKET_NATIVE_ABI_H
#define POCKET_NATIVE_ABI_H

#include <stddef.h>
#include <stdint.h>

#include "pocket_runtime.h"

#define POCKET_NATIVE_MAGIC 0x54414e50u /* "PNAT" as LE u32 */
/* Changes when the header, the module record or the meaning of an imported
 * function does. A loader takes images of its own version only. */
#define POCKET_NATIVE_VERSION 1u
/* The instruction set and calling convention of the code. */
#define POCKET_NATIVE_RV32IMAFC_ILP32F 1u
#define POCKET_NATIVE_ALIGN 64u

/* The first bytes of an image, little-endian. Offsets count from the
 * header. `code` precedes `data`; both are stored, `memory - image` bytes of
 * zeroes follow them in memory. */
typedef struct {
  uint32_t magic, version, machine;
  uint32_t image_offset;  /* the block: code, constants, writable data */
  uint32_t image_bytes;
  uint32_t memory_bytes;  /* the block with its zeroed end */
  uint32_t code_bytes;    /* the part of the block the program executes */
  uint32_t entry;         /* block offset of the pocket_native_module */
  uint32_t reloc_offset;  /* LEB128 distances, in words, between fix-ups */
  uint32_t reloc_count;
  uint32_t reloc_bytes;
  uint32_t import_offset; /* pairs of u32: slot in the block, name */
  uint32_t import_count;
  uint32_t name_offset;   /* NUL-terminated names */
  uint32_t name_bytes;
  uint32_t reserved;
} pocket_native_header;
_Static_assert(sizeof(pocket_native_header) == 64, "image header");

typedef struct {
  uint32_t minor_collections, major_collections;
  uint32_t live_bytes, longest_minor_us, longest_major_us;
  uint64_t minor_us, major_us;
} pocket_native_stats;

struct pocket_worker;

/* What the image offers. The loader calls it from one task at a time. A
 * call that returns a negative status leaves its reason in `error`, and the
 * module takes no further call. */
typedef struct {
  uint32_t struct_size;
  int32_t (*initialize)(pocket_runtime *runtime, const pocket_guest_environment *environment);
  /* Channels of the application's worker; before evaluate. */
  int32_t (*attach_worker)(struct pocket_worker *worker);
  int32_t (*evaluate)(void);
  int32_t (*latch_worker)(void);
  int32_t (*frame)(const pocket_guest_frame *frame);
  int32_t (*collect)(void);
  const char *(*error)(void);
  void (*stats)(pocket_native_stats *out);
} pocket_native_module;

/* The loader's own services, imported by name like the C library
 * (exports.h). Memory belongs to the loaded module; what it did not free is
 * released with it. */
void *pocket_native_malloc(size_t size);
void *pocket_native_memalign(size_t align, size_t size);
void *pocket_native_realloc(void *pointer, size_t size);
void pocket_native_free(void *pointer);
size_t pocket_native_usable_size(void *pointer);
/* level: 0 output, 1 error. One line without its terminator. */
void pocket_native_log(int32_t level, const char *line, size_t length);
uint64_t pocket_native_monotonic_us(void);
uint64_t pocket_native_epoch_us(void);

#endif
