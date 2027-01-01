/* Core/linux/linux.c — Pure C (X11 + Cairo, double-buffered) */

#define _POSIX_C_SOURCE 200809L

#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/Xatom.h>
#include <X11/keysym.h>
#include <X11/XKBlib.h>
#include <X11/cursorfont.h>

#include <cairo/cairo.h>
#include <cairo/cairo-xlib.h>

#if defined(HOLLOW_HAVE_GTK3)
#include <gtk/gtk.h>
#include <gio/gio.h>
#if defined(GDK_WINDOWING_X11)
#include <gdk/gdkx.h>
#endif
#endif

#include <locale.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <poll.h>
#include <time.h>
#include <unistd.h>
#include <strings.h>
#include <dlfcn.h>

#include "../hollow.h"
#include "../common/hollow_core.c"
#include "../common/hollow_css.c"

/* ---------------------------------------------------------
   Native state
--------------------------------------------------------- */

static Display *display = NULL;
static Window window = 0;
static Atom wm_delete_window = None;
static XIM xim = NULL;
static XIC xic = NULL;
static unsigned char key_down[256] = {0};

static int screen = 0;
static int running = 0;
static int tray_visible;
static int fullscreen_active = 0;
static GC gc = NULL;

/* Offscreen Cairo image surface (double buffer) */
static cairo_surface_t *surface = NULL;
static cairo_t *cr = NULL;
static unsigned char *pixels = NULL;
static int buf_w = 0;
static int buf_h = 0;

static Cursor cursors[7] = {0};

/* Clipboard (X11 CLIPBOARD selection) served from a hidden owner window. */
static Window clipboard_window = 0;
static Atom clipboard_atom = None;
static Atom clipboard_targets_atom = None;
static Atom clipboard_utf8_atom = None;
static Atom clipboard_text_atom = None;
static Atom clipboard_text_plain_atom = None;
static Atom clipboard_text_plain_utf8_atom = None;
static char *clipboard_owned = NULL;
static size_t clipboard_owned_len = 0;
static Atom clipboard_image_png_atom = None;
static unsigned char *clipboard_owned_image = NULL;
static int clipboard_owned_image_len = 0;

/* XDND drag-and-drop state (active drag session). */
static Atom xdnd_aware_atom = None;
static Atom xdnd_enter_atom = None;
static Atom xdnd_position_atom = None;
static Atom xdnd_status_atom = None;
static Atom xdnd_drop_atom = None;
static Atom xdnd_finished_atom = None;
static Atom xdnd_leave_atom = None;
static Atom xdnd_selection_atom = None;
static Atom xdnd_type_list_atom = None;
static Atom uri_list_atom = None;
static Atom xdnd_action_copy_atom = None;
static Window xdnd_source = 0;
static Window xdnd_target_window = 0;
static int xdnd_pending_x = 0;
static int xdnd_pending_y = 0;

/* ---------------------------------------------------------
   Forward declarations
--------------------------------------------------------- */

static void destroy_cairo(void);
static void ensure_cairo(int w, int h);
static void create_cursors(void);
static void destroy_cursors(void);
static void process_event(XEvent *ev);
static void clipboard_handle_event(XEvent *ev);
static int handle_linux_tray_event(XEvent *ev);
static int linux_query_theme(void);
static void linux_poll_theme_change(void);
static void clipboard_intern_atoms(void);
static Window clipboard_owner_window(void);
static int clipboard_wait_notify(Window requestor, Atom selection, XEvent *out, int timeout_ms);
static void xdnd_intern_atoms(void);
static void xdnd_reset_atoms(void);
static int handle_xdnd_client_message(XEvent *ev);
static void render_frame(void);

/* Implemented in linux_media.c (included at the end of this file). */
static void hollow_media_render_frame(cairo_t *c, int id, int x, int y, int w, int h);
static void hollow_linux_media_tick(void);

/* ---------------------------------------------------------
   DPI helpers
--------------------------------------------------------- */

static int spx(int logical) {
    return (int)(logical * hollow_platform_get_dpi_scale() + 0.5f);
}

/* ---------------------------------------------------------
   Multiple windows and per-window state
--------------------------------------------------------- */

#define HOLLOW_MAX_WINDOWS 16

typedef struct HollowLinuxWindow {
    Window window;
    XIC xic;
    int id;
    char *title;
    int min_w, min_h;            /* logical px, 0 = unset */
    int max_w, max_h;
    HollowCommand *saved_cmds;
    int saved_cmd_count;
    int drop_enabled;
    int pending_resize;
    int mapped;
    int minimized;
    int maximized;
    int fullscreen;
} HollowLinuxWindow;

static HollowLinuxWindow win_records[HOLLOW_MAX_WINDOWS];
static int win_count = 0;
static int win_active = -1;
static int win_next_id = 0;

static HollowLinuxWindow *active_linux_record(void) {
    if (win_active < 0 || win_active >= win_count) return NULL;
    return &win_records[win_active];
}

static int find_linux_window_index(Window w) {
    if (!w) return -1;
    for (int i = 0; i < win_count; i++)
        if (win_records[i].window == w) return i;
    return -1;
}

static int find_linux_window_id_index(int id) {
    for (int i = 0; i < win_count; i++)
        if (win_records[i].id == id) return i;
    return -1;
}

static void save_linux_window_state(void) {
    if (win_active < 0 || win_active >= win_count) return;
    HollowLinuxWindow *cur = &win_records[win_active];
    free(cur->saved_cmds);
    cur->saved_cmds = hollow_cmd_save(&cur->saved_cmd_count);
    cur->fullscreen = fullscreen_active;
}

static void load_linux_window_state(int index) {
    if (index >= 0 && index < win_count) {
        HollowLinuxWindow *next = &win_records[index];
        win_active = index;
        window = next->window;
        xic = next->xic;
        running = 1;
        fullscreen_active = next->fullscreen;
        hollow_cmd_restore(next->saved_cmds, next->saved_cmd_count);
        free(next->saved_cmds);
        next->saved_cmds = NULL;
        next->saved_cmd_count = 0;
        destroy_cairo();
        if (next->pending_resize) {
            next->pending_resize = 0;
            hollow_platform_push_resize();
        }
    } else {
        win_active = -1;
        window = 0;
        xic = NULL;
        running = 0;
        fullscreen_active = 0;
        hollow_cmd_restore(NULL, 0);
        destroy_cairo();
    }
}

static void switch_linux_active_window(int index) {
    if (index == win_active) return;
    save_linux_window_state();
    load_linux_window_state(index);
}

static void linux_release_shared(void);

static void remove_linux_window_record(Window w) {
    int idx = find_linux_window_index(w);
    if (idx < 0) return;
    int was_active = (idx == win_active);
    int id = win_records[idx].id;
    hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_QUIT, id);
    if (win_records[idx].xic) {
        XDestroyIC(win_records[idx].xic);
        win_records[idx].xic = NULL;
    }
    free(win_records[idx].saved_cmds);
    win_records[idx].saved_cmds = NULL;
    free(win_records[idx].title);
    win_records[idx].title = NULL;
    if (display && w) XDestroyWindow(display, w);
    for (int i = idx; i < win_count - 1; i++) win_records[i] = win_records[i + 1];
    win_count--;
    memset(&win_records[win_count], 0, sizeof(HollowLinuxWindow));
    if (was_active) {
        win_active = -1;
        window = 0;
        xic = NULL;
        running = 0;
        fullscreen_active = 0;
        if (win_count > 0) {
            load_linux_window_state(0);
        } else {
            hollow_cmd_restore(NULL, 0);
            win_next_id = 0;
            linux_release_shared();
        }
    } else if (win_active > idx) {
        win_active--;
    }
}

static void linux_release_shared(void) {
    destroy_cairo();
    destroy_cursors();
    if (display && tray_visible) hollow_tray_hide();
    if (display && clipboard_window) {
        XDestroyWindow(display, clipboard_window);
        clipboard_window = 0;
    }
    free(clipboard_owned);
    clipboard_owned = NULL;
    clipboard_owned_len = 0;
    free(clipboard_owned_image);
    clipboard_owned_image = NULL;
    clipboard_owned_image_len = 0;
    if (xim) {
        XCloseIM(xim);
        xim = NULL;
    }
    xic = NULL;
    window = 0;
    running = 0;
    fullscreen_active = 0;
    memset(key_down, 0, sizeof(key_down));
    if (display) {
        XSync(display, False);
        XCloseDisplay(display);
        display = NULL;
    }
    wm_delete_window = None;
    clipboard_atom = None;
    clipboard_targets_atom = None;
    clipboard_utf8_atom = None;
    clipboard_text_atom = None;
    clipboard_text_plain_atom = None;
    clipboard_text_plain_utf8_atom = None;
    clipboard_image_png_atom = None;
    gc = NULL;
    xdnd_reset_atoms();
    xdnd_source = 0;
    xdnd_target_window = 0;
    xdnd_pending_x = 0;
    xdnd_pending_y = 0;
}

/* ---------------------------------------------------------
   Cairo double-buffer lifecycle
--------------------------------------------------------- */

static void destroy_cairo(void) {
    if (cr) {
        cairo_destroy(cr);
        cr = NULL;
    }

    if (surface) {
        cairo_surface_destroy(surface);
        surface = NULL;
    }

    if (pixels) {
        free(pixels);
        pixels = NULL;
    }

    buf_w = 0;
    buf_h = 0;
}

static void ensure_cairo(int w, int h) {
    if (w <= 0 || h <= 0) return;

    if (surface && cr && buf_w == w && buf_h == h) return;

    destroy_cairo();

    buf_w = w;
    buf_h = h;

    pixels = (unsigned char *)calloc((size_t)w * (size_t)h, 4);
    if (!pixels) return;

    surface = cairo_image_surface_create_for_data(
        pixels,
        CAIRO_FORMAT_ARGB32,
        w,
        h,
        w * 4
    );

    if (cairo_surface_status(surface) != CAIRO_STATUS_SUCCESS) {
        fprintf(
            stderr,
            "Hollow: Cairo surface error: %s\n",
            cairo_status_to_string(cairo_surface_status(surface))
        );
        destroy_cairo();
        return;
    }

    cr = cairo_create(surface);

    if (cairo_status(cr) != CAIRO_STATUS_SUCCESS) {
        fprintf(
            stderr,
            "Hollow: Cairo context error: %s\n",
            cairo_status_to_string(cairo_status(cr))
        );
        destroy_cairo();
    }
}

/* ---------------------------------------------------------
   Color
--------------------------------------------------------- */

/* Paint colors are 0xRRGGBB (legacy opaque) or 0xAARRGGBB with a non-zero
   alpha byte (motion-stage opacity); a zero alpha byte means legacy opaque. */
static double color_alpha(int color) {
    unsigned int alpha = ((unsigned int)color >> 24) & 0xffu;
    return alpha ? (double)alpha / 255.0 : 1.0;
}

static void set_source_hex(cairo_t *c, int rgb) {
    double r = ((rgb >> 16) & 255) / 255.0;
    double g = ((rgb >> 8) & 255) / 255.0;
    double b = (rgb & 255) / 255.0;

    cairo_set_source_rgba(c, r, g, b, color_alpha(rgb));
}

/* ---------------------------------------------------------
   Rounded rectangles
--------------------------------------------------------- */

/* ---------------------------------------------------------
   Gradients / images / text
   Mirror the Windows command semantics:
   - gradient: two stops (color -> border_color), vertical flag in border_width
   - image: file path in text (PNG via Cairo; unknown formats are skipped)
   - text: max_width clips and ellipsizes the string
--------------------------------------------------------- */

static void rgb_from_hex(int rgb, double *r, double *g, double *b) {
    if (r) *r = ((rgb >> 16) & 255) / 255.0;
    if (g) *g = ((rgb >> 8) & 255) / 255.0;
    if (b) *b = (rgb & 255) / 255.0;
}

static void draw_gradient_rect_cairo(
    cairo_t *c,
    int px, int py, int pw, int ph,
    int from, int to, int vertical
) {
    if (pw <= 0 || ph <= 0) return;

    double x = px, y = py, w = pw, h = ph;
    cairo_pattern_t *pattern = vertical
        ? cairo_pattern_create_linear(x, y, x, y + h)
        : cairo_pattern_create_linear(x, y, x + w, y);

    if (!pattern || cairo_pattern_status(pattern) != CAIRO_STATUS_SUCCESS) {
        if (pattern) cairo_pattern_destroy(pattern);
        return;
    }

    double r = 0.0, g = 0.0, b = 0.0;

    rgb_from_hex(from, &r, &g, &b);
    cairo_pattern_add_color_stop_rgba(pattern, 0.0, r, g, b, color_alpha(from));

    rgb_from_hex(to, &r, &g, &b);
    cairo_pattern_add_color_stop_rgba(pattern, 1.0, r, g, b, color_alpha(to));

    cairo_set_source(c, pattern);
    cairo_rectangle(c, x, y, w, h);
    cairo_fill(c);
    cairo_pattern_destroy(pattern);
}

/* alpha is the image's paint-stage opacity stored in c->color by the core
   (1..255, 0 = legacy opaque). */
static void draw_image_cairo(
    cairo_t *c,
    int px, int py, int pw, int ph,
    const char *path,
    int alpha
) {
    if (!path || !*path || pw <= 0 || ph <= 0) return;

    cairo_surface_t *image = cairo_image_surface_create_from_png(path);
    if (cairo_surface_status(image) != CAIRO_STATUS_SUCCESS) {
        cairo_surface_destroy(image);
        return;
    }

    int iw = cairo_image_surface_get_width(image);
    int ih = cairo_image_surface_get_height(image);
    if (iw <= 0 || ih <= 0) {
        cairo_surface_destroy(image);
        return;
    }

    cairo_save(c);
    cairo_rectangle(c, px, py, pw, ph);
    cairo_clip(c);
    cairo_translate(c, px, py);
    cairo_scale(c, (double)pw / iw, (double)ph / ih);
    cairo_set_source_surface(c, image, 0, 0);
    cairo_paint_with_alpha(c, (alpha <= 0 || alpha > 255) ? 1.0 : (double)alpha / 255.0);
    cairo_restore(c);
    cairo_surface_destroy(image);
}

