/* SPDX-License-Identifier: GPL-3.0-or-later */
/* The functions native modules import. Each is declared by its assembler
 * name, so the list needs no prototypes and none conflict with the
 * compiler's own. */
#include "image.h"

#include <string.h>

#define X(name) extern const char export_##name[] __asm__(#name);
#include "../../../../../../native/exports.h"
#undef X

static const struct {
  const char *name;
  const void *address;
} EXPORTS[] = {
#define X(name) {#name, export_##name},
#include "../../../../../../native/exports.h"
#undef X
};

const void *pocket_native_export(const char *name) {
  for (size_t i = 0; i < sizeof EXPORTS / sizeof *EXPORTS; i++)
    if (strcmp(EXPORTS[i].name, name) == 0)
      return EXPORTS[i].address;
  return NULL;
}
