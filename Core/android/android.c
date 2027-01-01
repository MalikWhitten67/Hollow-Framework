/*
 * Core/android/android.c — Android NDK backend for Hollow.
 *
 * Software-renders the Hollow command queue directly into an ANativeWindow
 * RGBA_8888 buffer (no EGL, Skia, or third-party dependencies). Shared CSS and
 * command/input recording come from Core/common; this file owns only Android
 * surface integration, drawing primitives, a built-in 5x7 bitmap font and the
 * 69-symbol Hollow ABI.
 *
 * Threading: every Hollow/QuickJS/JNI call runs on the Android main thread
 * (Activity lifecycle, touch, Choreographer frame callback), so no locks are
 * needed around the single-window state.
 */
#include <android/native_window.h>
#include <android/log.h>

#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#include "../hollow.h"
#include "../common/hollow_core.c"
#include "../common/hollow_css.c"
#include "android_internal.h"

#define LOG_TAG "Hollow"
#define ANDROID_BACKGROUND 0x0B1020

/* ---------------------------------------------------------
   Native state
   --------------------------------------------------------- */

static ANativeWindow *g_window = NULL;
static int g_surface_w = 0, g_surface_h = 0;   /* physical pixels */
static int g_client_w = 0, g_client_h = 0;     /* logical pixels */
static float g_density = 1.0f;
static int g_running = 0;
static int g_redraw_pending = 0;
static int g_surface_logged = 0;

/* Window/app state (Android hosts a single activity surface; additional
   hollow_create_window_ex() windows share it and track their own metadata). */
static int g_window_id = 0;
static int g_window_next_id = 0;
static char g_window_title[256] = "";
static int g_window_x = 0;
static int g_window_y = 0;
static int g_window_min_w = 0, g_window_min_h = 0;
static int g_window_max_w = 0, g_window_max_h = 0;
static int g_drop_enabled = 0;

/* In-process RGBA clipboard image fallback (JNI clipboard image is optional). */
static unsigned char *g_clipboard_image = NULL;
static int g_clipboard_image_w = 0;
static int g_clipboard_image_h = 0;

/* ---------------------------------------------------------
   Forward declarations
   --------------------------------------------------------- */

static void android_render_commands(void);

/* ---------------------------------------------------------
   Pixel helpers
   --------------------------------------------------------- */

static float density_scale(void) {
    float s = hollow_platform_get_dpi_scale();
    return s > 0.01f ? s : 1.0f;
}

static int spx(int logical) {
    float v = (float)logical * density_scale();
    return (int)(v >= 0.0f ? v + 0.5f : v - 0.5f);
}

/* Hollow colors are 0xRRGGBB. ANativeWindow RGBA_8888 stores bytes R,G,B,A,
 * which on little-endian devices is 0xAABBGGRR as a uint32_t. */
static uint32_t pack_rgb(int r, int g, int b) {
    return 0xFF000000u | ((uint32_t)(b & 0xFF) << 16) | ((uint32_t)(g & 0xFF) << 8) | (uint32_t)(r & 0xFF);
}

static uint32_t color_to_pixel(int rgb) {
    return pack_rgb((rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF);
}

/* Paint colors are 0xRRGGBB (legacy opaque) or 0xAARRGGBB with a non-zero
 * alpha byte (motion-stage opacity); a zero alpha byte means legacy opaque. */
static float color_alpha(int color) {
    unsigned int alpha = ((unsigned int)color >> 24) & 0xFFu;
    return alpha ? (float)alpha / 255.0f : 1.0f;
}

static uint32_t blend_rgb(uint32_t dst, int r, int g, int b, float alpha) {
    if (alpha <= 0.0f) return dst;
    if (alpha >= 1.0f) return pack_rgb(r, g, b);
    int dr = (int)(dst & 0xFF);
    int dg = (int)((dst >> 8) & 0xFF);
    int db = (int)((dst >> 16) & 0xFF);
    int nr = (int)(dr + ((float)r - (float)dr) * alpha + 0.5f);
    int ng = (int)(dg + ((float)g - (float)dg) * alpha + 0.5f);
    int nb = (int)(db + ((float)b - (float)db) * alpha + 0.5f);
    return pack_rgb(nr, ng, nb);
}

static float clamp01(float v) {
    return v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v);
}

/* Combined surface bounds and the command's clip rectangle, in physical px. */
static int clip_bounds(const HollowCommand *c, int bw, int bh, int *x0, int *y0, int *x1, int *y1) {
    int fx0 = 0, fy0 = 0, fx1 = bw, fy1 = bh;
    if (c->clip_w > 0 && c->clip_h > 0) {
        fx0 = spx(c->clip_x);
        fy0 = spx(c->clip_y);
        fx1 = spx(c->clip_x + c->clip_w);
        fy1 = spx(c->clip_y + c->clip_h);
    }
    if (fx0 < 0) fx0 = 0;
    if (fy0 < 0) fy0 = 0;
    if (fx1 > bw) fx1 = bw;
    if (fy1 > bh) fy1 = bh;
    if (fx1 <= fx0 || fy1 <= fy0) return 0;
    *x0 = fx0; *y0 = fy0; *x1 = fx1; *y1 = fy1;
    return 1;
}

/* Resolved per-command clip in physical pixels: the axis-aligned bounds plus,
 * for a rounded clip, the corner circle geometry used for 1px AA coverage. */
typedef struct {
    int x0, y0, x1, y1;
    int rounded;
    float center_x, center_y, half_w, half_h, radius;
} AndroidClip;

static int prepare_clip(const HollowCommand *c, int bw, int bh, AndroidClip *clip);
static float clip_coverage(const AndroidClip *clip, int x, int y);

/* ---------------------------------------------------------
   Rectangles and gradients
   --------------------------------------------------------- */

static void draw_fill_rect(uint32_t *pixels, int stride, int bw, int bh, const HollowCommand *c) {
    AndroidClip clip;
    if (!prepare_clip(c, bw, bh, &clip)) return;
    int x0 = spx(c->x), y0 = spx(c->y);
    int x1 = spx(c->x + c->width), y1 = spx(c->y + c->height);
    if (x0 < clip.x0) x0 = clip.x0;
    if (y0 < clip.y0) y0 = clip.y0;
    if (x1 > clip.x1) x1 = clip.x1;
    if (y1 > clip.y1) y1 = clip.y1;
    if (x1 <= x0 || y1 <= y0) return;

    uint32_t pixel = color_to_pixel(c->color);
    int sr = (c->color >> 16) & 0xFF, sg = (c->color >> 8) & 0xFF, sb = c->color & 0xFF;
    float base = color_alpha(c->color);
    for (int y = y0; y < y1; y++) {
        uint32_t *row = pixels + (size_t)y * (size_t)stride;
        for (int x = x0; x < x1; x++) {
            float cov = clip_coverage(&clip, x, y);
            if (cov <= 0.0f) continue;
            float a = cov * base;
            if (a >= 1.0f) row[x] = pixel;
            else if (a > 0.0f) row[x] = blend_rgb(row[x], sr, sg, sb, a);
        }
    }
}

static void draw_gradient_rect(uint32_t *pixels, int stride, int bw, int bh, const HollowCommand *c) {
    AndroidClip clip;
    if (!prepare_clip(c, bw, bh, &clip)) return;
    int x0 = spx(c->x), y0 = spx(c->y);
    int x1 = spx(c->x + c->width), y1 = spx(c->y + c->height);
    if (x1 <= x0 || y1 <= y0) return;
    int dx0 = x0 < clip.x0 ? clip.x0 : x0, dy0 = y0 < clip.y0 ? clip.y0 : y0;
    int dx1 = x1 > clip.x1 ? clip.x1 : x1, dy1 = y1 > clip.y1 ? clip.y1 : y1;
    if (dx1 <= dx0 || dy1 <= dy0) return;

    /* Same convention as the desktop backends: color -> border_color, with
     * border_width carrying the direction flag (1 = vertical, 0 = horizontal). */
    int from = c->color, to = c->border_color;
    int fr = (from >> 16) & 0xFF, fg = (from >> 8) & 0xFF, fb = from & 0xFF;
    int tr = (to >> 16) & 0xFF, tg = (to >> 8) & 0xFF, tb = to & 0xFF;
    float fa = color_alpha(from), ta = color_alpha(to);
    int vertical = c->border_width != 0;
    float full = (float)(vertical ? (y1 - y0) : (x1 - x0));

    for (int y = dy0; y < dy1; y++) {
        uint32_t *row = pixels + (size_t)y * (size_t)stride;
        if (!vertical) {
            for (int x = dx0; x < dx1; x++) {
                float t = ((float)(x - x0) + 0.5f) / full;
                int r = (int)(fr + ((float)tr - (float)fr) * t + 0.5f);
                int g = (int)(fg + ((float)tg - (float)fg) * t + 0.5f);
                int b = (int)(fb + ((float)tb - (float)fb) * t + 0.5f);
                float cov = clip_coverage(&clip, x, y);
                if (cov <= 0.0f) continue;
                float a = cov * (fa + (ta - fa) * t);
                if (a >= 1.0f) row[x] = pack_rgb(r, g, b);
                else if (a > 0.0f) row[x] = blend_rgb(row[x], r, g, b, a);
            }
        } else {
            float t = ((float)(y - y0) + 0.5f) / full;
            int r = (int)(fr + ((float)tr - (float)fr) * t + 0.5f);
            int g = (int)(fg + ((float)tg - (float)fg) * t + 0.5f);
            int b = (int)(fb + ((float)tb - (float)fb) * t + 0.5f);
            float a = fa + (ta - fa) * t;
            uint32_t pixel = pack_rgb(r, g, b);
            if (!clip.rounded && a >= 1.0f) {
                for (int x = dx0; x < dx1; x++) row[x] = pixel;
            } else {
                for (int x = dx0; x < dx1; x++) {
                    float cov = clip_coverage(&clip, x, y);
                    if (cov <= 0.0f) continue;
                    float aa = cov * a;
                    if (aa >= 1.0f) row[x] = pixel;
                    else if (aa > 0.0f) row[x] = blend_rgb(row[x], r, g, b, aa);
                }
            }
        }
    }
}

/* ---------------------------------------------------------
   Rounded rectangles (signed-distance coverage, 1px AA)
   --------------------------------------------------------- */

static float rounded_rect_sdf(float abs_x, float abs_y, float half_w, float half_h, float radius) {
    float qx = abs_x - (half_w - radius);
    float qy = abs_y - (half_h - radius);
    if (qx < 0.0f) qx = 0.0f;
    if (qy < 0.0f) qy = 0.0f;
    return sqrtf(qx * qx + qy * qy) - radius;
}