static void draw_text_cairo(cairo_t *c, const HollowCommand *cmd) {
    int font_px = spx(cmd->font_size);
    if (font_px <= 0 || cmd->text[0] == '\0') return;

    /* Shared font engine (registered families, fallback stacks, color emoji).
       Falls back to Cairo's toy font API when no fonts could be loaded. */
    if (hollow_font_available()) {
        int max_w = cmd->max_width > 0 ? spx(cmd->max_width) : 0;
        int w = 0, h = 0;
        int weight = cmd->font_weight > 0 ? cmd->font_weight : 400;
        unsigned char *rgba = hollow_font_render(cmd->text, font_px, weight, cmd->color, max_w, cmd->font_family, &w, &h);
        if (rgba) {
            if (w > 0 && h > 0) {
                cairo_surface_t *surface = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, w, h);
                if (cairo_surface_status(surface) == CAIRO_STATUS_SUCCESS) {
                    unsigned char *dst = cairo_image_surface_get_data(surface);
                    int stride = cairo_image_surface_get_stride(surface);
                    for (int y = 0; y < h; y++) {
                        unsigned char *row = dst + (size_t)y * (size_t)stride;
                        const unsigned char *src = rgba + (size_t)y * (size_t)w * 4;
                        for (int x = 0; x < w; x++) {
                            unsigned int a = src[x * 4 + 3];
                            /* Cairo ARGB32 is premultiplied, stored B,G,R,A. */
                            row[x * 4 + 0] = (unsigned char)((src[x * 4 + 2] * a + 127) / 255);
                            row[x * 4 + 1] = (unsigned char)((src[x * 4 + 1] * a + 127) / 255);
                            row[x * 4 + 2] = (unsigned char)((src[x * 4 + 0] * a + 127) / 255);
                            row[x * 4 + 3] = (unsigned char)a;
                        }
                    }
                    cairo_surface_mark_dirty(surface);
                    cairo_set_source_surface(c, surface, spx(cmd->x), spx(cmd->y));
                    cairo_paint(c);
                }
                cairo_surface_destroy(surface);
            }
            hollow_font_free(rgba);
            return;
        }
    }

    cairo_select_font_face(
        c,
        "sans",
        CAIRO_FONT_SLANT_NORMAL,
        CAIRO_FONT_WEIGHT_NORMAL
    );
    cairo_set_font_size(c, font_px);
    set_source_hex(c, cmd->color);

    double x = spx(cmd->x);
    double y = spx(cmd->y) + font_px;
    int max_w = cmd->max_width > 0 ? spx(cmd->max_width) : 0;
    const char *text = cmd->text;
    char clipped[1024];

    if (max_w > 0) {
        cairo_save(c);
        cairo_rectangle(c, spx(cmd->x), spx(cmd->y), max_w, spx(cmd->font_size * 4));
        cairo_clip(c);

        cairo_text_extents_t ext;
        cairo_text_extents(c, text, &ext);
        if (ext.x_advance > max_w) {
            size_t cut = strlen(text);
            for (;;) {
                while (cut > 0 && ((unsigned char)text[cut] & 0xC0) == 0x80) cut--;
                size_t prefix = cut > sizeof(clipped) - 4 ? sizeof(clipped) - 4 : cut;
                memcpy(clipped, text, prefix);
                clipped[prefix] = (char)0xE2;
                clipped[prefix + 1] = (char)0x80;
                clipped[prefix + 2] = (char)0xA6;
                clipped[prefix + 3] = '\0';
                cairo_text_extents(c, clipped, &ext);
                if (ext.x_advance <= max_w || cut == 0) break;
                cut--;
            }
            text = clipped;
        }
    }

    cairo_move_to(c, x, y);
    cairo_show_text(c, text);

    if (max_w > 0) cairo_restore(c);
}

static void round_rect_cairo_append(
    cairo_t *c,
    double x, double y, double w, double h, double r
) {
    double max_r = (w < h ? w : h) * 0.5;
    if (r > max_r) r = max_r;
    if (r <= 0) {
        cairo_rectangle(c, x, y, w, h);
    } else {
        cairo_arc(c, x + w - r, y + r, r, -1.57079632679, 0.0);
        cairo_arc(c, x + w - r, y + h - r, r, 0.0, 1.57079632679);
        cairo_arc(c, x + r, y + h - r, r, 1.57079632679, 3.14159265359);
        cairo_arc(c, x + r, y + r, r, 3.14159265359, 4.71238898038);
    }

    cairo_close_path(c);
}

static void round_rect_cairo_path(
    cairo_t *c,
    double x, double y, double w, double h, double r
) {
    cairo_new_path(c);
    round_rect_cairo_append(c, x, y, w, h, r);
}

static void draw_round_rect_cairo(
    cairo_t *c,
    int px, int py, int pw, int ph,
    int pr, int color, int border_width, int border_color
) {
    if (pw <= 0 || ph <= 0) return;

    int maxr = (pw < ph ? pw : ph) / 2;
    if (pr < 0) pr = 0;
    if (pr > maxr) pr = maxr;

    double x = px, y = py, w = pw, h = ph, r = pr;

    round_rect_cairo_path(c, x, y, w, h, r);

    int has_fill = (unsigned int)color != HOLLOW_COLOR_NONE;
    int has_border = border_width > 0 &&
        (unsigned int)border_color != HOLLOW_COLOR_NONE;

    if (has_fill) {
        set_source_hex(c, color);
        cairo_fill_preserve(c);
    }

    if (has_border) {
        set_source_hex(c, border_color);
        cairo_set_line_width(c, spx(border_width));
        cairo_stroke(c);
    } else {
        cairo_new_path(c);
    }
}


/* Box-shadow rendered with layered rounded paths: outer shadows stack
   progressively larger translucent fills, inset shadows fill the element box
   excluding progressively smaller rounded holes. Coordinates are device px. */
static void draw_shadow_cairo(
    cairo_t *c,
    double x, double y, double w, double h, double r,
    int color, double blur, double dx, double dy, double spread, int inset
) {
    unsigned int uc = (unsigned int)color;
    double alpha = (double)((uc >> 24) & 0xffu) / 255.0;
    if (alpha <= 0.0 || w <= 0.0 || h <= 0.0) return;
    double sr = (double)((uc >> 16) & 0xffu) / 255.0;
    double sg = (double)((uc >> 8) & 0xffu) / 255.0;
    double sb = (double)(uc & 0xffu) / 255.0;

    int layers = blur > 0.5 ? 10 : 1;
    double layer_alpha = 1.0 - pow(1.0 - alpha, 1.0 / (double)layers);

    cairo_save(c);
    if (!inset) {
        double bx = x + dx - spread;
        double by = y + dy - spread;
        double bw = w + 2.0 * spread;
        double bh = h + 2.0 * spread;
        double br = r + spread;
        if (br < 0.0) br = 0.0;
        cairo_set_source_rgba(c, sr, sg, sb, layer_alpha);
        for (int i = 0; i < layers; i++) {
            double e = blur * (double)(layers - 1 - i) / (double)layers;
            cairo_new_path(c);
            round_rect_cairo_append(c, bx - e, by - e, bw + 2.0 * e, bh + 2.0 * e, br + e);
            cairo_fill(c);
        }
        cairo_restore(c);
        return;
    }

    cairo_new_path(c);
    round_rect_cairo_append(c, x, y, w, h, r);
    cairo_clip(c);
    cairo_set_source_rgba(c, sr, sg, sb, layer_alpha);
    cairo_set_fill_rule(c, CAIRO_FILL_RULE_EVEN_ODD);
    for (int i = 0; i < layers; i++) {
        double e = blur * (double)(layers - 1 - i) / (double)layers;
        double hx = x + dx + spread - e;
        double hy = y + dy + spread - e;
        double hw = w - 2.0 * spread + 2.0 * e;
        double hh = h - 2.0 * spread + 2.0 * e;
        double hr = r - spread + e;
        if (hr < 0.0) hr = 0.0;
        cairo_new_path(c);
        cairo_rectangle(c, x, y, w, h);
        if (hw > 0.0 && hh > 0.0)
            round_rect_cairo_append(c, hx, hy, hw, hh, hr);
        cairo_fill(c);
    }
    cairo_restore(c);
}

/* ---------------------------------------------------------
   Cursor management
--------------------------------------------------------- */

static void create_cursors(void) {
    if (!display) return;

    cursors[HOLLOW_CURSOR_ARROW]  = XCreateFontCursor(display, XC_left_ptr);
    cursors[HOLLOW_CURSOR_HAND]   = XCreateFontCursor(display, XC_hand2);
    cursors[HOLLOW_CURSOR_IBEAM]  = XCreateFontCursor(display, XC_xterm);
    cursors[HOLLOW_CURSOR_SIZENS] = XCreateFontCursor(display, XC_sb_v_double_arrow);
    cursors[HOLLOW_CURSOR_SIZEWE] = XCreateFontCursor(display, XC_sb_h_double_arrow);
    cursors[HOLLOW_CURSOR_WAIT]   = XCreateFontCursor(display, XC_watch);
    cursors[HOLLOW_CURSOR_CROSS]  = XCreateFontCursor(display, XC_crosshair);
}

static void destroy_cursors(void) {
    if (!display) return;

    for (int i = 0; i < 7; i++) {
        if (cursors[i]) {
            XFreeCursor(display, cursors[i]);
            cursors[i] = 0;
        }
    }
}

/* ---------------------------------------------------------
   Event processing
--------------------------------------------------------- */

/* ---------------------------------------------------------
   Keyboard input
   X11 key events are translated to the same Windows virtual-key
   codes and text codepoints the Win32 backend pushes, so key
   handlers and text controls behave the same on both desktops.
--------------------------------------------------------- */

static int x11_modifiers(unsigned int state) {
    int modifiers = 0;
    if (state & ShiftMask) modifiers |= 1;
    if (state & ControlMask) modifiers |= 2;
    if (state & Mod1Mask) modifiers |= 4;   /* Alt */
    if (state & Mod4Mask) modifiers |= 8;   /* Super / Meta */
    return modifiers;
}

static int keysym_to_virtual_key(KeySym ks) {
    /* Letters: Windows reports the uppercase ASCII code for both cases. */
    if (ks >= XK_a && ks <= XK_z) return 0x41 + (int)(ks - XK_a);
    if (ks >= XK_A && ks <= XK_Z) return 0x41 + (int)(ks - XK_A);
    /* Top-row digits */
    if (ks >= XK_0 && ks <= XK_9) return 0x30 + (int)(ks - XK_0);
    /* Keypad digits */
    if (ks >= XK_KP_0 && ks <= XK_KP_9) return 0x60 + (int)(ks - XK_KP_0);
    /* Function keys F1..F24 */
    if (ks >= XK_F1 && ks <= XK_F24) return 0x70 + (int)(ks - XK_F1);

    switch (ks) {
        case XK_BackSpace: return 0x08;
        case XK_Tab:
        case XK_ISO_Left_Tab: return 0x09;
        case XK_Return:
        case XK_KP_Enter: return 0x0D;
        case XK_Shift_L:
        case XK_Shift_R: return 0x10;
        case XK_Control_L:
        case XK_Control_R: return 0x11;
        case XK_Alt_L:
        case XK_Alt_R:
        case XK_Meta_L:
        case XK_Meta_R: return 0x12;
        case XK_Pause: return 0x13;
        case XK_Caps_Lock: return 0x14;
        case XK_Escape: return 0x1B;
        case XK_space: return 0x20;
        case XK_Page_Up: return 0x21;
        case XK_Page_Down: return 0x22;
        case XK_End: return 0x23;
        case XK_Home: return 0x24;
        case XK_Left: return 0x25;
        case XK_Up: return 0x26;
        case XK_Right: return 0x27;
        case XK_Down: return 0x28;
        case XK_Insert: return 0x2D;
        case XK_Delete: return 0x2E;
        case XK_Super_L:
        case XK_Super_R: return 0x5B;
        case XK_KP_Multiply: return 0x6A;
        case XK_KP_Add: return 0x6B;
        case XK_KP_Subtract: return 0x6D;
        case XK_KP_Decimal: return 0x6E;
        case XK_KP_Divide: return 0x6F;
        /* OEM punctuation keys use the same codes as Windows. */
        case XK_semicolon: return 0xBA;
        case XK_equal: return 0xBB;
        case XK_comma: return 0xBC;
        case XK_minus: return 0xBD;
        case XK_period: return 0xBE;
        case XK_slash: return 0xBF;
        case XK_grave: return 0xC0;
        case XK_bracketleft: return 0xDB;
        case XK_backslash: return 0xDC;
        case XK_bracketright: return 0xDD;
        case XK_apostrophe: return 0xDE;
        default: return 0;
    }
}

/* Decodes UTF-8 into codepoints; invalid sequences are skipped. Returns count. */
static int decode_utf8(const unsigned char *s, int len, unsigned int *out, int max_out) {
    int count = 0;
    int i = 0;
    while (i < len && count < max_out) {
        unsigned char c = s[i];
        unsigned int cp;
        int extra;
        if (c < 0x80) { cp = c; extra = 0; }
        else if ((c & 0xE0) == 0xC0) { cp = c & 0x1F; extra = 1; }
        else if ((c & 0xF0) == 0xE0) { cp = c & 0x0F; extra = 2; }
        else if ((c & 0xF8) == 0xF0) { cp = c & 0x07; extra = 3; }
        else { i++; continue; }
        if (i + extra >= len) break;

        int valid = 1;
        for (int k = 1; k <= extra; k++) {
            unsigned char cc = s[i + k];
            if ((cc & 0xC0) != 0x80) { valid = 0; break; }
            cp = (cp << 6) | (cc & 0x3F);
        }
        i += extra + 1;
        if (!valid || cp == 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) continue;
        out[count++] = cp;
    }
    return count;
}

