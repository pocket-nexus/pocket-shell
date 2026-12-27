// SPDX-License-Identifier: GPL-3.0-or-later
// The host functions of a native guest, as TypeScript sees them. The build
// puts this file in tsn's library (as node:wasi, whose own module a guest has
// no use for), which is where tsn accepts declarations of native functions;
// guest.c defines them.
declare function __tsn2_pocket_op(index: number, a: any, b: any, c: any, d: any, e: any, f: any): any
declare function __tsn2_pocket_op_count(): number
declare function __tsn2_pocket_op_name(index: number): any
declare function __tsn2_pocket_environment(field: number): any
declare function __tsn2_pocket_asset(kind: number, index: number, field: number): any
declare function __tsn2_pocket_pak(): any
declare function __tsn2_pocket_list(which: number): any
declare function __tsn2_pocket_text(index: number, field: number): any
declare function __tsn2_pocket_channel(op: number, id: any, value: any): any
declare function __tsn2_pocket_register(frame: any, latch: any): void

export const op = (index: number, a: any, b: any, c: any, d: any, e: any, f: any): any => __tsn2_pocket_op(index, a, b, c, d, e, f)
export const opCount = (): number => __tsn2_pocket_op_count()
export const opName = (index: number): any => __tsn2_pocket_op_name(index)
export const environment = (field: number): any => __tsn2_pocket_environment(field)
export const asset = (kind: number, index: number, field: number): any => __tsn2_pocket_asset(kind, index, field)
export const pak = (): any => __tsn2_pocket_pak()
export const list = (which: number): any => __tsn2_pocket_list(which)
export const text = (index: number, field: number): any => __tsn2_pocket_text(index, field)
export const channel = (op: number, id: any, value: any): any => __tsn2_pocket_channel(op, id, value)
export const register = (frame: any, latch: any): void => __tsn2_pocket_register(frame, latch)