static int prepare_clip(const HollowCommand *c, int bw, int bh, AndroidClip *clip) {
    if (!clip_bounds(c, bw, bh, &clip->x0, &clip->y0, &clip->x1, &clip->y1)) return 0;
    clip->rounded = 0;
    if (c->clip_radius > 0) {
        float s = density_scale();
        float cw = (float)c->clip_w * s;
        float ch = (float)c->clip_h * s;
        if (cw > 0.0f && ch > 0.0f) {
            float half_w = cw * 0.5f;
            float half_h = ch * 0.5f;
            float radius = (float)c->clip_radius * s;
            float max_r = half_w < half_h ? half_w : half_h;
            if (radius > max_r) radius = max_r;
            if (radius > 0.0f) {
                clip->rounded = 1;
                clip->center_x = (float)c->clip_x * s + half_w;
                clip->center_y = (float)c->clip_y * s + half_h;
                clip->half_w = half_w;
                clip->half_h = half_h;
                clip->radius = radius;
            }
        }
    }
    return 1;
}

static float clip_coverage(const AndroidClip *clip, int x, int y) {
    if (!clip->rounded) return 1.0f;
    float dx = (float)x + 0.5f - clip->center_x;
    float dy = (float)y + 0.5f - clip->center_y;
    return clamp01(0.5f - rounded_rect_sdf(fabsf(dx), fabsf(dy), clip->half_w, clip->half_h, clip->radius));
}

static void draw_round_rect(uint32_t *pixels, int stride, int bw, int bh, const HollowCommand *c) {
    AndroidClip clip;
    if (!prepare_clip(c, bw, bh, &clip)) return;
    if (c->width <= 0 || c->height <= 0) return;

    float scale = density_scale();
    float fx = (float)c->x * scale;
    float fy = (float)c->y * scale;
    float fw = (float)c->width * scale;
    float fh = (float)c->height * scale;
    float center_x = fx + fw * 0.5f;
    float center_y = fy + fh * 0.5f;
    float half_w = fw * 0.5f, half_h = fh * 0.5f;
    float radius = (float)c->border_radius * scale;
    float max_radius = half_w < half_h ? half_w : half_h;
    if (radius > max_radius) radius = max_radius;
    if (radius < 0.0f) radius = 0.0f;

    float border = (float)c->border_width * scale;
    if (border < 0.0f) border = 0.0f;
    if (border > max_radius) border = max_radius;
    float inner_half_w = half_w - border, inner_half_h = half_h - border;
    float inner_radius = radius - border;
    if (inner_radius < 0.0f) inner_radius = 0.0f;

    int x0 = (int)floorf(fx), y0 = (int)floorf(fy);
    int x1 = (int)ceilf(fx + fw), y1 = (int)ceilf(fy + fh);
    if (x0 < clip.x0) x0 = clip.x0;
    if (y0 < clip.y0) y0 = clip.y0;
    if (x1 > clip.x1) x1 = clip.x1;
    if (y1 > clip.y1) y1 = clip.y1;
    if (x1 <= x0 || y1 <= y0) return;

    int has_fill = (unsigned int)c->color != HOLLOW_COLOR_NONE;
    int has_border = border > 0.0f &&
        (unsigned int)c->border_color != HOLLOW_COLOR_NONE;
    if (!has_fill && !has_border) return;

    int fr = (c->color >> 16) & 0xFF, fg = (c->color >> 8) & 0xFF, fb = c->color & 0xFF;
    int br = (c->border_color >> 16) & 0xFF, bg = (c->border_color >> 8) & 0xFF, bb = c->border_color & 0xFF;
    float fa = color_alpha(c->color), ba = color_alpha(c->border_color);

    for (int y = y0; y < y1; y++) {
        uint32_t *row = pixels + (size_t)y * (size_t)stride;
        float py = (float)y + 0.5f - center_y;
        float abs_y = fabsf(py);
        for (int x = x0; x < x1; x++) {
            float px = (float)x + 0.5f - center_x;
            float outer = clamp01(0.5f - rounded_rect_sdf(fabsf(px), abs_y, half_w, half_h, radius));
            if (outer <= 0.0f) continue;
            float clip_cov = clip_coverage(&clip, x, y);
            if (clip_cov <= 0.0f) continue;
            outer *= clip_cov;
            uint32_t dst = row[x];
            if (has_border) {
                float inner = clamp01(0.5f - rounded_rect_sdf(fabsf(px), abs_y, inner_half_w, inner_half_h, inner_radius)) * clip_cov;
                if (has_fill && inner > 0.0f) dst = blend_rgb(dst, fr, fg, fb, inner * fa);
                float ring = outer - inner;
                if (ring > 0.0f) dst = blend_rgb(dst, br, bg, bb, ring * ba);
            } else if (has_fill) {
                dst = blend_rgb(dst, fr, fg, fb, outer * fa);
            }
            row[x] = dst;
        }
    }
}

/* Box-shadow: layered signed-distance rounded rectangles matching the desktop
   backends (outer shadows expand, inset shadows fill the box outside a hole). */
static void draw_shadow(uint32_t *pixels, int stride, int bw, int bh, const HollowCommand *c) {
    AndroidClip clip;
    if (!prepare_clip(c, bw, bh, &clip)) return;
    unsigned int uc = (unsigned int)c->color;
    float target = (float)((uc >> 24) & 0xFFu) / 255.0f;
    if (target <= 0.0f || c->width <= 0 || c->height <= 0) return;
    int sr = (int)((uc >> 16) & 0xFFu), sg = (int)((uc >> 8) & 0xFFu), sb = (int)(uc & 0xFFu);

    float s = density_scale();
    float fx = (float)c->x * s, fy = (float)c->y * s;
    float fw = (float)c->width * s, fh = (float)c->height * s;
    float radius = (float)c->border_radius * s;
    if (radius < 0.0f) radius = 0.0f;
    float blur = c->shadow_blur > 0 ? (float)c->shadow_blur * s : 0.0f;
    float dx = (float)c->shadow_dx * s, dy = (float)c->shadow_dy * s;
    float spread = (float)c->shadow_spread * s;
    int layers = blur > 0.5f ? 10 : 1;
    float layer_alpha = 1.0f - powf(1.0f - target, 1.0f / (float)layers);

    if (!c->shadow_inset) {
        float bx = fx + dx - spread, by = fy + dy - spread;
        float bwid = fw + 2.0f * spread, bhei = fh + 2.0f * spread;
        float brad = radius + spread > 0.0f ? radius + spread : 0.0f;
        float reach = blur + 1.0f;
        int rx0 = (int)floorf(bx - reach), ry0 = (int)floorf(by - reach);
        int rx1 = (int)ceilf(bx + bwid + reach), ry1 = (int)ceilf(by + bhei + reach);
        if (rx0 < clip.x0) rx0 = clip.x0;
        if (ry0 < clip.y0) ry0 = clip.y0;
        if (rx1 > clip.x1) rx1 = clip.x1;
        if (ry1 > clip.y1) ry1 = clip.y1;
        for (int y = ry0; y < ry1; y++) {
            uint32_t *row = pixels + (size_t)y * (size_t)stride;
            float py = (float)y + 0.5f;
            for (int x = rx0; x < rx1; x++) {
                float px = (float)x + 0.5f;
                float total = 0.0f;
                for (int i = 0; i < layers; i++) {
                    float e = blur * (float)(layers - 1 - i) / (float)layers;
                    float cx = bx + bwid * 0.5f, cy = by + bhei * 0.5f;
                    float hw = bwid * 0.5f + e, hh = bhei * 0.5f + e;
                    if (hw <= 0.0f || hh <= 0.0f) continue;
                    float rr = brad + e;
                    float mx = hw < hh ? hw : hh;
                    if (rr > mx) rr = mx;
                    float cov = clamp01(0.5f - rounded_rect_sdf(fabsf(px - cx), fabsf(py - cy), hw, hh, rr));
                    if (cov > 0.0f) total = 1.0f - (1.0f - total) * (1.0f - layer_alpha * cov);
                }
                if (total <= 0.0f) continue;
                total *= clip_coverage(&clip, x, y);
                if (total > 0.0f) row[x] = blend_rgb(row[x], sr, sg, sb, total);
            }
        }
        return;
    }

    int x0 = (int)floorf(fx), y0 = (int)floorf(fy);
    int x1 = (int)ceilf(fx + fw), y1 = (int)ceilf(fy + fh);
    if (x0 < clip.x0) x0 = clip.x0;
    if (y0 < clip.y0) y0 = clip.y0;
    if (x1 > clip.x1) x1 = clip.x1;
    if (y1 > clip.y1) y1 = clip.y1;
    if (x1 <= x0 || y1 <= y0) return;
    float outer_rad = radius;
    float max_r = (fw < fh ? fw : fh) * 0.5f;
    if (outer_rad > max_r) outer_rad = max_r;
    float center_x = fx + fw * 0.5f, center_y = fy + fh * 0.5f;
    float half_w = fw * 0.5f, half_h = fh * 0.5f;

    for (int y = y0; y < y1; y++) {
        uint32_t *row = pixels + (size_t)y * (size_t)stride;
        float py = (float)y + 0.5f;
        for (int x = x0; x < x1; x++) {
            float px = (float)x + 0.5f;
            float outer = clamp01(0.5f - rounded_rect_sdf(fabsf(px - center_x), fabsf(py - center_y), half_w, half_h, outer_rad));
            if (outer <= 0.0f) continue;
            float total = 0.0f;
            for (int i = 0; i < layers; i++) {
                float e = blur * (float)(layers - 1 - i) / (float)layers;
                float hx = fx + dx + spread - e, hy = fy + dy + spread - e;
                float hw = fw - 2.0f * spread + 2.0f * e, hh = fh - 2.0f * spread + 2.0f * e;
                float hr = radius - spread + e;
                if (hr < 0.0f) hr = 0.0f;
                float hole = 0.0f;
                if (hw > 0.0f && hh > 0.0f) {
                    float hcx = hx + hw * 0.5f, hcy = hy + hh * 0.5f;
                    float hhalf_w = hw * 0.5f, hhalf_h = hh * 0.5f;
                    float hm = hhalf_w < hhalf_h ? hhalf_w : hhalf_h;
                    if (hr > hm) hr = hm;
                    hole = clamp01(0.5f - rounded_rect_sdf(fabsf(px - hcx), fabsf(py - hcy), hhalf_w, hhalf_h, hr));
                }
                float cov = clamp01(outer - hole);
                if (cov > 0.0f) total = 1.0f - (1.0f - total) * (1.0f - layer_alpha * cov);
            }
            if (total <= 0.0f) continue;
            total *= clip_coverage(&clip, x, y);
            if (total > 0.0f) row[x] = blend_rgb(row[x], sr, sg, sb, total);
        }
    }
}

