/* SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * A PocketJS guest compiled by tsn, behind the module record of abi.h: the
 * counterpart of PocketJS's engine/guest-quickjs/src/guest.c (operations,
 * realm objects, frame arguments) and engine/worker/src/quickjs_ui.c (the
 * worker channels), over tsn's runtime. The conversions are those of the
 * QuickJS adapter's ESP-IDF profile.
 */
#define TSN2_MULTI 1
#define TSN2_GETM_PROTO 1
#define TSN2_CTR 1
#include "tsn2.h"
#include "tsn2_console_host.h"

#include <setjmp.h>

#include "abi.h"
#include "generated_ops.h"
#include "pocket/worker.h"

extern int aot_start(int argc, char **argv, void *stack);
extern bool tsn2_turn_on;
extern size_t tsn2_turn_slack;

typedef struct {
  char *name;
  int32_t values[4];
} Asset;

typedef struct {
  uint8_t *bytes;
  uint32_t *lengths;
  uint32_t snapshot, count, size, capacity;
} Mirror;

static pocket_runtime *runtime;
static pocket_guest_environment environment;
static char *host_name;
static Asset *textures, *sprites;
static pocket_worker *worker;
static Mirror mirrors[POCKET_WORKER_MAX_CHANNELS];
static const pocket_guest_frame *input;
static TsnV frame_fn = TSN2_UNDEF, latch_fn = TSN2_UNDEF;
static char error[256];
static bool dead;
static jmp_buf stop;

#define HAS_FIELD(value, type, field) \
  ((value)->struct_size >= offsetof(type, field) + sizeof((value)->field))
#define NEXT_RECORD(value, type) \
  ((const type *)((const uint8_t *)(value) + (value)->struct_size))

/* ---- the operations ------------------------------------------------------- */

static TsnV type_error(const char *format, const char *name) {
  char text[96];
  snprintf(text, sizeof text, format, name);
  tsn2_raise(TSN2_E_TYPE, text);
  return TSN2_UNDEF;
}

static int32_t to_i32(TsnV v) { return tsn2_toi32(tsn2_tonum(v)); }

TsnV __tsn2_pocket_op_count(void) { return tsn2_num((double)POCKET_UI_OP_COUNT); }
TsnV __tsn2_pocket_op_name(TsnV index) {
  const pocket_ui_op_descriptor *op = &pocket_ui_ops[to_i32(index)];
  if (!op->idf || !pocket_runtime_supports_op(runtime, op->op)) return TSN2_UNDEF;
  return tsn2_node_str(op->name);
}