static void handle_key_event(XEvent *ev, int pressed) {
    XKeyEvent *key = &ev->xkey;
    int keycode = (int)key->keycode;
    int modifiers = x11_modifiers(key->state);
    char buffer[64];
    KeySym keysym = NoSymbol;
    int length = 0;

    XIC event_xic = xic;
    int win_idx = find_linux_window_index(key->window);
    if (win_idx >= 0) event_xic = win_records[win_idx].xic;

    buffer[0] = '\0';
    if (event_xic) {
        Status status = XLookupNone;
        length = Xutf8LookupString(event_xic, key, buffer, (int)sizeof(buffer) - 1, &keysym, &status);
        if (status != XLookupChars && status != XLookupBoth) length = 0;
    } else {
        length = XLookupString(key, buffer, (int)sizeof(buffer) - 1, &keysym, NULL);
    }
    if (length < 0) length = 0;
    if (length > (int)sizeof(buffer) - 1) length = (int)sizeof(buffer) - 1;
    buffer[length] = '\0';

    int virtual_key = keysym_to_virtual_key(keysym);

    if (!pressed) {
        if (keycode >= 0 && keycode < 256) key_down[keycode] = 0;
        hollow_platform_push_key_event(2, virtual_key, modifiers, 0, 0);
        return;
    }

    int repeat = (keycode >= 0 && keycode < 256) ? key_down[keycode] != 0 : 0;
    if (keycode >= 0 && keycode < 256) key_down[keycode] = 1;

    hollow_platform_push_key_event(1, virtual_key, modifiers, repeat, 0);

    /* Printable text only: control keys arrive through keydown/keyup.
       Ctrl/Alt shortcuts (copy, paste, menu keys) are not text. */
    if (length > 0 && !(modifiers & (2 | 4))) {
        unsigned int codepoints[16];
        int count = decode_utf8((const unsigned char *)buffer, length, codepoints, 16);
        for (int i = 0; i < count; i++) {
            unsigned int cp = codepoints[i];
            if (cp < 0x20 || cp == 0x7F) continue;
            hollow_platform_push_key_event(3, 0, modifiers, 0, cp);
        }
    }
}

/* ---------------------------------------------------------
   XDND drag-and-drop (text/uri-list)
--------------------------------------------------------- */

static void xdnd_reset_atoms(void) {
    xdnd_aware_atom = None;
    xdnd_enter_atom = None;
    xdnd_position_atom = None;
    xdnd_status_atom = None;
    xdnd_drop_atom = None;
    xdnd_finished_atom = None;
    xdnd_leave_atom = None;
    xdnd_selection_atom = None;
    xdnd_type_list_atom = None;
    uri_list_atom = None;
    xdnd_action_copy_atom = None;
}

static void xdnd_intern_atoms(void) {
    if (!display || xdnd_aware_atom != None) return;
    xdnd_aware_atom = XInternAtom(display, "XdndAware", False);
    xdnd_enter_atom = XInternAtom(display, "XdndEnter", False);
    xdnd_position_atom = XInternAtom(display, "XdndPosition", False);
    xdnd_status_atom = XInternAtom(display, "XdndStatus", False);
    xdnd_drop_atom = XInternAtom(display, "XdndDrop", False);
    xdnd_finished_atom = XInternAtom(display, "XdndFinished", False);
    xdnd_leave_atom = XInternAtom(display, "XdndLeave", False);
    xdnd_selection_atom = XInternAtom(display, "XdndSelection", False);
    xdnd_type_list_atom = XInternAtom(display, "XdndTypeList", False);
    uri_list_atom = XInternAtom(display, "text/uri-list", False);
    xdnd_action_copy_atom = XInternAtom(display, "XdndActionCopy", False);
}

static void xdnd_send_status(Window target, Window source, int accepted) {
    if (!display || !source || xdnd_status_atom == None) return;
    XEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.xclient.type = ClientMessage;
    ev.xclient.window = source;
    ev.xclient.message_type = xdnd_status_atom;
    ev.xclient.format = 32;
    ev.xclient.data.l[0] = (long)target;
    ev.xclient.data.l[1] = accepted ? 1L : 0L;
    ev.xclient.data.l[2] = 0;
    ev.xclient.data.l[3] = 0;
    ev.xclient.data.l[4] = accepted ? (long)xdnd_action_copy_atom : 0L;
    XSendEvent(display, source, False, NoEventMask, &ev);
    XFlush(display);
}

static void xdnd_send_finished(Window target, Window source, int accepted) {
    if (!display || !source || xdnd_finished_atom == None) return;
    XEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.xclient.type = ClientMessage;
    ev.xclient.window = source;
    ev.xclient.message_type = xdnd_finished_atom;
    ev.xclient.format = 32;
    ev.xclient.data.l[0] = (long)target;
    ev.xclient.data.l[1] = accepted ? 1L : 0L;
    ev.xclient.data.l[2] = accepted ? (long)xdnd_action_copy_atom : 0L;
    XSendEvent(display, source, False, NoEventMask, &ev);
    XFlush(display);
}

static int xdnd_source_has_uri_list(Window source, long l1, long l2) {
    if (uri_list_atom == None) return 0;
    if (l1 & 1) {
        Atom actual_type = None;
        int actual_format = 0;
        unsigned long nitems = 0, remaining = 0;
        unsigned char *data = NULL;
        int found = 0;
        if (XGetWindowProperty(display, source, xdnd_type_list_atom, 0, 64, False, XA_ATOM,
                               &actual_type, &actual_format, &nitems, &remaining,
                               &data) == Success && data) {
            if (actual_format == 32) {
                Atom *atoms = (Atom *)data;
                for (unsigned long i = 0; i < nitems; i++)
                    if (atoms[i] == uri_list_atom) { found = 1; break; }
            }
            XFree(data);
        }
        return found;
    }
    return l2 == (long)uri_list_atom;
}

static int uri_hex_digit(int c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

/* Converts a file:// URI into a percent-decoded path (UTF-8 bytes). */
static char *uri_to_path(const char *uri) {
    if (!uri) return NULL;
    if (strncmp(uri, "file://", 7) != 0) return NULL;
    const char *p = uri + 7;
    if (*p != '/') {
        const char *slash = strchr(p, '/');
        if (!slash) return NULL;
        p = slash;
    }
    size_t len = strlen(p);
    char *out = (char *)malloc(len + 1);
    if (!out) return NULL;
    size_t j = 0;
    for (size_t i = 0; i < len; i++) {
        if (p[i] == '%' && i + 2 < len) {
            int hi = uri_hex_digit((unsigned char)p[i + 1]);
            int lo = uri_hex_digit((unsigned char)p[i + 2]);
            if (hi >= 0 && lo >= 0) {
                out[j++] = (char)((hi << 4) | lo);
                i += 2;
                continue;
            }
        }
        out[j++] = p[i];
    }
    out[j] = '\0';
    return out;
}

static void xdnd_handle_drop(Window target, Window source, long drop_time) {
    if (!display || !source || uri_list_atom == None || xdnd_selection_atom == None) return;
    Window requestor = clipboard_owner_window();
    if (!requestor) return;

    Atom property = XInternAtom(display, "HOLLOW_XDND", False);
    XDeleteProperty(display, requestor, property);
    XConvertSelection(display, xdnd_selection_atom, uri_list_atom, property,
                      requestor, (Time)drop_time);
    XFlush(display);

    int accepted = 0;
    XEvent notify;
    if (clipboard_wait_notify(requestor, xdnd_selection_atom, &notify, 1500) &&
        notify.xselection.property != None) {
        Atom actual_type = None;
        int actual_format = 0;
        unsigned long nitems = 0, bytes_after = 0;
        unsigned char *data = NULL;
        if (XGetWindowProperty(display, requestor, property, 0,
                               (long)(4 * 1024 * 1024 / 4), True, AnyPropertyType,
                               &actual_type, &actual_format, &nitems, &bytes_after,
                               &data) == Success && data) {
            if (actual_format == 8 && nitems > 0) {
                char *text = (char *)malloc((size_t)nitems + 1);
                if (text) {
                    memcpy(text, data, (size_t)nitems);
                    text[nitems] = '\0';
                    const char *paths[256];
                    char *owned[256];
                    int count = 0;
                    char *line = text;
                    while (*line && count < 256) {
                        char *next = line;
                        while (*next && *next != '\n' && *next != '\r') next++;
                        char saved = *next;
                        *next = '\0';
                        if (*line && line[0] != '#') {
                            char *decoded = uri_to_path(line);
                            if (decoded) {
                                owned[count] = decoded;
                                paths[count] = decoded;
                                count++;
                            }
                        }
                        if (!saved) break;
                        line = next + 1;
                        if (saved == '\r' && *line == '\n') line++;
                    }
                    if (count > 0) {
                        hollow_platform_push_drop(paths, count, xdnd_pending_x, xdnd_pending_y);
                        accepted = 1;
                    }
                    for (int i = 0; i < count; i++) free(owned[i]);
                    free(text);
                }
            }
            XFree(data);
        }
    }

    xdnd_send_finished(target, source, accepted);
}

static int handle_xdnd_client_message(XEvent *ev) {
    if (!display || ev->type != ClientMessage) return 0;
    if (xdnd_enter_atom == None) return 0;
    Atom msg = ev->xclient.message_type;
    if (msg != xdnd_enter_atom && msg != xdnd_position_atom && msg != xdnd_drop_atom &&
        msg != xdnd_status_atom && msg != xdnd_finished_atom && msg != xdnd_leave_atom)
        return 0;

    Window target = ev->xclient.window;
    int idx = find_linux_window_index(target);
    HollowLinuxWindow *rec = idx >= 0 ? &win_records[idx] : NULL;

    if (msg == xdnd_enter_atom) {
        Window source = (Window)ev->xclient.data.l[0];
        if (!rec || !rec->drop_enabled ||
            !xdnd_source_has_uri_list(source, (long)ev->xclient.data.l[1], (long)ev->xclient.data.l[2])) {
            xdnd_source = 0;
            xdnd_target_window = 0;
        } else {
            xdnd_source = source;
            xdnd_target_window = target;
        }
        return 1;
    }

    if (msg == xdnd_position_atom) {
        Window source = (Window)ev->xclient.data.l[0];
        long pos = (long)ev->xclient.data.l[2];
        int root_x = (int)((pos >> 16) & 0xFFFF);
        int root_y = (int)(pos & 0xFFFF);
        if (root_x & 0x8000) root_x -= 0x10000;
        if (root_y & 0x8000) root_y -= 0x10000;
        Window root = RootWindow(display, screen);
        Window child = 0;
        int lx = 0, ly = 0;
        if (!XTranslateCoordinates(display, root, target, root_x, root_y, &lx, &ly, &child)) {
            lx = root_x;
            ly = root_y;
        }
        float scale = hollow_platform_get_dpi_scale();
        if (scale <= 0.0f) scale = 1.0f;
        xdnd_pending_x = (int)(lx / scale + 0.5f);
        xdnd_pending_y = (int)(ly / scale + 0.5f);
        int accept = rec && rec->drop_enabled && xdnd_source == source && xdnd_target_window == target;
        xdnd_send_status(target, source, accept);
        return 1;
    }

    if (msg == xdnd_drop_atom) {
        Window source = (Window)ev->xclient.data.l[0];
        if (rec && rec->drop_enabled && xdnd_source == source && xdnd_target_window == target) {
            xdnd_handle_drop(target, source, (long)ev->xclient.data.l[2]);
        } else {
            xdnd_send_finished(target, source, 0);
        }
        xdnd_source = 0;
        xdnd_target_window = 0;
        return 1;
    }

    if (msg == xdnd_leave_atom) {
        xdnd_source = 0;
        xdnd_target_window = 0;
        return 1;
    }

    return 1;
}


/* ---------------------------------------------------------
   XEmbed system tray icon (_NET_SYSTEM_TRAY_S<screen>)
--------------------------------------------------------- */

static Window tray_window = 0;
static Window tray_embedder = 0;
static int tray_visible = 0;
static int tray_icon_size = 22;
static Atom tray_selection_atom = None;
static Atom tray_manager_atom = None;
static Atom tray_opcode_atom = None;
static Atom tray_xembed_atom = None;
static Time tray_last_click = 0;
static int tray_events[32];
static int tray_event_head = 0;
static int tray_event_count = 0;

static void linux_push_tray_event(int code) {
    if (tray_event_count >= 32) {
        tray_event_head = (tray_event_head + 1) % 32;
        tray_event_count--;
    }
    tray_events[(tray_event_head + tray_event_count) % 32] = code;
    tray_event_count++;
}

static void tray_send_xembed(Window target, Atom message, long detail, long data1, long data2) {
    if (!display || !target || tray_xembed_atom == None) return;
    XEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.xclient.type = ClientMessage;
    ev.xclient.window = target;
    ev.xclient.message_type = tray_xembed_atom;
    ev.xclient.format = 32;
    ev.xclient.data.l[0] = (long)CurrentTime;
    ev.xclient.data.l[1] = detail;
    ev.xclient.data.l[2] = data1;
    ev.xclient.data.l[3] = data2;
    ev.xclient.data.l[4] = (long)message;
    XSendEvent(display, target, False, NoEventMask, &ev);
}

static int handle_linux_tray_event(XEvent *ev) {
    if (!tray_window || !display) return 0;
    if (ev->xany.window == tray_window) {
        if (ev->type == ButtonRelease) {
            unsigned int button = ev->xbutton.button;
            if (button == Button3) {
                linux_push_tray_event(HOLLOW_TRAY_EVENT_RIGHT_CLICK);
            } else if (button == Button1) {
                if (tray_last_click && ev->xbutton.time - tray_last_click < 400) {
                    tray_last_click = 0;
                    linux_push_tray_event(HOLLOW_TRAY_EVENT_DOUBLE_CLICK);
                } else {
                    tray_last_click = ev->xbutton.time ? ev->xbutton.time : 1;
                    linux_push_tray_event(HOLLOW_TRAY_EVENT_CLICK);
                }
            }
        } else if (ev->type == DestroyNotify) {
            tray_window = 0;
            tray_embedder = 0;
            tray_visible = 0;
        }
        return 1;
    }
    if (ev->type == SelectionClear && (Atom)ev->xselectionclear.selection == tray_selection_atom) {
        /* Another tray took over the selection; drop our icon window. */
        if (tray_window) XDestroyWindow(display, tray_window);
        tray_window = 0;
        tray_embedder = 0;
        tray_visible = 0;
        return 1;
    }
    if (ev->type == ClientMessage && tray_opcode_atom != None &&
        ev->xclient.message_type == tray_opcode_atom) {
        long opcode = ev->xclient.data.l[1];
        if (opcode == 0) { /* SYSTEM_TRAY_REQUEST_DOCK */
            Window embedder = (Window)ev->xclient.data.l[2];
            if (embedder && tray_window) {
                if (tray_embedder && tray_embedder != embedder) XReparentWindow(display, tray_window, 0, 0, 0);
                tray_embedder = embedder;
                tray_send_xembed(embedder, None, 0, (long)tray_window, 0);
                XReparentWindow(display, tray_window, embedder, 0, 0);
                XResizeWindow(display, tray_window, (unsigned int)tray_icon_size, (unsigned int)tray_icon_size);
                XMapRaised(display, tray_window);
                XFlush(display);
                return 1;
            }
        }
    }
    return 0;
}

static void process_event(XEvent *ev) {
    if (handle_linux_tray_event(ev)) return;
    switch (ev->type) {

        case KeyPress:
            handle_key_event(ev, 1);
            break;

        case KeyRelease:
            handle_key_event(ev, 0);
            break;

        case SelectionRequest:
        case SelectionClear:
            clipboard_handle_event(ev);
            break;

        case FocusIn: {
            int idx = find_linux_window_index(ev->xfocus.window);
            if (idx >= 0) {
                XIC target_xic = win_records[idx].xic;
                if (target_xic) XSetICFocus(target_xic);
                hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_FOCUS, win_records[idx].id);
            } else if (xic) {
                XSetICFocus(xic);
            }
            break;
        }

        case FocusOut: {
            int idx = find_linux_window_index(ev->xfocus.window);
            if (idx >= 0) {
                if (win_records[idx].xic) XUnsetICFocus(win_records[idx].xic);
                hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_BLUR, win_records[idx].id);
            } else if (xic) {
                XUnsetICFocus(xic);
            }
            memset(key_down, 0, sizeof(key_down));
            break;
        }

        case MapNotify: {
            int idx = find_linux_window_index(ev->xmap.window);
            if (idx >= 0) {
                HollowLinuxWindow *rec = &win_records[idx];
                if (!rec->mapped) {
                    rec->mapped = 1;
                    if (rec->minimized) {
                        rec->minimized = 0;
                        hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_FOREGROUND, rec->id);
                    }
                }
            }
            break;
        }

        case UnmapNotify: {
            int idx = find_linux_window_index(ev->xunmap.window);
            if (idx >= 0) {
                HollowLinuxWindow *rec = &win_records[idx];
                if (rec->mapped) {
                    rec->mapped = 0;
                    if (!rec->minimized) {
                        rec->minimized = 1;
                        hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_BACKGROUND, rec->id);
                    }
                }
            }
            break;
        }

        case Expose:
            break;

        case ConfigureNotify: {
            int idx = find_linux_window_index(ev->xconfigure.window);
            if (idx >= 0 && idx != win_active) {
                win_records[idx].pending_resize = 1;
                break;
            }
            int w = ev->xconfigure.width;
            int h = ev->xconfigure.height;

            ensure_cairo(w, h);
            hollow_platform_push_resize();
            break;
        }

        case ButtonPress: {
            if (ev->xbutton.button == Button1) {
                hollow_platform_push_click(ev->xbutton.x, ev->xbutton.y);
            } else if (ev->xbutton.button == Button3) {
                hollow_platform_push_right_click(ev->xbutton.x, ev->xbutton.y);
            } else if (ev->xbutton.button == Button4) {
                hollow_platform_push_scroll(ev->xbutton.x, ev->xbutton.y, 1);
            } else if (ev->xbutton.button == Button5) {
                hollow_platform_push_scroll(ev->xbutton.x, ev->xbutton.y, -1);
            }
            break;
        }

        case ButtonRelease:
            if (ev->xbutton.button == Button1) {
                hollow_platform_push_mouse_up();
            }
            break;

        case MotionNotify:
            hollow_platform_push_mouse_move(ev->xmotion.x, ev->xmotion.y);
            break;

        case ClientMessage:
            if (handle_xdnd_client_message(ev)) break;
            if ((Atom)ev->xclient.data.l[0] == wm_delete_window) {
                int idx = find_linux_window_index(ev->xclient.window);
                if (idx >= 0) remove_linux_window_record(ev->xclient.window);
                else running = 0;
            }
            break;

        case DestroyNotify: {
            int idx = find_linux_window_index(ev->xdestroywindow.window);
            if (idx >= 0) remove_linux_window_record(ev->xdestroywindow.window);
            break;
        }

        default:
            break;
    }
}

