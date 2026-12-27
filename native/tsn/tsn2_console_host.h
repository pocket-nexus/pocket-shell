// tsn2_console_host.h: stands in for tsn2_node.h where there is no operating
// system to speak of. Files, processes and sockets answer with fixed values.
#ifndef TSN2_CONSOLE_HOST_H
#define TSN2_CONSOLE_HOST_H

#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <time.h>

TSN2_FN char *tsn2_node_utf8(TsnV v, size_t *n) {
  TsnBuf2 b = {0};
  tsn2_str_utf8out(&b, tsn2_s(tsn2_isstr(v) ? v : tsn2_tostr(v)));
  if (n) *n = b.n;
  tsn2_bput(&b, "", 1);
  return b.p;
}
TSN2_FN TsnV tsn2_node_from_utf8(const char *p, size_t n) { return tsn2_sv(tsn2_str_utf8(p, n)); }
TSN2_FN char *tsn2_node_cstr(TsnV v) { return tsn2_node_utf8(v, NULL); }
TSN2_FN TsnV tsn2_node_str(const char *p) { return tsn2_node_from_utf8(p, strlen(p)); }
TSN2_FN int tsn2_node_int(TsnV v) { return (int)tsn2_toi32(tsn2_tonum(v)); }

TSN2_FN TsnV *tsn2_node_vals(size_t n) {
  TsnV *a = (TsnV *)malloc(sizeof(TsnV) * (n ? n : 1));
  for (size_t i = 0; i < n; i++) a[i] = TSN2_UNDEF;
  return a;
}
TSN2_FN TsnV tsn2_node_strs(int n, const char *const *v) {
  TsnV *a = tsn2_node_vals((size_t)(n > 0 ? n : 0));
  TSN2_TMP_ROOTS(a, n > 0 ? n : 0);
  for (int i = 0; i < n; i++) a[i] = tsn2_node_str(v[i]);
  TsnV r = tsn2_new_arr((uint32_t)n, a);
  free(a);
  return r;
}

TSN2_FN void tsn2_node_throw(int e, const char *syscall, TsnV path, TsnV dest) {
  (void)path; (void)dest;
  char msg[128];
  snprintf(msg, sizeof msg, "errno %d in %s", e, syscall ? syscall : "io");
  tsn2_raise(TSN2_E_ERROR, msg);
}

// Node error & object helpers referenced by built-in prelude modules
TSN2_FN TsnV __tsn2_err_code_header(TsnV e, TsnV code) { (void)e; (void)code; return TSN2_UNDEF; }
TSN2_FN TsnV __tsn2_errname(TsnV e) { (void)e; return tsn2_node_str("EINVAL"); }
TSN2_FN TsnV __tsn2_errmsg(TsnV e) { (void)e; return tsn2_node_str("error"); }
TSN2_FN TsnV __tsn2_kind(TsnV v) { return tsn2_num(tsn2_isobj(v) ? (double)tsn2_o(v)->hc->kind : -1.0); }
TSN2_VAR TsnHC2 *tsn2_console_nullroot;
TSN2_FN TsnV __tsn2_null_object(void) {
  if (!tsn2_console_nullroot) tsn2_console_nullroot = tsn2_hc_newroot(4, TSN2_K_PLAIN, NULL);
  return tsn2_ov(tsn2_obj_alloc(tsn2_console_nullroot));
}
TSN2_FN TsnV __tsn2_unsupported(TsnV what) {
  char *w = tsn2_node_cstr(what);
  tsn2_unsup(w);
  free(w);
  return TSN2_UNDEF;
}

