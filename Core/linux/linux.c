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

/* ---------------------------------------------------------
   Forward declarations
--------------------------------------------------------- */

static void destroy_cairo(void);
static void ensure_cairo(int w, int h);
static void create_cursors(void);
static void destroy_cursors(void);
static void process_event(XEvent *ev);
static void clipboard_handle_event(XEvent *ev);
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

    buffer[0] = '\0';
    if (xic) {
        Status status = XLookupNone;
        length = Xutf8LookupString(xic, key, buffer, (int)sizeof(buffer) - 1, &keysym, &status);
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

static void process_event(XEvent *ev) {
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

        case FocusIn:
            if (xic) XSetICFocus(xic);
            break;

        case FocusOut:
            if (xic) XUnsetICFocus(xic);
            memset(key_down, 0, sizeof(key_down));
            break;

        case Expose:
            break;

        case ConfigureNotify: {
            int w = ev->xconfigure.width;
            int h = ev->xconfigure.height;

            ensure_cairo(w, h);
            hollow_platform_push_resize();
            break;
        }

        case ButtonPress: {
            if (ev->xbutton.button == Button1) {
                hollow_platform_push_click(ev->xbutton.x, ev->xbutton.y);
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
            if ((Atom)ev->xclient.data.l[0] == wm_delete_window) {
                running = 0;
            }
            break;

        case DestroyNotify:
            running = 0;
            break;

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

HOLLOW_EXPORT int hollow_create_window(int width, int height) {
    if (window) return 0;

    XInitThreads();
    setlocale(LC_CTYPE, "");

    display = XOpenDisplay(NULL);
    if (!display) {
        fprintf(stderr, "Hollow: cannot open X display\n");
        return 0;
    }

    screen = DefaultScreen(display);
    Window root = RootWindow(display, screen);

    window = XCreateSimpleWindow(
        display,
        root,
        0, 0,
        spx(width), spx(height),
        0,
        BlackPixel(display, screen),
        BlackPixel(display, screen)
    );

    if (!window) {
        XCloseDisplay(display);
        display = NULL;
        return 0;
    }

    XStoreName(display, window, "Project Hollow");

    XSelectInput(
        display,
        window,
        ExposureMask |
        KeyPressMask |
        KeyReleaseMask |
        ButtonPressMask |
        ButtonReleaseMask |
        PointerMotionMask |
        FocusChangeMask |
        StructureNotifyMask
    );

    wm_delete_window = XInternAtom(display, "WM_DELETE_WINDOW", False);

    XSetWMProtocols(display, window, &wm_delete_window, 1);

    create_cursors();
    XDefineCursor(display, window, cursors[HOLLOW_CURSOR_ARROW]);

    gc = DefaultGC(display, screen);

    /* Input method for composed/Unicode text plus detectable auto-repeat, so a
       held key arrives as repeated KeyPress events instead of release/press pairs. */
    xim = XOpenIM(display, NULL, NULL, NULL);
    if (xim) {
        xic = XCreateIC(
            xim,
            XNInputStyle, XIMPreeditNothing | XIMStatusNothing,
            XNClientWindow, window,
            XNFocusWindow, window,
            NULL
        );
        if (!xic) {
            XCloseIM(xim);
            xim = NULL;
        }
    }
    XkbSetDetectableAutoRepeat(display, True, NULL);

    XMapWindow(display, window);
    XFlush(display);

    running = 1;
    return 1;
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
            XFilterEvent(&ev, window))
            continue;
        process_event(&ev);
    }

    if (display && running) {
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
    return fullscreen_active;
}

HOLLOW_EXPORT void hollow_close_window(void) {
    running = 0;
    fullscreen_active = 0;

    destroy_cairo();
    destroy_cursors();

    if (display && window) {
        XSync(display, False);
        XDestroyWindow(display, window);
        window = 0;
    }

    if (display && clipboard_window) {
        XDestroyWindow(display, clipboard_window);
        clipboard_window = 0;
    }
    free(clipboard_owned);
    clipboard_owned = NULL;
    clipboard_owned_len = 0;

    if (xic) {
        XDestroyIC(xic);
        xic = NULL;
    }
    if (xim) {
        XCloseIM(xim);
        xim = NULL;
    }
    memset(key_down, 0, sizeof(key_down));

    if (display) {
        XSync(display, False);
        XCloseDisplay(display);
        display = NULL;
    }

    wm_delete_window = None;
    gc = NULL;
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

    if (req->selection == clipboard_atom && clipboard_owned != NULL) {
        if (req->target == clipboard_targets_atom) {
            Atom targets[4];
            targets[0] = clipboard_targets_atom;
            targets[1] = clipboard_utf8_atom;
            targets[2] = clipboard_text_plain_atom;
            targets[3] = XA_STRING;
            XChangeProperty(display, req->requestor, property, XA_ATOM, 32,
                            PropModeReplace, (unsigned char *)targets, 4);
            reply.xselection.property = property;
        } else if (req->target == clipboard_utf8_atom ||
                   req->target == clipboard_text_plain_utf8_atom ||
                   req->target == clipboard_text_plain_atom ||
                   req->target == clipboard_text_atom ||
                   req->target == XA_STRING) {
            XChangeProperty(display, req->requestor, property,
                            req->target == XA_STRING ? XA_STRING : clipboard_utf8_atom,
                            8, PropModeReplace,
                            (const unsigned char *)clipboard_owned,
                            (int)clipboard_owned_len);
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

/* The system tray is not implemented on Linux yet. */
HOLLOW_EXPORT int hollow_tray_show(const char *tooltip, const char *icon_path) {
    (void)tooltip; (void)icon_path;
    return 0;
}

HOLLOW_EXPORT void hollow_tray_hide(void) {
}

HOLLOW_EXPORT int hollow_tray_get_event(void) {
    return 0;
}

/* Native audio/video playback: GStreamer 1.0 on Linux (linux_media.c). */
#include "linux_media.c"
