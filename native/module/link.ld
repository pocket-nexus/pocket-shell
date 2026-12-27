/* SPDX-License-Identifier: GPL-3.0-or-later */
/* A native guest module, linked at 0: code and constants, then writable
 * data, then zeroed memory (abi.h). The collector scans the span between
 * aot_statics_begin and aot_statics_end for references into its heap; the
 * tables tsn emits into named sections and never writes stay outside it. */
OUTPUT_ARCH(riscv)
ENTRY(pocket_native_entry)
PHDRS { image PT_LOAD FLAGS(7); links PT_LOAD FLAGS(4); dynamic PT_DYNAMIC; }
SECTIONS
{
  . = 0;
  .text : { *(.text.hot .text.hot.*) *(.text .text.*) *(.plt) } :image
  .rodata : ALIGN(16) { *(.rodata .rodata.* .srodata .srodata.*) *(tsn2_srcz) }
  image_code_end = .;
  .data.rel.ro : ALIGN(64) { *(.data.rel.ro .data.rel.ro.*) }
  .tables : ALIGN(8) {
    PROVIDE_HIDDEN(pocket_module_init_begin = .); KEEP(*(SORT_BY_INIT_PRIORITY(.init_array.*) .init_array)) PROVIDE_HIDDEN(pocket_module_init_end = .); . = ALIGN(8);
    PROVIDE_HIDDEN(__start_tsn2_fncnt = .); KEEP(*(tsn2_fncnt)) PROVIDE_HIDDEN(__stop_tsn2_fncnt = .); . = ALIGN(8);
    PROVIDE_HIDDEN(__start_tsn2_fns = .); KEEP(*(tsn2_fns)) PROVIDE_HIDDEN(__stop_tsn2_fns = .); . = ALIGN(8);
    PROVIDE_HIDDEN(__start_tsn2_fnstr = .); KEEP(*(tsn2_fnstr)) PROVIDE_HIDDEN(__stop_tsn2_fnstr = .); . = ALIGN(8);
    PROVIDE_HIDDEN(__start_tsn2_oroots = .); KEEP(*(tsn2_oroots)) PROVIDE_HIDDEN(__stop_tsn2_oroots = .); . = ALIGN(8);
    PROVIDE_HIDDEN(__start_tsn2_ptab = .); KEEP(*(tsn2_ptab)) PROVIDE_HIDDEN(__stop_tsn2_ptab = .); . = ALIGN(8);
    PROVIDE_HIDDEN(__start_tsn2_roots = .); KEEP(*(tsn2_roots)) PROVIDE_HIDDEN(__stop_tsn2_roots = .); . = ALIGN(8);
    PROVIDE_HIDDEN(__start_tsn2_src = .); KEEP(*(tsn2_src)) PROVIDE_HIDDEN(__stop_tsn2_src = .);
  }
  .got : ALIGN(8) { *(.got .got.plt) }
  .data : ALIGN(16) {
    PROVIDE_HIDDEN(aot_statics_begin = .);
    PROVIDE_HIDDEN(__start_tsn2_ic = .); KEEP(*(tsn2_ic)) PROVIDE_HIDDEN(__stop_tsn2_ic = .); . = ALIGN(16);
    PROVIDE_HIDDEN(__start_tsn2_pics = .); KEEP(*(tsn2_pics)) PROVIDE_HIDDEN(__stop_tsn2_pics = .); . = ALIGN(16);
    *(.data .data.* .sdata .sdata.*)
  }
  .bss : ALIGN(16) { *(.sbss .sbss.* .bss .bss.* COMMON) . = ALIGN(16); PROVIDE_HIDDEN(aot_statics_end = .); }
  image_end = .;
  /* Read by native/image.ts from the linked file; not part of the image. */
  .dynamic : ALIGN(4096) { *(.dynamic) } :links :dynamic
  .dynsym : { *(.dynsym) } :links
  .dynstr : { *(.dynstr) }
  .hash : { *(.hash) }
  .rela.dyn : { *(.rela.dyn) }
  .rela.plt : { *(.rela.plt) }
  /DISCARD/ : { *(.eh_frame .eh_frame.* .eh_frame_hdr .comment .note .note.* .riscv.attributes .interp) }
}
