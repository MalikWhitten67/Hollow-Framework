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

/* Window metadata (single virtual window, id 1) and in-memory clipboard image. */
#define STUB_PNG_MAX_DIM 32768
static int g_window_id = 0;
static int g_window_next_id = 0;
static char g_window_title[256] = "";
static int g_window_x = 0;
static int g_window_y = 0;
static int g_window_min_w = 0, g_window_min_h = 0;
static int g_window_max_w = 0, g_window_max_h = 0;
static int g_drop_enabled = 0;
static unsigned char *g_clip_image = NULL;
static int g_clip_image_w = 0;
static int g_clip_image_h = 0;

static HollowCommand g_frame[STUB_MAX_FRAME_COMMANDS];
static int g_frame_len = 0;

void stub_reset_state(void) {
    g_running = 0;
    g_dirty = 0;
    g_client_w = 360;
    g_client_h = 640;
    g_frame_count = 0;
    g_frame_len = 0;
    g_window_id = 0;
    g_window_next_id = 0;
    g_window_title[0] = '\0';
    g_window_x = 0;
    g_window_y = 0;
    g_window_min_w = g_window_min_h = 0;
    g_window_max_w = g_window_max_h = 0;
    g_drop_enabled = 0;
    free(g_clip_image);
    g_clip_image = NULL;
    g_clip_image_w = 0;
    g_clip_image_h = 0;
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

static void stub_copy_title(const char *title) {
    const char *src = title && title[0] ? title : "Project Hollow";
    size_t n = strlen(src);
    if (n >= sizeof(g_window_title)) n = sizeof(g_window_title) - 1;
    memcpy(g_window_title, src, n);
    g_window_title[n] = '\0';
}

HOLLOW_EXPORT int hollow_create_window(int width, int height) {
    if (width > 0) g_client_w = width;
    if (height > 0) g_client_h = height;
    if (g_window_id == 0) {
        g_window_next_id = 1;
        g_window_id = 1;
    }
    stub_copy_title("Project Hollow");
    g_running = 1;
    g_dirty = 1;
    hollow_platform_push_resize();
    return 1;
}

HOLLOW_EXPORT int hollow_create_window_ex(int width, int height, const char *title,
                                          int x, int y, int flags) {
    (void)flags;
    if (g_window_id == 0) {
        if (!hollow_create_window(width, height)) return 0;
        stub_copy_title(title);
        return g_window_id;
    }
    int id = ++g_window_next_id;
    if (id <= 0) id = g_window_next_id = 1;
    g_window_id = id;
    stub_copy_title(title);
    g_window_x = x;
    g_window_y = y;
    if (width > 0) g_client_w = width;
    if (height > 0) g_client_h = height;
    g_running = 1;
    g_dirty = 1;
    hollow_platform_push_resize();
    return id;
}

HOLLOW_EXPORT int hollow_window_select(int id) {
    if (g_window_id == 0 || id != g_window_id) {
        g_running = 0;
        return 0;
    }
    g_running = 1;
    return 1;
}

HOLLOW_EXPORT int hollow_window_get_id(void) { return g_window_id; }

HOLLOW_EXPORT int hollow_window_list(int *ids, int capacity) {
    if (g_window_id == 0) return 0;
    if (ids && capacity > 0) ids[0] = g_window_id;
    return 1;
}

HOLLOW_EXPORT void hollow_window_set_title(const char *title) {
    stub_copy_title(title ? title : "");
}

HOLLOW_EXPORT int hollow_window_get_title(char *buffer, int capacity) {
    int len = (int)strlen(g_window_title);
    int required = len + 1;
    if (buffer && capacity > 0) {
        int copy = len < capacity - 1 ? len : capacity - 1;
        if (copy > 0) memcpy(buffer, g_window_title, (size_t)copy);
        buffer[copy] = '\0';
    }
    return required;
}

HOLLOW_EXPORT void hollow_window_set_size(int width, int height) {
    if (width < 1) width = 1;
    if (height < 1) height = 1;
    if (g_window_min_w > 0 && width < g_window_min_w) width = g_window_min_w;
    if (g_window_min_h > 0 && height < g_window_min_h) height = g_window_min_h;
    if (g_window_max_w > 0 && width > g_window_max_w) width = g_window_max_w;
    if (g_window_max_h > 0 && height > g_window_max_h) height = g_window_max_h;
    g_client_w = width;
    g_client_h = height;
    g_dirty = 1;
    hollow_platform_push_resize();
}

HOLLOW_EXPORT void hollow_window_get_size(int *width, int *height) {
    if (width) *width = g_client_w;
    if (height) *height = g_client_h;
}

HOLLOW_EXPORT void hollow_window_set_position(int x, int y) {
    g_window_x = x;
    g_window_y = y;
}

HOLLOW_EXPORT void hollow_window_get_position(int *x, int *y) {
    if (x) *x = g_window_x;
    if (y) *y = g_window_y;
}

HOLLOW_EXPORT void hollow_window_center(void) {
    g_window_x = 0;
    g_window_y = 0;
}

HOLLOW_EXPORT void hollow_window_set_min_size(int width, int height) {
    g_window_min_w = width > 0 ? width : 0;
    g_window_min_h = height > 0 ? height : 0;
}

HOLLOW_EXPORT void hollow_window_set_max_size(int width, int height) {
    g_window_max_w = width > 0 ? width : 0;
    g_window_max_h = height > 0 ? height : 0;
}

HOLLOW_EXPORT void hollow_window_maximize(void) {}
HOLLOW_EXPORT void hollow_window_unmaximize(void) {}
HOLLOW_EXPORT void hollow_window_minimize(void) {}
HOLLOW_EXPORT void hollow_window_restore(void) {}
HOLLOW_EXPORT int hollow_window_is_maximized(void) { return 0; }
HOLLOW_EXPORT int hollow_window_is_minimized(void) { return 0; }

HOLLOW_EXPORT void hollow_enable_file_drop(int enabled) {
    g_drop_enabled = enabled ? 1 : 0;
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
    g_window_id = 0;
    g_window_next_id = 0;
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

HOLLOW_EXPORT int hollow_clipboard_get_image(int *width, int *height, char *buffer, int capacity) {
    if (width) *width = 0;
    if (height) *height = 0;
    if (!g_clip_image || g_clip_image_w <= 0 || g_clip_image_h <= 0) return 0;
    long long bytes = (long long)g_clip_image_w * (long long)g_clip_image_h * 4;
    if (bytes <= 0 || bytes > 0x7fffffffLL) return 0;
    int required = (int)bytes;
    if (width) *width = g_clip_image_w;
    if (height) *height = g_clip_image_h;
    if (buffer && capacity >= required)
        memcpy(buffer, g_clip_image, (size_t)required);
    return required;
}

HOLLOW_EXPORT int hollow_clipboard_set_image(int width, int height, const void *rgba) {
    if (!rgba || width <= 0 || height <= 0) return 0;
    if (width > STUB_PNG_MAX_DIM || height > STUB_PNG_MAX_DIM) return 0;
    long long bytes = (long long)width * (long long)height * 4;
    if (bytes <= 0 || bytes > 64LL * 1024 * 1024) return 0;
    unsigned char *copy = (unsigned char *)malloc((size_t)bytes);
    if (!copy) return 0;
    memcpy(copy, rgba, (size_t)bytes);
    free(g_clip_image);
    g_clip_image = copy;
    g_clip_image_w = width;
    g_clip_image_h = height;
    return 1;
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

/* Async picker, appearance, monitors and native modules on the headless stub. */
HOLLOW_EXPORT int hollow_pick_file_async(int mode, const char *title, const char *filters, const char *default_name) {
    (void)mode; (void)title; (void)filters; (void)default_name;
    return 0;
}

HOLLOW_EXPORT int hollow_get_system_theme(void) { return 1; }
HOLLOW_EXPORT int hollow_set_soft_keyboard(int visible) { (void)visible; return 0; }
HOLLOW_EXPORT int hollow_set_back_handler(int enabled) { (void)enabled; return 0; }

HOLLOW_EXPORT int hollow_list_monitors(char *buffer, int capacity) {
    static const char json[] =
        "[{\"name\":\"Stub Display\",\"x\":0,\"y\":0,\"width\":1920,\"height\":1080,"
        "\"workX\":0,\"workY\":0,\"workWidth\":1920,\"workHeight\":1080,"
        "\"scale\":1.000,\"primary\":true}]";
    int required = (int)sizeof(json);
    if (buffer && capacity >= required) memcpy(buffer, json, (size_t)required);
    else if (buffer && capacity > 0) buffer[0] = '\0';
    return required;
}

HOLLOW_EXPORT int hollow_native_module_load(const char *path, const char *name) {
    (void)path; (void)name;
    return 0;
}
HOLLOW_EXPORT int hollow_native_module_call(int handle, const char *method, const char *args_json, char *buffer, int capacity) {
    (void)handle; (void)method; (void)args_json;
    if (buffer && capacity > 0) buffer[0] = '\0';
    return 0;
}
HOLLOW_EXPORT void hollow_native_module_unload(int handle) { (void)handle; }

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

/* Accessibility: the headless stub reports 100% text scale, no high contrast
   and no platform accessibility provider (hollow_a11y_poll_action is shared
   from hollow_core.c). */
HOLLOW_EXPORT float hollow_get_text_scale(void) { return 1.0f; }
HOLLOW_EXPORT int hollow_get_high_contrast(void) { return 0; }
HOLLOW_EXPORT int hollow_a11y_set_tree(const char *tree) { (void)tree; return 0; }
HOLLOW_EXPORT int hollow_a11y_announce(const char *text, int priority) {
    (void)text; (void)priority;
    return 0;
}

