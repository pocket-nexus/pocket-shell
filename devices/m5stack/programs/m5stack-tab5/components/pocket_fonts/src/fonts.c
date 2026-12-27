/* The font pack on its flash partition, and the task that reads a larger pack
 * from a file.
 *
 * The engine reads the partition's pack in place through one mapping: a glyph
 * is decoded from flash when a text first shows it and stays in the font
 * slot's atlas while texts use it. A character the pack lacks is a request
 * from inside a present; the task reads its record from the file and
 * pocket_fonts_answer hands it to the runtime between two frames. The text
 * that waits for it keeps its room and is drawn whole then. */
#include "pocket/fonts.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "esp_check.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_partition.h"
#include "freertos/FreeRTOS.h"
#include "freertos/idf_additions.h"
#include "freertos/task.h"

static const char *TAG = "pocket_fonts";

/* A record of the largest strike: the strike's size, the glyph's five bytes
 * and coverage that does not compress, at most half a byte a pixel. */
#define FONTS_RECORD 4096U
#define FONTS_STACK 4096U

/* A character on its way, from PSRAM, in one of the two lists. */
typedef struct item {
  struct item *next;
  pocket_font_request request;
  uint32_t generation;
  /* What the larger pack has for it, 0 bytes when it has nothing. */
  size_t length;
  uint8_t record[];
} item_t;

typedef struct {
  item_t *first;
  item_t **end;
} list_t;

static struct {
  const uint8_t *pack;
  size_t size;
  TaskHandle_t task;
  portMUX_TYPE lock;
  list_t requests;
  list_t answers;
  pocket_runtime *runtime;
  /* Counts the runtimes attached: a request of an earlier one is dropped. */
  uint32_t generation;
} fonts = {.lock = portMUX_INITIALIZER_UNLOCKED};

static item_t *make_item(const pocket_font_request *request,
                         uint32_t generation, const uint8_t *record,
                         size_t length) {
  item_t *item = heap_caps_malloc(sizeof *item + length, MALLOC_CAP_SPIRAM);
  assert(item != NULL);
  *item =
      (item_t){.request = *request, .generation = generation, .length = length};
  if (length > 0)
    memcpy(item->record, record, length);
  return item;
}

static void put(list_t *list, item_t *item) {
  portENTER_CRITICAL(&fonts.lock);
  if (list->first == NULL)
    list->end = &list->first;
  *list->end = item;
  list->end = &item->next;
  portEXIT_CRITICAL(&fonts.lock);
}

/* The whole list, in order; the list is empty then. */
static item_t *take(list_t *list) {
  portENTER_CRITICAL(&fonts.lock);
  item_t *first = list->first;
  list->first = NULL;
  portEXIT_CRITICAL(&fonts.lock);
  return first;
}

static uint32_t current(void) {
  portENTER_CRITICAL(&fonts.lock);
  const uint32_t generation = fonts.generation;
  portEXIT_CRITICAL(&fonts.lock);
  return generation;
}

static void attach(pocket_runtime *runtime) {
  portENTER_CRITICAL(&fonts.lock);
  fonts.generation++;
  portEXIT_CRITICAL(&fonts.lock);
  fonts.runtime = runtime;
}

static int32_t read_file(void *context, uint32_t offset, uint8_t *bytes,
                         size_t length) {
  FILE *file = context;
  return fseek(file, (long)offset, SEEK_SET) == 0 &&
                 fread(bytes, 1, length, file) == length
             ? POCKET_STATUS_OK
             : POCKET_STATUS_FAILED;
}

static void reader(void *context) {
  pocket_font_pack *pack = context;
  uint8_t *record = heap_caps_malloc(FONTS_RECORD, MALLOC_CAP_SPIRAM);
  assert(record != NULL);
  for (;;) {
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    for (item_t *item = take(&fonts.requests), *next; item; item = next) {
      next = item->next;
      size_t length = 0;
      if (item->generation == current()) {
        if (pocket_font_pack_read(pack, &item->request, record, FONTS_RECORD,
                                  &length) != POCKET_STATUS_OK)
          length = 0;
        put(&fonts.answers,
            make_item(&item->request, item->generation, record, length));
      }
      heap_caps_free(item);
    }
  }
}