/* ---------------------------------------------------------
   Rendering (to offscreen buffer, then single XPutImage blit)
--------------------------------------------------------- */

static void render_frame(void) {
    if (!display || !window) return;

    XWindowAttributes attr;
    if (!XGetWindowAttributes(display, window, &attr)) return;
    if (attr.width <= 0 || attr.height <= 0) return;

    ensure_cairo(attr.width, attr.height);
    if (!cr || !surface || !pixels) return;

    cairo_save(cr);

    set_source_hex(cr, 0x18181c);
    cairo_paint(cr);

    int count = hollow_cmd_count();

    for (int i = 0; i < count; i++) {
        HollowCommand *cmd = hollow_cmd_at(i);
        if (!cmd) continue;

        cairo_save(cr);

        if (cmd->clip_w > 0 && cmd->clip_h > 0) {
            int clip_x0 = spx(cmd->clip_x);
            int clip_y0 = spx(cmd->clip_y);
            int clip_w0 = spx(cmd->clip_w);
            int clip_h0 = spx(cmd->clip_h);

            if (cmd->clip_radius > 0) {
                int clip_r = spx(cmd->clip_radius);
                int max_r = (clip_w0 < clip_h0 ? clip_w0 : clip_h0) / 2;
                if (clip_r > max_r) clip_r = max_r;
                round_rect_cairo_path(cr, clip_x0, clip_y0, clip_w0, clip_h0, clip_r);
            } else {
                cairo_rectangle(cr, clip_x0, clip_y0, clip_w0, clip_h0);
            }

            cairo_clip(cr);
        }

        if (cmd->has_transform) {
            /* The draw helpers pass DPI-scaled coordinates to Cairo, so the
               matrix multiplies device-space coords: rotation/scale terms are
               unchanged and only the translation is scaled. Clipping above
               happens before the matrix, keeping clips axis-aligned. */
            float scale = hollow_platform_get_dpi_scale();
            cairo_matrix_t matrix;
            cairo_matrix_init(
                &matrix,
                cmd->transform[0], cmd->transform[1],
                cmd->transform[2], cmd->transform[3],
                cmd->transform[4] * scale, cmd->transform[5] * scale);
            cairo_transform(cr, &matrix);
        }

        switch (cmd->type) {

            case HOLLOW_CMD_RECT:
                if (cmd->width > 0 && cmd->height > 0) {
                    set_source_hex(cr, cmd->color);
                    cairo_rectangle(
                        cr,
                        spx(cmd->x),
                        spx(cmd->y),
                        spx(cmd->width),
                        spx(cmd->height)
                    );
                    cairo_fill(cr);
                }
                break;

            case HOLLOW_CMD_ROUNDRECT:
                draw_round_rect_cairo(
                    cr,
                    spx(cmd->x), spx(cmd->y),
                    spx(cmd->width), spx(cmd->height),
                    spx(cmd->border_radius),
                    cmd->color,
                    cmd->border_width,
                    cmd->border_color
                );
                break;

            case HOLLOW_CMD_SHADOW:
                draw_shadow_cairo(
                    cr,
                    (double)spx(cmd->x), (double)spx(cmd->y),
                    (double)spx(cmd->width), (double)spx(cmd->height),
                    (double)spx(cmd->border_radius),
                    cmd->color,
                    (double)spx(cmd->shadow_blur),
                    (double)spx(cmd->shadow_dx), (double)spx(cmd->shadow_dy),
                    (double)spx(cmd->shadow_spread),
                    cmd->shadow_inset
                );
                break;

            case HOLLOW_CMD_GRADIENT:
                draw_gradient_rect_cairo(
                    cr,
                    spx(cmd->x), spx(cmd->y),
                    spx(cmd->width), spx(cmd->height),
                    cmd->color, cmd->border_color,
                    cmd->border_width
                );
                break;

            case HOLLOW_CMD_IMAGE:
                if (cmd->src_w < 0 && cmd->text[0] == '\0') {
                    /* Native video surface: hollow_media_draw stores -id in src_w. */
                    hollow_media_render_frame(
                        cr,
                        -cmd->src_w,
                        spx(cmd->x), spx(cmd->y),
                        spx(cmd->width), spx(cmd->height)
                    );
                } else {
                    draw_image_cairo(
                        cr,
                        spx(cmd->x), spx(cmd->y),
                        spx(cmd->width), spx(cmd->height),
                        cmd->text,
                        cmd->color
                    );
                }
                break;

            case HOLLOW_CMD_TEXT:
                draw_text_cairo(cr, cmd);
                break;

            default:
                break;
        }

        cairo_restore(cr);
    }

    cairo_restore(cr);
    cairo_surface_flush(surface);

    /* Blit the entire buffer in one shot */
    if (!gc) gc = DefaultGC(display, screen);

    XImage *img = XCreateImage(
        display,
        attr.visual,
        (unsigned int)attr.depth,
        ZPixmap,
        0,
        (char *)pixels,
        (unsigned int)buf_w,
        (unsigned int)buf_h,
        32,
        buf_w * 4
    );

    if (img) {
        XPutImage(
            display,
            window,
            gc,
            img,
            0, 0,
            0, 0,
            (unsigned int)buf_w,
            (unsigned int)buf_h
        );

        /* Prevent XDestroyImage from freeing Cairo's buffer */
        img->data = NULL;
        XDestroyImage(img);
    }

    XFlush(display);
}

/* ---------------------------------------------------------
   Window creation
--------------------------------------------------------- */

static int ensure_x_display(void) {
    static int xthreads_ready = 0;
    if (!xthreads_ready) {
        XInitThreads();
        xthreads_ready = 1;
    }
    setlocale(LC_CTYPE, "");
    if (!display) {
        display = XOpenDisplay(NULL);
        if (!display) {
            fprintf(stderr, "Hollow: cannot open X display\n");
            return 0;
        }
        screen = DefaultScreen(display);
        create_cursors();
        wm_delete_window = XInternAtom(display, "WM_DELETE_WINDOW", False);
        /* Input method for composed/Unicode text plus detectable auto-repeat, so a
           held key arrives as repeated KeyPress events instead of release/press pairs. */
        xim = XOpenIM(display, NULL, NULL, NULL);
        XkbSetDetectableAutoRepeat(display, True, NULL);
        clipboard_intern_atoms();
        xdnd_intern_atoms();
        gc = DefaultGC(display, screen);
    }
    return 1;
}

static XIC create_window_xic(Window w) {
    if (!display || !xim || !w) return NULL;
    return XCreateIC(
        xim,
        XNInputStyle, XIMPreeditNothing | XIMStatusNothing,
        XNClientWindow, w,
        XNFocusWindow, w,
        NULL
    );
}

static void apply_xwindow_title(Window w, const char *title) {
    if (!display || !w) return;
    const char *t = title && title[0] ? title : "Project Hollow";
    XStoreName(display, w, t);
    Atom net_wm_name = XInternAtom(display, "_NET_WM_NAME", False);
    if (net_wm_name != None && clipboard_utf8_atom != None) {
        XChangeProperty(display, w, net_wm_name, clipboard_utf8_atom, 8, PropModeReplace,
                        (const unsigned char *)t, (int)strlen(t));
    }
}

static void apply_xwindow_frameless(Window w, int frameless) {
    if (!display || !w) return;
    Atom motif = XInternAtom(display, "_MOTIF_WM_HINTS", False);
    if (motif == None) return;
    unsigned long hints[5];
    memset(hints, 0, sizeof(hints));
    hints[0] = 2; /* MWM_HINTS_DECORATIONS */
    hints[2] = frameless ? 0 : 1;
    XChangeProperty(display, w, motif, motif, 32, PropModeReplace,
                    (unsigned char *)hints, 5);
}

static void apply_xwindow_topmost(Window w, int topmost) {
    if (!display || !w || !topmost) return;
    Atom wm_state = XInternAtom(display, "_NET_WM_STATE", False);
    Atom above = XInternAtom(display, "_NET_WM_STATE_ABOVE", False);
    if (wm_state != None && above != None) {
        Atom state = above;
        XChangeProperty(display, w, wm_state, XA_ATOM, 32, PropModeReplace,
                        (unsigned char *)&state, 1);
    }
}

/* Applies or clears the min/max size constraints of a window. */
static void apply_xwindow_size_hints(HollowLinuxWindow *rec) {
    if (!display || !rec || !rec->window) return;
    XSizeHints hints;
    memset(&hints, 0, sizeof(hints));
    if (rec->min_w > 0 || rec->min_h > 0) {
        hints.flags |= PMinSize;
        hints.min_width = spx(rec->min_w > 0 ? rec->min_w : 1);
        hints.min_height = spx(rec->min_h > 0 ? rec->min_h : 1);
    }
    if (rec->max_w > 0 || rec->max_h > 0) {
        hints.flags |= PMaxSize;
        hints.max_width = spx(rec->max_w > 0 ? rec->max_w : 1);
        hints.max_height = spx(rec->max_h > 0 ? rec->max_h : 1);
    }
    XSetWMNormalHints(display, rec->window, &hints);
}

static void send_wm_state_message(Window w, int add, Atom first, Atom second) {
    if (!display || !w) return;
    Atom wm_state = XInternAtom(display, "_NET_WM_STATE", False);
    if (wm_state == None) return;
    XEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.xclient.type = ClientMessage;
    ev.xclient.window = w;
    ev.xclient.message_type = wm_state;
    ev.xclient.format = 32;
    ev.xclient.data.l[0] = add ? 1L : 0L;
    ev.xclient.data.l[1] = (long)first;
    ev.xclient.data.l[2] = (long)second;
    ev.xclient.data.l[3] = 1L;
    XSendEvent(display, RootWindow(display, screen), False,
               SubstructureRedirectMask | SubstructureNotifyMask, &ev);
    XFlush(display);
}

static void set_xwindow_drop_enabled(HollowLinuxWindow *rec, int enabled) {
    if (!display || !rec || !rec->window) return;
    xdnd_intern_atoms();
    if (enabled) {
        unsigned long version = 5;
        XChangeProperty(display, rec->window, xdnd_aware_atom, XA_ATOM, 32,
                        PropModeReplace, (unsigned char *)&version, 1);
    } else {
        XDeleteProperty(display, rec->window, xdnd_aware_atom);
    }
    XFlush(display);
}

static int register_linux_window_record(Window w, const char *title, int id, XIC input_context) {
    if (!w || win_count >= HOLLOW_MAX_WINDOWS) return -1;
    HollowLinuxWindow *rec = &win_records[win_count];
    memset(rec, 0, sizeof(*rec));
    rec->window = w;
    rec->xic = input_context;
    rec->id = id;
    rec->title = hollow_strdup(title && title[0] ? title : "Project Hollow");
    if (!rec->title) rec->title = hollow_strdup("");
    win_count++;
    return win_count - 1;
}

