#ifndef HOLLOW_H
#define HOLLOW_H

#ifdef _WIN32
  #define HOLLOW_EXPORT __declspec(dllexport)
#else
  #define HOLLOW_EXPORT __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif 
typedef struct HollowCommand {
    int type;
    int x, y, width, height;
    /* 0xRRGGBB (legacy opaque) or 0xAARRGGBB with a non-zero alpha byte;
       zero alpha byte always means opaque. Image commands store the file
       opacity as 1..255 here (0 = opaque). */
    int color;
    int font_size;
    int border_width;
    int border_color;
    int border_radius;
    int max_width;
    int clip_x, clip_y, clip_w, clip_h;
    /* Corner radius (logical px) of the captured clip; 0 = rectangular clip. */
    int clip_radius;
    char text[1024];
    unsigned int text_utf8_len;   /* ← add this */
    int src_w, src_h;
    int text_align;
    int text_wrap;
    /* Font stack and weight captured from hollow_set_font_family() when the
       text command was queued (UTF-8, comma-separated CSS families). */
    char font_family[256];
    int font_weight;
    /* Affine transform captured from hollow_set_transform() while active.
       x' = a*x + c*y + e, y' = b*x + d*y + f; transform = {a, b, c, d, e, f}. */
    int has_transform;
    float transform[6];
    /* Shadow parameters for HOLLOW_CMD_SHADOW. color is ARGB (alpha in the
       high byte); x/y/width/height/radius describe the element box. */
    int shadow_blur;
    int shadow_dx, shadow_dy, shadow_spread, shadow_inset;
} HollowCommand;

typedef struct HollowStyle {
    float width;
    float height;

    float padding[4];
    float margin[4];

    float gap;
    float flex;
    int flex_direction;

    int align_items;
    int justify_content;

    unsigned int background;
    unsigned int color;

    float border_radius;
    float border_width;
    unsigned int border_color;

    float opacity;
    float font_size;
    int font_weight;
} HollowStyle;

typedef enum {
    HOLLOW_CMD_RECT      = 1,
    HOLLOW_CMD_TEXT      = 2,
    HOLLOW_CMD_ROUNDRECT = 3,
    HOLLOW_CMD_LINE      = 4,
    HOLLOW_CMD_CIRCLE    = 5,
    HOLLOW_CMD_IMAGE     = 6,
    HOLLOW_CMD_GRADIENT  = 7,
    HOLLOW_CMD_SHADOW    = 8
} HollowCommandType;

#define HOLLOW_CURSOR_ARROW     0
#define HOLLOW_CURSOR_HAND      1
#define HOLLOW_CURSOR_IBEAM     2
#define HOLLOW_CURSOR_SIZENS    3
#define HOLLOW_CURSOR_SIZEWE    4
#define HOLLOW_CURSOR_WAIT      5
#define HOLLOW_CURSOR_CROSS     6

/* Passed as the fill or border color of hollow_fill_round_rect to skip that
   paint. Hollow paint has no alpha channel, so "nothing" needs a value
   outside the 24-bit RGB range. */
#define HOLLOW_COLOR_NONE       0xFFFFFFFFu

/* Native CSS parser, selector matcher and cascade. Node indices are preorder. */
HOLLOW_EXPORT void hollow_css_reset(void);
HOLLOW_EXPORT void hollow_css_clear_stylesheets(void);
HOLLOW_EXPORT void hollow_css_reset_tree(void);
HOLLOW_EXPORT int hollow_css_add_stylesheet(const char *source);
HOLLOW_EXPORT void hollow_css_set_viewport(float width, float height);
HOLLOW_EXPORT int hollow_css_begin_tree(int node_count);
HOLLOW_EXPORT int hollow_css_set_node(int index, int parent_index, const char *tag, const char *id, const char *classes, const char *inline_style);
HOLLOW_EXPORT int hollow_css_set_attribute(int index, const char *name, const char *value);
HOLLOW_EXPORT int hollow_css_set_text_content(int index, int has_text);
HOLLOW_EXPORT int hollow_css_compute(void);
HOLLOW_EXPORT int hollow_css_get_node_count(void);
HOLLOW_EXPORT int hollow_css_get_property(int node, const char *property, char *out, int capacity);
HOLLOW_EXPORT int hollow_css_get_computed_style(int node, char *out, int capacity);
HOLLOW_EXPORT int hollow_css_get_applied_style(int node, char *out, int capacity);
HOLLOW_EXPORT int hollow_css_get_diagnostic(char *out, int capacity);