TsnV __tsn2_pocket_op(TsnV index, TsnV a, TsnV b, TsnV c, TsnV d, TsnV e, TsnV f) {
  const pocket_ui_op_descriptor *op = &pocket_ui_ops[to_i32(index)];
  const TsnV argv[6] = {a, b, c, d, e, f};
  pocket_op_arg args[6];
  char *strings[6] = {0};
  TsnV result = TSN2_UNDEF;
  /* Conversions may run the program's code, so byte views are read last. */
  for (unsigned i = 0; i < op->argc; i++) {
    const TsnV v = argv[i];
    memset(&args[i], 0, sizeof args[i]);
    args[i].struct_size = sizeof args[i];
    switch (op->args[i].kind) {
    case PJS_ARG_BYTES: args[i].tag = POCKET_ARG_BYTES; break;
    case PJS_ARG_STRING: {
      size_t length = 0;
      strings[i] = tsn2_node_utf8(v, &length);
      args[i].tag = POCKET_ARG_BYTES;
      args[i].bytes = (const uint8_t *)strings[i];
      args[i].byte_length = length;
      break;
    }
    case PJS_ARG_REAL:
      args[i].tag = POCKET_ARG_REAL;
      args[i].real = tsn2_tonum(v);
      break;
    case PJS_ARG_BOOLEAN:
    case PJS_ARG_I32:
      args[i].tag = POCKET_ARG_INTEGER;
      args[i].integer = to_i32(v);
      break;
    default:
      args[i].tag = POCKET_ARG_INTEGER;
      args[i].integer = (uint32_t)to_i32(v);
      break;
    }
    if (tsn2_pend) goto done;
  }
  for (unsigned i = 0; i < op->argc; i++) {
    if (op->args[i].kind != PJS_ARG_BYTES) continue;
    if (!tsn2_is_bytes(argv[i]) || tsn2_ta(argv[i])->ek != TSN2_EK_U8) {
      type_error("%s: expected Uint8Array", op->name);
      goto done;
    }
    args[i].bytes = tsn2_ta_ptr(tsn2_ta(argv[i]));
    args[i].byte_length = tsn2_ta_bytes(tsn2_ta(argv[i]));
  }
  pocket_result out = {.struct_size = sizeof out};
  if (pocket_runtime_op(runtime, op->op, args, op->argc * sizeof args[0], &out) != 0) {
    type_error("UI operation failed: %s", op->name);
    goto done;
  }
  switch (op->result) {
  case PJS_RESULT_NONE: break;
  case PJS_RESULT_BOOLEAN: result = out.integer != 0 ? TSN2_TRUE : TSN2_FALSE; break;
  case PJS_RESULT_INTEGER: result = tsn2_num((double)out.integer); break;
  case PJS_RESULT_REAL: result = tsn2_num(out.real); break;
  case PJS_RESULT_STRING:
  case PJS_RESULT_OPTIONALSTRING:
    if (out.tag == POCKET_RESULT_BYTES) result = tsn2_node_from_utf8((const char *)out.bytes, out.byte_length);
    break;
  case PJS_RESULT_BYTES:
  case PJS_RESULT_OPTIONALBYTES:
    if (out.tag == POCKET_RESULT_BYTES) {
      result = tsn2_abuf_new_z(NULL, out.byte_length, false);
      memcpy(tsn2_abuf(result)->p, out.bytes, out.byte_length);
    }
    break;
  case PJS_RESULT_U32ARRAY: {
    const uint32_t count = (uint32_t)(out.byte_length / 4);
    TsnV *values = tsn2_node_vals(count);
    for (uint32_t i = 0; i < count; i++) {
      const uint8_t *at = out.bytes + i * 4;
      values[i] = tsn2_num((uint32_t)at[0] | (uint32_t)at[1] << 8 | (uint32_t)at[2] << 16 | (uint32_t)at[3] << 24);
    }
    result = tsn2_new_arr(count, values);
    free(values);
    break;
  }
  default: break;
  }
done:
  for (unsigned i = 0; i < op->argc; i++) free(strings[i]);
  return result;
}

/* ---- the environment ------------------------------------------------------ */

TsnV __tsn2_pocket_environment(TsnV field) {
  switch (to_i32(field)) {
  case 0: return tsn2_node_str(host_name);
  case 1: return tsn2_num(environment.host_abi);
  case 2: return tsn2_num(environment.viewport_width);
  case 3: return tsn2_num(environment.viewport_height);
  case 4: return tsn2_num(environment.tick_hz);
  case 5: return tsn2_num(environment.assets_present);
  case 6: return tsn2_num((double)environment.texture_count);
  case 7: return tsn2_num((double)environment.sprite_count);
  case 8: return tsn2_num(environment.auxiliary_width);
  case 9: return tsn2_num(environment.auxiliary_height);
  case 10: return tsn2_num(environment.auxiliary_root);
  case 11: return tsn2_num(environment.sim_hz);
  case 12: return tsn2_num(worker != NULL);
  default: return TSN2_UNDEF;
  }
}

TsnV __tsn2_pocket_asset(TsnV kind, TsnV index, TsnV field) {
  const Asset *asset = (to_i32(kind) ? sprites : textures) + to_i32(index);
  const int32_t at = to_i32(field);
  return at == 0 ? tsn2_node_str(asset->name) : tsn2_num(asset->values[at - 1]);
}

/* The pack in place: the collector leaves a buffer outside its heap alone. */
TsnV __tsn2_pocket_pak(void) {
  if (environment.pak_length == 0) return TSN2_UNDEF;
  const TsnV pak = tsn2_abuf_new(NULL, 0);
  tsn2_abuf(pak)->p = (uint8_t *)environment.pak;
  tsn2_abuf(pak)->len = environment.pak_length;
  return pak;
}

/* ---- the frame's arguments ------------------------------------------------ */