static Window create_hollow_xwindow(int width, int height, const char *title,
                                    int x, int y, int flags) {
    if (!display) return 0;
    if (width < 1) width = 1;
    if (height < 1) height = 1;
    Window root = RootWindow(display, screen);
    int pos_x = (flags & HOLLOW_WINDOW_POSITIONED) ? spx(x) : 0;
    int pos_y = (flags & HOLLOW_WINDOW_POSITIONED) ? spx(y) : 0;

    Window w = XCreateSimpleWindow(
        display,
        root,
        pos_x, pos_y,
        (unsigned int)spx(width), (unsigned int)spx(height),
        0,
        BlackPixel(display, screen),
        BlackPixel(display, screen)
    );
    if (!w) return 0;

    const char *window_title = title && title[0] ? title : "Project Hollow";
    apply_xwindow_title(w, window_title);
    if (flags & HOLLOW_WINDOW_FRAMELESS) apply_xwindow_frameless(w, 1);
    if (flags & HOLLOW_WINDOW_TOPMOST) apply_xwindow_topmost(w, 1);

    XSelectInput(
        display,
        w,
        ExposureMask |
        KeyPressMask |
        KeyReleaseMask |
        ButtonPressMask |
        ButtonReleaseMask |
        PointerMotionMask |
        FocusChangeMask |
        StructureNotifyMask
    );

    if (wm_delete_window != None)
        XSetWMProtocols(display, w, &wm_delete_window, 1);

    if (flags & HOLLOW_WINDOW_POSITIONED) {
        XSizeHints hints;
        memset(&hints, 0, sizeof(hints));
        hints.flags = USPosition | PPosition;
        hints.x = pos_x;
        hints.y = pos_y;
        XSetWMNormalHints(display, w, &hints);
    }

    if (cursors[HOLLOW_CURSOR_ARROW])
        XDefineCursor(display, w, cursors[HOLLOW_CURSOR_ARROW]);
    return w;
}

HOLLOW_EXPORT int hollow_create_window(int width, int height) {
    if (win_count > 0) return 0;
    if (!ensure_x_display()) return 0;

    Window w = create_hollow_xwindow(width, height, "Project Hollow", 0, 0, 0);
    if (!w) return 0;

    win_next_id = 1;
    int idx = register_linux_window_record(w, "Project Hollow", 1, create_window_xic(w));
    if (idx < 0) {
        XDestroyWindow(display, w);
        return 0;
    }

    switch_linux_active_window(idx);
    window = w;
    xic = win_records[idx].xic;
    running = 1;
    XMapWindow(display, w);
    XFlush(display);
    return 1;
}

HOLLOW_EXPORT int hollow_create_window_ex(int width, int height, const char *title,
                                          int x, int y, int flags) {
    if (win_count >= HOLLOW_MAX_WINDOWS) return 0;
    if (!ensure_x_display()) return 0;

    Window w = create_hollow_xwindow(width, height, title, x, y, flags);
    if (!w) return 0;

    int id = ++win_next_id;
    if (id <= 0) id = win_next_id = 1;
    while (find_linux_window_id_index(id) >= 0) id = ++win_next_id;

    int idx = register_linux_window_record(w, title, id, create_window_xic(w));
    if (idx < 0) {
        XDestroyWindow(display, w);
        return 0;
    }

    switch_linux_active_window(idx);
    window = w;
    xic = win_records[idx].xic;
    running = 1;
    XMapWindow(display, w);
    XFlush(display);
    return id;
}

HOLLOW_EXPORT int hollow_window_select(int id) {
    int idx = find_linux_window_id_index(id);
    if (idx < 0) {
        /* The selected window no longer exists: make poll_events() report the
           session as ended to the caller whose tick selected it. */
        running = 0;
        return 0;
    }
    switch_linux_active_window(idx);
    window = win_records[idx].window;
    xic = win_records[idx].xic;
    running = 1;
    return 1;
}

HOLLOW_EXPORT int hollow_window_get_id(void) {
    HollowLinuxWindow *rec = active_linux_record();
    return rec ? rec->id : 0;
}

HOLLOW_EXPORT int hollow_window_list(int *ids, int capacity) {
    int total = win_count;
    if (ids && capacity > 0) {
        int n = total < capacity ? total : capacity;
        for (int i = 0; i < n; i++)
            ids[i] = win_records[i].id;
    }
    return total;
}

HOLLOW_EXPORT void hollow_window_set_title(const char *title) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec || !rec->window) return;
    char *copy = hollow_strdup(title ? title : "");
    if (copy) {
        free(rec->title);
        rec->title = copy;
    }
    apply_xwindow_title(rec->window, title ? title : "");
    XFlush(display);
}

HOLLOW_EXPORT int hollow_window_get_title(char *buffer, int capacity) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec) return 0;
    const char *title = rec->title ? rec->title : "";
    int len = (int)strlen(title);
    int required = len + 1;
    if (buffer && capacity > 0) {
        int copy = len < capacity - 1 ? len : capacity - 1;
        if (copy > 0) memcpy(buffer, title, (size_t)copy);
        buffer[copy] = '\0';
    }
    return required;
}

HOLLOW_EXPORT void hollow_window_set_size(int width, int height) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec || !rec->window || !display) return;
    if (width < 1) width = 1;
    if (height < 1) height = 1;
    if (rec->min_w > 0 && width < rec->min_w) width = rec->min_w;
    if (rec->min_h > 0 && height < rec->min_h) height = rec->min_h;
    if (rec->max_w > 0 && width > rec->max_w) width = rec->max_w;
    if (rec->max_h > 0 && height > rec->max_h) height = rec->max_h;
    XResizeWindow(display, rec->window, (unsigned int)spx(width), (unsigned int)spx(height));
    XFlush(display);
}

HOLLOW_EXPORT void hollow_window_get_size(int *width, int *height) {
    int w = 0;
    int h = 0;
    HollowLinuxWindow *rec = active_linux_record();
    if (rec && rec->window && display) {
        XWindowAttributes attr;
        if (XGetWindowAttributes(display, rec->window, &attr)) {
            float s = hollow_platform_get_dpi_scale();
            if (s <= 0.0f) s = 1.0f;
            w = (int)(attr.width / s + 0.5f);
            h = (int)(attr.height / s + 0.5f);
        }
    }
    if (width) *width = w;
    if (height) *height = h;
}

HOLLOW_EXPORT void hollow_window_set_position(int x, int y) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec || !rec->window || !display) return;
    XMoveWindow(display, rec->window, spx(x), spx(y));
    XFlush(display);
}

HOLLOW_EXPORT void hollow_window_get_position(int *x, int *y) {
    int px = 0;
    int py = 0;
    HollowLinuxWindow *rec = active_linux_record();
    if (rec && rec->window && display) {
        Window root = RootWindow(display, screen);
        Window child = 0;
        int rx = 0, ry = 0;
        if (XTranslateCoordinates(display, rec->window, root, 0, 0, &rx, &ry, &child)) {
            float s = hollow_platform_get_dpi_scale();
            if (s <= 0.0f) s = 1.0f;
            px = (int)(rx / s + 0.5f);
            py = (int)(ry / s + 0.5f);
        }
    }
    if (x) *x = px;
    if (y) *y = py;
}

HOLLOW_EXPORT void hollow_window_center(void) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec || !rec->window || !display) return;
    XWindowAttributes attr;
    if (!XGetWindowAttributes(display, rec->window, &attr)) return;
    int sw = DisplayWidth(display, screen);
    int sh = DisplayHeight(display, screen);
    int px = (sw - attr.width) / 2;
    int py = (sh - attr.height) / 2;
    if (px < 0) px = 0;
    if (py < 0) py = 0;
    XMoveWindow(display, rec->window, px, py);
    XFlush(display);
}

HOLLOW_EXPORT void hollow_window_set_min_size(int width, int height) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec) return;
    rec->min_w = width > 0 ? width : 0;
    rec->min_h = height > 0 ? height : 0;
    apply_xwindow_size_hints(rec);
}

HOLLOW_EXPORT void hollow_window_set_max_size(int width, int height) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec) return;
    rec->max_w = width > 0 ? width : 0;
    rec->max_h = height > 0 ? height : 0;
    apply_xwindow_size_hints(rec);
}

HOLLOW_EXPORT void hollow_window_maximize(void) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec || !rec->window || !display) return;
    Atom vert = XInternAtom(display, "_NET_WM_STATE_MAXIMIZED_VERT", False);
    Atom horz = XInternAtom(display, "_NET_WM_STATE_MAXIMIZED_HORZ", False);
    send_wm_state_message(rec->window, 1, vert, horz);
    rec->maximized = 1;
}

HOLLOW_EXPORT void hollow_window_unmaximize(void) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec || !rec->window || !display) return;
    if (!rec->maximized) return;
    Atom vert = XInternAtom(display, "_NET_WM_STATE_MAXIMIZED_VERT", False);
    Atom horz = XInternAtom(display, "_NET_WM_STATE_MAXIMIZED_HORZ", False);
    send_wm_state_message(rec->window, 0, vert, horz);
    rec->maximized = 0;
}

HOLLOW_EXPORT void hollow_window_minimize(void) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec || !rec->window || !display) return;
    XIconifyWindow(display, rec->window, screen);
    XFlush(display);
}

HOLLOW_EXPORT void hollow_window_restore(void) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec || !rec->window || !display) return;
    if (rec->maximized) {
        Atom vert = XInternAtom(display, "_NET_WM_STATE_MAXIMIZED_VERT", False);
        Atom horz = XInternAtom(display, "_NET_WM_STATE_MAXIMIZED_HORZ", False);
        send_wm_state_message(rec->window, 0, vert, horz);
        rec->maximized = 0;
    }
    XMapWindow(display, rec->window);
    XRaiseWindow(display, rec->window);
    XFlush(display);
}

HOLLOW_EXPORT int hollow_window_is_maximized(void) {
    HollowLinuxWindow *rec = active_linux_record();
    return rec && rec->maximized ? 1 : 0;
}

HOLLOW_EXPORT int hollow_window_is_minimized(void) {
    HollowLinuxWindow *rec = active_linux_record();
    return rec && rec->minimized ? 1 : 0;
}

HOLLOW_EXPORT void hollow_enable_file_drop(int enabled) {
    HollowLinuxWindow *rec = active_linux_record();
    if (!rec) return;
    rec->drop_enabled = enabled ? 1 : 0;
    set_xwindow_drop_enabled(rec, rec->drop_enabled);
}

/* ---------------------------------------------------------
   Event polling
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_poll_events(void) {
    if (!display) return 0;

    while (display && XPending(display) > 0) {
        XEvent ev;
        XNextEvent(display, &ev);
        if (ev.type != SelectionRequest && ev.type != SelectionClear &&
            XFilterEvent(&ev, ev.xany.window))
            continue;
        process_event(&ev);
    }

    if (display && running) {
        linux_poll_theme_change();
        hollow_linux_media_tick();
        render_frame();
    }

    return running;
}

/* ---------------------------------------------------------
   Window cleanup
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_is_fullscreen(void) {
    return fullscreen_active;
}

HOLLOW_EXPORT int hollow_set_fullscreen(int fullscreen) {
    if (!display || !window) return 0;

    int want = fullscreen ? 1 : 0;
    if (want == fullscreen_active) return fullscreen_active;

    /* EWMH fullscreen request to the window manager. Without an EWMH-aware
       WM the request is ignored and the flag still reflects the requested
       state so the app can paint its in-window fullscreen surface. */
    Atom wm_state = XInternAtom(display, "_NET_WM_STATE", False);
    Atom wm_fullscreen = XInternAtom(display, "_NET_WM_STATE_FULLSCREEN", False);
    if (wm_state == None || wm_fullscreen == None) return fullscreen_active;

    XEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.type = ClientMessage;
    ev.xclient.window = window;
    ev.xclient.message_type = wm_state;
    ev.xclient.format = 32;
    ev.xclient.data.l[0] = want ? 1 : 0; /* _NET_WM_STATE_ADD / _REMOVE */
    ev.xclient.data.l[1] = (long)wm_fullscreen;
    ev.xclient.data.l[2] = 0;
    ev.xclient.data.l[3] = 1;
    XSendEvent(
        display,
        RootWindow(display, screen),
        False,
        SubstructureRedirectMask | SubstructureNotifyMask,
        &ev);
    XFlush(display);

    fullscreen_active = want;
    HollowLinuxWindow *rec = active_linux_record();
    if (rec) rec->fullscreen = want;
    return fullscreen_active;
}

HOLLOW_EXPORT void hollow_close_window(void) {
    HollowLinuxWindow *rec = active_linux_record();
    if (rec && rec->window && display) {
        /* Removes the record; a remaining window becomes active or, for the
           last window, the shared X connection is released. */
        remove_linux_window_record(rec->window);
        return;
    }
    win_next_id = 0;
    linux_release_shared();
}

/* ---------------------------------------------------------
   Client dimensions
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_get_client_width(void) {
    int w = 0, h = 0;
    hollow_get_client_size(&w, &h);
    return w;
}

HOLLOW_EXPORT int hollow_get_client_height(void) {
    int w = 0, h = 0;
    hollow_get_client_size(&w, &h);
    return h;
}

HOLLOW_EXPORT void hollow_get_client_size(int *w, int *h) {
    if (!w || !h) return;

    if (!display || !window) {
        *w = 0; *h = 0;
        return;
    }

    XWindowAttributes attr;
    if (!XGetWindowAttributes(display, window, &attr)) {
        *w = 0; *h = 0;
        return;
    }

    float scale = hollow_platform_get_dpi_scale();
    *w = (int)(attr.width / scale + 0.5f);
    *h = (int)(attr.height / scale + 0.5f);
}

/* ---------------------------------------------------------
   Text measurement
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_measure_text(const char *text, int font_size) {
    if (!text) return 0;

    if (hollow_font_available()) {
        float scale = hollow_platform_get_dpi_scale();
        if (scale <= 0.01f) scale = 1.0f;
        int width_px = hollow_font_measure(text, spx(font_size), hollow_font_get_weight(), hollow_font_get_stack());
        return (int)((float)width_px / scale + 0.5f);
    }

    cairo_surface_t *tmp = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, 1, 1);
    if (cairo_surface_status(tmp) != CAIRO_STATUS_SUCCESS) {
        cairo_surface_destroy(tmp);
        return 0;
    }

    cairo_t *tc = cairo_create(tmp);
    if (cairo_status(tc) != CAIRO_STATUS_SUCCESS) {
        cairo_destroy(tc);
        cairo_surface_destroy(tmp);
        return 0;
    }

    cairo_select_font_face(tc, "sans", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_NORMAL);
    cairo_set_font_size(tc, spx(font_size));

    cairo_text_extents_t ext;
    cairo_text_extents(tc, text, &ext);

    int result = (int)(ext.x_advance / hollow_platform_get_dpi_scale() + 0.5f);

    cairo_destroy(tc);
    cairo_surface_destroy(tmp);

    return result;
}

/* ---------------------------------------------------------
   Redraw requests
--------------------------------------------------------- */

