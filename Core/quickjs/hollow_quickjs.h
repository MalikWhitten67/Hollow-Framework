#ifndef HOLLOW_QUICKJS_H
#define HOLLOW_QUICKJS_H

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Generic embedded QuickJS host for Hollow bundles.
 *
 * The host installs two globals before evaluating a bundle:
 *   __hollowNative  flat, JS-friendly wrappers over the 69-symbol Hollow C ABI
 *   __hollowHost    { platform, setTimeout, clearTimeout, log, now }
 *
 * The linking platform backend supplies the hollow_* ABI symbols. This file is
 * platform-neutral: Android JNI and the Linux test harness both use it.
 */

typedef struct HollowQuickJs HollowQuickJs;
typedef void (*HollowQuickJsLogFn)(void *user, const char *message);

/* Creates a runtime and installs the bridge globals. `platform` is reported to
 * JS as __hollowHost.platform ("android", "linux", ...). log_fn may be NULL. */
HollowQuickJs *hollow_quickjs_create(
    const char *platform, HollowQuickJsLogFn log_fn, void *log_user);

void hollow_quickjs_destroy(HollowQuickJs *rt);

/* Optional app files directories (Android): bundled APK assets extracted to
 * asset_dir and a writable cache_dir for rasterized images. Either may be
 * NULL/empty. Call before evaluating the bundle so JS image sources resolve. */
void hollow_quickjs_set_directories(HollowQuickJs *rt, const char *asset_dir, const char *cache_dir);

/* Evaluates a global script (a Bun IIFE bundle). Returns 1 on success and 0 on
 * a JS syntax/runtime error, which is reported through the log callback. */
int hollow_quickjs_eval(
    HollowQuickJs *rt, const char *source, size_t length, const char *filename);

/* Advances virtual time to now_ms, runs due timers and pending promise jobs.
 * Returns the number of timer/job callbacks executed. */
int hollow_quickjs_pump(HollowQuickJs *rt, long long now_ms);

/* Non-zero when a timer is armed or a promise job is waiting. */
int hollow_quickjs_has_pending(HollowQuickJs *rt);

/* Absolute time (same clock as pump) of the earliest timer, or -1 if none. */
long long hollow_quickjs_next_timeout(HollowQuickJs *rt);

#ifdef __cplusplus
}
#endif

#endif /* HOLLOW_QUICKJS_H */
