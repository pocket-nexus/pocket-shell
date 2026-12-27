/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "pocket/guest_native.h"

#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>

#include "abi.h"
#include "esp_cache.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "image.h"

static const char *TAG = "pocket_native";

/* The largest cache line of this chip's levels. */
#define LINE 128U
/* Cache maintenance runs with interrupts off, so a block goes in pieces. */
#define SYNC_BYTES (128U * 1024U)

/* An allocation of the module, on the guest's list until it is freed. The
 * header keeps the 16-byte alignment of the bytes after it. */
typedef struct Block {
  struct Block *previous, *next;
  void *base;
  size_t size;
} Block;
_Static_assert(sizeof(Block) == 16, "allocation header");

struct pocket_guest_native {
  uint8_t *memory;
  size_t memory_bytes;
  const pocket_native_module *module;
  Block *blocks;
  size_t heap_bytes, heap_peak;
  char error[256];
};

/* The guest whose module calls the services below. */
static pocket_guest_native *active;

/* ---- services (native/abi.h) ----------------------------------------------
 */

void *pocket_native_memalign(size_t align, size_t size) {
  if (active == NULL || align & (align - 1U) || size > SIZE_MAX / 2U)
    return NULL;
  if (align < sizeof(Block))
    align = sizeof(Block);
  /* The header sits in front of the aligned bytes. */
  uint8_t *base =
      align == sizeof(Block)
          ? heap_caps_aligned_alloc(16, size + sizeof(Block), MALLOC_CAP_SPIRAM)
          : heap_caps_malloc(size + align + sizeof(Block), MALLOC_CAP_SPIRAM);
  if (base == NULL) {
    ESP_LOGE(TAG, "no memory for %u bytes (largest block %u)", (unsigned)size,
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_SPIRAM));
    return NULL;
  }
  const uintptr_t bytes =
      ((uintptr_t)base + sizeof(Block) + align - 1U) & ~(uintptr_t)(align - 1U);
  Block *block = (Block *)bytes - 1;
  *block = (Block){.next = active->blocks, .base = base, .size = size};
  if (active->blocks)
    active->blocks->previous = block;
  active->blocks = block;
  active->heap_bytes += size;
  if (active->heap_bytes > active->heap_peak)
    active->heap_peak = active->heap_bytes;
  return (void *)bytes;
}

void *pocket_native_malloc(size_t size) {
  return pocket_native_memalign(16, size);
}

void pocket_native_free(void *pointer) {
  if (pointer == NULL || active == NULL)
    return;
  Block *block = (Block *)pointer - 1;
  if (block->previous)
    block->previous->next = block->next;
  else
    active->blocks = block->next;
  if (block->next)
    block->next->previous = block->previous;
  active->heap_bytes -= block->size;
  heap_caps_free(block->base);
}

size_t pocket_native_usable_size(void *pointer) {
  return pointer == NULL ? 0 : ((Block *)pointer - 1)->size;
}

void *pocket_native_realloc(void *pointer, size_t size) {
  if (pointer == NULL)
    return pocket_native_malloc(size);
  const size_t before = pocket_native_usable_size(pointer);
  void *out = pocket_native_malloc(size);
  if (out == NULL)
    return NULL;
  memcpy(out, pointer, before < size ? before : size);
  pocket_native_free(pointer);
  return out;
}

void pocket_native_log(int32_t level, const char *line, size_t length) {
  if (level != 0)
    ESP_LOGE(TAG, "%.*s", (int)length, line);
  else
    ESP_LOGI(TAG, "%.*s", (int)length, line);
}

uint64_t pocket_native_monotonic_us(void) {
  return (uint64_t)esp_timer_get_time();
}

uint64_t pocket_native_epoch_us(void) {
  struct timeval now;
  gettimeofday(&now, NULL);
  return (uint64_t)now.tv_sec * 1000000U + (uint64_t)now.tv_usec;
}

/* ---- the image ------------------------------------------------------------
 */

/* Write the block back to PSRAM and drop every cached copy, so instruction
 * fetches read what was just stored. */
static bool publish(uint8_t *memory, size_t size) {
  for (size_t at = 0; at < size; at += SYNC_BYTES) {
    const size_t part = size - at < SYNC_BYTES ? size - at : SYNC_BYTES;
    if (esp_cache_msync(memory + at, part,
                        ESP_CACHE_MSYNC_FLAG_DIR_C2M |
                            ESP_CACHE_MSYNC_FLAG_TYPE_DATA) != ESP_OK ||
        esp_cache_msync(memory + at, part,
                        ESP_CACHE_MSYNC_FLAG_DIR_M2C |
                            ESP_CACHE_MSYNC_FLAG_TYPE_INST) != ESP_OK)
      return false;
  }
  __asm__ volatile("fence.i");
  return true;
}