// Process / OS / timing stubs
TSN2_FN TsnV __tsn2_argv(void) {
  static const char *const av[2] = { "app", "app" };
  return tsn2_node_strs(2, av);
}
TSN2_FN TsnV __tsn2_environ(void) { return tsn2_new_arr(0, NULL); }
TSN2_FN TsnV __tsn2_cwd(void) { return tsn2_node_str("/app"); }
TSN2_FN TsnV __tsn2_chdir(TsnV dir) { (void)dir; return TSN2_UNDEF; }
TSN2_FN TsnV __tsn2_setenv(TsnV k, TsnV v) { (void)k; (void)v; return TSN2_TRUE; }
TSN2_FN TsnV __tsn2_unsetenv(TsnV k) { (void)k; return TSN2_TRUE; }
TSN2_FN TsnV __tsn2_pid(void) { return tsn2_num(1.0); }
TSN2_FN TsnV __tsn2_ppid(void) { return tsn2_num(0.0); }
TSN2_FN TsnV __tsn2_id(TsnV which) { (void)which; return tsn2_num(0.0); }
TSN2_FN TsnV __tsn2_uname(void) {
  static const char *const uv[5] = { "Console", "console", "1", "console", "console" };
  return tsn2_node_strs(5, uv);
}
TSN2_FN TsnV __tsn2_exit(TsnV code) { (void)code; return TSN2_UNDEF; }
TSN2_FN TsnV __tsn2_std_write(TsnV fd, TsnV s) {
  size_t n; char *t = tsn2_node_utf8(s, &n);
  if (tsn2_node_int(fd) == 2) { tsn2_flush(); fwrite(t, 1, n, stderr); fflush(stderr); }
  else tsn2_out(t, n);
  free(t);
  return TSN2_TRUE;
}
TSN2_FN TsnV __tsn2_emit_warning_text(TsnV text) {
  char *t = tsn2_node_cstr(text);
  fprintf(stderr, "[tsn-warn] %s\n", t);
  free(t);
  return TSN2_UNDEF;
}
TSN2_VAR struct timespec tsn2_console_t0;
TSN2_VAR int tsn2_console_t0_ready;
TSN2_FN TsnV __tsn2_hrtime(void) {
  struct timespec t; tsn2_clock_mono(&t);
  TsnV a[2] = { tsn2_num((double)t.tv_sec), tsn2_num((double)t.tv_nsec) };
  return tsn2_new_arr(2, a);
}
TSN2_FN TsnV __tsn2_since_start_ms(void) {
  struct timespec t; tsn2_clock_mono(&t);
  if (!tsn2_console_t0_ready) { tsn2_console_t0 = t; tsn2_console_t0_ready = 1; }
  return tsn2_num((double)(t.tv_sec - tsn2_console_t0.tv_sec) * 1e3 + (double)(t.tv_nsec - tsn2_console_t0.tv_nsec) / 1e6);
}
TSN2_FN TsnV __tsn2_isatty(TsnV fd) { (void)fd; return TSN2_FALSE; }
TSN2_FN TsnV __tsn2_hostname(void) { return tsn2_node_str("console"); }
TSN2_FN TsnV __tsn2_pw_home(void) { return tsn2_node_str("/app"); }
TSN2_FN TsnV __tsn2_ncpu(void) { return tsn2_num(1.0); }
TSN2_FN TsnV __tsn2_clk_tck(void) { return tsn2_num(100.0); }
TSN2_FN TsnV __tsn2_read_text(TsnV path) { (void)path; return TSN2_UNDEF; }
TSN2_FN TsnV __tsn2_getpriority(TsnV pid) { (void)pid; return tsn2_num(0.0); }
TSN2_FN TsnV __tsn2_setpriority(TsnV pid, TsnV prio) { (void)pid; (void)prio; return TSN2_UNDEF; }
TSN2_FN TsnV __tsn2_available_memory(void) { return tsn2_num(48.0 * 1024.0 * 1024.0); }
TSN2_FN TsnV __tsn2_constrained_memory(void) { return tsn2_num(64.0 * 1024.0 * 1024.0); }
TSN2_FN TsnV __tsn2_memory_usage(void) {
  size_t open = tsn2_gc.hole_start && tsn2_gc.top > tsn2_gc.hole_start ? (size_t)(tsn2_gc.top - tsn2_gc.hole_start) : 0;
  size_t nspan = tsn2_gc.nlo && tsn2_gc.nhi > tsn2_gc.nlo ? (size_t)(tsn2_gc.nhi - tsn2_gc.nlo) : 0;
  TsnV a[3] = { tsn2_num(0), tsn2_num((double)((size_t)(tsn2_gc.hi - tsn2_gc.lo) + nspan)), tsn2_num((double)(tsn2_gc.used + tsn2_gc.nursery_bytes + open)) };
  return tsn2_new_arr(3, a);
}
TSN2_FN TsnV __tsn2_rusage(void) {
  TsnV a[16];
  for (int i = 0; i < 16; i++) a[i] = tsn2_num(0);
  return tsn2_new_arr(16, a);
}
TSN2_FN TsnV __tsn2_umask(TsnV mask) { (void)mask; return tsn2_num(022); }
TSN2_FN TsnV __tsn2_set_exit_hook(TsnV fn) { (void)fn; return TSN2_UNDEF; }
TSN2_FN TsnV __tsn2_set_uncaught_hook(TsnV fn) { (void)fn; return TSN2_UNDEF; }
TSN2_FN TsnV __tsn2_signal_set(TsnV s, TsnV on, TsnV fn) { (void)s; (void)on; (void)fn; return TSN2_FALSE; }
TSN2_FN TsnV __tsn2_kill(TsnV pid, TsnV sig) { (void)pid; (void)sig; return TSN2_FALSE; }