/* ---------------------------------------------------------
   Built-in 5x7 bitmap font (ASCII 32..126)
   --------------------------------------------------------- */

static const uint8_t FONT5X7[95][7] = {
    {0x00,0x00,0x00,0x00,0x00,0x00,0x00}, /* space */
    {0x04,0x04,0x04,0x04,0x04,0x00,0x04}, /* ! */
    {0x0A,0x0A,0x0A,0x00,0x00,0x00,0x00}, /* " */
    {0x0A,0x0A,0x1F,0x0A,0x1F,0x0A,0x0A}, /* # */
    {0x04,0x0F,0x14,0x0E,0x05,0x1E,0x04}, /* $ */
    {0x18,0x19,0x02,0x04,0x08,0x13,0x03}, /* % */
    {0x0C,0x12,0x14,0x08,0x15,0x12,0x0D}, /* & */
    {0x04,0x04,0x08,0x00,0x00,0x00,0x00}, /* ' */
    {0x02,0x04,0x08,0x08,0x08,0x04,0x02}, /* ( */
    {0x08,0x04,0x02,0x02,0x02,0x04,0x08}, /* ) */
    {0x00,0x04,0x15,0x0E,0x15,0x04,0x00}, /* * */
    {0x00,0x04,0x04,0x1F,0x04,0x04,0x00}, /* + */
    {0x00,0x00,0x00,0x00,0x00,0x0C,0x08}, /* , */
    {0x00,0x00,0x00,0x1F,0x00,0x00,0x00}, /* - */
    {0x00,0x00,0x00,0x00,0x00,0x0C,0x0C}, /* . */
    {0x01,0x01,0x02,0x04,0x08,0x10,0x10}, /* / */
    {0x0E,0x11,0x13,0x15,0x19,0x11,0x0E}, /* 0 */
    {0x04,0x0C,0x04,0x04,0x04,0x04,0x0E}, /* 1 */
    {0x0E,0x11,0x01,0x02,0x04,0x08,0x1F}, /* 2 */
    {0x1F,0x02,0x04,0x02,0x01,0x11,0x0E}, /* 3 */
    {0x02,0x06,0x0A,0x12,0x1F,0x02,0x02}, /* 4 */
    {0x1F,0x10,0x1E,0x01,0x01,0x11,0x0E}, /* 5 */
    {0x06,0x08,0x10,0x1E,0x11,0x11,0x0E}, /* 6 */
    {0x1F,0x01,0x02,0x04,0x08,0x08,0x08}, /* 7 */
    {0x0E,0x11,0x11,0x0E,0x11,0x11,0x0E}, /* 8 */
    {0x0E,0x11,0x11,0x0F,0x01,0x02,0x0C}, /* 9 */
    {0x00,0x0C,0x0C,0x00,0x0C,0x0C,0x00}, /* : */
    {0x00,0x0C,0x0C,0x00,0x0C,0x04,0x08}, /* ; */
    {0x02,0x04,0x08,0x10,0x08,0x04,0x02}, /* < */
    {0x00,0x00,0x1F,0x00,0x1F,0x00,0x00}, /* = */
    {0x08,0x04,0x02,0x01,0x02,0x04,0x08}, /* > */
    {0x0E,0x11,0x01,0x02,0x04,0x00,0x04}, /* ? */
    {0x0E,0x11,0x01,0x0D,0x15,0x15,0x0E}, /* @ */
    {0x0E,0x11,0x11,0x1F,0x11,0x11,0x11}, /* A */
    {0x1E,0x11,0x11,0x1E,0x11,0x11,0x1E}, /* B */
    {0x0E,0x11,0x10,0x10,0x10,0x11,0x0E}, /* C */
    {0x1C,0x12,0x11,0x11,0x11,0x12,0x1C}, /* D */
    {0x1F,0x10,0x10,0x1E,0x10,0x10,0x1F}, /* E */
    {0x1F,0x10,0x10,0x1E,0x10,0x10,0x10}, /* F */
    {0x0E,0x11,0x10,0x17,0x11,0x11,0x0F}, /* G */
    {0x11,0x11,0x11,0x1F,0x11,0x11,0x11}, /* H */
    {0x0E,0x04,0x04,0x04,0x04,0x04,0x0E}, /* I */
    {0x07,0x02,0x02,0x02,0x02,0x12,0x0C}, /* J */
    {0x11,0x12,0x14,0x18,0x14,0x12,0x11}, /* K */
    {0x10,0x10,0x10,0x10,0x10,0x10,0x1F}, /* L */
    {0x11,0x1B,0x15,0x15,0x11,0x11,0x11}, /* M */
    {0x11,0x11,0x19,0x15,0x13,0x11,0x11}, /* N */
    {0x0E,0x11,0x11,0x11,0x11,0x11,0x0E}, /* O */
    {0x1E,0x11,0x11,0x1E,0x10,0x10,0x10}, /* P */
    {0x0E,0x11,0x11,0x11,0x15,0x12,0x0D}, /* Q */
    {0x1E,0x11,0x11,0x1E,0x14,0x12,0x11}, /* R */
    {0x0F,0x10,0x10,0x0E,0x01,0x01,0x1E}, /* S */
    {0x1F,0x04,0x04,0x04,0x04,0x04,0x04}, /* T */
    {0x11,0x11,0x11,0x11,0x11,0x11,0x0E}, /* U */
    {0x11,0x11,0x11,0x11,0x11,0x0A,0x04}, /* V */
    {0x11,0x11,0x11,0x15,0x15,0x15,0x0A}, /* W */
    {0x11,0x11,0x0A,0x04,0x0A,0x11,0x11}, /* X */
    {0x11,0x11,0x0A,0x04,0x04,0x04,0x04}, /* Y */
    {0x1F,0x01,0x02,0x04,0x08,0x10,0x1F}, /* Z */
    {0x0E,0x08,0x08,0x08,0x08,0x08,0x0E}, /* [ */
    {0x10,0x10,0x08,0x04,0x02,0x01,0x01}, /* \ */
    {0x0E,0x02,0x02,0x02,0x02,0x02,0x0E}, /* ] */
    {0x04,0x0A,0x11,0x00,0x00,0x00,0x00}, /* ^ */
    {0x00,0x00,0x00,0x00,0x00,0x00,0x1F}, /* _ */
    {0x08,0x04,0x02,0x00,0x00,0x00,0x00}, /* ` */
    {0x00,0x00,0x0E,0x01,0x0F,0x11,0x0F}, /* a */
    {0x10,0x10,0x16,0x19,0x11,0x11,0x1E}, /* b */
    {0x00,0x00,0x0E,0x10,0x10,0x11,0x0E}, /* c */
    {0x01,0x01,0x0D,0x13,0x11,0x11,0x0F}, /* d */
    {0x00,0x00,0x0E,0x11,0x1F,0x10,0x0E}, /* e */
    {0x06,0x09,0x08,0x1C,0x08,0x08,0x08}, /* f */
    {0x00,0x00,0x0F,0x11,0x0F,0x01,0x0E}, /* g */
    {0x10,0x10,0x16,0x19,0x11,0x11,0x11}, /* h */
    {0x04,0x00,0x0C,0x04,0x04,0x04,0x0E}, /* i */
    {0x02,0x00,0x06,0x02,0x02,0x12,0x0C}, /* j */
    {0x10,0x10,0x12,0x14,0x18,0x14,0x12}, /* k */
    {0x0C,0x04,0x04,0x04,0x04,0x04,0x0E}, /* l */
    {0x00,0x00,0x1A,0x15,0x15,0x11,0x11}, /* m */
    {0x00,0x00,0x16,0x19,0x11,0x11,0x11}, /* n */
    {0x00,0x00,0x0E,0x11,0x11,0x11,0x0E}, /* o */
    {0x00,0x00,0x1E,0x11,0x1E,0x10,0x10}, /* p */
    {0x00,0x00,0x0D,0x13,0x0F,0x01,0x01}, /* q */
    {0x00,0x00,0x16,0x19,0x10,0x10,0x10}, /* r */
    {0x00,0x00,0x0E,0x10,0x0E,0x01,0x1E}, /* s */
    {0x08,0x08,0x1C,0x08,0x08,0x09,0x06}, /* t */
    {0x00,0x00,0x11,0x11,0x11,0x13,0x0D}, /* u */
    {0x00,0x00,0x11,0x11,0x11,0x0A,0x04}, /* v */
    {0x00,0x00,0x11,0x11,0x15,0x15,0x0A}, /* w */
    {0x00,0x00,0x11,0x0A,0x04,0x0A,0x11}, /* x */
    {0x00,0x00,0x11,0x11,0x0F,0x01,0x0E}, /* y */
    {0x00,0x00,0x1F,0x02,0x04,0x08,0x1F}, /* z */
    {0x02,0x04,0x04,0x08,0x04,0x04,0x02}, /* { */
    {0x04,0x04,0x04,0x04,0x04,0x04,0x04}, /* | */
    {0x08,0x04,0x04,0x02,0x04,0x04,0x08}, /* } */
    {0x00,0x00,0x08,0x15,0x02,0x00,0x00}, /* ~ */
};

static int glyph_scale(int font_size) {
    float fs = (float)font_size * density_scale();
    int s = (int)(fs / 8.0f + 0.5f);
    if (s < 1) s = 1;
    if (s > 64) s = 64;
    return s;
}

static int glyph_advance(int font_size) {
    return 6 * glyph_scale(font_size);
}

static int count_utf8_chars(const char *text, size_t length) {
    int count = 0;
    for (size_t i = 0; i < length; i++) {
        if (((unsigned char)text[i] & 0xC0) != 0x80) count++;
    }
    return count;
}