bool pocket_guest_native_accepts(const uint8_t *image, size_t length,
                                 char *error, size_t capacity) {
  pocket_native_header header;
  return pocket_native_image_check(image, length, &header, error, capacity);
}

pocket_guest_native *pocket_guest_native_create(const uint8_t *image,
                                                size_t length) {
  char error[96];
  pocket_native_header header;
  if (active != NULL)
    return NULL;
  if (!pocket_native_image_check(image, length, &header, error, sizeof error)) {
    ESP_LOGE(TAG, "%s", error);
    return NULL;
  }
  pocket_guest_native *guest = calloc(1, sizeof *guest);
  if (guest == NULL)
    return NULL;
  const int64_t started = esp_timer_get_time();
  guest->memory_bytes =
      (header.memory_bytes + LINE - 1U) & ~(size_t)(LINE - 1U);
  guest->memory =
      heap_caps_aligned_alloc(LINE, guest->memory_bytes, MALLOC_CAP_SPIRAM);
  if (guest->memory == NULL) {
    ESP_LOGE(TAG, "no memory for a program of %u bytes",
             (unsigned)guest->memory_bytes);
    free(guest);
    return NULL;
  }
  if (!pocket_native_image_place(image, &header, guest->memory,
                                 guest->memory_bytes,
                                 (uintptr_t)guest->memory) ||
      !publish(guest->memory, guest->memory_bytes)) {
    ESP_LOGE(TAG, "the native section cannot be loaded");
    heap_caps_free(guest->memory);
    free(guest);
    return NULL;
  }
  guest->module = (const pocket_native_module *)(const void *)(guest->memory +
                                                               header.entry);
  active = guest;
  ESP_LOGI(TAG, "loaded %" PRIu32 " KB at %p in %.1f ms",
           header.memory_bytes / 1024U, (void *)guest->memory,
           (esp_timer_get_time() - started) / 1000.0);
  return guest;
}

/* ---- the guest's table ----------------------------------------------------
 */

static int32_t initialize(void *context, pocket_runtime *runtime,
                          const pocket_guest_environment *environment) {
  pocket_guest_native *guest = context;
  return guest->module->initialize(runtime, environment);
}

static int32_t evaluate(void *context, pocket_runtime *runtime,
                        const uint8_t *code, size_t length) {
  (void)runtime, (void)code, (void)length;
  pocket_guest_native *guest = context;
  /* A failure is the program's: the runtime must not evaluate source next. */
  return guest->module->evaluate() == 0 ? POCKET_STATUS_OK
                                        : POCKET_STATUS_FAILED;
}

static int32_t frame(void *context, const pocket_guest_frame *input) {
  return ((pocket_guest_native *)context)->module->frame(input);
}

static int32_t collect(void *context) {
  return ((pocket_guest_native *)context)->module->collect();
}

static void shutdown(void *context) { (void)context; }

static const pocket_guest_v1 VTABLE = {
    .struct_size = sizeof VTABLE,
    .evaluate = evaluate,
    .frame = frame,
    .collect = collect,
    .shutdown = shutdown,
    .initialize = initialize,
    .evaluate_bytecode = evaluate,
};

const pocket_guest_v1 *pocket_guest_native_vtable(void) { return &VTABLE; }

int32_t pocket_guest_native_attach_worker(pocket_guest_native *guest,
                                          pocket_worker *worker) {
  return guest->module->attach_worker(worker);
}

int32_t pocket_guest_native_latch_worker(pocket_guest_native *guest) {
  return guest->module->latch_worker() == 0 ? POCKET_WORKER_OK
                                            : POCKET_WORKER_FAILED;
}

const char *pocket_guest_native_error(const pocket_guest_native *guest) {
  return guest == NULL ? "no native guest" : guest->module->error();
}

void pocket_guest_native_get_stats(const pocket_guest_native *guest,
                                   pocket_guest_native_stats *out) {
  pocket_native_stats stats = {0};
  guest->module->stats(&stats);
  *out = (pocket_guest_native_stats){
      .image_bytes = guest->memory_bytes,
      .heap_bytes = guest->heap_bytes,
      .heap_peak = guest->heap_peak,
      .minor_collections = stats.minor_collections,
      .major_collections = stats.major_collections,
      .live_bytes = stats.live_bytes,
      .longest_minor_us = stats.longest_minor_us,
      .longest_major_us = stats.longest_major_us,
      .minor_us = stats.minor_us,
      .major_us = stats.major_us,
  };
}

void pocket_guest_native_destroy(pocket_guest_native *guest) {
  if (guest == NULL)
    return;
  for (Block *block = guest->blocks; block != NULL;) {
    Block *next = block->next;
    heap_caps_free(block->base);
    block = next;
  }
  heap_caps_free(guest->memory);
  if (active == guest)
    active = NULL;
  free(guest);
}