/* Lifecycle */
HOLLOW_EXPORT int   hollow_create_window(int width, int height);
HOLLOW_EXPORT int   hollow_poll_events(void);
HOLLOW_EXPORT void  hollow_close_window(void);

/* Window fullscreen. hollow_set_fullscreen(1) switches the top-level window
   to borderless full-monitor mode (restoring the previous placement on 0) and
   returns 1 while the window is fullscreen; hollow_is_fullscreen reports the
   current state. Backends without fullscreen support return 0. */
HOLLOW_EXPORT int   hollow_set_fullscreen(int fullscreen);
HOLLOW_EXPORT int   hollow_is_fullscreen(void);

/* System clipboard (UTF-8). Get returns required buffer size including NUL.
   Backends that cannot access the clipboard still export these symbols and return 0. */
HOLLOW_EXPORT int   hollow_clipboard_set_text(const char *text);
HOLLOW_EXPORT int   hollow_clipboard_get_text(char *buffer, int capacity);

/* Native folder picker (UTF-8). Writes an absolute path and returns non-zero
   on success; returns 0 on cancel or when unavailable. */
HOLLOW_EXPORT int   hollow_pick_folder(char *buffer, int capacity);

/* Native file dialogs (UTF-8). Write an absolute path into buffer and return
   non-zero on success; return 0 on cancel or when unavailable. filters is
   optional and uses "Label|*.ext;*.ext|Label2|*.*" pairs (NULL or empty uses
   a default). A 32768-byte buffer is recommended. */
HOLLOW_EXPORT int   hollow_open_file_dialog(char *buffer, int capacity, const char *title, const char *filters);
HOLLOW_EXPORT int   hollow_save_file_dialog(char *buffer, int capacity, const char *title, const char *default_name, const char *filters);

/* System notification (UTF-8). Returns non-zero when shown, 0 when unavailable. */
HOLLOW_EXPORT int   hollow_notify(const char *title, const char *body);

/* System tray icon and events. hollow_tray_get_event returns and clears the
   next queued event, or 0 when the queue is empty. */
#define HOLLOW_TRAY_EVENT_CLICK 1
#define HOLLOW_TRAY_EVENT_RIGHT_CLICK 2
#define HOLLOW_TRAY_EVENT_DOUBLE_CLICK 3
#define HOLLOW_TRAY_EVENT_NOTIFICATION_CLICK 4
HOLLOW_EXPORT int   hollow_tray_show(const char *tooltip, const char *icon_path);
HOLLOW_EXPORT void  hollow_tray_hide(void);
HOLLOW_EXPORT int   hollow_tray_get_event(void);

/* Native audio/video playback. hollow_media_create returns a positive player id
   (0 on failure) and starts loading src (path or URL) asynchronously; kind is
   0 = audio, 1 = video. hollow_media_get_status writes a JSON object into
   buffer (state, position, duration, volume, muted, loop, videoWidth,
   videoHeight, frame, optional error) and returns non-zero when id exists.
   hollow_media_draw queues the current video frame at x,y,w,h (logical px).
   Audio is streamed through the OS mixer; the Windows video path is silent. */
HOLLOW_EXPORT int   hollow_media_create(
                        int kind, const char *src, int auto_play, int loop,
                        int muted, float volume, float start_time);
HOLLOW_EXPORT void  hollow_media_destroy(int id);
HOLLOW_EXPORT void  hollow_media_play(int id);
HOLLOW_EXPORT void  hollow_media_pause(int id);
HOLLOW_EXPORT void  hollow_media_stop(int id);
HOLLOW_EXPORT void  hollow_media_seek(int id, float seconds);
HOLLOW_EXPORT void  hollow_media_set_volume(int id, float volume);
HOLLOW_EXPORT void  hollow_media_set_muted(int id, int muted);
HOLLOW_EXPORT void  hollow_media_set_loop(int id, int loop);
HOLLOW_EXPORT int   hollow_media_get_status(int id, char *buffer, int capacity);
HOLLOW_EXPORT void  hollow_media_draw(int id, int x, int y, int w, int h);

/* Client size / DPI / Resize */
HOLLOW_EXPORT void  hollow_get_client_size(int *w, int *h);
HOLLOW_EXPORT int   hollow_get_client_width(void);
HOLLOW_EXPORT int   hollow_get_client_height(void);
HOLLOW_EXPORT float hollow_get_scale_factor(void);
HOLLOW_EXPORT int   hollow_consume_resized(void);