HOLLOW_EXPORT void hollow_request_redraw(void) {
    /* Rendering happens in hollow_poll_events on every tick.
       Do NOT call XClearArea — that causes flicker. */
}

HOLLOW_EXPORT void hollow_request_redraw_rect(int x, int y, int w, int h) {
    (void)x; (void)y; (void)w; (void)h;
    /* Same as above: no-op, next poll tick repaints. */
}

/* ---------------------------------------------------------
   Cursor selection
--------------------------------------------------------- */

HOLLOW_EXPORT void hollow_set_cursor(int type) {
    if (!display || !window) return;

    if (type < 0 || type > 6) type = HOLLOW_CURSOR_ARROW;

    if (hollow_platform_get_cursor_type() != type) {
        hollow_platform_set_cursor_type(type);

        if (cursors[type]) {
            XDefineCursor(display, window, cursors[type]);
            XFlush(display);
        }
    }
}

/* ---------------------------------------------------------
   Clipboard - X11 CLIPBOARD selection (UTF-8)

   Text set by the app is kept in memory and served to other
   applications from a hidden 1x1 window that owns the selection.
   Reading converts the selection to UTF8_STRING (falling back to
   STRING, i.e. Latin-1) with a bounded wait for the owner's reply.
--------------------------------------------------------- */

static void clipboard_intern_atoms(void) {
    if (clipboard_atom != None || !display) return;
    clipboard_atom = XInternAtom(display, "CLIPBOARD", False);
    clipboard_targets_atom = XInternAtom(display, "TARGETS", False);
    clipboard_utf8_atom = XInternAtom(display, "UTF8_STRING", False);
    clipboard_text_atom = XInternAtom(display, "TEXT", False);
    clipboard_text_plain_atom = XInternAtom(display, "text/plain", False);
    clipboard_text_plain_utf8_atom = XInternAtom(display, "text/plain;charset=utf-8", False);
    clipboard_image_png_atom = XInternAtom(display, "image/png", False);
}

static Window clipboard_owner_window(void) {
    if (!display) return 0;
    if (!clipboard_window) {
        clipboard_window = XCreateSimpleWindow(
            display, DefaultRootWindow(display), -10, -10, 1, 1, 0, 0, 0);
    }
    return clipboard_window;
}

static void clipboard_handle_event(XEvent *ev) {
    if (!display) return;
    clipboard_intern_atoms();

    if (ev->type == SelectionClear) {
        if (ev->xselectionclear.selection == clipboard_atom) {
            free(clipboard_owned);
            clipboard_owned = NULL;
            clipboard_owned_len = 0;
            free(clipboard_owned_image);
            clipboard_owned_image = NULL;
            clipboard_owned_image_len = 0;
        }
        return;
    }
    if (ev->type != SelectionRequest) return;

    XSelectionRequestEvent *req = &ev->xselectionrequest;
    XEvent reply;
    memset(&reply, 0, sizeof(reply));
    reply.xselection.type = SelectionNotify;
    reply.xselection.display = req->display;
    reply.xselection.requestor = req->requestor;
    reply.xselection.selection = req->selection;
    reply.xselection.target = req->target;
    reply.xselection.time = req->time;
    reply.xselection.property = None;

    Atom property = req->property != None ? req->property : req->target;

    if (req->selection == clipboard_atom && (clipboard_owned != NULL || clipboard_owned_image != NULL)) {
        if (req->target == clipboard_targets_atom) {
            Atom targets[6];
            int count = 0;
            targets[count++] = clipboard_targets_atom;
            if (clipboard_owned != NULL) {
                targets[count++] = clipboard_utf8_atom;
                targets[count++] = clipboard_text_plain_atom;
                targets[count++] = XA_STRING;
            }
            if (clipboard_owned_image != NULL && clipboard_image_png_atom != None)
                targets[count++] = clipboard_image_png_atom;
            XChangeProperty(display, req->requestor, property, XA_ATOM, 32,
                            PropModeReplace, (unsigned char *)targets, count);
            reply.xselection.property = property;
        } else if (clipboard_owned != NULL &&
                   (req->target == clipboard_utf8_atom ||
                    req->target == clipboard_text_plain_utf8_atom ||
                    req->target == clipboard_text_plain_atom ||
                    req->target == clipboard_text_atom ||
                    req->target == XA_STRING)) {
            XChangeProperty(display, req->requestor, property,
                            req->target == XA_STRING ? XA_STRING : clipboard_utf8_atom,
                            8, PropModeReplace,
                            (const unsigned char *)clipboard_owned,
                            (int)clipboard_owned_len);
            reply.xselection.property = property;
        } else if (clipboard_owned_image != NULL &&
                   req->target == clipboard_image_png_atom &&
                   clipboard_image_png_atom != None) {
            XChangeProperty(display, req->requestor, property, clipboard_image_png_atom,
                            8, PropModeReplace, clipboard_owned_image,
                            clipboard_owned_image_len);
            reply.xselection.property = property;
        }
    }

    XSendEvent(display, req->requestor, False, 0, &reply);
    XFlush(display);
}

/* Copies UTF-8 text out; returns the required size including the NUL. */
static int clipboard_copy_utf8_out(const char *data, size_t len, char *buffer, int capacity) {
    while (len > 0 && data[len - 1] == '\0') len--;
    if (len > 0x7ffffff0u) return 0;
    int required = (int)len + 1;
    if (!buffer || capacity < required) return required;
    memcpy(buffer, data, len);
    buffer[len] = '\0';
    return required;
}

/* Copies Latin-1 (XA_STRING) text out as UTF-8; returns required size including NUL. */
static int clipboard_copy_latin1_out(const unsigned char *data, unsigned long len, char *buffer, int capacity) {
    size_t need = 1;
    for (unsigned long i = 0; i < len; i++)
        need += data[i] < 0x80 ? 1 : 2;
    if (need > 0x7ffffff0u) return 0;
    int required = (int)need;
    if (!buffer || capacity < required) return required;
    char *out = buffer;
    for (unsigned long i = 0; i < len; i++) {
        unsigned char b = data[i];
        if (b < 0x80) {
            *out++ = (char)b;
        } else {
            *out++ = (char)(0xC0 | (b >> 6));
            *out++ = (char)(0x80 | (b & 0x3F));
        }
    }
    *out = '\0';
    return required;
}

/* Waits up to timeout_ms for a SelectionNotify for `selection`. Events that
   arrive in the meantime are put back in the queue so input is not lost. */
static int clipboard_wait_notify(Window requestor, Atom selection, XEvent *out, int timeout_ms) {
    XEvent stash[64];
    int stashed = 0;
    int result = 0;
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    int fd = ConnectionNumber(display);

    for (;;) {
        XEvent ev;
        while (XPending(display) > 0) {
            XNextEvent(display, &ev);
            if (ev.type == SelectionNotify && ev.xselection.requestor == requestor &&
                ev.xselection.selection == selection) {
                *out = ev;
                result = 1;
                goto done;
            }
            if (stashed < (int)(sizeof(stash) / sizeof(stash[0]))) stash[stashed++] = ev;
        }

        struct timespec now;
        clock_gettime(CLOCK_MONOTONIC, &now);
        int elapsed = (int)((now.tv_sec - start.tv_sec) * 1000 +
                            (now.tv_nsec - start.tv_nsec) / 1000000);
        int remaining = timeout_ms - elapsed;
        if (remaining <= 0) break;

        struct pollfd pfd;
        pfd.fd = fd;
        pfd.events = POLLIN;
        pfd.revents = 0;
        int ready = poll(&pfd, 1, remaining);
        if (ready <= 0 || !(pfd.revents & POLLIN)) break;
    }

done:
    for (int i = stashed - 1; i >= 0; i--) XPutBackEvent(display, &stash[i]);
    return result;
}

HOLLOW_EXPORT int hollow_clipboard_set_text(const char *text) {
    if (!display || !text) return 0;
    clipboard_intern_atoms();
    Window owner = clipboard_owner_window();
    if (!owner) return 0;

    size_t len = strlen(text);
    char *copy = (char *)malloc(len + 1);
    if (!copy) return 0;
    memcpy(copy, text, len + 1);

    XSetSelectionOwner(display, clipboard_atom, owner, CurrentTime);
    XFlush(display);
    if (XGetSelectionOwner(display, clipboard_atom) != owner) {
        free(copy);
        return 0;
    }

    free(clipboard_owned);
    clipboard_owned = copy;
    clipboard_owned_len = len;
    free(clipboard_owned_image);
    clipboard_owned_image = NULL;
    clipboard_owned_image_len = 0;
    return 1;
}

HOLLOW_EXPORT int hollow_clipboard_get_text(char *buffer, int capacity) {
    if (buffer && capacity > 0) buffer[0] = '\0';
    if (capacity < 0) capacity = 0;
    if (!display) return 0;
    clipboard_intern_atoms();
    if (clipboard_atom == None) return 0;

    Window owner = XGetSelectionOwner(display, clipboard_atom);
    if (owner == None) return 0;

    Window requestor = clipboard_owner_window();
    if (!requestor) return 0;

    /* Our own process owns the clipboard: no round trip needed. */
    if (owner == requestor && clipboard_owned != NULL)
        return clipboard_copy_utf8_out(clipboard_owned, clipboard_owned_len, buffer, capacity);

    Atom property = XInternAtom(display, "HOLLOW_CLIPBOARD", False);
    const int targets[2] = { 0, 1 }; /* 0 = UTF8_STRING, 1 = STRING fallback */
    for (int t = 0; t < 2; t++) {
        Atom target = targets[t] == 0 ? clipboard_utf8_atom : XA_STRING;
        XDeleteProperty(display, requestor, property);
        XConvertSelection(display, clipboard_atom, target, property, requestor, CurrentTime);
        XFlush(display);

        XEvent notify;
        if (!clipboard_wait_notify(requestor, clipboard_atom, &notify, 1000)) return 0;
        if (notify.xselection.property == None) continue; /* owner refused this target */

        Atom actual_type = None;
        int actual_format = 0;
        unsigned long nitems = 0, bytes_after = 0;
        unsigned char *data = NULL;
        int status = XGetWindowProperty(display, requestor, property, 0,
                                        (long)(16 * 1024 * 1024 / 4), True, AnyPropertyType,
                                        &actual_type, &actual_format, &nitems, &bytes_after, &data);
        if (status != Success || !data) return 0;
        if (actual_format != 8) {
            XFree(data);
            return 0;
        }
        int written;
        if (actual_type == XA_STRING && target != XA_STRING)
            written = clipboard_copy_latin1_out(data, nitems, buffer, capacity);
        else
            written = clipboard_copy_utf8_out((const char *)data, nitems, buffer, capacity);
        XFree(data);
        return written;
    }
    return 0;
}


/* ---------------------------------------------------------
   Clipboard images - image/png served over the CLIPBOARD selection
--------------------------------------------------------- */

static int clipboard_decode_png_to_rgba(const unsigned char *data, int len,
                                        int *width, int *height,
                                        char *buffer, int capacity) {
    if (!data || len <= 0) return 0;
    int cw = 0, ch = 0, comp = 0;
    unsigned char *rgba = stbi_load_from_memory(data, len, &cw, &ch, &comp, 4);
    if (!rgba || cw <= 0 || ch <= 0) {
        if (rgba) stbi_image_free(rgba);
        return 0;
    }
    long long bytes = (long long)cw * (long long)ch * 4;
    if (bytes <= 0 || bytes > 0x7fffffffLL) {
        stbi_image_free(rgba);
        return 0;
    }
    int required = (int)bytes;
    if (width) *width = cw;
    if (height) *height = ch;
    if (buffer && capacity >= required)
        memcpy(buffer, rgba, (size_t)required);
    stbi_image_free(rgba);
    return required;
}

HOLLOW_EXPORT int hollow_clipboard_get_image(int *width, int *height, char *buffer, int capacity) {
    if (width) *width = 0;
    if (height) *height = 0;
    if (capacity < 0) capacity = 0;
    if (!display) return 0;
    clipboard_intern_atoms();
    if (clipboard_atom == None || clipboard_image_png_atom == None) return 0;

    Window owner = XGetSelectionOwner(display, clipboard_atom);
    if (owner == None) return 0;
    Window requestor = clipboard_owner_window();
    if (!requestor) return 0;

    /* Our own process owns the clipboard: no round trip needed. */
    if (owner == requestor) {
        if (!clipboard_owned_image || clipboard_owned_image_len <= 0) return 0;
        return clipboard_decode_png_to_rgba(clipboard_owned_image, clipboard_owned_image_len,
                                            width, height, buffer, capacity);
    }

    Atom property = XInternAtom(display, "HOLLOW_CLIPBOARD_IMAGE", False);
    XDeleteProperty(display, requestor, property);
    XConvertSelection(display, clipboard_atom, clipboard_image_png_atom, property,
                      requestor, CurrentTime);
    XFlush(display);

    XEvent notify;
    if (!clipboard_wait_notify(requestor, clipboard_atom, &notify, 1000)) return 0;
    if (notify.xselection.property == None) return 0;

    Atom actual_type = None;
    int actual_format = 0;
    unsigned long nitems = 0, bytes_after = 0;
    unsigned char *data = NULL;
    int status = XGetWindowProperty(display, requestor, property, 0,
                                    (long)(64 * 1024 * 1024 / 4), True, AnyPropertyType,
                                    &actual_type, &actual_format, &nitems, &bytes_after, &data);
    if (status != Success || !data) return 0;
    int result = 0;
    if (actual_format == 8 && nitems > 0 && nitems <= 0x7fffffffUL)
        result = clipboard_decode_png_to_rgba(data, (int)nitems, width, height, buffer, capacity);
    XFree(data);
    return result;
}