TsnV __tsn2_pocket_list(TsnV which) {
  TsnV values[128];
  uint32_t count = 0;
  const uint32_t limit = sizeof values / sizeof *values;
  uint32_t touches = (uint32_t)input->touch_count;
  if (touches > limit / 2) touches = limit / 2;
  switch (to_i32(which)) {
  case 0: for (; count < touches; count++) values[count] = tsn2_num(input->touches[count]); break;
  case 1: for (; count < touches; count++) values[count] = tsn2_num(input->hits[count]); break;
  case 2: for (; count < touches; count++) values[count] = tsn2_num(input->touch_surfaces[count]); break;
  case 3: {
    const pocket_axis_delta *delta = input->axis_deltas;
    for (size_t i = 0; i < input->axis_delta_count && count + 2 <= limit; i++) {
      values[count++] = tsn2_num(delta->axis);
      values[count++] = tsn2_num(delta->delta);
      delta = NEXT_RECORD(delta, pocket_axis_delta);
    }
    break;
  }
  case 4:
    if (HAS_FIELD(input, pocket_guest_frame, touch_positions) && input->touch_positions)
      for (; count < touches * 2; count++) values[count] = tsn2_num(input->touch_positions[count]);
    break;
  case 5:
    values[0] = tsn2_num(input->pointer->surface);
    values[1] = tsn2_num(input->pointer->x);
    values[2] = tsn2_num(input->pointer->y);
    values[3] = tsn2_num(input->pointer->buttons);
    values[4] = tsn2_num(input->scroll[0]);
    values[5] = tsn2_num(input->scroll[1]);
    count = 6;
    break;
  default: break;
  }
  return tsn2_new_arr(count, values);
}

TsnV __tsn2_pocket_text(TsnV index, TsnV field) {
  const pocket_text_event *event = input->text;
  for (int32_t i = to_i32(index); i > 0; i--) event = NEXT_RECORD(event, pocket_text_event);
  switch (to_i32(field)) {
  case 0: return tsn2_num(event->kind);
  case 1: return tsn2_node_from_utf8((const char *)event->text, event->byte_length);
  case 2: return tsn2_num(event->selection_start);
  case 3: return tsn2_num(event->selection_end);
  default: return event->repeat ? TSN2_TRUE : TSN2_FALSE;
  }
}

/* ---- the worker's channels ------------------------------------------------ */

static TsnV range_error(const char *text) {
  tsn2_raise(TSN2_E_RANGE, text);
  return TSN2_UNDEF;
}

TsnV __tsn2_pocket_channel(TsnV op, TsnV channel, TsnV value) {
  const double number = tsn2_tonum(channel);
  if (tsn2_pend) return TSN2_UNDEF;
  const uint32_t id = number > 0 && number <= POCKET_WORKER_MAX_CHANNELS ? (uint32_t)number : 0;
  if (id == 0 || (double)id != number) return range_error("channel id out of range");
  Mirror *mirror = &mirrors[id - 1];
  switch (to_i32(op)) {
  case 0: {
    const double snapshot = tsn2_tonum(value);
    if (tsn2_pend) return TSN2_UNDEF;
    if (snapshot != 0 && snapshot != 1) return tsn2_num(POCKET_WORKER_INVALID);
    if (mirror->bytes) return tsn2_num(mirror->snapshot == (uint32_t)snapshot ? POCKET_WORKER_OK : POCKET_WORKER_INVALID);
    uint32_t size = POCKET_WORKER_MAX_PAYLOAD, capacity = POCKET_WORKER_MAX_EVENTS;
    pocket_worker_channel_size(worker, id, &size, &capacity);
    if (snapshot) capacity = 1;
    mirror->bytes = calloc(capacity, size);
    mirror->lengths = calloc(capacity, sizeof *mirror->lengths);
    if (!mirror->bytes || !mirror->lengths) return range_error("out of memory");
    mirror->snapshot = snapshot != 0;
    mirror->size = size;
    mirror->capacity = capacity;
    return tsn2_num(POCKET_WORKER_OK);
  }
  case 1: {
    if (!mirror->bytes) return type_error("%s is not configured", "channel");
    if (!tsn2_is_bytes(value) || tsn2_ek_size[tsn2_ta(value)->ek] != 1) return type_error("expected %s", "channel byte array");
    TsnTA2 *view = tsn2_ta(value);
    return tsn2_num(pocket_worker_receive(worker, id, tsn2_ta_ptr(view), tsn2_ta_bytes(view)));
  }
  default: {
    if (!mirror->bytes) return type_error("%s is not configured", "channel");
    TsnV *records = tsn2_node_vals(mirror->count);
    TSN2_TMP_ROOTS(records, mirror->count);
    for (uint32_t i = 0; i < mirror->count; i++) {
      records[i] = tsn2_abuf_new_z(NULL, mirror->lengths[i], false);
      memcpy(tsn2_abuf(records[i])->p, mirror->bytes + (size_t)i * mirror->size, mirror->lengths[i]);
    }
    const TsnV result = tsn2_new_arr(mirror->count, records);
    free(records);
    return result;
  }
  }
}