static void draw_glyph(uint32_t *pixels, int stride, int pen_x, int top_y, int scale,
                       int ch, int r, int g, int b, float alpha, const AndroidClip *clip) {
    if (ch < 32 || ch > 126) ch = '?';
    const uint8_t *glyph = FONT5X7[ch - 32];
    int glyph_w = 5 * scale, glyph_h = 7 * scale;
    int gx0 = pen_x < clip->x0 ? clip->x0 : pen_x;
    int gy0 = top_y < clip->y0 ? clip->y0 : top_y;
    int gx1 = pen_x + glyph_w > clip->x1 ? clip->x1 : pen_x + glyph_w;
    int gy1 = top_y + glyph_h > clip->y1 ? clip->y1 : top_y + glyph_h;
    if (gx1 <= gx0 || gy1 <= gy0) return;

    for (int gy = gy0; gy < gy1; gy++) {
        int row = (gy - top_y) / scale;
        if (row < 0 || row > 6) continue;
        uint8_t bits = glyph[row];
        uint32_t *prow = pixels + (size_t)gy * (size_t)stride;
        for (int gx = gx0; gx < gx1; gx++) {
            int col = (gx - pen_x) / scale;
            if (col < 0 || col > 4) continue;
            if (!(bits & (1u << (4 - col)))) continue;
            float cov = clip_coverage(clip, gx, gy);
            if (cov <= 0.0f) continue;
            float a = cov * alpha;
            if (a >= 1.0f) prow[gx] = pack_rgb(r, g, b);
            else if (a > 0.0f) prow[gx] = blend_rgb(prow[gx], r, g, b, a);
        }
    }
}

/* Draws a text command with the shared font engine (registered families,
   fallback stacks, color emoji). Returns 1 when the command was handled. */
static int draw_text_font(uint32_t *pixels, int stride, const HollowCommand *c,
                          int origin_x, int origin_y, const AndroidClip *clip) {
    int font_px = spx(c->font_size);
    if (font_px <= 0 || !hollow_font_available()) return 0;
    int max_w = c->max_width > 0 ? spx(c->max_width) : 0;
    int weight = c->font_weight > 0 ? c->font_weight : 400;
    int w = 0, h = 0;
    unsigned char *rgba = hollow_font_render(c->text, font_px, weight, c->color, max_w, c->font_family, &w, &h);
    if (!rgba) return 0;
    for (int y = 0; y < h; y++) {
        int dy = origin_y + y;
        if (dy < clip->y0 || dy >= clip->y1) continue;
        uint32_t *row = pixels + (size_t)dy * (size_t)stride;
        const unsigned char *src = rgba + (size_t)y * (size_t)w * 4;
        for (int x = 0; x < w; x++) {
            const unsigned char *px = src + (size_t)x * 4;
            if (px[3] == 0) continue;
            int dx = origin_x + x;
            if (dx < clip->x0 || dx >= clip->x1) continue;
            float cov = clip_coverage(clip, dx, dy);
            if (cov <= 0.0f) continue;
            float a = ((float)px[3] / 255.0f) * cov;
            if (a >= 1.0f) row[dx] = pack_rgb(px[0], px[1], px[2]);
            else if (a > 0.0f) row[dx] = blend_rgb(row[dx], px[0], px[1], px[2], a);
        }
    }
    hollow_font_free(rgba);
    return 1;
}

static void draw_text(uint32_t *pixels, int stride, int bw, int bh, const HollowCommand *c) {
    AndroidClip clip;
    if (!prepare_clip(c, bw, bh, &clip)) return;
    size_t length = c->text_utf8_len;
    if (length >= sizeof(c->text)) length = sizeof(c->text) - 1;
    if (length == 0 || c->font_size <= 0) return;

    if (draw_text_font(pixels, stride, c, spx(c->x), spx(c->y), &clip)) return;

    int scale = glyph_scale(c->font_size);
    int advance = 6 * scale;
    int pen_x = spx(c->x), top_y = spx(c->y);
    int total = count_utf8_chars(c->text, length);

    int draw_chars = total;
    int ellipsis = 0;
    if (c->max_width > 0) {
        int limit_px = spx(c->x + c->max_width) - pen_x;
        int cells = limit_px > 0 ? limit_px / advance : 0;
        if (cells < total) {
            if (cells >= 4) { draw_chars = cells - 3; ellipsis = 1; }
            else { draw_chars = cells; ellipsis = 0; }
        }
    }

    int r = (c->color >> 16) & 0xFF, g = (c->color >> 8) & 0xFF, b = c->color & 0xFF;
    float alpha = color_alpha(c->color);
    int placed = 0;
    size_t i = 0;
    while (i < length && placed < draw_chars) {
        unsigned char byte = (unsigned char)c->text[i];
        int ch = byte;
        size_t step = 1;
        if (byte >= 0xF0) { step = 4; ch = '?'; }
        else if (byte >= 0xE0) { step = 3; ch = '?'; }
        else if (byte >= 0xC0) { step = 2; ch = '?'; }
        if (i + step > length) step = length - i;
        draw_glyph(pixels, stride, pen_x, top_y, scale, ch, r, g, b, alpha, &clip);
        pen_x += advance;
        placed++;
        i += step;
    }
    if (ellipsis) {
        for (int d = 0; d < 3; d++) {
            draw_glyph(pixels, stride, pen_x, top_y, scale, '.', r, g, b, alpha, &clip);
            pen_x += advance;
        }
    }
}

/* ---------------------------------------------------------
   Images (stb_image decode + small path/mtime LRU cache)
   --------------------------------------------------------- */

#define AND_IMAGE_CACHE 12

typedef struct {
    char path[1024];
    unsigned char *rgba;
    int w, h;
    long long stamp;
    unsigned long long used;
    int valid;
} AndImageEntry;

static AndImageEntry g_images[AND_IMAGE_CACHE];
static unsigned long long g_image_clock = 0;

static long long and_file_stamp(const char *path) {
    struct stat st;
    if (stat(path, &st) != 0) return -1;
    return (long long)st.st_mtime * 1000000000LL + (long long)st.st_size;
}

static const AndImageEntry *and_load_image(const char *path) {
    if (!path || !*path) return NULL;
    long long stamp = and_file_stamp(path);
    if (stamp < 0) return NULL;
    for (int i = 0; i < AND_IMAGE_CACHE; i++) {
        AndImageEntry *e = &g_images[i];
        if (e->valid && strcmp(e->path, path) == 0) {
            if (e->stamp == stamp) { e->used = ++g_image_clock; return e; }
            free(e->rgba);
            memset(e, 0, sizeof(*e));
            break;
        }
    }
    int w = 0, h = 0, comp = 0;
    unsigned char *rgba = stbi_load(path, &w, &h, &comp, 4);
    if (!rgba || w <= 0 || h <= 0) {
        if (rgba) stbi_image_free(rgba);
        return NULL;
    }
    int slot = -1;
    for (int i = 0; i < AND_IMAGE_CACHE; i++) {
        if (!g_images[i].valid) { slot = i; break; }
    }
    if (slot < 0) {
        slot = 0;
        for (int i = 1; i < AND_IMAGE_CACHE; i++) {
            if (g_images[i].used < g_images[slot].used) slot = i;
        }
        free(g_images[slot].rgba);
    }
    AndImageEntry *e = &g_images[slot];
    memset(e, 0, sizeof(*e));
    snprintf(e->path, sizeof(e->path), "%s", path);
    e->rgba = rgba;
    e->w = w;
    e->h = h;
    e->stamp = stamp;
    e->used = ++g_image_clock;
    e->valid = 1;
    return e;
}

/* Bilinear sample of a decoded RGBA image with premultiplied-alpha filtering. */
static void image_sample(const AndImageEntry *img, float u, float v,
                         int *out_r, int *out_g, int *out_b, float *out_a) {
    float max_u = (float)img->w - 0.001f, max_v = (float)img->h - 0.001f;
    if (u < 0.0f) u = 0.0f; else if (u > max_u) u = max_u;
    if (v < 0.0f) v = 0.0f; else if (v > max_v) v = max_v;
    float fx = u - 0.5f, fy = v - 0.5f;
    int x0 = (int)floorf(fx), y0 = (int)floorf(fy);
    float tx = fx - (float)x0, ty = fy - (float)y0;
    int x1 = x0 + 1, y1 = y0 + 1;
    if (x0 < 0) x0 = 0; else if (x0 > img->w - 1) x0 = img->w - 1;
    if (x1 < 0) x1 = 0; else if (x1 > img->w - 1) x1 = img->w - 1;
    if (y0 < 0) y0 = 0; else if (y0 > img->h - 1) y0 = img->h - 1;
    if (y1 < 0) y1 = 0; else if (y1 > img->h - 1) y1 = img->h - 1;
    const unsigned char *p00 = img->rgba + ((size_t)y0 * (size_t)img->w + (size_t)x0) * 4;
    const unsigned char *p10 = img->rgba + ((size_t)y0 * (size_t)img->w + (size_t)x1) * 4;
    const unsigned char *p01 = img->rgba + ((size_t)y1 * (size_t)img->w + (size_t)x0) * 4;
    const unsigned char *p11 = img->rgba + ((size_t)y1 * (size_t)img->w + (size_t)x1) * 4;
    float w00 = (1.0f - tx) * (1.0f - ty), w10 = tx * (1.0f - ty);
    float w01 = (1.0f - tx) * ty, w11 = tx * ty;
    float sum_a = p00[3] * w00 + p10[3] * w10 + p01[3] * w01 + p11[3] * w11;
    if (sum_a <= 0.5f) { *out_r = *out_g = *out_b = 0; *out_a = 0.0f; return; }
    float pr = p00[0] * p00[3] * w00 + p10[0] * p10[3] * w10 + p01[0] * p01[3] * w01 + p11[0] * p11[3] * w11;
    float pg = p00[1] * p00[3] * w00 + p10[1] * p10[3] * w10 + p01[1] * p01[3] * w01 + p11[1] * p11[3] * w11;
    float pb = p00[2] * p00[3] * w00 + p10[2] * p10[3] * w10 + p01[2] * p01[3] * w01 + p11[2] * p11[3] * w11;
    *out_r = (int)(pr / sum_a + 0.5f);
    *out_g = (int)(pg / sum_a + 0.5f);
    *out_b = (int)(pb / sum_a + 0.5f);
    *out_a = sum_a / 255.0f;
    if (*out_r > 255) *out_r = 255;
    if (*out_g > 255) *out_g = 255;
    if (*out_b > 255) *out_b = 255;
}