/* Command Queue */
HOLLOW_EXPORT void  hollow_clear_commands(void);
HOLLOW_EXPORT void  hollow_set_clip(int x, int y, int w, int h);
/* Clip subsequent draw commands to a rounded rectangle (logical px). */
HOLLOW_EXPORT void  hollow_set_clip_round_rect(int x, int y, int w, int h, int radius);
HOLLOW_EXPORT void  hollow_clear_clip(void);
/* Affine transform for subsequent draw commands (logical px):
   x' = a*x + c*y + e, y' = b*x + d*y + f. Passing the identity resets it. */
HOLLOW_EXPORT void  hollow_set_transform(float a, float b, float c, float d, float e, float f);
HOLLOW_EXPORT void  hollow_fill_rect(int x, int y, int w, int h, int color);
HOLLOW_EXPORT void  hollow_fill_gradient_rect(int x, int y, int w, int h, int from, int to, int vertical);
HOLLOW_EXPORT void  hollow_fill_round_rect(
                        int x, int y, int w, int h, int color,
                        int radius, int border_width, int border_color);
/* Blurred box-shadow for the element box at x/y/w/h with corner radius.
   color is ARGB; dx/dy offset, spread expands (outer) or shrinks (inset),
   blur is the blur radius and inset selects an inner shadow. */
HOLLOW_EXPORT void  hollow_fill_shadow(
                        int x, int y, int w, int h, int radius, int color,
                        int blur, int dx, int dy, int spread, int inset);
HOLLOW_EXPORT void  hollow_draw_text(
                        int x, int y, const char *text,
                        int font_size, int color, int max_width);
HOLLOW_EXPORT void  hollow_draw_image_file(int x, int y, int w, int h, const char *path);
HOLLOW_EXPORT int   hollow_dropped_commands(void);

/* Redraw. hollow_get_refresh_rate returns the best available display refresh
   rate in Hz; backends use 60 when the rate cannot be determined. */
HOLLOW_EXPORT void  hollow_request_redraw(void);
HOLLOW_EXPORT void  hollow_request_redraw_rect(int x, int y, int w, int h);
HOLLOW_EXPORT int   hollow_get_refresh_rate(void);

/* Text measurement (logical px) */
HOLLOW_EXPORT int   hollow_measure_text(const char *text, int font_size);

/* Fonts. hollow_register_font registers a font file (TTF/OTF) under a CSS
   family name; returns non-zero on success. hollow_set_font_family sets the
   active comma-separated CSS family stack and weight used by measure and
   captured onto subsequent text commands. */
HOLLOW_EXPORT int   hollow_register_font(const char *family, const char *path);
HOLLOW_EXPORT void  hollow_set_font_family(const char *families, int weight);

/* Input / Cursor */
HOLLOW_EXPORT int   hollow_has_click(void);
HOLLOW_EXPORT int   hollow_get_click_x(void);
HOLLOW_EXPORT int   hollow_get_click_y(void);
HOLLOW_EXPORT void  hollow_clear_click(void);

/* Secondary (right) clicks for context menus. */
HOLLOW_EXPORT int   hollow_has_right_click(void);
HOLLOW_EXPORT int   hollow_get_right_click_x(void);
HOLLOW_EXPORT int   hollow_get_right_click_y(void);
HOLLOW_EXPORT void  hollow_clear_right_click(void);

HOLLOW_EXPORT int   hollow_is_mouse_down(void);
HOLLOW_EXPORT int   hollow_has_mouse_move(void);
HOLLOW_EXPORT int   hollow_get_mouse_x(void);
HOLLOW_EXPORT int   hollow_get_mouse_y(void);
HOLLOW_EXPORT void  hollow_clear_mouse_move(void);

/* Keyboard events: type 1=keydown, 2=keyup, 3=text input.
   Modifier bits: shift=1, ctrl=2, alt=4, meta=8. */
HOLLOW_EXPORT int   hollow_has_key_event(void);
HOLLOW_EXPORT int   hollow_get_key_event_type(void);
HOLLOW_EXPORT int   hollow_get_key_event_key_code(void);
HOLLOW_EXPORT int   hollow_get_key_event_modifiers(void);
HOLLOW_EXPORT int   hollow_get_key_event_repeat(void);
HOLLOW_EXPORT int   hollow_get_key_event_codepoint(void);
HOLLOW_EXPORT void  hollow_pop_key_event(void);
HOLLOW_EXPORT int   hollow_get_dropped_key_events(void);

