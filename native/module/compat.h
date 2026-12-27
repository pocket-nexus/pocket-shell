/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Included before every unit of a module: what tsn's runtime expects of a
 * hosted C library and picolibc states differently. */
#ifndef POCKET_MODULE_COMPAT_H
#define POCKET_MODULE_COMPAT_H
/* errno belongs to the module (libc.c), not to the calling task. */
#define __PICOLIBC_ERRNO_FUNCTION pocket_module_errno
#include <errno.h>
#include <time.h>
#ifndef CLOCK_MONOTONIC
#define CLOCK_MONOTONIC ((clockid_t)4)
#endif
int aot_clock_gettime(clockid_t id, struct timespec *out);
#define clock_gettime aot_clock_gettime
/* 32-bit GCC has no __int128 and lays _BitInt(128) out the same way. */
#define __int128 _BitInt(128)
#endif