static void draw_image_file(uint32_t *pixels, int stride, int bw, int bh, const HollowCommand *c) {
    if (!c->text[0] || c->src_w < 0 || c->width <= 0 || c->height <= 0) return;
    const AndImageEntry *img = and_load_image(c->text);
    if (!img) return;
    AndroidClip clip;
    if (!prepare_clip(c, bw, bh, &clip)) return;

    float scale = density_scale();
    float fx = (float)c->x * scale, fy = (float)c->y * scale;
    float fw = (float)c->width * scale, fh = (float)c->height * scale;
    if (fw <= 0.0f || fh <= 0.0f) return;
    int x0 = (int)floorf(fx), y0 = (int)floorf(fy);
    int x1 = (int)ceilf(fx + fw), y1 = (int)ceilf(fy + fh);
    if (x0 < clip.x0) x0 = clip.x0;
    if (y0 < clip.y0) y0 = clip.y0;
    if (x1 > clip.x1) x1 = clip.x1;
    if (y1 > clip.y1) y1 = clip.y1;
    if (x1 <= x0 || y1 <= y0) return;

    float base = c->color ? (float)((unsigned int)c->color & 0xFFu) / 255.0f : 1.0f;
    if (base <= 0.0f) return;
    for (int y = y0; y < y1; y++) {
        uint32_t *row = pixels + (size_t)y * (size_t)stride;
        float v = (((float)y + 0.5f) - fy) / fh * (float)img->h;
        for (int x = x0; x < x1; x++) {
            float cov = clip_coverage(&clip, x, y);
            if (cov <= 0.0f) continue;
            float u = (((float)x + 0.5f) - fx) / fw * (float)img->w;
            int r = 0, g = 0, b = 0;
            float a = 0.0f;
            image_sample(img, u, v, &r, &g, &b, &a);
            a *= cov * base;
            if (a <= 0.0f) continue;
            if (a >= 1.0f) row[x] = pack_rgb(r, g, b);
            else row[x] = blend_rgb(row[x], r, g, b, a);
        }
    }
}

/* ---------------------------------------------------------
   Paint-stage transforms: inverse-mapped software rasterizer
   --------------------------------------------------------- */

typedef struct {
    float a, b, c, d, e, f;        /* forward matrix, physical px: x' = a*x + c*y + e */
    float ia, ib, ic, id, ie, if_; /* inverse matrix, physical px */
    float coverage;                /* sqrt(|det|): local-space units per screen pixel */
    int x0, y0, x1, y1;            /* sample bounds, clipped to the surface and command clip */
    AndroidClip clip;              /* command clip, including rounded-corner coverage */
} AndroidTransform;

static float transform_local_x(const AndroidTransform *t, float px, float py) {
    return t->ia * px + t->ic * py + t->ie;
}

static float transform_local_y(const AndroidTransform *t, float px, float py) {
    return t->ib * px + t->id * py + t->if_;
}

/*
 * Prepares the inverse matrix for a transformed command. (lw, lh) are the
 * command's own logical extents (text commands carry no width/height).
 * Returns 0 when the matrix is singular or the transformed box falls outside
 * the surface/clip, so the caller can skip the command.
 */
static int prepare_transform(const HollowCommand *c, int bw, int bh,
                             float lw, float lh, AndroidTransform *t) {
    float a = c->transform[0], b = c->transform[1], cc = c->transform[2], d = c->transform[3];
    float scale = density_scale();
    float e = c->transform[4] * scale, f = c->transform[5] * scale;
    float det = a * d - b * cc;
    if (det > -1e-6f && det < 1e-6f) return 0;

    float lx0 = (float)c->x * scale, ly0 = (float)c->y * scale;
    float lx1 = ((float)c->x + lw) * scale, ly1 = ((float)c->y + lh) * scale;
    float xs[4] = { lx0, lx1, lx1, lx0 };
    float ys[4] = { ly0, ly0, ly1, ly1 };
    float min_x = 1e30f, min_y = 1e30f, max_x = -1e30f, max_y = -1e30f;
    for (int i = 0; i < 4; i++) {
        float px = a * xs[i] + cc * ys[i] + e;
        float py = b * xs[i] + d * ys[i] + f;
        if (px < min_x) min_x = px;
        if (px > max_x) max_x = px;
        if (py < min_y) min_y = py;
        if (py > max_y) max_y = py;
    }
    AndroidClip clip;
    if (!prepare_clip(c, bw, bh, &clip)) return 0;
    int x0 = (int)floorf(min_x) - 1, y0 = (int)floorf(min_y) - 1;
    int x1 = (int)ceilf(max_x) + 1, y1 = (int)ceilf(max_y) + 1;
    if (x0 < clip.x0) x0 = clip.x0;
    if (y0 < clip.y0) y0 = clip.y0;
    if (x1 > clip.x1) x1 = clip.x1;
    if (y1 > clip.y1) y1 = clip.y1;
    if (x1 <= x0 || y1 <= y0) return 0;

    float inv = 1.0f / det;
    t->a = a; t->b = b; t->c = cc; t->d = d; t->e = e; t->f = f;
    t->ia = d * inv; t->ib = -b * inv; t->ic = -cc * inv; t->id = a * inv;
    t->ie = (cc * f - d * e) * inv;
    t->if_ = (b * e - a * f) * inv;
    t->coverage = sqrtf(fabsf(det));
    t->x0 = x0; t->y0 = y0; t->x1 = x1; t->y1 = y1;
    t->clip = clip;
    return 1;
}

static void draw_fill_rect_transformed(uint32_t *pixels, int stride,
                                       const HollowCommand *c, const AndroidTransform *t) {
    float scale = density_scale();
    float lx0 = (float)c->x * scale, ly0 = (float)c->y * scale;
    float lx1 = (float)(c->x + c->width) * scale, ly1 = (float)(c->y + c->height) * scale;
    if (lx1 <= lx0 || ly1 <= ly0) return;

    uint32_t pixel = color_to_pixel(c->color);
    int sr = (c->color >> 16) & 0xFF, sg = (c->color >> 8) & 0xFF, sb = c->color & 0xFF;
    float base = color_alpha(c->color);
    for (int y = t->y0; y < t->y1; y++) {
        uint32_t *row = pixels + (size_t)y * (size_t)stride;
        float sy = (float)y + 0.5f;
        for (int x = t->x0; x < t->x1; x++) {
            float sx = (float)x + 0.5f;
            float lx = transform_local_x(t, sx, sy);
            float ly = transform_local_y(t, sx, sy);
            if (lx < lx0 || lx >= lx1 || ly < ly0 || ly >= ly1) continue;
            float cov = clip_coverage(&t->clip, x, y);
            if (cov <= 0.0f) continue;
            float a = cov * base;
            if (a >= 1.0f) row[x] = pixel;
            else if (a > 0.0f) row[x] = blend_rgb(row[x], sr, sg, sb, a);
        }
    }
}

static void draw_gradient_rect_transformed(uint32_t *pixels, int stride,
                                           const HollowCommand *c, const AndroidTransform *t) {
    float scale = density_scale();
    float lx0 = (float)c->x * scale, ly0 = (float)c->y * scale;
    float wx = (float)c->width * scale, wy = (float)c->height * scale;
    if (wx <= 0.0f || wy <= 0.0f) return;

    int from = c->color, to = c->border_color;
    float fr = (float)((from >> 16) & 0xFF), fg = (float)((from >> 8) & 0xFF), fb = (float)(from & 0xFF);
    float tr = (float)((to >> 16) & 0xFF), tg = (float)((to >> 8) & 0xFF), tb = (float)(to & 0xFF);
    float fa = color_alpha(from), ta = color_alpha(to);
    int vertical = c->border_width != 0;
    float full = vertical ? wy : wx;

    for (int y = t->y0; y < t->y1; y++) {
        uint32_t *row = pixels + (size_t)y * (size_t)stride;
        float sy = (float)y + 0.5f;
        for (int x = t->x0; x < t->x1; x++) {
            float sx = (float)x + 0.5f;
            float lx = transform_local_x(t, sx, sy) - lx0;
            float ly = transform_local_y(t, sx, sy) - ly0;
            if (lx < 0.0f || lx >= wx || ly < 0.0f || ly >= wy) continue;
            float tt = (vertical ? ly : lx) / full;
            if (tt < 0.0f) tt = 0.0f;
            else if (tt > 1.0f) tt = 1.0f;
            int r = (int)(fr + (tr - fr) * tt + 0.5f);
            int g = (int)(fg + (tg - fg) * tt + 0.5f);
            int b = (int)(fb + (tb - fb) * tt + 0.5f);
            float cov = clip_coverage(&t->clip, x, y);
            if (cov <= 0.0f) continue;
            float a = cov * (fa + (ta - fa) * tt);
            if (a >= 1.0f) row[x] = pack_rgb(r, g, b);
            else if (a > 0.0f) row[x] = blend_rgb(row[x], r, g, b, a);
        }
    }
}

static void draw_round_rect_transformed(uint32_t *pixels, int stride,
                                        const HollowCommand *c, const AndroidTransform *t) {
    if (c->width <= 0 || c->height <= 0) return;

    float scale = density_scale();
    float fx = (float)c->x * scale;
    float fy = (float)c->y * scale;
    float fw = (float)c->width * scale;
    float fh = (float)c->height * scale;
    float center_x = fx + fw * 0.5f;
    float center_y = fy + fh * 0.5f;
    float half_w = fw * 0.5f, half_h = fh * 0.5f;
    float radius = (float)c->border_radius * scale;
    float max_radius = half_w < half_h ? half_w : half_h;
    if (radius > max_radius) radius = max_radius;
    if (radius < 0.0f) radius = 0.0f;

    float border = (float)c->border_width * scale;
    if (border < 0.0f) border = 0.0f;
    if (border > max_radius) border = max_radius;
    float inner_half_w = half_w - border, inner_half_h = half_h - border;
    float inner_radius = radius - border;
    if (inner_radius < 0.0f) inner_radius = 0.0f;

    int has_fill = (unsigned int)c->color != HOLLOW_COLOR_NONE;
    int has_border = border > 0.0f &&
        (unsigned int)c->border_color != HOLLOW_COLOR_NONE;
    if (!has_fill && !has_border) return;

    int fr = (c->color >> 16) & 0xFF, fg = (c->color >> 8) & 0xFF, fb = c->color & 0xFF;
    int br = (c->border_color >> 16) & 0xFF, bg = (c->border_color >> 8) & 0xFF, bb = c->border_color & 0xFF;
    float fa = color_alpha(c->color), ba = color_alpha(c->border_color);
    float ramp = t->coverage;

    for (int y = t->y0; y < t->y1; y++) {
        uint32_t *row = pixels + (size_t)y * (size_t)stride;
        float sy = (float)y + 0.5f;
        for (int x = t->x0; x < t->x1; x++) {
            float sx = (float)x + 0.5f;
            float lx = transform_local_x(t, sx, sy) - center_x;
            float ly = transform_local_y(t, sx, sy) - center_y;
            float abs_x = fabsf(lx), abs_y = fabsf(ly);
            float outer = clamp01(0.5f - rounded_rect_sdf(abs_x, abs_y, half_w, half_h, radius) * ramp);
            if (outer <= 0.0f) continue;
            float clip_cov = clip_coverage(&t->clip, x, y);
            if (clip_cov <= 0.0f) continue;
            outer *= clip_cov;
            uint32_t dst = row[x];
            if (has_border) {
                float inner = clamp01(0.5f - rounded_rect_sdf(abs_x, abs_y, inner_half_w, inner_half_h, inner_radius) * ramp) * clip_cov;
                if (has_fill && inner > 0.0f) dst = blend_rgb(dst, fr, fg, fb, inner * fa);
                float ring = outer - inner;
                if (ring > 0.0f) dst = blend_rgb(dst, br, bg, bb, ring * ba);
            } else if (has_fill) {
                dst = blend_rgb(dst, fr, fg, fb, outer * fa);
            }
            row[x] = dst;
        }
    }
}