HOLLOW_EXPORT int hollow_clipboard_set_image(int width, int height, const void *rgba) {
    if (!display || !rgba || width <= 0 || height <= 0) return 0;
    if (width > HOLLOW_PNG_MAX_DIM || height > HOLLOW_PNG_MAX_DIM) return 0;
    long long bytes = (long long)width * (long long)height * 4;
    if (bytes <= 0 || bytes > 64LL * 1024 * 1024) return 0;
    clipboard_intern_atoms();
    if (clipboard_atom == None) return 0;
    Window owner = clipboard_owner_window();
    if (!owner) return 0;

    int png_len = 0;
    unsigned char *png = hollow_encode_png_rgba((const unsigned char *)rgba, width, height, &png_len);
    if (!png || png_len <= 0) {
        free(png);
        return 0;
    }

    XSetSelectionOwner(display, clipboard_atom, owner, CurrentTime);
    XFlush(display);
    if (XGetSelectionOwner(display, clipboard_atom) != owner) {
        free(png);
        return 0;
    }

    free(clipboard_owned);
    clipboard_owned = NULL;
    clipboard_owned_len = 0;
    free(clipboard_owned_image);
    clipboard_owned_image = png;
    clipboard_owned_image_len = png_len;
    return 1;
}

/* ---------------------------------------------------------
   Display refresh rate - conservative fallback
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_get_refresh_rate(void) {
    /* The X11/Cairo prototype has no display refresh query. Use the
       same 60 Hz fallback as the Windows backend when the rate is unknown. */
    return 60;
}

/* ---------------------------------------------------------
   File dialogs and folder picker - native GTK 3 chooser
   Built when gtk+-3.0 is found by pkg-config (the build script
   defines HOLLOW_HAVE_GTK3). Without GTK 3 the exports below
   report unavailable (0). The chooser is created in-process;
   no external zenity/kdialog helper is invoked.
--------------------------------------------------------- */

#if defined(HOLLOW_HAVE_GTK3)

static int ensure_gtk_initialized(void) {
    static int gtk_state = 0; /* 0 = not tried, 1 = ready, -1 = unavailable */
    if (gtk_state == 0) {
        static char *gtk_argv_storage[] = { (char *)"hollow", NULL };
        int argc = 1;
        char **argv = gtk_argv_storage;
        gtk_state = gtk_init_check(&argc, &argv) ? 1 : -1;
    }
    return gtk_state == 1;
}

static int copy_utf8_to_buffer(const char *text, char *buffer, int capacity) {
    if (!text || !*text || !buffer || capacity < 2) return 0;
    size_t length = strlen(text);
    if (length + 1 > (size_t)capacity) return 0;
    memcpy(buffer, text, length + 1);
    return 1;
}

static void add_gtk_filter(GtkFileChooser *chooser, const char *label, const char *spec) {
    GtkFileFilter *filter = gtk_file_filter_new();
    gtk_file_filter_set_name(filter, label);
    char **patterns = g_strsplit(spec, ";", -1);
    for (int i = 0; patterns && patterns[i]; i++) {
        char *pattern = g_strstrip(patterns[i]);
        if (!*pattern) continue;
        /* Windows treats *.* as every file; GTK needs the shorter glob. */
        gtk_file_filter_add_pattern(filter, strcmp(pattern, "*.*") == 0 ? "*" : pattern);
    }
    g_strfreev(patterns);
    gtk_file_chooser_add_filter(chooser, filter);
}

/* Parses the same "Label|pattern;pattern|Label2|pattern" string as the
   Windows backend and installs each entry as a GTK file filter. When no
   valid entry is present, a single "All files" filter is added. */
static void add_gtk_file_filters(GtkFileChooser *chooser, const char *filters) {
    char *copy = g_strdup((filters && *filters) ? filters : "All files|*.*");
    if (!copy) return;
    int count = 0;
    char *cursor = copy;
    while (cursor && *cursor) {
        char *sep = strchr(cursor, '|');
        if (!sep) break;
        *sep = '\0';
        char *label = cursor;
        char *spec_text = sep + 1;
        char *next = strchr(spec_text, '|');
        if (next) *next = '\0';
        if (*label && *spec_text) {
            add_gtk_filter(chooser, label, spec_text);
            count++;
        }
        if (!next) break;
        cursor = next + 1;
    }
    g_free(copy);
    if (count == 0) add_gtk_filter(chooser, "All files", "*.*");
}

static int show_gtk_file_dialog(GtkFileChooserAction action, char *buffer, int capacity,
                                const char *title, const char *default_name,
                                const char *filters) {
    if (buffer && capacity > 0) buffer[0] = '\0';
    if (!buffer || capacity < 2) return 0;
    if (!ensure_gtk_initialized()) return 0;

    const char *heading = (title && *title) ? title : NULL;
    const char *accept_label = "_Open";
    if (action == GTK_FILE_CHOOSER_ACTION_SAVE) {
        accept_label = "_Save";
        if (!heading) heading = "Save File";
    } else if (action == GTK_FILE_CHOOSER_ACTION_SELECT_FOLDER) {
        accept_label = "_Select";
        if (!heading) heading = "Select a project folder";
    } else if (!heading) {
        heading = "Open File";
    }

    GtkWidget *dialog = gtk_file_chooser_dialog_new(
        heading, NULL, action,
        "_Cancel", GTK_RESPONSE_CANCEL,
        accept_label, GTK_RESPONSE_ACCEPT,
        NULL);
    if (!dialog) return 0;

    GtkFileChooser *chooser = GTK_FILE_CHOOSER(dialog);
    gtk_window_set_modal(GTK_WINDOW(dialog), TRUE);

    /* Attach to the Hollow window when both are X11 windows, so the dialog
       stays above the app and does not get a separate taskbar entry. */
    gtk_widget_realize(dialog);
#if defined(GDK_WINDOWING_X11)
    if (display && window) {
        GdkWindow *gdk_window = gtk_widget_get_window(dialog);
        if (gdk_window && GDK_IS_X11_WINDOW(gdk_window)) {
            Window dialog_xid = GDK_WINDOW_XID(gdk_window);
            if (dialog_xid) {
                XSetTransientForHint(display, dialog_xid, window);
                XFlush(display);
            }
        }
    }
#endif

    if (action == GTK_FILE_CHOOSER_ACTION_SAVE) {
        gtk_file_chooser_set_do_overwrite_confirmation(chooser, TRUE);
        if (default_name && *default_name)
            gtk_file_chooser_set_current_name(chooser, default_name);
    }
    if (action != GTK_FILE_CHOOSER_ACTION_SELECT_FOLDER)
        add_gtk_file_filters(chooser, filters);

    int result = 0;
    if (gtk_dialog_run(GTK_DIALOG(dialog)) == GTK_RESPONSE_ACCEPT) {
        char *selected = gtk_file_chooser_get_filename(chooser);
        if (selected) {
            result = copy_utf8_to_buffer(selected, buffer, capacity);
            g_free(selected);
        }
    }
    gtk_widget_destroy(dialog);
    if (!result) buffer[0] = '\0';
    return result;
}

#endif /* HOLLOW_HAVE_GTK3 */

HOLLOW_EXPORT int hollow_open_file_dialog(char *buffer, int capacity, const char *title, const char *filters) {
#if defined(HOLLOW_HAVE_GTK3)
    return show_gtk_file_dialog(GTK_FILE_CHOOSER_ACTION_OPEN, buffer, capacity, title, NULL, filters);
#else
    (void)title; (void)filters;
    if (buffer && capacity > 0) buffer[0] = '\0';
    return 0;
#endif
}

HOLLOW_EXPORT int hollow_save_file_dialog(char *buffer, int capacity, const char *title, const char *default_name, const char *filters) {
#if defined(HOLLOW_HAVE_GTK3)
    return show_gtk_file_dialog(GTK_FILE_CHOOSER_ACTION_SAVE, buffer, capacity, title, default_name, filters);
#else
    (void)title; (void)default_name; (void)filters;
    if (buffer && capacity > 0) buffer[0] = '\0';
    return 0;
#endif
}

HOLLOW_EXPORT int hollow_pick_folder(char *buffer, int capacity) {
#if defined(HOLLOW_HAVE_GTK3)
    return show_gtk_file_dialog(GTK_FILE_CHOOSER_ACTION_SELECT_FOLDER, buffer, capacity, NULL, NULL, NULL);
#else
    if (buffer && capacity > 0) buffer[0] = '\0';
    return 0;
#endif
}

/* Notifications use the freedesktop.org notification service over the
   D-Bus session bus (org.freedesktop.Notifications.Notify). Returns 0 when
   no session bus or notification daemon answers. */
HOLLOW_EXPORT int hollow_notify(const char *title, const char *body) {
#if defined(HOLLOW_HAVE_GTK3)
    GError *error = NULL;
    GDBusConnection *connection = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, &error);
    if (!connection) {
        if (error) g_error_free(error);
        return 0;
    }

    GVariantBuilder actions;
    GVariantBuilder hints;
    g_variant_builder_init(&actions, G_VARIANT_TYPE("as"));
    g_variant_builder_init(&hints, G_VARIANT_TYPE("a{sv}"));
    GVariant *parameters = g_variant_new(
        "(susss@as@a{sv}i)",
        "Hollow",
        (guint32)0,
        "",
        title ? title : "",
        body ? body : "",
        g_variant_builder_end(&actions),
        g_variant_builder_end(&hints),
        -1);

    GVariant *reply = g_dbus_connection_call_sync(
        connection,
        "org.freedesktop.Notifications",
        "/org/freedesktop/Notifications",
        "org.freedesktop.Notifications",
        "Notify",
        parameters,
        G_VARIANT_TYPE("(u)"),
        G_DBUS_CALL_FLAGS_NONE,
        5000,
        NULL,
        &error);
    int ok = reply ? 1 : 0;
    if (reply) g_variant_unref(reply);
    if (error) g_error_free(error);
    g_object_unref(connection);
    return ok;
#else
    (void)title; (void)body;
    return 0;
#endif
}

/* XEmbed system tray client: send a dock request to the _NET_SYSTEM_TRAY_S<screen>
   manager. Without a running tray manager show returns 0. Click, double-click
   and right-click events are queued from the icon window's button releases. */
HOLLOW_EXPORT int hollow_tray_show(const char *tooltip, const char *icon_path) {
    (void)icon_path;
    if (!display) return 0;
    if (tray_visible && tray_window) {
        if (tooltip && *tooltip) XStoreName(display, tray_window, tooltip);
        XFlush(display);
        return 1;
    }
    int screen_num = DefaultScreen(display);
    char selection_name[64];
    snprintf(selection_name, sizeof(selection_name), "_NET_SYSTEM_TRAY_S%d", screen_num);
    tray_selection_atom = XInternAtom(display, selection_name, False);
    tray_manager_atom = XInternAtom(display, "MANAGER", False);
    tray_opcode_atom = XInternAtom(display, "_NET_SYSTEM_TRAY_OPCODE", False);
    tray_xembed_atom = XInternAtom(display, "_XEMBED", False);

    Window manager = XGetSelectionOwner(display, tray_selection_atom);
    if (!manager) return 0;

    XSetWindowAttributes attrs;
    memset(&attrs, 0, sizeof(attrs));
    attrs.override_redirect = True;
    attrs.background_pixel = 0x3b82f6;
    attrs.event_mask = ButtonPressMask | ButtonReleaseMask | ExposureMask | StructureNotifyMask;
    Window icon = XCreateWindow(
        display, RootWindow(display, screen_num), 0, 0,
        (unsigned int)tray_icon_size, (unsigned int)tray_icon_size, 0,
        CopyFromParent, InputOutput, CopyFromParent,
        CWOverrideRedirect | CWBackPixel | CWEventMask, &attrs);
    if (!icon) return 0;

    if (tooltip && *tooltip) XStoreName(display, icon, tooltip);
    XClassHint hint;
    hint.res_name = (char *)"hollow";
    hint.res_class = (char *)"Hollow";
    XSetClassHint(display, icon, &hint);

    tray_window = icon;
    tray_embedder = 0;
    tray_last_click = 0;
    tray_visible = 1;

    XEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.xclient.type = ClientMessage;
    ev.xclient.window = manager;
    ev.xclient.message_type = tray_opcode_atom;
    ev.xclient.format = 32;
    ev.xclient.data.l[0] = (long)CurrentTime;
    ev.xclient.data.l[1] = 0; /* SYSTEM_TRAY_REQUEST_DOCK */
    ev.xclient.data.l[2] = (long)icon;
    ev.xclient.data.l[3] = 0;
    ev.xclient.data.l[4] = 0;
    XSendEvent(display, manager, False, NoEventMask, &ev);
    XFlush(display);
    return 1;
}

HOLLOW_EXPORT void hollow_tray_hide(void) {
    if (display && tray_window) {
        XDestroyWindow(display, tray_window);
        XFlush(display);
    }
    tray_window = 0;
    tray_embedder = 0;
    tray_visible = 0;
    tray_last_click = 0;
}

HOLLOW_EXPORT int hollow_tray_get_event(void) {
    if (tray_event_count <= 0) return 0;
    int event = tray_events[tray_event_head];
    tray_event_head = (tray_event_head + 1) % 32;
    tray_event_count--;
    return event;
}

/* ---------------------------------------------------------
   OS theme, monitors, async picker and native modules
--------------------------------------------------------- */

static int linux_query_theme(void) {
    const char *override = getenv("HOLLOW_THEME");
    if (override && *override) {
        if (strcasecmp(override, "dark") == 0) return 2;
        if (strcasecmp(override, "light") == 0) return 1;
    }
#if defined(HOLLOW_HAVE_GTK3)
    if (ensure_gtk_initialized()) {
        GtkSettings *settings = gtk_settings_get_default();
        if (settings) {
            gboolean prefer_dark = FALSE;
            gchar *theme_name = NULL;
            g_object_get(settings,
                "gtk-application-prefer-dark-theme", &prefer_dark,
                "gtk-theme-name", &theme_name,
                NULL);
            int dark = prefer_dark ? 1 : 0;
            if (theme_name) {
                gchar *lower = g_ascii_strdown(theme_name, -1);
                if (lower && strstr(lower, "dark")) dark = 1;
                g_free(lower);
            }
            g_free(theme_name);
            return dark ? 2 : 1;
        }
    }
#endif
    return 1;
}

HOLLOW_EXPORT int hollow_get_system_theme(void) {
    return linux_query_theme();
}

static void linux_poll_theme_change(void) {
    static int last_theme = -1;
    int theme = linux_query_theme();
    if (last_theme != -1 && theme != last_theme) hollow_platform_push_appearance(theme);
    last_theme = theme;
}

HOLLOW_EXPORT int hollow_set_soft_keyboard(int visible) { (void)visible; return 0; }
HOLLOW_EXPORT int hollow_set_back_handler(int enabled) { (void)enabled; return 0; }