TsnV __tsn2_pocket_register(TsnV frame, TsnV latch) {
  tsn2_gc_root(&frame_fn);
  tsn2_gc_root(&latch_fn);
  frame_fn = frame;
  latch_fn = latch;
  return TSN2_UNDEF;
}

/* ---- the module record ---------------------------------------------------- */

/* exit and abort of the C library shim: the call into the module ends. */
void pocket_module_stop(const char *why) {
  if (!error[0]) snprintf(error, sizeof error, "%s", why);
  dead = true;
  longjmp(stop, 1);
}
/* The shim's error lines, kept as the reason when nothing better is known. */
void pocket_module_note(const char *line) {
  if (!error[0]) snprintf(error, sizeof error, "%s", line);
}

static void log_value(const char *prefix, TsnV value) {
  char *text = tsn2_node_cstr(value);
  char line[256];
  const int length = snprintf(line, sizeof line, "%s%s", prefix, text ? text : "unknown error");
  pocket_native_log(1, line, length < (int)sizeof line ? (size_t)length : sizeof line - 1);
  free(text);
}

/* origin: 0 an exception nothing caught, 1 a rejected promise nothing handled,
 * 2 the program ended itself. QuickJS drops an unhandled rejection; a module
 * logs it and goes on. */
static bool uncaught(TsnV value, TsnV promise, int origin) {
  (void)promise;
  if (origin == 1) {
    log_value("unhandled rejection: ", value);
    return true;
  }
  if (origin != 0) return false;
  char *text = tsn2_node_cstr(value);
  pocket_module_stop(text ? text : "unknown error");
}

static __attribute__((noinline)) int32_t enter(void (*body)(void)) {
  if (dead) return -1;
  /* Each call may come from another task: the collector scans the stack from
   * here down to the innermost frame. */
  tsn2_gc.stack_base = (char *)__builtin_frame_address(0);
  if (setjmp(stop)) return -1;
  body();
  if (!tsn2_pend) return 0;
  char *text = tsn2_node_cstr(tsn2_catch());
  snprintf(error, sizeof error, "%s", text ? text : "unknown error");
  dead = true;
  return -1;
}

static char *copy_text(const uint8_t *bytes, size_t length) {
  char *text = malloc(length + 1);
  memcpy(text, bytes, length);
  text[length] = 0;
  return text;
}

static int32_t initialize(pocket_runtime *owner, const pocket_guest_environment *env) {
  if (!owner || !env || !HAS_FIELD(env, pocket_guest_environment, sim_hz) || runtime) return -1;
  runtime = owner;
  environment = *env;
  host_name = copy_text(env->host, env->host_length);
  textures = calloc(env->texture_count + 1, sizeof *textures);
  const pocket_named_texture *texture = env->textures;
  for (size_t i = 0; i < env->texture_count; i++) {
    textures[i].name = copy_text(texture->name, texture->name_length);
    textures[i].values[0] = texture->handle;
    texture = NEXT_RECORD(texture, pocket_named_texture);
  }
  sprites = calloc(env->sprite_count + 1, sizeof *sprites);
  const pocket_named_sprite *sprite = env->sprites;
  for (size_t i = 0; i < env->sprite_count; i++) {
    sprites[i].name = copy_text(sprite->name, sprite->name_length);
    sprites[i].values[0] = sprite->handle;
    sprites[i].values[1] = (int32_t)sprite->frames;
    sprites[i].values[2] = (int32_t)sprite->columns;
    sprites[i].values[3] = (int32_t)sprite->step;
    sprite = NEXT_RECORD(sprite, pocket_named_sprite);
  }
  return 0;
}