static void draw_text_transformed(uint32_t *pixels, int stride,
                                  const HollowCommand *c, const AndroidTransform *t) {
    size_t length = c->text_utf8_len;
    if (length >= sizeof(c->text)) length = sizeof(c->text) - 1;
    if (length == 0 || c->font_size <= 0) return;

    if (hollow_font_available()) {
        int font_px = spx(c->font_size);
        int max_w = c->max_width > 0 ? spx(c->max_width) : 0;
        int weight = c->font_weight > 0 ? c->font_weight : 400;
        int w = 0, h = 0;
        unsigned char *rgba = hollow_font_render(c->text, font_px, weight, c->color, max_w, c->font_family, &w, &h);
        if (rgba) {
            int ox = spx(c->x), oy = spx(c->y);
            for (int y = t->y0; y < t->y1; y++) {
                uint32_t *row = pixels + (size_t)y * (size_t)stride;
                float sy = (float)y + 0.5f;
                for (int x = t->x0; x < t->x1; x++) {
                    float sx = (float)x + 0.5f;
                    float lx = transform_local_x(t, sx, sy) - (float)ox;
                    float ly = transform_local_y(t, sx, sy) - (float)oy;
                    if (lx < 0.0f || ly < 0.0f) continue;
                    int px = (int)floorf(lx), py = (int)floorf(ly);
                    if (px >= w || py >= h) continue;
                    const unsigned char *p = rgba + ((size_t)py * (size_t)w + (size_t)px) * 4;
                    if (p[3] == 0) continue;
                    float cov = clip_coverage(&t->clip, x, y);
                    if (cov <= 0.0f) continue;
                    float a = ((float)p[3] / 255.0f) * cov;
                    if (a >= 1.0f) row[x] = pack_rgb(p[0], p[1], p[2]);
                    else row[x] = blend_rgb(row[x], p[0], p[1], p[2], a);
                }
            }
            hollow_font_free(rgba);
            return;
        }
    }

    int scale_px = glyph_scale(c->font_size);
    int advance = 6 * scale_px;
    int pen_x0 = spx(c->x), top_y = spx(c->y);
    int total = count_utf8_chars(c->text, length);

    int draw_chars = total;
    int ellipsis = 0;
    if (c->max_width > 0) {
        int limit_px = spx(c->x + c->max_width) - pen_x0;
        int cells = limit_px > 0 ? limit_px / advance : 0;
        if (cells < total) {
            if (cells >= 4) { draw_chars = cells - 3; ellipsis = 1; }
            else { draw_chars = cells; ellipsis = 0; }
        }
    }

    int chars[1024];
    int placed = 0;
    size_t i = 0;
    while (i < length && placed < draw_chars && placed < 1024) {
        unsigned char byte = (unsigned char)c->text[i];
        int ch = byte;
        size_t step = 1;
        if (byte >= 0xF0) { step = 4; ch = '?'; }
        else if (byte >= 0xE0) { step = 3; ch = '?'; }
        else if (byte >= 0xC0) { step = 2; ch = '?'; }
        if (i + step > length) step = length - i;
        chars[placed++] = ch;
        i += step;
    }
    if (ellipsis) {
        for (int d = 0; d < 3 && placed < 1024; d++) chars[placed++] = '.';
    }
    if (placed <= 0) return;

    int cell_w = 5 * scale_px, glyph_h = 7 * scale_px;
    int r = (c->color >> 16) & 0xFF, g = (c->color >> 8) & 0xFF, b = c->color & 0xFF;
    float alpha = color_alpha(c->color);
    for (int y = t->y0; y < t->y1; y++) {
        uint32_t *row = pixels + (size_t)y * (size_t)stride;
        float sy = (float)y + 0.5f;
        for (int x = t->x0; x < t->x1; x++) {
            float sx = (float)x + 0.5f;
            float lx = transform_local_x(t, sx, sy) - (float)pen_x0;
            float ly = transform_local_y(t, sx, sy) - (float)top_y;
            if (lx < 0.0f || ly < 0.0f) continue;
            int index = (int)(lx / (float)advance);
            if (index >= placed) continue;
            float ux = lx - (float)(index * advance);
            if (ux >= (float)cell_w || ly >= (float)glyph_h) continue;
            int col = (int)(ux / (float)scale_px);
            int rowy = (int)(ly / (float)scale_px);
            if (col < 0 || col > 4 || rowy < 0 || rowy > 6) continue;
            int ch = chars[index];
            if (ch < 32 || ch > 126) ch = '?';
            if (!(FONT5X7[ch - 32][rowy] & (1u << (4 - col)))) continue;
            float cov = clip_coverage(&t->clip, x, y);
            if (cov <= 0.0f) continue;
            float a = cov * alpha;
            if (a >= 1.0f) row[x] = pack_rgb(r, g, b);
            else if (a > 0.0f) row[x] = blend_rgb(row[x], r, g, b, a);
        }
    }
}

static void draw_image_transformed(uint32_t *pixels, int stride,
                                   const HollowCommand *c, const AndroidTransform *t) {
    if (!c->text[0] || c->src_w < 0 || c->width <= 0 || c->height <= 0) return;
    const AndImageEntry *img = and_load_image(c->text);
    if (!img) return;
    float scale = density_scale();
    float lx0 = (float)c->x * scale, ly0 = (float)c->y * scale;
    float fw = (float)c->width * scale, fh = (float)c->height * scale;
    if (fw <= 0.0f || fh <= 0.0f) return;
    float base = c->color ? (float)((unsigned int)c->color & 0xFFu) / 255.0f : 1.0f;
    if (base <= 0.0f) return;
    for (int y = t->y0; y < t->y1; y++) {
        uint32_t *row = pixels + (size_t)y * (size_t)stride;
        float sy = (float)y + 0.5f;
        for (int x = t->x0; x < t->x1; x++) {
            float sx = (float)x + 0.5f;
            float lx = transform_local_x(t, sx, sy) - lx0;
            float ly = transform_local_y(t, sx, sy) - ly0;
            if (lx < 0.0f || lx >= fw || ly < 0.0f || ly >= fh) continue;
            float cov = clip_coverage(&t->clip, x, y);
            if (cov <= 0.0f) continue;
            int r = 0, g = 0, b = 0;
            float a = 0.0f;
            image_sample(img, lx / fw * (float)img->w, ly / fh * (float)img->h, &r, &g, &b, &a);
            a *= cov * base;
            if (a <= 0.0f) continue;
            if (a >= 1.0f) row[x] = pack_rgb(r, g, b);
            else row[x] = blend_rgb(row[x], r, g, b, a);
        }
    }
}

/* Draws one command with its affine transform; returns 0 to fall back to the
   untransformed (or unsupported) path. */
static int draw_transformed(uint32_t *pixels, int stride, int bw, int bh,
                            const HollowCommand *c) {
    AndroidTransform t;
    float lw = (float)c->width, lh = (float)c->height;
    if (c->type == HOLLOW_CMD_TEXT) {
        if (hollow_font_available()) {
            int font_px = spx(c->font_size);
            int weight = c->font_weight > 0 ? c->font_weight : 400;
            int width_px = hollow_font_measure(c->text, font_px, weight, c->font_family);
            int ascent = 0, descent = 0;
            hollow_font_metrics(font_px, weight, c->font_family, &ascent, &descent);
            float d = density_scale();
            lw = (float)width_px / d;
            lh = (float)(ascent + descent + 2) / d;
            if (c->max_width > 0 && lw > (float)c->max_width) lw = (float)c->max_width;
        } else {
            lw = c->max_width > 0
                ? (float)c->max_width
                : (float)count_utf8_chars(c->text, c->text_utf8_len) * 6.0f *
                      (float)glyph_scale(c->font_size) / density_scale();
            lh = (float)glyph_scale(c->font_size) * 7.0f / density_scale() + 2.0f;
        }
    }
    if (!prepare_transform(c, bw, bh, lw, lh, &t)) return 1;
    switch (c->type) {
        case HOLLOW_CMD_RECT:
            draw_fill_rect_transformed(pixels, stride, c, &t);
            return 1;
        case HOLLOW_CMD_GRADIENT:
            draw_gradient_rect_transformed(pixels, stride, c, &t);
            return 1;
        case HOLLOW_CMD_ROUNDRECT:
            draw_round_rect_transformed(pixels, stride, c, &t);
            return 1;
        case HOLLOW_CMD_TEXT:
            draw_text_transformed(pixels, stride, c, &t);
            return 1;
        case HOLLOW_CMD_IMAGE:
            draw_image_transformed(pixels, stride, c, &t);
            return 1;
        default:
            return 0;
    }
}

/* ---------------------------------------------------------
   Frame rendering
   --------------------------------------------------------- */