HOLLOW_EXPORT int   hollow_has_scroll(void);
HOLLOW_EXPORT int   hollow_get_scroll_delta(void);
HOLLOW_EXPORT int   hollow_get_scroll_x(void);
HOLLOW_EXPORT int   hollow_get_scroll_y(void);

HOLLOW_EXPORT void  hollow_set_cursor(int type);

/* App lifecycle events returned by hollow_poll_lifecycle_event():
   the low byte is the event code and the upper bits are the window id.
   1 = focus, 2 = blur, 3 = background (minimized), 4 = foreground
   (restored/activated), 5 = quit. */
#define HOLLOW_LIFECYCLE_FOCUS       1
#define HOLLOW_LIFECYCLE_BLUR        2
#define HOLLOW_LIFECYCLE_BACKGROUND  3
#define HOLLOW_LIFECYCLE_FOREGROUND  4
#define HOLLOW_LIFECYCLE_QUIT        5
#define HOLLOW_LIFECYCLE_BACK        6

/* Window creation flags for hollow_create_window_ex(). */
#define HOLLOW_WINDOW_FRAMELESS  1
#define HOLLOW_WINDOW_TOPMOST    2
#define HOLLOW_WINDOW_POSITIONED 4

/* Multiple windows. hollow_create_window() keeps creating window id 1 when
   none is open; hollow_create_window_ex() creates an additional window with
   a title, optional initial position and flags and returns its id (0 on
   failure). hollow_window_select() makes that window the active one for the
   window-control calls, hollow_poll_events(), drawing and input queries. */
HOLLOW_EXPORT int   hollow_create_window_ex(int width, int height, const char *title, int x, int y, int flags);
HOLLOW_EXPORT int   hollow_window_select(int id);
HOLLOW_EXPORT int   hollow_window_get_id(void);
HOLLOW_EXPORT int   hollow_window_list(int *ids, int capacity);

/* Window controls for the selected window (logical px). Sizes are client
   sizes; positions are outer-frame top-left coordinates. min/max sizes of 0
   clear the constraint. */
HOLLOW_EXPORT void  hollow_window_set_title(const char *title);
/* Returns the required buffer size including the NUL terminator. */
HOLLOW_EXPORT int   hollow_window_get_title(char *buffer, int capacity);
HOLLOW_EXPORT void  hollow_window_set_size(int width, int height);
HOLLOW_EXPORT void  hollow_window_get_size(int *width, int *height);
HOLLOW_EXPORT void  hollow_window_set_position(int x, int y);
HOLLOW_EXPORT void  hollow_window_get_position(int *x, int *y);
HOLLOW_EXPORT void  hollow_window_center(void);
HOLLOW_EXPORT void  hollow_window_set_min_size(int width, int height);
HOLLOW_EXPORT void  hollow_window_set_max_size(int width, int height);
HOLLOW_EXPORT void  hollow_window_maximize(void);
HOLLOW_EXPORT void  hollow_window_unmaximize(void);
HOLLOW_EXPORT void  hollow_window_minimize(void);
HOLLOW_EXPORT void  hollow_window_restore(void);
HOLLOW_EXPORT int   hollow_window_is_maximized(void);
HOLLOW_EXPORT int   hollow_window_is_minimized(void);

/* App lifecycle events (focus/blur, background/foreground, quit). Returns 0
   when no event is pending, otherwise (window_id << 8) | HOLLOW_LIFECYCLE_*. */
HOLLOW_EXPORT int   hollow_poll_lifecycle_event(void);

/* Drag-and-drop files. hollow_enable_file_drop() enables drops on the
   selected window; dropped batches are drained with the queue functions
   below (hollow_drop_event_count > 0, hollow_drop_file_count, then
   hollow_get_drop_file(i, ...) for each path, hollow_drop_event_pop()). */
HOLLOW_EXPORT void  hollow_enable_file_drop(int enabled);
HOLLOW_EXPORT int   hollow_drop_event_count(void);
HOLLOW_EXPORT int   hollow_drop_file_count(void);
/* Copies the UTF-8 path at index into buffer (NUL-terminated) and returns
   its byte length, or -1 when out of range. */
HOLLOW_EXPORT int   hollow_get_drop_file(int index, char *buffer, int capacity);
HOLLOW_EXPORT void  hollow_get_drop_position(int *x, int *y);
HOLLOW_EXPORT void  hollow_drop_event_pop(void);

/* Deep links: returns the next queued URL (NUL-terminated) into buffer and
   pops it, or 0 when empty. With buffer == NULL or a short buffer it returns
   the required size including the NUL without popping. */
