/* SPDX-License-Identifier: GPL-3.0-or-later */
/* The system font instance.c gives the runtime: the font pack build.ts bakes,
 * in the program's read-only data. POCKETJS_SYSTEM_FONT is its path. */
  .section .rodata.pocket_system_font, "a", %progbits
  .balign 4
  .global pocket_system_font_size
pocket_system_font_size:
  .word 1f - pocket_system_font
  .global pocket_system_font
pocket_system_font:
  .incbin POCKETJS_SYSTEM_FONT
1:
  .section .note.GNU-stack, "", %progbits