static void android_render_commands(void) {
    if (!g_window || g_surface_w <= 0 || g_surface_h <= 0) return;

    ANativeWindow_acquire(g_window);
    if (ANativeWindow_setBuffersGeometry(g_window, g_surface_w, g_surface_h, WINDOW_FORMAT_RGBA_8888) != 0) {
        ANativeWindow_release(g_window);
        return;
    }

    ANativeWindow_Buffer buffer;
    if (ANativeWindow_lock(g_window, &buffer, NULL) != 0) {
        ANativeWindow_release(g_window);
        return;
    }

    int bw = buffer.width, bh = buffer.height, stride = buffer.stride;
    if (buffer.format != WINDOW_FORMAT_RGBA_8888 || !buffer.bits || bw <= 0 || bh <= 0) {
        ANativeWindow_unlockAndPost(g_window);
        ANativeWindow_release(g_window);
        return;
    }

    uint32_t *pixels = (uint32_t *)buffer.bits;
    uint32_t background = color_to_pixel(ANDROID_BACKGROUND);
    for (int y = 0; y < bh; y++) {
        uint32_t *row = pixels + (size_t)y * (size_t)stride;
        for (int x = 0; x < bw; x++) row[x] = background;
    }

    int count = hollow_cmd_count();
    for (int i = 0; i < count; i++) {
        const HollowCommand *c = hollow_cmd_at(i);
        /* Transformed commands go through the inverse-mapped rasterizer. The
           command clip stays axis-aligned in device pixels (clips are never
           transformed); draw_transformed intersects with it itself. */
        if (c->has_transform && draw_transformed(pixels, stride, bw, bh, c))
            continue;
        switch (c->type) {
            case HOLLOW_CMD_RECT:      draw_fill_rect(pixels, stride, bw, bh, c); break;
            case HOLLOW_CMD_GRADIENT:  draw_gradient_rect(pixels, stride, bw, bh, c); break;
            case HOLLOW_CMD_ROUNDRECT: draw_round_rect(pixels, stride, bw, bh, c); break;
            case HOLLOW_CMD_SHADOW:    draw_shadow(pixels, stride, bw, bh, c); break;
            case HOLLOW_CMD_TEXT:      draw_text(pixels, stride, bw, bh, c); break;
            case HOLLOW_CMD_IMAGE:     draw_image_file(pixels, stride, bw, bh, c); break;
            default:
                break;
        }
    }

    ANativeWindow_unlockAndPost(g_window);
    ANativeWindow_release(g_window);

    if (!g_surface_logged) {
        g_surface_logged = 1;
        __android_log_print(ANDROID_LOG_INFO, LOG_TAG,
                            "first frame posted: %dx%d surface, %d commands, density %.2f",
                            g_surface_w, g_surface_h, count, g_density);
    }
}

/* ---------------------------------------------------------
   Android lifecycle / input hooks (called from JNI)
   --------------------------------------------------------- */

static void update_client_size_from_surface(int push_event) {
    float d = density_scale();
    int w = (int)((float)g_surface_w / d + 0.5f);
    int h = (int)((float)g_surface_h / d + 0.5f);
    if (w < 1) w = 1;
    if (h < 1) h = 1;
    if (w != g_client_w || h != g_client_h) {
        g_client_w = w;
        g_client_h = h;
        if (push_event && g_running) hollow_platform_push_resize();
    }
}

void hollow_android_set_surface(ANativeWindow *window, int width, int height, float density) {
    if (g_window && g_window != window) ANativeWindow_release(g_window);
    g_window = window;
    g_surface_w = width;
    g_surface_h = height;
    if (density > 0.01f) {
        g_density = density;
        hollow_platform_set_dpi_scale(density);
    }
    g_surface_logged = 0;
    update_client_size_from_surface(1);
    g_redraw_pending = 1;
    __android_log_print(ANDROID_LOG_INFO, LOG_TAG, "surface attached: %dx%d px, %.2f px/logical px",
                        width, height, g_density);
}

void hollow_android_resize_surface(int width, int height, float density) {
    g_surface_w = width;
    g_surface_h = height;
    if (density > 0.01f) {
        g_density = density;
        hollow_platform_set_dpi_scale(density);
    }
    update_client_size_from_surface(1);
    g_redraw_pending = 1;
}

void hollow_android_clear_surface(void) {
    if (g_window) {
        ANativeWindow_release(g_window);
        g_window = NULL;
    }
    g_surface_w = 0;
    g_surface_h = 0;
    g_redraw_pending = 1;
}

int hollow_android_has_surface(void) {
    return g_window != NULL && g_surface_w > 0 && g_surface_h > 0;
}

void hollow_android_touch(int action, float x, float y) {
    /* Coordinates arrive in physical pixels; hollow_core divides by dpi_scale. */
    int ix = (int)(x + (x >= 0.0f ? 0.5f : -0.5f));
    int iy = (int)(y + (y >= 0.0f ? 0.5f : -0.5f));
    switch (action) {
        case HOLLOW_TOUCH_DOWN:
            hollow_platform_push_mouse_move(ix, iy);
            hollow_platform_push_click(ix, iy);
            break;
        case HOLLOW_TOUCH_MOVE:
            hollow_platform_push_mouse_move(ix, iy);
            break;
        case HOLLOW_TOUCH_UP:
            hollow_platform_push_mouse_move(ix, iy);
            hollow_platform_push_mouse_up();
            break;
        case HOLLOW_TOUCH_CANCEL:
            hollow_platform_push_mouse_up();
            break;
        default:
            break;
    }
}

void hollow_android_key(int type, int key_code, int modifiers, int repeat, unsigned int codepoint) {
    hollow_platform_push_key_event(type, key_code, modifiers, repeat, codepoint);
}

void hollow_android_text_input(unsigned int codepoint) {
    if (codepoint == 0) return;
    hollow_platform_push_key_event(3, 0, 0, 0, codepoint);
}

int hollow_android_is_running(void) {
    return g_running;
}

void hollow_android_shutdown(void) {
    g_running = 0;
}

/* ---------------------------------------------------------
   Hollow ABI — platform exports (common exports come from the
   included hollow_core.c and hollow_css.c)
   --------------------------------------------------------- */

static void android_copy_window_title(const char *title) {
    const char *src = title && title[0] ? title : "Project Hollow";
    size_t n = strlen(src);
    if (n >= sizeof(g_window_title)) n = sizeof(g_window_title) - 1;
    memcpy(g_window_title, src, n);
    g_window_title[n] = '\0';
}

HOLLOW_EXPORT int hollow_create_window(int width, int height) {
    if (g_window_id != 0) return 0;
    g_window_next_id = 1;
    g_window_id = 1;
    android_copy_window_title("Project Hollow");
    g_window_x = 0;
    g_window_y = 0;
    g_running = 1;
    g_redraw_pending = 1;
    hollow_platform_push_resize();
    if (!hollow_android_has_surface()) {
        /* The app launched before the SurfaceView produced a surface; use the
         * requested logical size until surfaceCreated arrives. */
        g_client_w = width > 0 ? width : 1;
        g_client_h = height > 0 ? height : 1;
        hollow_platform_set_dpi_scale(g_density);
    } else {
        update_client_size_from_surface(0);
    }
    return 1;
}

HOLLOW_EXPORT int hollow_create_window_ex(int width, int height, const char *title,
                                          int x, int y, int flags) {
    (void)flags;
    if (g_window_id == 0) {
        /* First window in this session: create the primary one. */
        if (!hollow_create_window(width, height)) return 0;
        android_copy_window_title(title);
        return g_window_id;
    }
    int id = ++g_window_next_id;
    if (id <= 0) id = g_window_next_id = 1;
    g_window_id = id;
    android_copy_window_title(title);
    g_window_x = x;
    g_window_y = y;
    g_running = 1;
    g_redraw_pending = 1;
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
    android_copy_window_title(title ? title : "");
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
    g_redraw_pending = 1;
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
    if (g_redraw_pending && hollow_android_has_surface()) {
        g_redraw_pending = 0;
        android_render_commands();
    }
    /* There is no OS message loop to pump: touch, keys and lifecycle arrive
     * through JNI callbacks on this same thread. */
    return g_running;
}

HOLLOW_EXPORT void hollow_close_window(void) {
    g_running = 0;
    g_window_id = 0;
    g_window_next_id = 0;
    free(g_clipboard_image);
    g_clipboard_image = NULL;
    g_clipboard_image_w = 0;
    g_clipboard_image_h = 0;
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

/* hollow_get_scale_factor() and hollow_consume_resized() come from the
 * included Core/common/hollow_core.c; do not redefine them here. */

HOLLOW_EXPORT void hollow_request_redraw(void) {
    g_redraw_pending = 1;
}

HOLLOW_EXPORT void hollow_request_redraw_rect(int x, int y, int w, int h) {
    (void)x; (void)y; (void)w; (void)h;
    /* POC: the whole frame is repainted, so any invalidation means full redraw. */
    g_redraw_pending = 1;
}

HOLLOW_EXPORT int hollow_get_refresh_rate(void) {
    /* The Java layer schedules frames through Choreographer (the display's
     * actual vsync), so this is only a pacing hint for the JS tick timer. */
    return 60;
}

HOLLOW_EXPORT void hollow_set_cursor(int type) {
    /* Touch-only platform: hover cursor is a no-op. */
    hollow_platform_set_cursor_type(type);
}

HOLLOW_EXPORT int hollow_measure_text(const char *text, int font_size) {
    if (!text || !*text || font_size <= 0) return 0;
    if (hollow_font_available()) {
        int physical = hollow_font_measure(text, spx(font_size), hollow_font_get_weight(), hollow_font_get_stack());
        return (int)ceilf((float)physical / density_scale() - 0.0001f);
    }
    int chars = count_utf8_chars(text, strlen(text));
    if (chars <= 0) return 0;
    float physical = (float)(chars * glyph_advance(font_size));
    return (int)ceilf(physical / density_scale() - 0.0001f);
}

/* ---------------------------------------------------------
   Java host hooks (installed by android_jni.c)
   --------------------------------------------------------- */

static const HollowAndroidHooks *g_hooks = NULL;

void hollow_android_set_hooks(const HollowAndroidHooks *hooks) {
    g_hooks = hooks;
}

void hollow_android_push_pick_result(int ok, const char *path) {
    hollow_platform_push_pick_result(ok, path);
}

void hollow_android_handle_back(void) {
    if (g_window_id == 0) return;
    hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_BACK, g_window_id);
}

static int g_back_handler_enabled = 0;

void hollow_android_set_back_enabled(int enabled) {
    g_back_handler_enabled = enabled ? 1 : 0;
}

int hollow_android_back_handler_enabled(void) {
    return g_back_handler_enabled;
}

static int android_query_theme(void) {
    if (g_hooks && g_hooks->get_system_theme) {
        int theme = g_hooks->get_system_theme(g_hooks->user);
        if (theme == 1 || theme == 2) return theme;
    }
    return 0;
}

HOLLOW_EXPORT int hollow_get_system_theme(void) {
    return android_query_theme();
}

void hollow_android_push_theme(void) {
    static int last_theme = -1;
    int theme = android_query_theme();
    if (theme == 0) return;
    if (last_theme != -1 && theme != last_theme) hollow_platform_push_appearance(theme);
    last_theme = theme;
}

/* ---------------------------------------------------------
   Clipboard (Java ClipboardManager via hooks, plus in-process fallback)
   --------------------------------------------------------- */

