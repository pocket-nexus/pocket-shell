/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Probe of the Tab5's image reader
 * (devices/m5stack/platforms/esp-idf/pocket_guest_native/src/image.c) for
 * test/image.test.ts, one command per run:
 *
 *   image place <file> <base-hex>
 *     the reason the image is refused, or its placed memory in hex; the
 *     program exports `memcpy` at 0x1111 and `pocket_runtime_op` at 0x2222
 *   image damage <file> <rounds>
 *     checks and places the image that many times, each with some of its
 *     bytes changed; the sanitizers end the run on a read or write outside
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "image.h"

const void *pocket_native_export(const char *name) {
  if (strcmp(name, "memcpy") == 0) return (const void *)(uintptr_t)0x1111;
  if (strcmp(name, "pocket_runtime_op") == 0) return (const void *)(uintptr_t)0x2222;
  return NULL;
}

/* An exact allocation, so ASan sees a read past the end. */
static uint8_t *copy(const uint8_t *bytes, size_t length) {
  uint8_t *out = malloc(length ? length : 1U);
  if (out == NULL) exit(3);
  memcpy(out, bytes, length);
  return out;
}

int main(int argc, char **argv) {
  if (argc != 4) return 2;
  FILE *file = fopen(argv[2], "rb");
  if (file == NULL) return 2;
  static uint8_t bytes[65536];
  const size_t length = fread(bytes, 1, sizeof bytes, file);
  fclose(file);
  char error[96];
  pocket_native_header header;
  if (strcmp(argv[1], "place") == 0) {
    uint8_t *image = copy(bytes, length);
    if (!pocket_native_image_check(image, length, &header, error, sizeof error)) {
      puts(error);
    } else {
      uint8_t *memory = malloc(header.memory_bytes);
      if (memory == NULL) return 3;
      memset(memory, 0xee, header.memory_bytes);
      if (!pocket_native_image_place(image, &header, memory, header.memory_bytes, strtoul(argv[3], NULL, 16)))
        printf("refused");
      else
        for (uint32_t i = 0; i < header.memory_bytes; i++) printf("%02x", memory[i]);
      puts("");
      free(memory);
    }
    free(image);
    return 0;
  }
  uint32_t random = 1, placed = 0;
  const long rounds = strtol(argv[3], NULL, 10);
  for (long round = 0; round < rounds; round++) {
    size_t kept = length;
    uint8_t *image = copy(bytes, length);
    for (int change = 0; change < 1 + round % 3; change++) {
      random = random * 1664525U + 1013904223U;
      const uint32_t at = random >> 8;
      random = random * 1664525U + 1013904223U;
      /* Half of the changes hit the header, which holds every offset. */
      image[(at & 1U) ? (at >> 1) % 64U : (at >> 1) % length] = (uint8_t)(random >> 16);
    }
    if (round % 7 == 0) {
      free(image);
      kept = (random >> 8) % length;
      image = copy(bytes, kept);
    }
    if (pocket_native_image_check(image, kept, &header, error, sizeof error)) {
      uint8_t *memory = malloc(header.memory_bytes ? header.memory_bytes : 1U);
      if (memory == NULL) return 3;
      placed += pocket_native_image_place(image, &header, memory, header.memory_bytes, 0x48000000U);
      free(memory);
    }
    free(image);
  }
  printf("%u\n", placed);
  return 0;
}