/* ---------------------------------------------------------
   Accessibility: OS text scale (GNOME text-scaling-factor / GTK Xft DPI or
   HOLLOW_TEXT_SCALE) and high contrast (GNOME high-contrast / GTK theme name
   or HOLLOW_HIGH_CONTRAST). The semantic tree is stored for inspection and
   announcements are acknowledged; a live AT-SPI D-Bus provider is not wired
   yet. hollow_a11y_poll_action is shared from hollow_core.c.
   --------------------------------------------------------- */

static int linux_env_flag(const char *name) {
    const char *env = getenv(name);
    if (!env || !*env) return -1;
    return (env[0] == '1' || env[0] == 't' || env[0] == 'T' || env[0] == 'o' || env[0] == 'O') ? 1 : 0;
}

static float linux_query_text_scale(void) {
    int env_scale = 0;
    const char *env = getenv("HOLLOW_TEXT_SCALE");
    if (env && *env) {
        double v = atof(env);
        if (v > 0.0) {
            if (v < 0.5) v = 0.5;
            if (v > 4.0) v = 4.0;
            return (float)v;
        }
    }
    double scale = 0.0;
#if defined(HOLLOW_HAVE_GTK3)
    /* GNOME/GTK text-scaling-factor from GSettings when the schema exists. */
    GSettingsSchemaSource *source = g_settings_schema_source_get_default();
    if (source) {
        GSettingsSchema *schema = g_settings_schema_source_lookup(source, "org.gnome.desktop.interface", TRUE);
        if (schema) {
            GSettings *settings = g_settings_new("org.gnome.desktop.interface");
            if (settings) {
                double factor = g_settings_get_double(settings, "text-scaling-factor");
                if (factor > 0.0) scale = factor;
                g_object_unref(settings);
            }
            g_settings_schema_unref(schema);
        }
    }
    /* GTK Xft DPI: 1024 * 96 DPI is 100%. */
    if (scale <= 0.0) {
        GtkSettings *gtk = gtk_settings_get_default();
        if (gtk) {
            int dpi = 0;
            g_object_get(gtk, "gtk-xft-dpi", &dpi, NULL);
            if (dpi > 0) scale = (double)dpi / (1024.0 * 96.0);
        }
    }
#endif
    (void)env_scale;
    if (scale <= 0.0) scale = 1.0;
    if (scale < 0.5) scale = 0.5;
    if (scale > 4.0) scale = 4.0;
    return (float)scale;
}

static int linux_query_high_contrast(void) {
    int env_flag = linux_env_flag("HOLLOW_HIGH_CONTRAST");
    if (env_flag >= 0) return env_flag;
    int high = 0;
#if defined(HOLLOW_HAVE_GTK3)
    GSettingsSchemaSource *source = g_settings_schema_source_get_default();
    if (source) {
        GSettingsSchema *schema = g_settings_schema_source_lookup(source, "org.gnome.desktop.a11y.interface", TRUE);
        if (schema) {
            GSettings *settings = g_settings_new("org.gnome.desktop.a11y.interface");
            if (settings) {
                if (g_settings_get_boolean(settings, "high-contrast")) high = 1;
                g_object_unref(settings);
            }
            g_settings_schema_unref(schema);
        }
        if (!high) {
            GSettingsSchema *iface = g_settings_schema_source_lookup(source, "org.gnome.desktop.interface", TRUE);
            if (iface) {
                GSettings *settings = g_settings_new("org.gnome.desktop.interface");
                if (settings) {
                    char *theme = g_settings_get_string(settings, "gtk-theme");
                    if (theme) {
                        if (strstr(theme, "HighContrast") || strstr(theme, "High Contrast") ||
                            strstr(theme, "highcontrast") || strstr(theme, "High-Contrast")) high = 1;
                        g_free(theme);
                    }
                    g_object_unref(settings);
                }
                g_settings_schema_unref(iface);
            }
        }
    }
    if (!high) {
        GtkSettings *gtk = gtk_settings_get_default();
        if (gtk) {
            char *theme = NULL;
            g_object_get(gtk, "gtk-theme-name", &theme, NULL);
            if (theme) {
                if (strstr(theme, "HighContrast") || strstr(theme, "High Contrast") ||
                    strstr(theme, "highcontrast") || strstr(theme, "High-Contrast")) high = 1;
                g_free(theme);
            }
        }
    }
#endif
    return high;
}

HOLLOW_EXPORT float hollow_get_text_scale(void) {
    return linux_query_text_scale();
}

HOLLOW_EXPORT int hollow_get_high_contrast(void) {
    return linux_query_high_contrast();
}

static char *linux_a11y_tree = NULL;
static char *linux_a11y_announcement = NULL;

HOLLOW_EXPORT int hollow_a11y_set_tree(const char *tree) {
    if (!tree || !*tree) return 0;
    char *copy = hollow_strdup(tree);
    if (!copy) return 0;
    free(linux_a11y_tree);
    linux_a11y_tree = copy;
    return 1;
}

HOLLOW_EXPORT int hollow_a11y_announce(const char *text, int priority) {
    (void)priority;
    if (!text || !*text) return 0;
    char *copy = hollow_strdup(text);
    if (!copy) return 0;
    free(linux_a11y_announcement);
    linux_a11y_announcement = copy;
    return 1;
}

static int linux_pick_request_id = 0;

HOLLOW_EXPORT int hollow_pick_file_async(int mode, const char *title, const char *filters, const char *default_name) {
    if (mode < 0 || mode > 2) return 0;
    char *buffer = (char *)calloc(1, 32768);
    if (!buffer) return 0;
    int ok = 0;
    if (mode == 1)
        ok = hollow_save_file_dialog(buffer, 32768, title, default_name, filters);
    else if (mode == 2)
        ok = hollow_pick_folder(buffer, 32768);
    else
        ok = hollow_open_file_dialog(buffer, 32768, title, filters);
    linux_pick_request_id++;
    if (linux_pick_request_id <= 0) linux_pick_request_id = 1;
    hollow_platform_push_pick_result(ok, buffer);
    free(buffer);
    return linux_pick_request_id;
}

typedef struct LinuxJsonBuf { char *data; size_t len; size_t cap; } LinuxJsonBuf;

static void linux_json_reserve(LinuxJsonBuf *b, size_t extra) {
    if (b->len + extra + 1 <= b->cap) return;
    size_t next = b->cap ? b->cap * 2 : 256;
    while (next < b->len + extra + 1) next *= 2;
    char *grown = (char *)realloc(b->data, next);
    if (!grown) return;
    b->data = grown;
    b->cap = next;
}

static void linux_json_append(LinuxJsonBuf *b, const char *text) {
    if (!text) return;
    size_t n = strlen(text);
    linux_json_reserve(b, n);
    if (b->len + n + 1 > b->cap) return;
    memcpy(b->data + b->len, text, n);
    b->len += n;
    b->data[b->len] = '\0';
}

static void linux_json_append_escaped(LinuxJsonBuf *b, const char *text) {
    linux_json_append(b, "\"");
    for (const unsigned char *p = (const unsigned char *)(text ? text : ""); *p; p++) {
        if (*p == '"' || *p == '\\') { char pair[3] = { '\\', (char)*p, 0 }; linux_json_append(b, pair); }
        else if (*p < 0x20) { char esc[8]; snprintf(esc, sizeof(esc), "\\u%04x", *p); linux_json_append(b, esc); }
        else { char ch[2] = { (char)*p, 0 }; linux_json_append(b, ch); }
    }
    linux_json_append(b, "\"");
}

static void linux_append_monitor(LinuxJsonBuf *b, const char *name, int x, int y, int w, int h,
                                 int wx, int wy, int ww, int wh, double scale, int primary) {
    char part[512];
    if (b->len > 2) linux_json_append(b, ",");
    linux_json_append(b, "{\"name\":");
    linux_json_append_escaped(b, name);
    snprintf(part, sizeof(part),
        ",\"x\":%d,\"y\":%d,\"width\":%d,\"height\":%d,\"workX\":%d,\"workY\":%d,\"workWidth\":%d,\"workHeight\":%d,\"scale\":%.3f,\"primary\":%s}",
        x, y, w, h, wx, wy, ww, wh, scale, primary ? "true" : "false");
    linux_json_append(b, part);
}

typedef struct LinuxXrrMonitorInfo {
    unsigned long name;
    int primary;
    int automatic;
    int noutput;
    int x, y, width, height;
    int mwidth, mheight;
    void *outputs;
} LinuxXrrMonitorInfo;
typedef LinuxXrrMonitorInfo *(*LinuxXrrGetMonitorsFn)(Display *, Window, int, int *);
typedef void (*LinuxXrrFreeMonitorsFn)(LinuxXrrMonitorInfo *);

static void linux_fallback_monitor(LinuxJsonBuf *b) {
    double scale = (double)hollow_platform_get_dpi_scale();
    if (scale < 0.5) scale = 1.0;
    int w = 1920, h = 1080;
    if (display) {
        Window root_ret = 0; int rx = 0, ry = 0; unsigned int rw = 0, rh = 0, bw = 0, depth = 0;
        if (XGetGeometry(display, DefaultRootWindow(display), &root_ret, &rx, &ry, &rw, &rh, &bw, &depth) && rw > 0 && rh > 0) {
            w = (int)((double)rw / scale + 0.5);
            h = (int)((double)rh / scale + 0.5);
        }
    }
    linux_append_monitor(b, "Primary", 0, 0, w, h, 0, 0, w, h, scale, 1);
}

HOLLOW_EXPORT int hollow_list_monitors(char *buffer, int capacity) {
    LinuxJsonBuf b;
    memset(&b, 0, sizeof(b));
    linux_json_append(&b, "[");
    int count = 0;
    if (display) {
        void *lib = dlopen("libXrandr.so.2", RTLD_LAZY | RTLD_LOCAL);
        if (!lib) lib = dlopen("libXrandr.so.1", RTLD_LAZY | RTLD_LOCAL);
        if (lib) {
            LinuxXrrGetMonitorsFn get_monitors = (LinuxXrrGetMonitorsFn)(void *)dlsym(lib, "XRRGetMonitors");
            LinuxXrrFreeMonitorsFn free_monitors = (LinuxXrrFreeMonitorsFn)(void *)dlsym(lib, "XRRFreeMonitors");
            if (get_monitors && free_monitors) {
                LinuxXrrMonitorInfo *mons = get_monitors(display, DefaultRootWindow(display), 1, &count);
                if (mons && count > 0) {
                    double scale = (double)hollow_platform_get_dpi_scale();
                    if (scale < 0.5) scale = 1.0;
                    for (int i = 0; i < count; i++) {
                        char name[128];
                        const char *label = name;
                        char *atom_name = mons[i].name ? XGetAtomName(display, (Atom)mons[i].name) : NULL;
                        if (atom_name) { snprintf(name, sizeof(name), "%s", atom_name); XFree(atom_name); }
                        else snprintf(name, sizeof(name), "Monitor %d", i + 1);
                        int x = (int)((double)mons[i].x / scale);
                        int y = (int)((double)mons[i].y / scale);
                        int w = (int)((double)mons[i].width / scale + 0.5);
                        int h = (int)((double)mons[i].height / scale + 0.5);
                        linux_append_monitor(&b, label, x, y, w, h, x, y, w, h, scale, mons[i].primary ? 1 : 0);
                    }
                    free_monitors(mons);
                } else if (mons) {
                    free_monitors(mons);
                    count = 0;
                }
            }
            dlclose(lib);
        }
    }
    if (count == 0) linux_fallback_monitor(&b);
    linux_json_append(&b, "]");
    const char *json = b.data ? b.data : "[]";
    int required = (int)strlen(json) + 1;
    if (buffer && capacity >= required && capacity > 0) memcpy(buffer, json, (size_t)required);
    else if (buffer && capacity > 0) buffer[0] = '\0';
    free(b.data);
    return required;
}

#define LINUX_MAX_NATIVE_MODULES 32
typedef const char *(*LinuxPluginInvoke)(const char *, const char *);
typedef void (*LinuxPluginDispose)(void);
typedef struct LinuxNativeModule {
    void *library;
    LinuxPluginInvoke invoke;
    LinuxPluginDispose dispose;
    char *name;
} LinuxNativeModule;
static LinuxNativeModule linux_modules[LINUX_MAX_NATIVE_MODULES];

HOLLOW_EXPORT int hollow_native_module_load(const char *path, const char *name) {
    const char *source = (path && *path) ? path : name;
    if (!source || !*source) return 0;
    void *lib = dlopen(source, RTLD_NOW | RTLD_LOCAL);
    if (!lib) return 0;
    LinuxPluginInvoke invoke = (LinuxPluginInvoke)(void *)dlsym(lib, "hollow_plugin_invoke");
    if (!invoke) { dlclose(lib); return 0; }
    LinuxPluginDispose dispose = (LinuxPluginDispose)(void *)dlsym(lib, "hollow_plugin_dispose");
    for (int i = 0; i < LINUX_MAX_NATIVE_MODULES; i++) {
        if (!linux_modules[i].library) {
            linux_modules[i].library = lib;
            linux_modules[i].invoke = invoke;
            linux_modules[i].dispose = dispose;
            linux_modules[i].name = hollow_strdup(name && *name ? name : source);
            return i + 1;
        }
    }
    dlclose(lib);
    return 0;
}

HOLLOW_EXPORT int hollow_native_module_call(int handle, const char *method, const char *args_json, char *buffer, int capacity) {
    if (handle <= 0 || handle > LINUX_MAX_NATIVE_MODULES) return 0;
    LinuxNativeModule *mod = &linux_modules[handle - 1];
    if (!mod->library || !mod->invoke) return 0;
    const char *result = mod->invoke(method ? method : "", args_json ? args_json : "{}");
    const char *text = result ? result : "null";
    int required = (int)strlen(text) + 1;
    if (buffer && capacity >= required && capacity > 0) memcpy(buffer, text, (size_t)required);
    else if (buffer && capacity > 0) buffer[0] = '\0';
    return required;
}

HOLLOW_EXPORT void hollow_native_module_unload(int handle) {
    if (handle <= 0 || handle > LINUX_MAX_NATIVE_MODULES) return;
    LinuxNativeModule *mod = &linux_modules[handle - 1];
    if (!mod->library) return;
    if (mod->dispose) mod->dispose();
    dlclose(mod->library);
    free(mod->name);
    memset(mod, 0, sizeof(*mod));
}


/* Native audio/video playback: GStreamer 1.0 on Linux (linux_media.c). */
#include "linux_media.c"