HOLLOW_EXPORT int hollow_clipboard_set_text(const char *text) {
    if (!g_hooks || !g_hooks->clipboard_set_text || !text) return 0;
    return g_hooks->clipboard_set_text(g_hooks->user, text) ? 1 : 0;
}

HOLLOW_EXPORT int hollow_clipboard_get_text(char *buffer, int capacity) {
    if (buffer && capacity > 0) buffer[0] = '\0';
    if (!g_hooks || !g_hooks->clipboard_get_text) return 0;
    char *text = g_hooks->clipboard_get_text(g_hooks->user);
    if (!text) return 0;
    size_t len = strlen(text);
    if (len > 0x7ffffff0u) { free(text); return 0; }
    int required = (int)len + 1;
    if (buffer && capacity >= required) {
        memcpy(buffer, text, len);
        buffer[len] = '\0';
    }
    free(text);
    return required;
}

/* Pulls a PNG from the Java clipboard and refreshes the local RGBA cache. */
static void android_refresh_clipboard_image_from_java(void) {
    if (!g_hooks || !g_hooks->clipboard_get_png) return;
    int png_len = 0;
    unsigned char *png = g_hooks->clipboard_get_png(g_hooks->user, &png_len);
    if (!png) return;
    if (png_len > 0) {
        int w = 0, h = 0, comp = 0;
        unsigned char *pixels = stbi_load_from_memory(png, png_len, &w, &h, &comp, 4);
        if (pixels && w > 0 && h > 0 && w <= HOLLOW_PNG_MAX_DIM && h <= HOLLOW_PNG_MAX_DIM) {
            size_t bytes = (size_t)w * (size_t)h * 4u;
            unsigned char *copy = (unsigned char *)malloc(bytes);
            if (copy) {
                memcpy(copy, pixels, bytes);
                free(g_clipboard_image);
                g_clipboard_image = copy;
                g_clipboard_image_w = w;
                g_clipboard_image_h = h;
            }
        }
        if (pixels) stbi_image_free(pixels);
    }
    free(png);
}

static int android_copy_clipboard_image(int *width, int *height, char *buffer, int capacity) {
    if (!g_clipboard_image || g_clipboard_image_w <= 0 || g_clipboard_image_h <= 0) return 0;
    long long bytes = (long long)g_clipboard_image_w * (long long)g_clipboard_image_h * 4;
    if (bytes <= 0 || bytes > 0x7fffffffLL) return 0;
    int required = (int)bytes;
    if (width) *width = g_clipboard_image_w;
    if (height) *height = g_clipboard_image_h;
    if (buffer && capacity >= required)
        memcpy(buffer, g_clipboard_image, (size_t)required);
    return required;
}

HOLLOW_EXPORT int hollow_clipboard_get_image(int *width, int *height, char *buffer, int capacity) {
    if (width) *width = 0;
    if (height) *height = 0;
    android_refresh_clipboard_image_from_java();
    return android_copy_clipboard_image(width, height, buffer, capacity);
}

HOLLOW_EXPORT int hollow_clipboard_set_image(int width, int height, const void *rgba) {
    if (!rgba || width <= 0 || height <= 0) return 0;
    if (width > HOLLOW_PNG_MAX_DIM || height > HOLLOW_PNG_MAX_DIM) return 0;
    long long bytes = (long long)width * (long long)height * 4;
    if (bytes <= 0 || bytes > 64LL * 1024 * 1024) return 0;
    unsigned char *copy = (unsigned char *)malloc((size_t)bytes);
    if (!copy) return 0;
    memcpy(copy, rgba, (size_t)bytes);
    free(g_clipboard_image);
    g_clipboard_image = copy;
    g_clipboard_image_w = width;
    g_clipboard_image_h = height;

    /* Publish to the real Android clipboard as PNG so other apps can paste. */
    if (g_hooks && g_hooks->clipboard_set_png) {
        int png_len = 0;
        unsigned char *png = hollow_encode_png_rgba((const unsigned char *)rgba, width, height, &png_len);
        if (png) {
            g_hooks->clipboard_set_png(g_hooks->user, png, png_len);
            free(png);
        }
    }
    return 1;
}

/* Synchronous pickers are not available on Android (activities are async). */
HOLLOW_EXPORT int hollow_pick_folder(char *buffer, int capacity) {
    if (buffer && capacity > 0) buffer[0] = '\0';
    return 0;
}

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
    if (!g_hooks || !g_hooks->notify) return 0;
    g_hooks->notify(g_hooks->user, title ? title : "", body ? body : "");
    return 1;
}

/* No system tray on Android (apps have no persistent tray surface). */
HOLLOW_EXPORT int hollow_tray_show(const char *tooltip, const char *icon_path) {
    (void)tooltip; (void)icon_path;
    return 0;
}

HOLLOW_EXPORT void hollow_tray_hide(void) {
}

HOLLOW_EXPORT int hollow_tray_get_event(void) {
    return 0;
}

/* ---------------------------------------------------------
   Async picker, IME, Back button, displays and native modules
   --------------------------------------------------------- */

static int android_pick_request_id = 0;

HOLLOW_EXPORT int hollow_pick_file_async(int mode, const char *title, const char *filters, const char *default_name) {
    if (mode < 0 || mode > 2) return 0;
    if (!g_hooks || !g_hooks->pick_async) return 0;
    if (!g_hooks->pick_async(g_hooks->user, mode, title ? title : "",
                             filters ? filters : "", default_name ? default_name : ""))
        return 0;
    android_pick_request_id++;
    if (android_pick_request_id <= 0) android_pick_request_id = 1;
    return android_pick_request_id;
}

HOLLOW_EXPORT int hollow_set_soft_keyboard(int visible) {
    if (!g_hooks || !g_hooks->set_soft_keyboard) return 0;
    return g_hooks->set_soft_keyboard(g_hooks->user, visible ? 1 : 0) ? 1 : 0;
}

HOLLOW_EXPORT int hollow_set_back_handler(int enabled) {
    if (!g_hooks || !g_hooks->set_back_handler) return 0;
    int ok = g_hooks->set_back_handler(g_hooks->user, enabled ? 1 : 0) ? 1 : 0;
    if (ok) g_back_handler_enabled = enabled ? 1 : 0;
    return ok;
}

HOLLOW_EXPORT int hollow_list_monitors(char *buffer, int capacity) {
    double scale = (double)density_scale();
    int w = g_client_w > 0 ? g_client_w : (int)((double)g_surface_w / scale + 0.5);
    int h = g_client_h > 0 ? g_client_h : (int)((double)g_surface_h / scale + 0.5);
    if (w <= 0) w = 360;
    if (h <= 0) h = 640;
    char json[512];
    snprintf(json, sizeof(json),
        "[{\"name\":\"Android Display\",\"x\":0,\"y\":0,\"width\":%d,\"height\":%d,"
        "\"workX\":0,\"workY\":0,\"workWidth\":%d,\"workHeight\":%d,"
        "\"scale\":%.3f,\"primary\":true}]",
        w, h, w, h, scale);
    int required = (int)strlen(json) + 1;
    if (buffer && capacity >= required && capacity > 0) memcpy(buffer, json, (size_t)required);
    else if (buffer && capacity > 0) buffer[0] = '\0';
    return required;
}

#define ANDROID_MAX_NATIVE_MODULES 32
typedef struct AndroidNativeModule {
    char *name;
} AndroidNativeModule;
static AndroidNativeModule g_native_modules[ANDROID_MAX_NATIVE_MODULES];

HOLLOW_EXPORT int hollow_native_module_load(const char *path, const char *name) {
    (void)path;
    if (!g_hooks || !g_hooks->call_native) return 0;
    const char *source = (name && *name) ? name : path;
    if (!source || !*source) return 0;
    size_t len = strlen(source);
    for (int i = 0; i < ANDROID_MAX_NATIVE_MODULES; i++) {
        if (!g_native_modules[i].name) {
            char *copy = (char *)malloc(len + 1);
            if (!copy) return 0;
            memcpy(copy, source, len + 1);
            g_native_modules[i].name = copy;
            return i + 1;
        }
    }
    return 0;
}

HOLLOW_EXPORT int hollow_native_module_call(int handle, const char *method, const char *args_json, char *buffer, int capacity) {
    if (handle <= 0 || handle > ANDROID_MAX_NATIVE_MODULES) return 0;
    AndroidNativeModule *mod = &g_native_modules[handle - 1];
    if (!mod->name || !g_hooks || !g_hooks->call_native) return 0;
    char *result = g_hooks->call_native(g_hooks->user, mod->name, method ? method : "", args_json ? args_json : "{}");
    const char *text = result ? result : "null";
    size_t len = strlen(text);
    if (len > 0x7ffffff0u) len = 0x7ffffff0u;
    int required = (int)len + 1;
    if (buffer && capacity >= required && capacity > 0) memcpy(buffer, text, len + 1);
    else if (buffer && capacity > 0) buffer[0] = '\0';
    free(result);
    return required;
}

HOLLOW_EXPORT void hollow_native_module_unload(int handle) {
    if (handle <= 0 || handle > ANDROID_MAX_NATIVE_MODULES) return;
    AndroidNativeModule *mod = &g_native_modules[handle - 1];
    free(mod->name);
    mod->name = NULL;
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

/* ---------------------------------------------------------
   Accessibility: Android reports 100% text scale, no high contrast and no
   platform accessibility provider yet; the tree is still accepted so callers
   can inspect it, and announcements are queued nowhere. hollow_a11y_poll_action
   is shared from hollow_core.c. */
HOLLOW_EXPORT float hollow_get_text_scale(void) {
    const char *env = getenv("HOLLOW_TEXT_SCALE");
    if (env && *env) {
        double v = atof(env);
        if (v > 0.0) {
            if (v < 0.5) v = 0.5;
            if (v > 4.0) v = 4.0;
            return (float)v;
        }
    }
    return 1.0f;
}

HOLLOW_EXPORT int hollow_get_high_contrast(void) {
    const char *env = getenv("HOLLOW_HIGH_CONTRAST");
    if (env && *env) return (env[0] == '1' || env[0] == 't' || env[0] == 'T' || env[0] == 'o' || env[0] == 'O') ? 1 : 0;
    return 0;
}

HOLLOW_EXPORT int hollow_a11y_set_tree(const char *tree) {
    return (tree && *tree) ? 1 : 0;
}

HOLLOW_EXPORT int hollow_a11y_announce(const char *text, int priority) {
    (void)priority;
    return (text && *text) ? 1 : 0;
}

