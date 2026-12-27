/*
 * The wall clock (clock.c): from SNTP, started with the radio, and from the
 * Hub at a link until SNTP answered.
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

void clock_start(void);
void clock_from_hub(int64_t utc_ms);
/* True once the clock has been set, false after `ms` without. */
bool clock_wait(uint32_t ms);