static int32_t attach_worker(struct pocket_worker *core) {
  worker = core;
  return 0;
}

/* The runtime registers its collector's tracers in constructors (link.ld). */
extern void (*const pocket_module_init_begin[])(void) __attribute__((visibility("hidden")));
extern void (*const pocket_module_init_end[])(void) __attribute__((visibility("hidden")));

static void evaluate_body(void) {
  static char *argv[] = {"app", NULL};
  for (void (*const *init)(void) = pocket_module_init_begin; init < pocket_module_init_end; init++) (*init)();
  tsn2_uncaught_hook = uncaught;
  if (aot_start(1, argv, tsn2_gc.stack_base) != 0) pocket_module_stop("the program stopped while starting");
  tsn2_flush();
  /* Collect between frames when the nursery is nearly full. */
  tsn2_turn_on = true;
  tsn2_turn_slack = 128u << 10;
}
static int32_t evaluate(void) { return enter(evaluate_body); }

static void latch_body(void) {
  for (uint32_t i = 0; i < POCKET_WORKER_MAX_CHANNELS; i++) {
    Mirror *mirror = &mirrors[i];
    if (!mirror->bytes) continue;
    if (!mirror->snapshot) mirror->count = 0;
    for (uint32_t n = 0; n < mirror->capacity; n++) {
      const int32_t length = pocket_worker_channel_take(worker, i + 1, mirror->bytes + (size_t)n * mirror->size, mirror->size);
      if (length < 0) break;
      mirror->lengths[n] = (uint32_t)length;
      mirror->count = n + 1;
    }
  }
  if (latch_fn != TSN2_UNDEF) tsn2_call(latch_fn, TSN2_UNDEF, 0, NULL);
}
static int32_t latch_worker(void) { return enter(latch_body); }

static void frame_body(void) {
  if (frame_fn != TSN2_UNDEF) {
    const bool pointer = HAS_FIELD(input, pocket_guest_frame, scroll) && input->pointer;
    const size_t texts = HAS_FIELD(input, pocket_guest_frame, text_count) && input->text ? input->text_count : 0;
    const TsnV argv[6] = {
        tsn2_num(input->buttons), tsn2_num(input->analog), tsn2_num(input->right_analog),
        tsn2_num((double)input->axis_delta_count), tsn2_num((double)texts),
        pointer ? TSN2_TRUE : TSN2_FALSE,
    };
    tsn2_call(frame_fn, TSN2_UNDEF, 6, argv);
  }
  if (tsn2_pend) return;
  tsn2_ticks_and_rejections();
  tsn2_flush();
  tsn2_gc_turn();
}
static int32_t frame(const pocket_guest_frame *frame) {
  if (!frame || !HAS_FIELD(frame, pocket_guest_frame, motion)) return -1;
  input = frame;
  const int32_t status = enter(frame_body);
  input = NULL;
  return status;
}

static void collect_body(void) { tsn2_ticks_and_rejections(); }
static int32_t collect(void) { return enter(collect_body); }

static const char *last_error(void) { return error; }

static void stats(pocket_native_stats *out) {
  out->minor_collections = (uint32_t)tsn2_gc.n_minor;
  out->major_collections = (uint32_t)tsn2_gc.n_major;
  out->live_bytes = (uint32_t)tsn2_gc.used;
  out->longest_minor_us = (uint32_t)(tsn2_gc.max_minor / 1000);
  out->longest_major_us = (uint32_t)(tsn2_gc.max_major / 1000);
  out->minor_us = tsn2_gc.ns_minor / 1000;
  out->major_us = tsn2_gc.ns_major / 1000;
}

__attribute__((visibility("default"), used)) const pocket_native_module pocket_native_entry = {
    .struct_size = sizeof(pocket_native_module),
    .initialize = initialize,
    .attach_worker = attach_worker,
    .evaluate = evaluate,
    .latch_worker = latch_worker,
    .frame = frame,
    .collect = collect,
    .error = last_error,
    .stats = stats,
};
