/* SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * The part of the C library a module carries itself: memory and clocks from
 * the loader (abi.h), output as log lines, and fixed answers for files,
 * processes and the environment, which a guest does not have. Everything
 * else tsn's runtime calls is imported from the program (exports.h).
 */
#include <errno.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <time.h>

#include "abi.h"

extern void pocket_module_stop(const char *why) __attribute__((noreturn));
extern void pocket_module_note(const char *line);

/* ---- memory --------------------------------------------------------------- */

void *malloc(size_t size) { return pocket_native_malloc(size); }
void *calloc(size_t count, size_t size) {
  size_t bytes;
  if (__builtin_mul_overflow(count, size, &bytes)) return NULL;
  void *out = pocket_native_malloc(bytes);
  if (out) memset(out, 0, bytes);
  return out;
}
void *realloc(void *pointer, size_t size) { return pocket_native_realloc(pointer, size); }
void free(void *pointer) { pocket_native_free(pointer); }
void *memalign(size_t align, size_t size) { return pocket_native_memalign(align, size); }
size_t malloc_usable_size(void *pointer) { return pocket_native_usable_size(pointer); }
char *strdup(const char *text) {
  const size_t length = strlen(text) + 1;
  char *out = malloc(length);
  return out ? memcpy(out, text, length) : NULL;
}

/* ---- output --------------------------------------------------------------- */

/* Only their addresses are used. */
static char streams[2];
#undef stdout
#undef stderr
FILE *stdout = (FILE *)&streams[0];
FILE *stderr = (FILE *)&streams[1];

static char lines[2][240];
static size_t lengths[2];
static void end_line(int stream) {
  lines[stream][lengths[stream]] = 0;
  if (stream == 1) pocket_module_note(lines[1]);
  pocket_native_log(stream, lines[stream], lengths[stream]);
  lengths[stream] = 0;
}
static void put(int stream, const char *text, size_t length) {
  for (size_t i = 0; i < length; i++) {
    if (text[i] == '\n') {
      end_line(stream);
      continue;
    }
    if (lengths[stream] == sizeof lines[0] - 1) end_line(stream);
    lines[stream][lengths[stream]++] = text[i];
  }
}
static int stream_of(const FILE *file) { return file == stderr; }
size_t fwrite(const void *data, size_t size, size_t count, FILE *file) {
  put(stream_of(file), data, size * count);
  return count;
}
int fputs(const char *text, FILE *file) {
  put(stream_of(file), text, strlen(text));
  return 0;
}
int fputc(int c, FILE *file) {
  const char text = (char)c;
  put(stream_of(file), &text, 1);
  return c;
}
int fprintf(FILE *file, const char *format, ...) {
  char text[240];
  va_list args;
  va_start(args, format);
  const int length = vsnprintf(text, sizeof text, format, args);
  va_end(args);
  if (length > 0) put(stream_of(file), text, (size_t)length < sizeof text ? (size_t)length : sizeof text - 1);
  return length;
}
int fflush(FILE *file) {
  (void)file;
  return 0;
}
FILE *fopen(const char *path, const char *mode) {
  (void)path, (void)mode;
  return NULL;
}
int fclose(FILE *file) {
  (void)file;
  return 0;
}
ssize_t write(int fd, const void *data, size_t length) {
  put(fd == 2, data, length);
  return (ssize_t)length;
}

void aot_log(const char *line) { pocket_native_log(0, line, strlen(line)); }

/* ---- the program's end ---------------------------------------------------- */

void exit(int code) {
  (void)code;
  if (lengths[1]) end_line(1);
  pocket_module_stop("the program exited");
}
void abort(void) { exit(134); }
int atexit(void (*handler)(void)) {
  (void)handler;
  return 0;
}
void __assert_func(const char *file, int line, const char *function, const char *expression) {
  char text[160];
  snprintf(text, sizeof text, "%s:%d: %s: %s", file, line, function ? function : "", expression);
  pocket_module_stop(text);
}

/* ---- clocks --------------------------------------------------------------- */

int aot_clock_gettime(clockid_t id, struct timespec *out) {
  const uint64_t us = id == CLOCK_REALTIME ? pocket_native_epoch_us() : pocket_native_monotonic_us();
  out->tv_sec = (time_t)(us / 1000000u);
  out->tv_nsec = (long)(us % 1000000u) * 1000;
  return 0;
}
time_t time(time_t *out) {
  const time_t now = (time_t)(pocket_native_epoch_us() / 1000000u);
  if (out) *out = now;
  return now;
}
void tzset(void) {}
int nanosleep(const struct timespec *wanted, struct timespec *left) {
  (void)wanted, (void)left;
  return 0;
}
int usleep(unsigned long us) {
  (void)us;
  return 0;
}

/* ---- what a guest does not have ------------------------------------------- */

static int module_errno;
int *pocket_module_errno(void) { return &module_errno; }

/* The collector's settings, which tsn reads from the environment. */
char *getenv(const char *name) {
  static const struct {
    const char *name, *value;
  } settings[] = {
      {"TSN2_GC_NURSERY", "768K"},
      {"TSN2_GC_OLD_MIN", "3M"},
      {"TSN2_GC_STATS", "1"}, /* time the collections, for pocket_native_stats */
  };
  for (size_t i = 0; i < sizeof settings / sizeof *settings; i++)
    if (strcmp(name, settings[i].name) == 0) return (char *)settings[i].value;
  return NULL;
}
int setenv(const char *name, const char *value, int replace) {
  (void)name, (void)value, (void)replace;
  return 0;
}
int unsetenv(const char *name) {
  (void)name;
  return 0;
}
int isatty(int fd) {
  (void)fd;
  return 0;
}
int open(const char *path, int flags, ...) {
  (void)path, (void)flags;
  module_errno = ENOENT;
  return -1;
}
ssize_t read(int fd, void *to, size_t length) {
  (void)fd, (void)to, (void)length;
  return -1;
}
ssize_t pread(int fd, void *to, size_t length, off_t at) {
  (void)fd, (void)to, (void)length, (void)at;
  return -1;
}
ssize_t pwrite(int fd, const void *from, size_t length, off_t at) {
  (void)fd, (void)from, (void)length, (void)at;
  return -1;
}
ssize_t readlink(const char *path, char *to, size_t length) {
  (void)path, (void)to, (void)length;
  return -1;
}
/* No unwind tables are kept, so a stack trace has no frames. */
int _Unwind_Backtrace(void *step, void *context) {
  (void)step, (void)context;
  return 5;
}
uintptr_t _Unwind_GetIP(void *context) {
  (void)context;
  return 0;
}
