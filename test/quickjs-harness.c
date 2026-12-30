/*
 * Headless end-to-end test for the embedded QuickJS host (Core/quickjs) and
 * the Bun-built Android bundle (android/app/src/main/assets/hollow-app.js).
 *
 * It runs the real bundle against the real shared command queue, input queues
 * and CSS engine (Core/common), with a stub backend (quickjs_stub_backend.c)
 * that snapshots each submitted frame instead of drawing it. This is the same
 * code path libhollow.so uses on Android, minus JNI, ANativeWindow and the
 * software rasterizer (those are compile-checked only; see docs/ANDROID-POC.md).
 *
 * Build & run (from the repo root):
 *   gcc -O1 -g -std=c11 -D_GNU_SOURCE \
 *       -I Core/quickjs/vendor -I Core \
 *       test/quickjs-harness.c test/quickjs_stub_backend.c \
 *       Core/quickjs/hollow_quickjs.c Core/common/hollow_core.c Core/common/hollow_css.c \
 *       Core/quickjs/vendor/{quickjs,cutils,dtoa,libregexp,libunicode}.c \
 *       -lm -o /tmp/hollow-quickjs-harness
 *   /tmp/hollow-quickjs-harness android/app/src/main/assets/hollow-app.js
 */
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../Core/hollow.h"
#include "quickjs_stub_backend.h"
#include "../Core/quickjs/hollow_quickjs.h"

static int g_checks = 0;
static int g_failures = 0;
static int g_verbose = 0;

static void check(int condition, const char *format, ...) {
    va_list args;
    va_start(args, format);
    g_checks++;
    if (!condition) g_failures++;
    printf("[%s] ", condition ? "ok" : "FAIL");
    vprintf(format, args);
    printf("\n");
    va_end(args);
    fflush(stdout);
}

/* ---------------------------------------------------------
   Log capture (any JS exception ends up here)
   --------------------------------------------------------- */

static int g_log_count = 0;
static int g_dump_logs = 0;

static void harness_log(void *user, const char *message) {
    (void)user;
    g_log_count++;
    if (g_dump_logs || g_log_count <= 20) fprintf(stderr, "  [js] %s\n", message ? message : "(null)");
}

/* ---------------------------------------------------------
   Frame inspection helpers
   --------------------------------------------------------- */

static const char *TYPE_NAMES[] = {"?", "RECT", "TEXT", "ROUNDRECT", "LINE", "CIRCLE", "IMAGE", "GRADIENT"};

static const char *type_name(int type) {
    if (type >= 1 && type <= 7) return TYPE_NAMES[type];
    return "?";
}

static int frame_type_count(int type) {
    int n = stub_frame_length(), count = 0;
    for (int i = 0; i < n; i++) {
        const HollowCommand *c = stub_frame_command(i);
        if (c->type == type) count++;
    }
    return count;
}

static const char *last_texts[1024];
static int last_text_count = 0;

/* Re-reads the current frame's text commands, so checks can look for exact
 * matches after searching for substrings. */
static void frame_text_rescan(void) {
    last_text_count = 0;
    int n = stub_frame_length();
    for (int i = 0; i < n && last_text_count < 1024; i++) {
        const HollowCommand *c = stub_frame_command(i);
        if (c->type == HOLLOW_CMD_TEXT) last_texts[last_text_count++] = c->text;
    }
}

static int frame_has_text(const char *needle) {
    frame_text_rescan();
    for (int i = 0; i < last_text_count; i++) {
        if (strstr(last_texts[i], needle)) return 1;
    }
    return 0;
}

static int frame_has_text_exact(const char *expected) {
    frame_text_rescan();
    for (int i = 0; i < last_text_count; i++) {
        if (strcmp(last_texts[i], expected) == 0) return 1;
    }
    return 0;
}

