// SPDX-License-Identifier: GPL-3.0-or-later
// @pocket-shell/runtime/clock — the console's own time zone (`globalThis.clock`).
//
// A host on an operating system that keeps the time zone provides it, and its
// Date.now() is UTC. A 3DS, a Tab5 and a PSP provide none: their clock reads
// local time as if it were UTC, and the zone comes from a linked computer.
//
//   offsetMinutes() -> int    minutes east of UTC now, daylight saving included

export interface ClockOps {
  offsetMinutes(): number;
}

/** Minutes east of UTC by the console's own setting, or null without one. */
export function hostOffsetMinutes(): number | null {
  const ops = (globalThis as { clock?: Partial<ClockOps> }).clock;
  if (typeof ops?.offsetMinutes !== "function") return null;
  const minutes = ops.offsetMinutes();
  return Number.isInteger(minutes) && Math.abs(minutes) <= 14 * 60 ? minutes : null;
}
