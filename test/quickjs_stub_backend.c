/*
 * Headless stub backend for test/quickjs-harness.c.
 *
 * Every Hollow ABI export that is platform-specific in the real backends is
 * implemented here against an in-memory "display": 360x640 logical pixels at
 * scale 1.0, with frames captured whenever JS calls hollow_poll_events() after
 * requesting a redraw. The 49 shared exports (command queue, input getters, CSS
 * engine, transform and rounded-clip state) come from the real Core/common/hollow_core.c and
 * hollow_css.c, which are compiled as separate translation units into the
 * harness binary; the 20 platform-specific exports are stubbed below.
 */
#include <stdlib.h>
#include <string.h>

#include "quickjs_stub_backend.h"

/* Internal accessors exported by Core/common/hollow_core.c. */
int hollow_cmd_count(void);
HollowCommand *hollow_cmd_at(int i);
float hollow_platform_get_dpi_scale(void);
void hollow_platform_set_dpi_scale(float s);
void hollow_platform_set_cursor_type(int t);
void hollow_platform_push_click(int x, int y);
void hollow_platform_push_mouse_move(int x, int y);
void hollow_platform_push_mouse_up(void);
void hollow_platform_push_resize(void);
void hollow_platform_push_key_event(
    int type, int key_code, int modifiers, int repeat, unsigned int codepoint);

#define STUB_MAX_FRAME_COMMANDS 8192

static int g_running = 0;
static int g_dirty = 0;
static int g_client_w = 360;
static int g_client_h = 640;
static int g_frame_count = 0;

static HollowCommand g_frame[STUB_MAX_FRAME_COMMANDS];
static int g_frame_len = 0;

void stub_reset_state(void) {
    g_running = 0;
    g_dirty = 0;
    g_client_w = 360;
    g_client_h = 640;
    g_frame_count = 0;
    g_frame_len = 0;
    hollow_platform_set_dpi_scale(1.0f);
    hollow_platform_set_cursor_type(0);
}

void stub_begin_session(int width, int height, float scale) {
    g_client_w = width > 0 ? width : 360;
    g_client_h = height > 0 ? height : 640;
    hollow_platform_set_dpi_scale(scale > 0.01f ? scale : 1.0f);
}

int stub_is_running(void) { return g_running; }
int stub_frame_count(void) { return g_frame_count; }
int stub_frame_length(void) { return g_frame_len; }
const HollowCommand *stub_frame_command(int index) {
    if (index < 0 || index >= g_frame_len) return NULL;
    return &g_frame[index];
}

void stub_tap(float logical_x, float logical_y) {
    float scale = hollow_platform_get_dpi_scale();
    int px = (int)(logical_x * scale + 0.5f);
    int py = (int)(logical_y * scale + 0.5f);
    hollow_platform_push_click(px, py);
    hollow_platform_push_mouse_move(px, py);
    hollow_platform_push_mouse_up();
}

void stub_key(int type, int key_code, int modifiers, int repeat, unsigned int codepoint) {
    hollow_platform_push_key_event(type, key_code, modifiers, repeat, codepoint);
}

/* ---------------------------------------------------------
   Hollow ABI — platform exports (replaces a real windowing layer)
   --------------------------------------------------------- */

HOLLOW_EXPORT int hollow_create_window(int width, int height) {
    if (width > 0) g_client_w = width;
    if (height > 0) g_client_h = height;
    g_running = 1;
    g_dirty = 1;
    hollow_platform_push_resize();
    return 1;
}

HOLLOW_EXPORT int hollow_poll_events(void) {
    if (!g_running) return 0;
    if (g_dirty) {
        g_dirty = 0;
        int count = hollow_cmd_count();
        if (count > STUB_MAX_FRAME_COMMANDS) count = STUB_MAX_FRAME_COMMANDS;
        for (int i = 0; i < count; i++) g_frame[i] = *hollow_cmd_at(i);
        g_frame_len = count;
        g_frame_count++;
    }
    return g_running;
}

HOLLOW_EXPORT void hollow_close_window(void) {
    g_running = 0;
}

/* Native window fullscreen is not implemented on this backend yet. */
HOLLOW_EXPORT int hollow_set_fullscreen(int fullscreen) {
    (void)fullscreen;
    return 0;
}

HOLLOW_EXPORT int hollow_is_fullscreen(void) {
    return 0;
}

HOLLOW_EXPORT void hollow_get_client_size(int *w, int *h) {
    if (w) *w = g_client_w;
    if (h) *h = g_client_h;
}
HOLLOW_EXPORT int hollow_get_client_width(void) { return g_client_w; }
HOLLOW_EXPORT int hollow_get_client_height(void) { return g_client_h; }

