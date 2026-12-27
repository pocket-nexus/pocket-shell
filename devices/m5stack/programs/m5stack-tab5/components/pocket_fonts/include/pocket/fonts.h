#pragma once

#include <stddef.h>

#include "esp_err.h"
#include "pocket_runtime.h"

#ifdef __cplusplus
extern "C" {
#endif

/** The device's system font: every application's text in any script the pack
 * covers, without an atlas of its own (PocketJS docs/SYSTEM-FONT.md). */
typedef struct {
  size_t struct_size;
  /** The data partition that holds the font pack, mapped and read in place. */
  const char *partition;
  /** A larger pack in a file for the characters the first one lacks, NULL
   * for none. A file that does not open as a pack counts as none. */
  const char *extension;
  /** The core and priority of the task that reads the larger pack. */
  int task_core;
  unsigned task_priority;
} pocket_fonts_config_t;

/** Map the pack and start the reader of the larger one. ESP_ERR_NOT_FOUND
 * without the partition: applications then draw what their own atlases
 * hold. Call once. */
esp_err_t pocket_fonts_start(const pocket_fonts_config_t *config);

/** Give `runtime` the font, before it boots. */
int32_t pocket_fonts_attach(pocket_runtime *runtime);

/** Hand the characters read since the last call to the attached runtime. On
 * the thread that ticks it, between frames. */
void pocket_fonts_answer(void);

/** Before the attached runtime is destroyed: what it asked for and has not
 * received is dropped. */
void pocket_fonts_detach(void);

#ifdef __cplusplus
}
#endif
