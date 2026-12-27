/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "image.h"

#include <stdio.h>
#include <string.h>

/* The largest block a program may ask for. */
#define MEMORY_MAX (16U * 1024U * 1024U)

static const char DAMAGED[] = "the native section is damaged";

static bool within(uint32_t offset, uint64_t length, size_t size) {
  return offset % 4U == 0 && offset <= size && length <= size - offset;
}

/* Two words of the import table: the slot in the block and the name. */
static void import_at(const uint8_t *image, const pocket_native_header *header,
                      uint32_t index, uint32_t out[2]) {
  memcpy(out, image + header->import_offset + (size_t)index * 8U, 8);
}

bool pocket_native_image_check(const uint8_t *image, size_t length,
                               pocket_native_header *header, char *error,
                               size_t capacity) {
  memset(header, 0, sizeof *header);
  if (length >= sizeof *header)
    memcpy(header, image, sizeof *header);
  if (header->magic != POCKET_NATIVE_MAGIC) {
    snprintf(error, capacity, "%s", DAMAGED);
    return false;
  }
  if (header->version != POCKET_NATIVE_VERSION ||
      header->machine != POCKET_NATIVE_RV32IMAFC_ILP32F) {
    snprintf(error, capacity,
             "the native section was compiled for another program");
    return false;
  }
  if (!within(header->image_offset, header->image_bytes, length) ||
      !within(header->reloc_offset, header->reloc_bytes, length) ||
      !within(header->import_offset, (uint64_t)header->import_count * 8U,
              length) ||
      !within(header->name_offset, header->name_bytes, length) ||
      header->name_bytes == 0 ||
      image[header->name_offset + header->name_bytes - 1U] != 0 ||
      header->memory_bytes < header->image_bytes ||
      header->memory_bytes > MEMORY_MAX ||
      header->code_bytes > header->image_bytes ||
      !within(header->entry, sizeof(pocket_native_module),
              header->image_bytes)) {
    snprintf(error, capacity, "%s", DAMAGED);
    return false;
  }
  for (uint32_t i = 0; i < header->import_count; i++) {
    uint32_t import[2];
    import_at(image, header, i, import);
    if (!within(import[0], 4, header->image_bytes) ||
        import[1] >= header->name_bytes) {
      snprintf(error, capacity, "%s", DAMAGED);
      return false;
    }
    const char *name = (const char *)image + header->name_offset + import[1];
    if (pocket_native_export(name) == NULL) {
      snprintf(error, capacity, "this firmware has no %s", name);
      return false;
    }
  }
  return true;
}

bool pocket_native_image_place(const uint8_t *image,
                               const pocket_native_header *header,
                               uint8_t *memory, size_t memory_bytes,
                               uintptr_t base) {
  if (memory_bytes < header->memory_bytes)
    return false;
  memcpy(memory, image + header->image_offset, header->image_bytes);
  memset(memory + header->image_bytes, 0, memory_bytes - header->image_bytes);

  const uint8_t *at = image + header->reloc_offset,
                *end = at + header->reloc_bytes;
  uint64_t slot = 0;
  for (uint32_t i = 0; i < header->reloc_count; i++) {
    uint32_t distance = 0, shift = 0;
    uint8_t part;
    do {
      if (at == end || shift > 28U)
        return false;
      part = *at++;
      distance |= (uint32_t)(part & 0x7fU) << shift;
      shift += 7U;
    } while (part & 0x80U);
    slot += (uint64_t)distance * 4U;
    if (slot + 4U > header->image_bytes)
      return false;
    uint32_t word;
    memcpy(&word, memory + slot, 4);
    word += (uint32_t)base;
    memcpy(memory + slot, &word, 4);
  }

  for (uint32_t i = 0; i < header->import_count; i++) {
    uint32_t import[2];
    import_at(image, header, i, import);
    const uint32_t address = (uint32_t)(uintptr_t)pocket_native_export(
        (const char *)image + header->name_offset + import[1]);
    memcpy(memory + import[0], &address, 4);
  }
  return true;
}