/* Finds the "<seconds> s" timer readout rendered by the demo. */
static int frame_elapsed_seconds(double *out) {
    frame_text_rescan();
    for (int i = 0; i < last_text_count; i++) {
        const char *text = last_texts[i];
        char *end = NULL;
        double value = strtod(text, &end);
        if (end != text && strcmp(end, " s") == 0) {
            if (out) *out = value;
            return 1;
        }
    }
    return 0;
}

/* Finds the bounding box of a ROUNDRECT drawn with the given border color. */
static int frame_find_roundrect_by_border(int border_rgb, int *x, int *y, int *w, int *h) {
    int n = stub_frame_length();
    for (int i = 0; i < n; i++) {
        const HollowCommand *c = stub_frame_command(i);
        if (c->type != HOLLOW_CMD_ROUNDRECT) continue;
        if (c->border_color != (border_rgb & 0xFFFFFF)) continue;
        if (x) *x = c->x;
        if (y) *y = c->y;
        if (w) *w = c->width;
        if (h) *h = c->height;
        return 1;
    }
    return 0;
}

static void dump_frame(void) {
    int n = stub_frame_length();
    printf("  frame %d: %d commands\n", stub_frame_count(), n);
    for (int i = 0; i < n; i++) {
        const HollowCommand *c = stub_frame_command(i);
        printf("    #%02d %-9s x=%d y=%d w=%d h=%d", i, type_name(c->type), c->x, c->y, c->width, c->height);
        if (c->type == HOLLOW_CMD_TEXT) {
            printf(" font=%d maxw=%d text=\"%s\"", c->font_size, c->max_width, c->text);
        } else if (c->type == HOLLOW_CMD_GRADIENT) {
            printf(" from=#%06X to=#%06X %s", c->color & 0xFFFFFF, c->border_color & 0xFFFFFF,
                   c->border_width ? "vertical" : "horizontal");
        } else {
            printf(" color=#%06X border=%d/#%06X radius=%d", c->color & 0xFFFFFF, c->border_width,
                   c->border_color & 0xFFFFFF, c->border_radius);
        }
        printf("\n");
    }
}

/* ---------------------------------------------------------
   Pump loop (stands in for Choreographer + nativePump)
   --------------------------------------------------------- */

static long long g_now = 0;

static int pump_frames(HollowQuickJs *rt, int frames) {
    int callbacks = 0;
    for (int i = 0; i < frames; i++) {
        g_now += 16;
        callbacks += hollow_quickjs_pump(rt, g_now);
    }
    return callbacks;
}

