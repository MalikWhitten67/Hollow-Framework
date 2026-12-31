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

#ifdef __cplusplus
}
#endif

#endif /* HOLLOW_H */