static void ask(void *context, const pocket_font_request *request) {
  (void)context;
  put(&fonts.requests, make_item(request, fonts.generation, NULL, 0));
  xTaskNotifyGive(fonts.task);
}

typedef struct {
  const char *partition;
  TaskHandle_t caller;
  esp_err_t result;
} map_t;

/* A mapping turns the flash cache off, which a task whose stack is in PSRAM
 * cannot survive: it is made on a task of its own with an internal stack. */
static void map_partition(void *context) {
  map_t *map = context;
  const esp_partition_t *partition = esp_partition_find_first(
      ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY, map->partition);
  const void *mapped = NULL;
  esp_partition_mmap_handle_t mapping;
  map->result =
      partition == NULL
          ? ESP_ERR_NOT_FOUND
          : esp_partition_mmap(partition, 0, partition->size,
                               ESP_PARTITION_MMAP_DATA, &mapped, &mapping);
  if (map->result == ESP_OK) {
    fonts.pack = mapped;
    fonts.size = partition->size;
  }
  xTaskNotifyGive(map->caller);
  vTaskDelete(NULL);
}

esp_err_t pocket_fonts_start(const pocket_fonts_config_t *config) {
  ESP_RETURN_ON_FALSE(config && config->struct_size == sizeof *config,
                      ESP_ERR_INVALID_ARG, TAG, "config");
  map_t map = {.partition = config->partition,
               .caller = xTaskGetCurrentTaskHandle()};
  ESP_RETURN_ON_FALSE(xTaskCreate(map_partition, "pocket_fonts_map", 3072, &map,
                                  config->task_priority, NULL) == pdPASS,
                      ESP_ERR_NO_MEM, TAG, "map");
  ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
  if (map.result != ESP_OK)
    return map.result;
  FILE *file = config->extension ? fopen(config->extension, "rb") : NULL;
  if (file == NULL)
    return ESP_OK;
  pocket_font_pack *pack = pocket_font_pack_open(read_file, file);
  if (pack == NULL) {
    ESP_LOGW(TAG, "%s is not a font pack", config->extension);
    fclose(file);
    return ESP_OK;
  }
  ESP_RETURN_ON_FALSE(xTaskCreatePinnedToCoreWithCaps(
                          reader, "pocket_fonts", FONTS_STACK, pack,
                          config->task_priority, &fonts.task, config->task_core,
                          MALLOC_CAP_SPIRAM) == pdPASS,
                      ESP_ERR_NO_MEM, TAG, "reader");
  ESP_LOGI(TAG, "rare characters come from %s", config->extension);
  return ESP_OK;
}

int32_t pocket_fonts_attach(pocket_runtime *runtime) {
  if (fonts.pack == NULL)
    return POCKET_STATUS_OK;
  if (pocket_runtime_set_system_font(runtime, fonts.pack, fonts.size) !=
      POCKET_STATUS_OK) {
    ESP_LOGE(TAG, "the partition holds no font pack this firmware reads");
    fonts.pack = NULL;
    return POCKET_STATUS_OK;
  }
  attach(runtime);
  return fonts.task ? pocket_runtime_set_font_request(runtime, ask, NULL)
                    : POCKET_STATUS_OK;
}

void pocket_fonts_answer(void) {
  if (fonts.task == NULL)
    return;
  for (item_t *item = take(&fonts.answers), *next; item; item = next) {
    next = item->next;
    if (fonts.runtime && item->generation == fonts.generation)
      pocket_runtime_answer_font_request(fonts.runtime, &item->request,
                                         item->length ? item->record : NULL,
                                         item->length);
    heap_caps_free(item);
  }
}

void pocket_fonts_detach(void) { attach(NULL); }