int main(int argc, char **argv) {
    const char *bundle_path = "android/app/src/main/assets/hollow-app.js";
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--dump") == 0) { g_verbose = 1; g_dump_logs = 1; }
        else if (strcmp(argv[i], "--verbose") == 0) { g_verbose = 1; }
        else bundle_path = argv[i];
    }

    FILE *file = fopen(bundle_path, "rb");
    if (!file) {
        fprintf(stderr, "cannot open bundle: %s\n", bundle_path);
        return 2;
    }
    fseek(file, 0, SEEK_END);
    long size = ftell(file);
    fseek(file, 0, SEEK_SET);
    char *source = (char *)malloc((size_t)size + 1);
    if (!source || fread(source, 1, (size_t)size, file) != (size_t)size) {
        fprintf(stderr, "cannot read bundle: %s\n", bundle_path);
        fclose(file);
        free(source);
        return 2;
    }
    source[size] = '\0';
    fclose(file);
    printf("bundle: %s (%ld bytes)\n", bundle_path, size);

    stub_reset_state();
    stub_begin_session(360, 640, 1.0f);

    g_now = 1000;
    HollowQuickJs *rt = hollow_quickjs_create("harness", harness_log, NULL);
    check(rt != NULL, "QuickJS runtime created");
    if (!rt) return 1;

    /* Seed the shared clock the same way android_jni.c does before eval. */
    hollow_quickjs_pump(rt, g_now);

    /* ---- 1. Evaluate the Bun IIFE bundle ---- */
    int evaluated = hollow_quickjs_eval(rt, source, (size_t)size, "hollow-app.js");
    check(evaluated == 1, "bundle evaluated without JS errors");
    check(g_log_count == 0, "no JS errors or host.log output during startup (%d)", g_log_count);
    check(stub_is_running() == 1, "app created a Hollow window after async launchApp()");
    check(stub_frame_count() >= 1, "first frame submitted during startup (frames=%d)", stub_frame_count());
    free(source);

    if (g_verbose) dump_frame();

    /* ---- 2. First frame content ---- */
    int n_rect = frame_type_count(HOLLOW_CMD_RECT);
    int n_text = frame_type_count(HOLLOW_CMD_TEXT);
    int n_round = frame_type_count(HOLLOW_CMD_ROUNDRECT);
    int n_grad = frame_type_count(HOLLOW_CMD_GRADIENT);
    printf("  frame commands: %d rect, %d gradient, %d roundrect, %d text\n", n_rect, n_grad, n_round, n_text);
    check(n_rect > 0, "renders plain rectangles (pill / backgrounds)");
    check(n_grad == 1, "renders exactly one gradient (hero card)");
    check(n_round >= 2, "renders rounded rectangles (cards)");
    check(n_text >= 8, "renders text commands (>= 8, got %d)", n_text);

    int gradient_ok = 0;
    for (int i = 0; i < stub_frame_length(); i++) {
        const HollowCommand *c = stub_frame_command(i);
        if (c->type == HOLLOW_CMD_GRADIENT && (c->color & 0xFFFFFF) == 0x5968E8 &&
            (c->border_color & 0xFFFFFF) == 0x18B6D9 && c->border_width == 0) {
            gradient_ok = 1;
        }
    }
    check(gradient_ok, "horizontal gradient #5968E8 -> #18B6D9 captured in paint command");

    check(frame_has_text_exact("Hollow"), "title text \"Hollow\" present");
    check(frame_has_text("ANDROID POC"), "badge text \"ANDROID POC\" present");
    check(frame_has_text("Native canvas"), "hero title present");
    check(frame_has_text("No WebView. QuickJS + NDK."), "hero subtitle present");
    check(frame_has_text_exact("0"), "tap counter starts at 0");
    check(frame_has_text("0 taps so far"), "tap caption present");
    check(frame_has_text("Last key: none"), "keyboard status starts empty");
    check(frame_has_text("Typed: (nothing yet)"), "text status starts empty");
    check(frame_has_text("Reset counters"), "library Button label rendered");
    check(frame_has_text("Host timer running for"), "timer row label present");

    /* ---- 3. Timers: host clock + setTimeout loop ---- */
    check(hollow_quickjs_has_pending(rt) == 1, "runtime reports pending timers after startup");
    long long next_due = hollow_quickjs_next_timeout(rt);
    check(next_due >= g_now && next_due <= g_now + 100, "next timer is due within 100ms (at +%lldms)", next_due - g_now);

    int frames_before = stub_frame_count();
    int callbacks = pump_frames(rt, 70); /* 70 * 16ms = 1.12s of virtual time */
    double elapsed = 0.0;
    int has_elapsed = frame_elapsed_seconds(&elapsed);
    check(callbacks > 0, "timer/job callbacks ran while pumping (%d)", callbacks);
    check(stub_frame_count() > frames_before, "frames kept being submitted while idle (timer re-renders)");
    check(has_elapsed, "elapsed-time readout rendered");
    check(elapsed >= 1.0 && elapsed <= 1.3, "elapsed timer tracks the host clock after 1.12s (got %.1f s)", elapsed);
    check(frame_has_text("0 taps so far"), "no taps registered without input");

    if (g_verbose) dump_frame();

    /* ---- 4. Touch: tap the centre of the tap panel ---- */
    int px = 0, py = 0, pw = 0, ph = 0;
    int found_pad = frame_find_roundrect_by_border(0x2B3D63, &px, &py, &pw, &ph);
    check(found_pad, "tap panel found in frame (@ %d,%d %dx%d)", px, py, pw, ph);
    if (!found_pad) { px = 16; py = 220; pw = 328; ph = 200; }
    float pad_cx = (float)px + (float)pw * 0.5f;
    float pad_cy = (float)py + (float)ph * 0.5f;

    stub_tap(pad_cx, pad_cy);
    pump_frames(rt, 3);
    if (g_verbose) dump_frame();
    check(frame_has_text("1 tap so far"), "first tap at (%.0f, %.0f) increments counter to 1", pad_cx, pad_cy);
    check(frame_has_text_exact("1"), "tap counter shows \"1\"");
    check(!frame_has_text("0 taps so far"), "old tap caption replaced");

    stub_tap(pad_cx, pad_cy);
    pump_frames(rt, 3);
    check(frame_has_text("2 taps so far"), "second tap increments counter to 2");

    /* ---- 5. Hardware key + IME text ---- */
    stub_key(1, 0x41, 0, 0, 0);      /* keydown 'A' (Windows VK 0x41) */
    stub_key(2, 0x41, 0, 0, 0);      /* keyup 'A' */
    stub_key(3, 0, 0, 0, 'h');       /* text input 'h' */
    stub_key(3, 0, 0, 0, 'i');       /* text input 'i' */
    pump_frames(rt, 3);
    if (g_verbose) dump_frame();
    /* Unmodified keydown reports the lowercase key name, matching the desktop
     * keyboard normalizer (runtime/keyboard.ts). */
    check(frame_has_text("Last key: a (65)"), "hardware key reaches onKeyDown (Last key: a (65))");
    check(frame_has_text("Typed: hi"), "text input reaches onTextInput (Typed: hi)");

    /* ---- 6. Library Button: tap Reset, which also moves focus to the button ---- */
    int bx = 0, by = 0, bw = 0, bh = 0;
    int found_button = frame_find_roundrect_by_border(0x7784FF, &bx, &by, &bw, &bh);
    check(found_button, "Button drawn (@ %d,%d %dx%d)", bx, by, bw, bh);
    if (found_button) {
        stub_tap((float)bx + (float)bw * 0.5f, (float)by + (float)bh * 0.5f);
        pump_frames(rt, 3);
        if (g_verbose) dump_frame();
        check(frame_has_text("0 taps so far"), "Button onClick resets the tap counter");
        check(frame_has_text("Last key: none"), "Button onClick resets last key");
        check(frame_has_text("Typed: (nothing yet)"), "Button onClick clears typed text");

        /* Narrower button after unfocused->focused border change must still be tappable. */
        stub_tap((float)bx + (float)bw - 4.0f, (float)by + (float)bh - 4.0f);
        pump_frames(rt, 3);
        check(frame_has_text("0 taps so far"), "tapping the focused Button again stays consistent");
    }

    /* ---- 7. Close: window close stops the backend loop ---- */
    const char *close_script = "__hollowNative.hollow_close_window();";
    int closed = hollow_quickjs_eval(rt, close_script, strlen(close_script), "close.js");
    check(closed == 1, "close script evaluated");
    check(stub_is_running() == 0, "hollow_close_window() stopped the backend loop");
    check(hollow_poll_events() == 0, "hollow_poll_events() returns 0 after close");
    pump_frames(rt, 10);

    /* ---- 8. No JS errors for the whole session ---- */
    check(g_log_count == 0, "no JS errors, unhandled rejections or warnings logged during the session (%d)", g_log_count);

    hollow_quickjs_destroy(rt);

    printf("\n%d checks, %d failed\n", g_checks, g_failures);
    if (g_failures == 0) {
        printf("ALL CHECKS PASSED\n");
        return 0;
    }
    printf("CHECKS FAILED\n");
    return 1;
}