HOLLOW_EXPORT void hollow_request_redraw(void) { g_dirty = 1; }
HOLLOW_EXPORT void hollow_request_redraw_rect(int x, int y, int w, int h) {
    (void)x; (void)y; (void)w; (void)h;
    g_dirty = 1;
}

HOLLOW_EXPORT int hollow_get_refresh_rate(void) { return 60; }

HOLLOW_EXPORT int hollow_measure_text(const char *text, int font_size) {
    /* Mirrors the Android backend's 5x7 bitmap font metrics so layout in the
     * harness (360x640 at scale 1.0) matches a density-1.0 device. */
    if (!text || !*text || font_size <= 0) return 0;
    int chars = 0;
    for (const unsigned char *p = (const unsigned char *)text; *p; p++) {
        if ((*p & 0xC0) != 0x80) chars++;
    }
    float scale = hollow_platform_get_dpi_scale();
    if (scale < 0.01f) scale = 1.0f;
    int cell = (int)((float)font_size * scale / 8.0f + 0.5f);
    if (cell < 1) cell = 1;
    if (cell > 64) cell = 64;
    float physical = (float)(chars * 6 * cell);
    return (int)(physical / scale + 0.5f);
}

HOLLOW_EXPORT void hollow_set_cursor(int type) {
    hollow_platform_set_cursor_type(type);
}

HOLLOW_EXPORT int hollow_clipboard_set_text(const char *text) {
    (void)text;
    return 0;
}
HOLLOW_EXPORT int hollow_clipboard_get_text(char *buffer, int capacity) {
    (void)buffer; (void)capacity;
    return 0;
}
HOLLOW_EXPORT int hollow_pick_folder(char *buffer, int capacity) {
    (void)buffer; (void)capacity;
    return 0;
}

/* File dialogs, notifications and system tray are not implemented on the QuickJS stub backend
   yet; callers get the unavailable result (0) and no events. */
HOLLOW_EXPORT int hollow_open_file_dialog(char *buffer, int capacity, const char *title, const char *filters) {
    (void)title; (void)filters;
    if (buffer && capacity > 0) buffer[0] = '\0';
    return 0;
}

HOLLOW_EXPORT int hollow_save_file_dialog(char *buffer, int capacity, const char *title, const char *default_name, const char *filters) {
    (void)title; (void)default_name; (void)filters;
    if (buffer && capacity > 0) buffer[0] = '\0';
    return 0;
}

HOLLOW_EXPORT int hollow_notify(const char *title, const char *body) {
    (void)title; (void)body;
    return 0;
}

HOLLOW_EXPORT int hollow_tray_show(const char *tooltip, const char *icon_path) {
    (void)tooltip; (void)icon_path;
    return 0;
}

HOLLOW_EXPORT void hollow_tray_hide(void) {
}

HOLLOW_EXPORT int hollow_tray_get_event(void) {
    return 0;
}

/* Native audio/video playback is not implemented on this backend yet. */
HOLLOW_EXPORT int hollow_media_create(int kind, const char *src, int auto_play, int loop,
                                     int muted, float volume, float start_time) {
    (void)kind; (void)src; (void)auto_play; (void)loop;
    (void)muted; (void)volume; (void)start_time;
    return 0;
}

HOLLOW_EXPORT void hollow_media_destroy(int id) { (void)id; }
HOLLOW_EXPORT void hollow_media_play(int id) { (void)id; }
HOLLOW_EXPORT void hollow_media_pause(int id) { (void)id; }
HOLLOW_EXPORT void hollow_media_stop(int id) { (void)id; }
HOLLOW_EXPORT void hollow_media_seek(int id, float seconds) { (void)id; (void)seconds; }
HOLLOW_EXPORT void hollow_media_set_volume(int id, float volume) { (void)id; (void)volume; }
HOLLOW_EXPORT void hollow_media_set_muted(int id, int muted) { (void)id; (void)muted; }
HOLLOW_EXPORT void hollow_media_set_loop(int id, int loop) { (void)id; (void)loop; }

HOLLOW_EXPORT int hollow_media_get_status(int id, char *buffer, int capacity) {
    (void)id;
    if (buffer && capacity > 0) buffer[0] = '\0';
    return 0;
}

HOLLOW_EXPORT void hollow_media_draw(int id, int x, int y, int w, int h) {
    (void)id; (void)x; (void)y; (void)w; (void)h;
}