HOLLOW_EXPORT int   hollow_poll_url(char *buffer, int capacity);

/* Clipboard images (RGBA, 8 bits per channel, top-down). w/h must point to
   valid ints. With a NULL/short buffer hollow_clipboard_get_image() returns
   the required byte count (width * height * 4) without writing pixels;
   otherwise it copies the pixels and returns the byte count, or 0 when the
   clipboard holds no image. hollow_clipboard_set_image() returns 1 on
   success. */
HOLLOW_EXPORT int   hollow_clipboard_get_image(int *width, int *height, char *buffer, int capacity);
HOLLOW_EXPORT int   hollow_clipboard_set_image(int width, int height, const void *rgba);

/* Asynchronous file/folder picker results (Android and other hosts whose
   native dialogs are asynchronous). hollow_pick_file_async() takes mode
   0 = open file, 1 = save file, 2 = folder, the same filter encoding as
   hollow_open_file_dialog(), and returns a request id (0 unsupported).
   hollow_poll_pick_result() returns 0 when none is ready, -1 after popping a
   cancelled/failed request, 1 after popping a successful path into buffer,
   or the required size (> 1) without popping when buffer is NULL/short. */
HOLLOW_EXPORT int   hollow_pick_file_async(int mode, const char *title, const char *filters, const char *default_name);
HOLLOW_EXPORT int   hollow_poll_pick_result(char *buffer, int capacity);

/* OS appearance and display information. hollow_get_system_theme() returns
   1 = light, 2 = dark, 0 = unknown. hollow_poll_appearance_event() returns
   0 when unchanged, otherwise 1 = light or 2 = dark. */
HOLLOW_EXPORT int   hollow_get_system_theme(void);
HOLLOW_EXPORT int   hollow_poll_appearance_event(void);

/* Mobile input hooks. hollow_set_soft_keyboard(visible) shows/hides the IME
   and hollow_set_back_handler(enabled) claims the Android Back button;
   both return 1 when supported by the backend, 0 otherwise. The Back event
   arrives through hollow_poll_lifecycle_event() as HOLLOW_LIFECYCLE_BACK. */
HOLLOW_EXPORT int   hollow_set_soft_keyboard(int visible);
HOLLOW_EXPORT int   hollow_set_back_handler(int enabled);

/* Monitor list as a JSON array of {name, x, y, width, height, workX, workY,
   workWidth, workHeight, scale, primary}. Returns the required size
   including the NUL terminator and copies when buffer/capacity allows. */
HOLLOW_EXPORT int   hollow_list_monitors(char *buffer, int capacity);

/* Native module escape hatch. A module is a shared library exporting
   const char *hollow_plugin_invoke(const char *method, const char *args_json)
   (returning a JSON string) and optionally void hollow_plugin_dispose(void).
   load() returns a handle (> 0) or 0 on failure. call() writes the returned
   JSON into buffer and returns the required size including the NUL, or 0 for
   an unknown handle; with NULL/short buffer it only reports the size. */
HOLLOW_EXPORT int   hollow_native_module_load(const char *path, const char *name);
HOLLOW_EXPORT int   hollow_native_module_call(int handle, const char *method, const char *args_json, char *buffer, int capacity);
HOLLOW_EXPORT void  hollow_native_module_unload(int handle);

/* Accessibility. hollow_get_text_scale() returns the OS text scale factor
   (1.0 = 100%); hollow_get_high_contrast() returns 1 while the OS
   high-contrast setting is active. hollow_a11y_set_tree() hands the encoded
   "hollow-a11y-v1" tree to the platform accessibility provider (UIA on
   Windows, AT-SPI on Linux) and returns 1 when supported. hollow_a11y_announce()
   raises a screen-reader announcement (priority 0 = polite, 1 = assertive).
   hollow_a11y_poll_action() returns 0 when no assistive-technology action is
   queued, the required size (including the NUL, without popping) when buffer
   is NULL or too short, or 1 after copying and popping one JSON action
   ({"action":"focus|invoke|select|toggle|expand|collapse","id":"..."}). */
HOLLOW_EXPORT float hollow_get_text_scale(void);
HOLLOW_EXPORT int   hollow_get_high_contrast(void);
HOLLOW_EXPORT int   hollow_a11y_set_tree(const char *tree);
HOLLOW_EXPORT int   hollow_a11y_announce(const char *text, int priority);
HOLLOW_EXPORT int   hollow_a11y_poll_action(char *buffer, int capacity);

#ifdef __cplusplus
}
#endif

#endif /* HOLLOW_H */
