/* SPDX-License-Identifier: GPL-3.0-or-later */
/* The functions guest.c gives to host.ts. tsn's console host header reads
 * this file (aot_natives.h) in every unit of a module. */
extern TsnV __tsn2_pocket_op(TsnV index, TsnV a, TsnV b, TsnV c, TsnV d, TsnV e, TsnV f);
extern TsnV __tsn2_pocket_op_count(void);
extern TsnV __tsn2_pocket_op_name(TsnV index);
extern TsnV __tsn2_pocket_environment(TsnV field);
extern TsnV __tsn2_pocket_asset(TsnV kind, TsnV index, TsnV field);
extern TsnV __tsn2_pocket_pak(void);
extern TsnV __tsn2_pocket_list(TsnV which);
extern TsnV __tsn2_pocket_text(TsnV index, TsnV field);
extern TsnV __tsn2_pocket_channel(TsnV op, TsnV id, TsnV value);
extern TsnV __tsn2_pocket_register(TsnV frame, TsnV latch);