// Inspect & formatting (uses tsn2_inspect.h already included by tsn2.h)
TSN2_FN TsnV __tsn2_inspect(TsnV v) { TsnSB2 b = {0}; tsn2_inspect_into(&b, v, 2, false); return tsn2_sv(tsn2_sb_done(&b)); }
TSN2_FN TsnV __tsn2_inspect_opts(TsnV v, TsnV depth, TsnV hidden, TsnV brk, TsnV compact, TsnV colors) {
  double d = tsn2_tonum(depth); int di = d < 0 || d > 1e6 ? 1000000 : (int)d;
  double bl = tsn2_tonum(brk); int bi = bl != bl ? 80 : bl > 1e9 ? 1000000000 : bl < 1 ? 1 : (int)bl;
  double cd = tsn2_tonum(compact); int ci = !(cd >= 1) ? -1 : cd > 1e6 ? 1000000 : (int)cd;
  TsnSB2 b = {0}; tsn2_inspect_into3(&b, v, di, tsn2_truthy(hidden), bi, ci, tsn2_truthy(colors));
  return tsn2_sv(tsn2_sb_done(&b));
}
TSN2_FN TsnV __tsn2_inspect_call(TsnV v, TsnV opts, TsnV depth, TsnV colors) {
  TsnV a[4] = { v, opts, depth, colors };
  return tsn2_inspect_call(4, a);
}

// Optional ICU / IDNA / OpenSSL stubs (referenced only by unused Node URL/Intl/crypto prelude paths)
TSN2_FN TsnV __tsn2_icu_default_en_us(void) { return TSN2_TRUE; }
TSN2_FN TsnV __tsn2_icu_locale(TsnV op, TsnV s) { (void)op; return tsn2_isstr(s) ? s : tsn2_node_str("en-US"); }
TSN2_FN TsnV __tsn2_icu_collate(TsnV av, TsnV bv, TsnV strength) {
  (void)strength;
  int c = tsn2_str_cmp(tsn2_tostr_s(av), tsn2_tostr_s(bv));
  return tsn2_num(c < 0 ? -1.0 : c > 0 ? 1.0 : 0.0);
}
TSN2_FN TsnV __tsn2_icu_number(TsnV x, TsnV opt) { (void)opt; return tsn2_tostr(x); }
TSN2_FN TsnV __tsn2_net_idna(TsnV domain, TsnV unicode) { (void)unicode; return domain; }
TSN2_FN TsnV __tsn2_ossl_cipher_names(void) { return tsn2_new_arr(0, NULL); }
TSN2_FN TsnV __tsn2_ossl_key_equal(TsnV a, TsnV b, TsnV priv) { (void)a; (void)b; (void)priv; return TSN2_FALSE; }

#include "tsn2_bytes.h"
#include "tsn2_elem.h"
#include "tsn2_js.h"

// The app's own natives: one `TsnV __tsn2_<name>(TsnV, ...)` declaration each.
#include "aot_natives.h"

#endif
