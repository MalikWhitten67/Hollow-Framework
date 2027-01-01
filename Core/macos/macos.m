/* macOS (Cocoa) backend for Hollow.
 *
 * Compiled together with the shared C core (Core/common/hollow_core.c and
 * Core/common/hollow_css.c) as separate translation units and linked into
 * libhollow-darwin-<arch>.dylib. This file implements the platform-specific
 * ABI (window management, painting, input, clipboard, dialogs, tray, theme,
 * monitors, native modules) on top of AppKit/CoreGraphics in manual
 * reference counting mode (-fno-objc-arc).
 */
#include "../hollow.h"
#include <dlfcn.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>
#include "../common/stb_image.h"
#import <Cocoa/Cocoa.h>

/* Internal (non-static) helpers exported by hollow_core.c / hollow_font.c. */
float hollow_platform_get_dpi_scale(void);
void hollow_platform_set_dpi_scale(float s);
int hollow_platform_get_cursor_type(void);
void hollow_platform_set_cursor_type(int t);
void hollow_platform_push_click(int x, int y);
void hollow_platform_push_right_click(int x, int y);
void hollow_platform_push_mouse_move(int x, int y);
void hollow_platform_push_mouse_up(void);
void hollow_platform_push_scroll(int x, int y, int delta);
void hollow_platform_push_resize(void);
void hollow_platform_push_key_event(int type, int key_code, int modifiers, int repeat, unsigned int codepoint);
void hollow_platform_push_lifecycle(int type, int window_id);
void hollow_platform_push_drop(const char **paths, int count, int x, int y);
void hollow_platform_push_pick_result(int ok, const char *path);
void hollow_platform_push_appearance(int theme);
HollowCommand *hollow_cmd_save(int *out_count);
void hollow_cmd_restore(const HollowCommand *src, int count);
int hollow_font_available(void);
int hollow_font_register(const char *family, const char *path);
void hollow_font_set_stack(const char *families, int weight);
int hollow_font_get_weight(void);
const char *hollow_font_get_stack(void);
int hollow_font_measure(const char *text, int px, int weight, const char *families);
unsigned char *hollow_font_render(const char *text, int px, int weight, int color, int max_width,
                                  const char *families, int *out_w, int *out_h);
void hollow_font_free(void *pointer);

#define HOLLOW_MAX_WINDOWS 16
#define MAC_TRAY_QUEUE 32

@class HollowWindowRecord;

@interface HollowView : NSView <NSWindowDelegate> {
@public
    HollowWindowRecord *record;
    int lastModifierFlags;
    NSTrackingArea *trackingArea;
    BOOL dropRegistered;
}
@end

@interface HollowWindowRecord : NSObject {
@public
    NSWindow *window;
    HollowView *view;
    int windowId;
    char *title;
    int minWidth, minHeight;
    int maxWidth, maxHeight;
    HollowCommand *savedCommands;
    int savedCommandCount;
    int fullscreen;
    int fullscreenRequested;
    int dropEnabled;
    int closing;
    int minimized;
    int pendingResize;
    float scale;
}
@end

@interface HollowHelpers : NSObject <NSUserNotificationCenterDelegate>
- (void)trayClicked:(id)sender;
@end

static HollowWindowRecord *mac_records[HOLLOW_MAX_WINDOWS];
static int mac_record_count = 0;
static int mac_active = -1;
static int mac_next_window_id = 0;
static int mac_running = 0;
static int mac_app_ready = 0;
static HollowHelpers *mac_helpers = nil;
static NSStatusItem *mac_tray_item = nil;
static int mac_tray_events[MAC_TRAY_QUEUE];
static int mac_tray_head = 0;
static int mac_tray_count = 0;
static int mac_theme_last = -1;
static int mac_pick_request_id = 0;
static int mac_fonts_registered = 0;

static char *mac_strdup(const char *src) {
    if (!src) src = "";
    size_t len = strlen(src);
    char *copy = (char *)malloc(len + 1);
    if (copy) memcpy(copy, src, len + 1);
    return copy;
}

static HollowWindowRecord *mac_active_record(void) {
    if (mac_active < 0 || mac_active >= mac_record_count) return nil;
    return mac_records[mac_active];
}

static HollowWindowRecord *mac_record_for_window(NSWindow *window) {
    if (!window) return nil;
    for (int i = 0; i < mac_record_count; i++) {
        if (mac_records[i]->window == window) return mac_records[i];
    }
    return nil;
}

static int mac_find_id_index(int windowId) {
    for (int i = 0; i < mac_record_count; i++) {
        if (mac_records[i]->windowId == windowId) return i;
    }
    return -1;
}

/* ---------------------------------------------------------
   Colour and paint helpers
--------------------------------------------------------- */

/* Matches the shared convention: 0xRRGGBB opaque, 0xAARRGGBB when the high
   byte is non-zero, and a zero alpha byte always means opaque. */
static void mac_color_components(int color, CGFloat *r, CGFloat *g, CGFloat *b, CGFloat *a) {
    unsigned int u = (unsigned int)color;
    unsigned int alpha = (u >> 24) & 0xFFu;
    if (alpha == 0) alpha = 255;
    if (r) *r = (CGFloat)((u >> 16) & 0xFFu) / 255.0;
    if (g) *g = (CGFloat)((u >> 8) & 0xFFu) / 255.0;
    if (b) *b = (CGFloat)(u & 0xFFu) / 255.0;
    if (a) *a = (CGFloat)alpha / 255.0;
}

static CGPathRef mac_create_rounded_path(CGFloat x, CGFloat y, CGFloat w, CGFloat h, CGFloat radius) {
    if (w < 0) w = 0;
    if (h < 0) h = 0;
    CGFloat max_r = (w < h ? w : h) * 0.5;
    if (radius < 0) radius = 0;
    if (radius > max_r) radius = max_r;
    if (radius <= 0.0001) {
        return CGPathCreateWithRect(CGRectMake(x, y, w, h), NULL);
    }
    return CGPathCreateWithRoundedRect(CGRectMake(x, y, w, h), radius, radius, NULL);
}

static void mac_draw_round_rect(CGContextRef ctx, int x, int y, int w, int h, int radius,
                                int color, int border_width, int border_color) {
    if (w <= 0 || h <= 0) return;
    int has_fill = ((unsigned int)color != HOLLOW_COLOR_NONE);
    int has_border = border_width > 0 && ((unsigned int)border_color != HOLLOW_COLOR_NONE);
    if (!has_fill && !has_border) return;

    CGPathRef path = mac_create_rounded_path((CGFloat)x, (CGFloat)y, (CGFloat)w, (CGFloat)h, (CGFloat)radius);
    if (has_fill) {
        CGFloat r, g, b, a;
        mac_color_components(color, &r, &g, &b, &a);
        CGContextSetRGBFillColor(ctx, r, g, b, a);
        CGContextAddPath(ctx, path);
        CGContextFillPath(ctx);
    }
    if (has_border) {
        CGFloat r, g, b, a;
        mac_color_components(border_color, &r, &g, &b, &a);
        CGContextSetRGBStrokeColor(ctx, r, g, b, a);
        CGContextSetLineWidth(ctx, (CGFloat)border_width);
        CGContextAddPath(ctx, path);
        CGContextStrokePath(ctx);
    }
    CGPathRelease(path);
}

/* Box-shadow rendered with layered rounded paths (same falloff as the Linux
   Cairo backend): outer shadows stack progressively larger translucent fills,
   inset shadows fill the element box excluding progressively smaller rounded
   holes using the even-odd rule. Coordinates are logical points. */
static void mac_draw_shadow(CGContextRef ctx, int x, int y, int w, int h, int radius, int color,
                            int blur, int dx, int dy, int spread, int inset) {
    if (w <= 0 || h <= 0) return;
    unsigned int uc = (unsigned int)color;
    CGFloat alpha = (CGFloat)((uc >> 24) & 0xFFu) / 255.0;
    if (alpha <= 0.0) return;
    CGFloat sr = (CGFloat)((uc >> 16) & 0xFFu) / 255.0;
    CGFloat sg = (CGFloat)((uc >> 8) & 0xFFu) / 255.0;
    CGFloat sb = (CGFloat)(uc & 0xFFu) / 255.0;

    int layers = blur > 0 ? 10 : 1;
    CGFloat layer_alpha = 1.0 - pow(1.0 - alpha, 1.0 / (CGFloat)layers);

    CGContextSaveGState(ctx);
    if (!inset) {
        CGFloat bx = (CGFloat)x + dx - spread;
        CGFloat by = (CGFloat)y + dy - spread;
        CGFloat bw = (CGFloat)w + 2.0 * spread;
        CGFloat bh = (CGFloat)h + 2.0 * spread;
        CGFloat br = (CGFloat)radius + spread;
        if (br < 0.0) br = 0.0;
        CGContextSetRGBFillColor(ctx, sr, sg, sb, layer_alpha);
        for (int i = 0; i < layers; i++) {
            CGFloat e = (CGFloat)blur * (CGFloat)(layers - 1 - i) / (CGFloat)layers;
            CGPathRef path = mac_create_rounded_path(bx - e, by - e, bw + 2.0 * e, bh + 2.0 * e, br + e);
            CGContextAddPath(ctx, path);
            CGContextFillPath(ctx);
            CGPathRelease(path);
        }
        CGContextRestoreGState(ctx);
        return;
    }

    CGPathRef clip = mac_create_rounded_path((CGFloat)x, (CGFloat)y, (CGFloat)w, (CGFloat)h, (CGFloat)radius);
    CGContextAddPath(ctx, clip);
    CGContextClip(ctx);
    CGPathRelease(clip);
    CGContextSetRGBFillColor(ctx, sr, sg, sb, layer_alpha);
    for (int i = 0; i < layers; i++) {
        CGFloat e = (CGFloat)blur * (CGFloat)(layers - 1 - i) / (CGFloat)layers;
        CGFloat hx = (CGFloat)x + dx + spread - e;
        CGFloat hy = (CGFloat)y + dy + spread - e;
        CGFloat hw = (CGFloat)w - 2.0 * spread + 2.0 * e;
        CGFloat hh = (CGFloat)h - 2.0 * spread + 2.0 * e;
        CGFloat hr = (CGFloat)radius - spread + e;
        if (hr < 0.0) hr = 0.0;
        CGContextAddRect(ctx, CGRectMake((CGFloat)x, (CGFloat)y, (CGFloat)w, (CGFloat)h));
        if (hw > 0.0 && hh > 0.0) {
            CGPathRef hole = mac_create_rounded_path(hx, hy, hw, hh, hr);
            CGContextAddPath(ctx, hole);
            CGPathRelease(hole);
        }
        CGContextEOFillPath(ctx);
    }
    CGContextRestoreGState(ctx);
}

static void mac_draw_gradient(CGContextRef ctx, int x, int y, int w, int h, int from, int to, int vertical) {
    if (w <= 0 || h <= 0) return;
    CGFloat r0, g0, b0, a0, r1, g1, b1, a1;
    mac_color_components(from, &r0, &g0, &b0, &a0);
    mac_color_components(to, &r1, &g1, &b1, &a1);
    CGFloat comps[8] = { r0, g0, b0, a0, r1, g1, b1, a1 };
    CGFloat locs[2] = { 0.0, 1.0 };
    CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
    CGGradientRef grad = CGGradientCreateWithColorComponents(space, comps, locs, 2);
    if (grad) {
        CGPoint start = CGPointMake((CGFloat)x, (CGFloat)y);
        CGPoint end = vertical ? CGPointMake((CGFloat)x, (CGFloat)y + (CGFloat)h)
                               : CGPointMake((CGFloat)x + (CGFloat)w, (CGFloat)y);
        CGContextSaveGState(ctx);
        CGContextClipToRect(ctx, CGRectMake((CGFloat)x, (CGFloat)y, (CGFloat)w, (CGFloat)h));
        CGContextDrawLinearGradient(ctx, grad, start, end,
            (CGGradientDrawingOptions)(kCGGradientDrawsBeforeStartLocation | kCGGradientDrawsAfterEndLocation));
        CGContextRestoreGState(ctx);
        CGGradientRelease(grad);
    }
    CGColorSpaceRelease(space);
}

static void mac_release_rgba(void *info, const void *data, size_t size) {
    (void)info;
    (void)size;
    free((void *)data);
}

static void mac_draw_text(CGContextRef ctx, const HollowCommand *cmd, CGFloat scale) {
    if (!cmd || cmd->text[0] == '\0' || cmd->font_size <= 0) return;
    if (scale <= 0.01) scale = 1.0;
    int font_px = (int)lround((double)cmd->font_size * (double)scale);
    if (font_px <= 0) return;
    int max_w = cmd->max_width > 0 ? (int)lround((double)cmd->max_width * (double)scale) : 0;
    int weight = cmd->font_weight > 0 ? cmd->font_weight : 400;

    /* Shared font engine (registered families, fallback stacks, colour glyphs).
       Falls back to AppKit text drawing when no font could be loaded. */
    if (hollow_font_available()) {
        int w = 0, h = 0;
        unsigned char *rgba = hollow_font_render(cmd->text, font_px, weight, cmd->color, max_w,
                                                 cmd->font_family, &w, &h);
        if (rgba) {
            if (w > 0 && h > 0) {
                size_t bytes = (size_t)w * (size_t)h * 4;
                unsigned char *premul = (unsigned char *)malloc(bytes);
                if (premul) {
                    for (size_t i = 0; i < bytes; i += 4) {
                        unsigned int r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3];
                        premul[i]     = (unsigned char)((r * a + 127) / 255);
                        premul[i + 1] = (unsigned char)((g * a + 127) / 255);
                        premul[i + 2] = (unsigned char)((b * a + 127) / 255);
                        premul[i + 3] = (unsigned char)a;
                    }
                    CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
                    CGDataProviderRef provider = CGDataProviderCreateWithData(NULL, premul, bytes, mac_release_rgba);
                    CGImageRef image = CGImageCreate((size_t)w, (size_t)h, 8, 32, (size_t)w * 4, space,
                        (CGBitmapInfo)(kCGImageAlphaPremultipliedLast | kCGBitmapByteOrderDefault),
                        provider, NULL, false, kCGRenderingIntentDefault);
                    if (image) {
                        CGContextSaveGState(ctx);
                        CGContextTranslateCTM(ctx, (CGFloat)cmd->x, (CGFloat)cmd->y + (CGFloat)h / scale);
                        CGContextScaleCTM(ctx, 1.0, -1.0);
                        CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)w / scale, (CGFloat)h / scale), image);
                        CGContextRestoreGState(ctx);
                        CGImageRelease(image);
                    }
                    CGDataProviderRelease(provider);
                    CGColorSpaceRelease(space);
                }
            }
            hollow_font_free(rgba);
            return;
        }
    }

    @autoreleasepool {
        NSString *text = [NSString stringWithUTF8String:cmd->text];
        if (!text) return;
        CGFloat r, g, b, a;
        mac_color_components(cmd->color, &r, &g, &b, &a);
        NSFont *font = [NSFont systemFontOfSize:(CGFloat)cmd->font_size];
        NSColor *color = [NSColor colorWithSRGBRed:r green:g blue:b alpha:a];
        NSDictionary *attrs = @{ NSFontAttributeName: font, NSForegroundColorAttributeName: color };
        if (cmd->max_width > 0) {
            CGContextSaveGState(ctx);
            CGContextClipToRect(ctx, CGRectMake((CGFloat)cmd->x, (CGFloat)cmd->y,
                (CGFloat)cmd->max_width, (CGFloat)cmd->font_size * 4.0));
            [text drawAtPoint:NSMakePoint((CGFloat)cmd->x, (CGFloat)cmd->y) withAttributes:attrs];
            CGContextRestoreGState(ctx);
        } else {
            [text drawAtPoint:NSMakePoint((CGFloat)cmd->x, (CGFloat)cmd->y) withAttributes:attrs];
        }
    }
}

static void mac_draw_image(CGContextRef ctx, int x, int y, int w, int h, const char *path, int alpha) {
    if (!path || !*path || w <= 0 || h <= 0) return;
    @autoreleasepool {
        NSString *file = [NSString stringWithUTF8String:path];
        if (!file) return;
        NSImage *image = [[NSImage alloc] initWithContentsOfFile:file];
        if (!image) return;
        CGImageRef cg = [image CGImageForProposedRect:NULL context:[NSGraphicsContext currentContext] hints:NULL];
        if (cg) {
            CGImageRetain(cg);
            CGContextSaveGState(ctx);
            CGContextClipToRect(ctx, CGRectMake((CGFloat)x, (CGFloat)y, (CGFloat)w, (CGFloat)h));
            if (alpha > 0 && alpha < 255) CGContextSetAlpha(ctx, (CGFloat)alpha / 255.0);
            CGContextTranslateCTM(ctx, (CGFloat)x, (CGFloat)y + (CGFloat)h);
            CGContextScaleCTM(ctx, 1.0, -1.0);
            CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h), cg);
            CGContextRestoreGState(ctx);
            CGImageRelease(cg);
        }
        [image release];
    }
}

static void mac_draw_commands(CGContextRef ctx, const HollowCommand *cmds, int count,
                              CGFloat view_w, CGFloat view_h, CGFloat scale) {
    CGContextSaveGState(ctx);
    /* Plain background so the window never shows the AppKit clear colour. */
    CGContextSetRGBFillColor(ctx, 24.0 / 255.0, 24.0 / 255.0, 28.0 / 255.0, 1.0);
    CGContextFillRect(ctx, CGRectMake(0, 0, view_w, view_h));

    for (int i = 0; i < count; i++) {
        const HollowCommand *cmd = &cmds[i];
        CGContextSaveGState(ctx);

        if (cmd->clip_w > 0 && cmd->clip_h > 0) {
            if (cmd->clip_radius > 0) {
                CGPathRef clip = mac_create_rounded_path((CGFloat)cmd->clip_x, (CGFloat)cmd->clip_y,
                    (CGFloat)cmd->clip_w, (CGFloat)cmd->clip_h, (CGFloat)cmd->clip_radius);
                CGContextAddPath(ctx, clip);
                CGContextClip(ctx);
                CGPathRelease(clip);
            } else {
                CGContextClipToRect(ctx, CGRectMake((CGFloat)cmd->clip_x, (CGFloat)cmd->clip_y,
                    (CGFloat)cmd->clip_w, (CGFloat)cmd->clip_h));
            }
        }

        if (cmd->has_transform) {
            const float *t = cmd->transform;
            CGContextConcatCTM(ctx, CGAffineTransformMake((CGFloat)t[0], (CGFloat)t[1], (CGFloat)t[2],
                                                          (CGFloat)t[3], (CGFloat)t[4], (CGFloat)t[5]));
        }

        switch (cmd->type) {
            case HOLLOW_CMD_RECT:
                if (cmd->width > 0 && cmd->height > 0) {
                    CGFloat r, g, b, a;
                    mac_color_components(cmd->color, &r, &g, &b, &a);
                    CGContextSetRGBFillColor(ctx, r, g, b, a);
                    CGContextFillRect(ctx, CGRectMake((CGFloat)cmd->x, (CGFloat)cmd->y,
                        (CGFloat)cmd->width, (CGFloat)cmd->height));
                }
                break;
            case HOLLOW_CMD_ROUNDRECT:
                mac_draw_round_rect(ctx, cmd->x, cmd->y, cmd->width, cmd->height, cmd->border_radius,
                                    cmd->color, cmd->border_width, cmd->border_color);
                break;
            case HOLLOW_CMD_SHADOW:
                mac_draw_shadow(ctx, cmd->x, cmd->y, cmd->width, cmd->height, cmd->border_radius,
                                cmd->color, cmd->shadow_blur, cmd->shadow_dx, cmd->shadow_dy,
                                cmd->shadow_spread, cmd->shadow_inset);
                break;
            case HOLLOW_CMD_GRADIENT:
                mac_draw_gradient(ctx, cmd->x, cmd->y, cmd->width, cmd->height,
                                  cmd->color, cmd->border_color, cmd->border_width);
                break;
            case HOLLOW_CMD_IMAGE:
                /* Native video surfaces (src_w < 0) are not supported on macOS. */
                if (cmd->src_w >= 0) {
                    mac_draw_image(ctx, cmd->x, cmd->y, cmd->width, cmd->height, cmd->text, cmd->color);
                }
                break;
            case HOLLOW_CMD_TEXT:
                mac_draw_text(ctx, cmd, scale);
                break;
            default:
                break;
        }

        CGContextRestoreGState(ctx);
    }
    CGContextRestoreGState(ctx);
}

/* ---------------------------------------------------------
   Keyboard translation (macOS keyCode -> Windows virtual keys)
--------------------------------------------------------- */

static int mac_keycode_to_vk(unsigned short keyCode) {
    switch (keyCode) {
        case 0x00: return 0x41; /* A */
        case 0x01: return 0x53; /* S */
        case 0x02: return 0x44; /* D */
        case 0x03: return 0x46; /* F */
        case 0x04: return 0x48; /* H */
        case 0x05: return 0x47; /* G */
        case 0x06: return 0x5A; /* Z */
        case 0x07: return 0x58; /* X */
        case 0x08: return 0x43; /* C */
        case 0x09: return 0x56; /* V */
        case 0x0B: return 0x42; /* B */
        case 0x0C: return 0x51; /* Q */
        case 0x0D: return 0x57; /* W */
        case 0x0E: return 0x45; /* E */
        case 0x0F: return 0x52; /* R */
        case 0x10: return 0x59; /* Y */
        case 0x11: return 0x54; /* T */
        case 0x12: return 0x31; /* 1 */
        case 0x13: return 0x32; /* 2 */
        case 0x14: return 0x33; /* 3 */
        case 0x15: return 0x34; /* 4 */
        case 0x16: return 0x36; /* 6 */
        case 0x17: return 0x35; /* 5 */
        case 0x18: return 0xBB; /* = */
        case 0x19: return 0x39; /* 9 */
        case 0x1A: return 0x37; /* 7 */
        case 0x1B: return 0xBD; /* - */
        case 0x1C: return 0x38; /* 8 */
        case 0x1D: return 0x30; /* 0 */
        case 0x1E: return 0xDD; /* ] */
        case 0x1F: return 0x4F; /* O */
        case 0x20: return 0x55; /* U */
        case 0x21: return 0xDB; /* [ */
        case 0x22: return 0x49; /* I */
        case 0x23: return 0x50; /* P */
        case 0x24: return 0x0D; /* Return */
        case 0x25: return 0x4C; /* L */
        case 0x26: return 0x4A; /* J */
        case 0x27: return 0xDE; /* ' */
        case 0x28: return 0x4B; /* K */
        case 0x29: return 0xBA; /* ; */
        case 0x2A: return 0xDC; /* \ */
        case 0x2B: return 0xBC; /* , */
        case 0x2C: return 0xBF; /* / */
        case 0x2D: return 0x4E; /* N */
        case 0x2E: return 0x4D; /* M */
        case 0x2F: return 0xBE; /* . */
        case 0x30: return 0x09; /* Tab */
        case 0x31: return 0x20; /* Space */
        case 0x32: return 0xC0; /* ` */
        case 0x33: return 0x08; /* Delete (backspace) */
        case 0x35: return 0x1B; /* Escape */
        case 0x36: return 0x5B; /* Right Command */
        case 0x37: return 0x5B; /* Command */
        case 0x38: return 0x10; /* Shift */
        case 0x39: return 0x14; /* Caps Lock */
        case 0x3A: return 0x12; /* Option */
        case 0x3B: return 0x11; /* Control */
        case 0x3C: return 0x10; /* Right Shift */
        case 0x3D: return 0x12; /* Right Option */
        case 0x3E: return 0x11; /* Right Control */
        case 0x3F: return 0x5C; /* Function */
        case 0x40: return 0x80; /* F17 */
        case 0x41: return 0x6E; /* Keypad . */
        case 0x43: return 0x6A; /* Keypad * */
        case 0x45: return 0x6B; /* Keypad + */
        case 0x47: return 0x0C; /* Clear */
        case 0x4B: return 0x6F; /* Keypad / */
        case 0x4C: return 0x0D; /* Keypad Enter */
        case 0x4E: return 0x0D; /* Keypad Enter */
        case 0x4F: return 0x81; /* F18 */
        case 0x50: return 0x82; /* F19 */
        case 0x51: return 0x6D; /* Keypad = */
        case 0x52: return 0x60; /* Keypad 0 */
        case 0x53: return 0x61; /* Keypad 1 */
        case 0x54: return 0x62; /* Keypad 2 */
        case 0x55: return 0x63; /* Keypad 3 */
        case 0x56: return 0x64; /* Keypad 4 */
        case 0x57: return 0x65; /* Keypad 5 */
        case 0x58: return 0x66; /* Keypad 6 */
        case 0x59: return 0x67; /* Keypad 7 */
        case 0x5B: return 0x68; /* Keypad 8 */
        case 0x5C: return 0x69; /* Keypad 9 */
        case 0x5A: return 0x83; /* F20 */
        case 0x60: return 0x74; /* F5 */
        case 0x61: return 0x75; /* F6 */
        case 0x62: return 0x76; /* F7 */
        case 0x63: return 0x72; /* F3 */
        case 0x64: return 0x77; /* F8 */
        case 0x65: return 0x78; /* F9 */
        case 0x67: return 0x7A; /* F11 */
        case 0x69: return 0x7C; /* F13 */
        case 0x6A: return 0x7F; /* F16 */
        case 0x6B: return 0x7D; /* F14 */
        case 0x6D: return 0x79; /* F10 */
        case 0x6F: return 0x7B; /* F12 */
        case 0x71: return 0x7E; /* F15 */
        case 0x72: return 0x2D; /* Insert (Help) */
        case 0x73: return 0x24; /* Home */
        case 0x74: return 0x21; /* Page Up */
        case 0x75: return 0x2E; /* Forward Delete */
        case 0x76: return 0x73; /* F4 */
        case 0x77: return 0x23; /* End */
        case 0x78: return 0x71; /* F2 */
        case 0x79: return 0x22; /* Page Down */
        case 0x7A: return 0x70; /* F1 */
        case 0x7B: return 0x25; /* Left */
        case 0x7C: return 0x27; /* Right */
        case 0x7D: return 0x28; /* Down */
        case 0x7E: return 0x26; /* Up */
        default: break;
    }
    return 0;
}

static int mac_modifier_flags(NSEventModifierFlags flags) {
    int mods = 0;
    if (flags & NSEventModifierFlagShift) mods |= 1;
    if (flags & NSEventModifierFlagControl) mods |= 2;
    if (flags & NSEventModifierFlagOption) mods |= 4;
    if (flags & NSEventModifierFlagCommand) mods |= 8;
    return mods;
}

/* Appends one complete code point to an array of key events. */
static void mac_push_text_codepoints(NSString *chars, int modifiers) {
    if (!chars) return;
    NSUInteger len = [chars length];
    for (NSUInteger i = 0; i < len; i++) {
        unichar ch = [chars characterAtIndex:i];
        unsigned int cp = ch;
        if (ch >= 0xD800 && ch <= 0xDBFF && i + 1 < len) {
            unichar low = [chars characterAtIndex:i + 1];
            if (low >= 0xDC00 && low <= 0xDFFF) {
                cp = 0x10000u + (((unsigned int)(ch - 0xD800) << 10) | (unsigned int)(low - 0xDC00));
                i++;
            }
        }
        if (cp < 0x20 || cp == 0x7F) continue;
        hollow_platform_push_key_event(3, 0, modifiers, 0, cp);
    }
}
/* ---------------------------------------------------------
   View, record and helpers
--------------------------------------------------------- */

@implementation HollowView

- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { (void)event; return YES; }

- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    if (trackingArea) {
        [self removeTrackingArea:trackingArea];
        [trackingArea release];
        trackingArea = nil;
    }
    NSTrackingAreaOptions opts = NSTrackingMouseMoved | NSTrackingMouseEnteredAndExited |
                                 NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect;
    trackingArea = [[NSTrackingArea alloc] initWithRect:[self bounds] options:opts owner:self userInfo:nil];
    if (trackingArea) [self addTrackingArea:trackingArea];
}

- (void)dealloc {
    if (trackingArea) {
        [self removeTrackingArea:trackingArea];
        [trackingArea release];
        trackingArea = nil;
    }
    [super dealloc];
}

- (void)drawRect:(NSRect)dirtyRect {
    (void)dirtyRect;
    NSGraphicsContext *gc = [NSGraphicsContext currentContext];
    CGContextRef ctx = gc ? [gc CGContext] : NULL;
    if (!ctx) return;
    NSRect bounds = [self bounds];
    if (record && record->savedCommands && record->savedCommandCount > 0) {
        CGFloat scale = [self.window backingScaleFactor];
        if (scale <= 0.01) scale = record->scale > 0.0f ? (CGFloat)record->scale : 1.0;
        mac_draw_commands(ctx, record->savedCommands, record->savedCommandCount,
                          bounds.size.width, bounds.size.height, scale);
    } else {
        CGContextSetRGBFillColor(ctx, 24.0 / 255.0, 24.0 / 255.0, 28.0 / 255.0, 1.0);
        CGContextFillRect(ctx, bounds);
    }
}

- (NSPoint)mac_eventPoint:(NSEvent *)event {
    return [self convertPoint:[event locationInWindow] fromView:nil];
}

- (void)mouseDown:(NSEvent *)event {
    if (self.window) [self.window makeFirstResponder:self];
    if (!record) return;
    NSPoint p = [self mac_eventPoint:event];
    CGFloat s = record->scale > 0.0f ? (CGFloat)record->scale : 1.0;
    hollow_platform_push_click((int)lround(p.x * s), (int)lround(p.y * s));
}

- (void)rightMouseDown:(NSEvent *)event {
    if (self.window) [self.window makeFirstResponder:self];
    if (!record) return;
    NSPoint p = [self mac_eventPoint:event];
    CGFloat s = record->scale > 0.0f ? (CGFloat)record->scale : 1.0;
    hollow_platform_push_right_click((int)lround(p.x * s), (int)lround(p.y * s));
}

- (void)mouseUp:(NSEvent *)event {
    (void)event;
    hollow_platform_push_mouse_up();
}

- (void)mouseDragged:(NSEvent *)event {
    [self mouseMoved:event];
}

- (void)mouseMoved:(NSEvent *)event {
    if (!record) return;
    NSPoint p = [self mac_eventPoint:event];
    CGFloat s = record->scale > 0.0f ? (CGFloat)record->scale : 1.0;
    hollow_platform_push_mouse_move((int)lround(p.x * s), (int)lround(p.y * s));
}

- (void)scrollWheel:(NSEvent *)event {
    if (!record) return;
    CGFloat dy = [event scrollingDeltaY];
    if (dy == 0.0) return;
    if ([event hasPreciseScrollingDeltas]) dy = dy / 20.0;
    static CGFloat accum = 0.0;
    accum += dy;
    int notches = 0;
    while (accum >= 1.0) { notches++; accum -= 1.0; }
    while (accum <= -1.0) { notches--; accum += 1.0; }
    if (notches == 0) return;
    NSPoint p = [self mac_eventPoint:event];
    CGFloat s = record->scale > 0.0f ? (CGFloat)record->scale : 1.0;
    int steps = notches > 0 ? notches : -notches;
    int dir = notches > 0 ? 1 : -1;
    for (int i = 0; i < steps; i++) {
        hollow_platform_push_scroll((int)lround(p.x * s), (int)lround(p.y * s), dir);
    }
}

/* Tab is normally consumed by AppKit's key-view loop before keyDown:; route
   it through our own handler so focus traversal works inside the app. */
- (BOOL)performKeyEquivalent:(NSEvent *)event {
    if ([event type] == NSEventTypeKeyDown && [event keyCode] == 0x30) {
        NSEventModifierFlags flags = [event modifierFlags] & (NSEventModifierFlagShift |
            NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagCommand);
        if (flags == 0 || flags == NSEventModifierFlagShift) {
            [self keyDown:event];
            return YES;
        }
    }
    return [super performKeyEquivalent:event];
}

- (void)keyDown:(NSEvent *)event {
    int mods = mac_modifier_flags([event modifierFlags]);
    int vk = mac_keycode_to_vk([event keyCode]);
    int repeat = [event isARepeat] ? 1 : 0;
    if (vk != 0) hollow_platform_push_key_event(1, vk, mods, repeat, 0);
    /* Command shortcuts must not inject their character into focused inputs;
       control characters (Enter, Tab, Backspace, Esc) are filtered out too. */
    if (!([event modifierFlags] & NSEventModifierFlagCommand)) {
        mac_push_text_codepoints([event characters], mods);
    }
}

- (void)keyUp:(NSEvent *)event {
    int mods = mac_modifier_flags([event modifierFlags]);
    int vk = mac_keycode_to_vk([event keyCode]);
    if (vk != 0) hollow_platform_push_key_event(2, vk, mods, 0, 0);
}

- (void)flagsChanged:(NSEvent *)event {
    int flags = mac_modifier_flags([event modifierFlags]);
    int changed = flags ^ lastModifierFlags;
    if (changed == 0) {
        lastModifierFlags = flags;
        return;
    }
    static const struct { int bit; int vk; } mods[4] = {
        { 1, 0x10 }, /* Shift */
        { 2, 0x11 }, /* Control */
        { 4, 0x12 }, /* Option/Alt */
        { 8, 0x5B }, /* Command/Meta */
    };
    for (int i = 0; i < 4; i++) {
        if (!(changed & mods[i].bit)) continue;
        int pressed = (flags & mods[i].bit) ? 1 : 0;
        hollow_platform_push_key_event(pressed ? 1 : 2, mods[i].vk, flags, 0, 0);
    }
    lastModifierFlags = flags;
}

/* ---- Window delegate ---- */

- (void)windowDidResize:(NSNotification *)notification {
    (void)notification;
    if (!record) return;
    [self setNeedsDisplay:YES];
    if (record == mac_active_record()) hollow_platform_push_resize();
    else record->pendingResize = 1;
}

- (void)windowDidChangeBackingProperties:(NSNotification *)notification {
    (void)notification;
    if (!record || !self.window) return;
    CGFloat s = [self.window backingScaleFactor];
    if (s > 0.01) record->scale = (float)s;
    if (record == mac_active_record()) {
        hollow_platform_set_dpi_scale(record->scale);
        hollow_platform_push_resize();
    } else {
        record->pendingResize = 1;
    }
    [self setNeedsDisplay:YES];
}

- (void)windowDidBecomeKey:(NSNotification *)notification {
    (void)notification;
    if (record) hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_FOCUS, record->windowId);
}

- (void)windowDidResignKey:(NSNotification *)notification {
    (void)notification;
    if (record) hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_BLUR, record->windowId);
}

- (void)windowDidMiniaturize:(NSNotification *)notification {
    (void)notification;
    if (!record) return;
    record->minimized = 1;
    hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_BACKGROUND, record->windowId);
}

- (void)windowDidDeminiaturize:(NSNotification *)notification {
    (void)notification;
    if (!record) return;
    record->minimized = 0;
    hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_FOREGROUND, record->windowId);
}

- (void)windowDidEnterFullScreen:(NSNotification *)notification {
    (void)notification;
    if (!record) return;
    record->fullscreen = 1;
    [self setNeedsDisplay:YES];
    if (record == mac_active_record()) hollow_platform_push_resize();
    else record->pendingResize = 1;
}

- (void)windowDidExitFullScreen:(NSNotification *)notification {
    (void)notification;
    if (!record) return;
    record->fullscreen = 0;
    [self setNeedsDisplay:YES];
    if (record == mac_active_record()) hollow_platform_push_resize();
    else record->pendingResize = 1;
}

- (void)windowWillClose:(NSNotification *)notification {
    (void)notification;
    if (!record || record->closing) return;
    record->closing = 1;
    [[self retain] autorelease];
    mac_remove_window_record(record);
}

/* ---- Drag and drop ---- */

- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender {
    (void)sender;
    if (record && record->dropEnabled) return NSDragOperationCopy;
    return NSDragOperationNone;
}

- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
    if (!record || !record->dropEnabled) return NO;
    NSPasteboard *pasteboard = [sender draggingPasteboard];
    if (!pasteboard) return NO;
    NSArray *urls = [pasteboard readObjectsForClasses:@[[NSURL class]]
        options:@{ NSPasteboardURLReadingFileURLsOnlyKey: @YES }];
    if (!urls || [urls count] == 0) return NO;
    NSUInteger count = [urls count];
    const char **paths = (const char **)calloc(count, sizeof(char *));
    if (!paths) return NO;
    int n = 0;
    for (NSUInteger i = 0; i < count; i++) {
        NSURL *url = [urls objectAtIndex:i];
        if (![url isFileURL]) continue;
        const char *p = [[url path] fileSystemRepresentation];
        if (p && *p) paths[n++] = p;
    }
    if (n > 0) {
        NSPoint p = [self convertPoint:[sender draggingLocation] fromView:nil];
        hollow_platform_push_drop(paths, n, (int)lround(p.x), (int)lround(p.y));
    }
    free(paths);
    return n > 0 ? YES : NO;
}

@end

@implementation HollowWindowRecord

- (void)dealloc {
    free(title);
    free(savedCommands);
    [view release];
    [window release];
    [super dealloc];
}

@end

@implementation HollowHelpers

- (void)trayClicked:(id)sender {
    (void)sender;
    NSEvent *ev = [NSApp currentEvent];
    int event = HOLLOW_TRAY_EVENT_CLICK;
    if (ev) {
        if ([ev type] == NSEventTypeRightMouseDown ||
            (([ev modifierFlags] & NSEventModifierFlagControl) && [ev type] == NSEventTypeLeftMouseDown)) {
            event = HOLLOW_TRAY_EVENT_RIGHT_CLICK;
        } else if ([ev clickCount] >= 2) {
            event = HOLLOW_TRAY_EVENT_DOUBLE_CLICK;
        }
    }
    mac_push_tray_event(event);
}

- (void)userNotificationCenter:(NSUserNotificationCenter *)center
        didActivateNotification:(NSUserNotification *)notification {
    (void)center;
    (void)notification;
    mac_push_tray_event(HOLLOW_TRAY_EVENT_NOTIFICATION_CLICK);
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    (void)sender;
    HollowWindowRecord *rec = mac_active_record();
    hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_QUIT, rec ? rec->windowId : 0);
    mac_running = 0;
    return NSTerminateCancel;
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    (void)sender;
    return NO;
}

@end

/* ---------------------------------------------------------
   App setup, tray queue, theme, window records
--------------------------------------------------------- */

static void mac_push_tray_event(int event) {
    if (mac_tray_count >= MAC_TRAY_QUEUE) return;
    int idx = (mac_tray_head + mac_tray_count) % MAC_TRAY_QUEUE;
    mac_tray_events[idx] = event;
    mac_tray_count++;
}

static void mac_setup_menu(void) {
    NSMenu *menubar = [[NSMenu alloc] init];
    NSMenuItem *appItem = [[NSMenuItem alloc] init];
    [menubar addItem:appItem];
    [NSApp setMainMenu:menubar];

    NSMenu *appMenu = [[NSMenu alloc] init];
    NSString *appName = [[NSProcessInfo processInfo] processName];
    if (!appName || [appName length] == 0) appName = @"Hollow";
    NSString *quitTitle = [NSString stringWithFormat:@"Quit %@", appName];
    NSMenuItem *quitItem = [[NSMenuItem alloc] initWithTitle:quitTitle
                                                      action:@selector(terminate:)
                                               keyEquivalent:@"q"];
    [appMenu addItem:quitItem];
    [appItem setSubmenu:appMenu];

    [quitItem release];
    [appMenu release];
    [appItem release];
    [menubar release];
}

static void mac_register_default_fonts(void) {
    if (mac_fonts_registered) return;
    mac_fonts_registered = 1;
    /* First registered font is the fallback for generic families and missing
       glyphs, so order matters. Apple Color Emoji is skipped: stb_truetype
       cannot read its sbix bitmap tables. */
    static const struct { const char *family; const char *path; } fonts[] = {
        { "Helvetica Neue", "/System/Library/Fonts/HelveticaNeue.ttc" },
        { "Helvetica", "/System/Library/Fonts/Helvetica.ttc" },
        { "Arial", "/System/Library/Fonts/Supplemental/Arial.ttf" },
        { "Georgia", "/System/Library/Fonts/Supplemental/Georgia.ttf" },
        { "Times New Roman", "/System/Library/Fonts/Supplemental/Times New Roman.ttf" },
        { "Menlo", "/System/Library/Fonts/Menlo.ttc" },
        { "Courier New", "/System/Library/Fonts/Supplemental/Courier New.ttf" },
        { "Monaco", "/System/Library/Fonts/Monaco.ttf" },
        { "SF Pro", "/System/Library/Fonts/SFNS.ttf" },
        { "Apple Symbols", "/System/Library/Fonts/Apple Symbols.ttf" },
    };
    int loaded = 0;
    for (size_t i = 0; i < sizeof(fonts) / sizeof(fonts[0]); i++) {
        if (access(fonts[i].path, R_OK) != 0) continue;
        if (hollow_font_register(fonts[i].family, fonts[i].path)) loaded++;
    }
    if (loaded > 0) hollow_font_set_stack("Helvetica Neue, Helvetica, Arial, sans-serif", 400);
}

static int mac_ensure_app(void) {
    if (mac_app_ready) return 1;
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        mac_register_default_fonts();
        mac_helpers = [[HollowHelpers alloc] init];
        [NSApp setDelegate:mac_helpers];
        mac_setup_menu();
        [NSApp finishLaunching];
        [[NSUserNotificationCenter defaultUserNotificationCenter] setDelegate:mac_helpers];
        mac_app_ready = 1;
    }
    return 1;
}

static int mac_query_theme(void) {
    const char *override = getenv("HOLLOW_THEME");
    if (override && *override) {
        if (strcasecmp(override, "dark") == 0) return 2;
        if (strcasecmp(override, "light") == 0) return 1;
    }
    if (@available(macOS 10.14, *)) {
        NSAppearance *appearance = [NSApp effectiveAppearance];
        if (appearance) {
            NSAppearanceName name = [appearance bestMatchFromAppearancesWithNames:
                @[ NSAppearanceNameAqua, NSAppearanceNameDarkAqua ]];
            if (name && [name isEqualToString:NSAppearanceNameDarkAqua]) return 2;
            return 1;
        }
    }
    NSString *style = [[NSUserDefaults standardUserDefaults] stringForKey:@"AppleInterfaceStyle"];
    if (style && [style caseInsensitiveCompare:@"Dark"] == NSOrderedSame) return 2;
    return 1;
}

static void mac_poll_theme_change(void) {
    int theme = mac_query_theme();
    if (mac_theme_last != -1 && theme != mac_theme_last) hollow_platform_push_appearance(theme);
    mac_theme_last = theme;
}

static void mac_save_window_state(void) {
    HollowWindowRecord *cur = mac_active_record();
    if (!cur) return;
    free(cur->savedCommands);
    cur->savedCommands = hollow_cmd_save(&cur->savedCommandCount);
}

static void mac_load_window_state(int index) {
    if (index >= 0 && index < mac_record_count) {
        HollowWindowRecord *next = mac_records[index];
        mac_active = index;
        mac_running = 1;
        hollow_cmd_restore(next->savedCommands, next->savedCommandCount);
        free(next->savedCommands);
        next->savedCommands = NULL;
        next->savedCommandCount = 0;
        if (next->window) {
            CGFloat s = [next->window backingScaleFactor];
            if (s > 0.01) {
                next->scale = (float)s;
                hollow_platform_set_dpi_scale(next->scale);
            }
        }
        if (next->pendingResize) {
            next->pendingResize = 0;
            hollow_platform_push_resize();
        }
        [next->view setNeedsDisplay:YES];
    } else {
        mac_active = -1;
        mac_running = 0;
        mac_next_window_id = 0;
        hollow_platform_set_dpi_scale(1.0f);
        hollow_cmd_restore(NULL, 0);
    }
}

static void mac_switch_active_window(int index) {
    if (index == mac_active) return;
    mac_save_window_state();
    mac_load_window_state(index);
}

static void mac_remove_window_record(HollowWindowRecord *rec) {
    if (!rec) return;
    int idx = -1;
    for (int i = 0; i < mac_record_count; i++) {
        if (mac_records[i] == rec) { idx = i; break; }
    }
    if (idx < 0) return;
    int was_active = (idx == mac_active);
    int already_closing = rec->closing;
    rec->closing = 1;
    hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_QUIT, rec->windowId);

    NSWindow *win = rec->window;
    HollowView *view = rec->view;
    rec->window = nil;
    rec->view = nil;
    if (win) {
        [win setDelegate:nil];
        if (!already_closing) {
            [win orderOut:nil];
            [win close];
        }
    }
    for (int i = idx; i < mac_record_count - 1; i++) mac_records[i] = mac_records[i + 1];
    mac_record_count--;
    mac_records[mac_record_count] = nil;

    [view release];
    [win release];
    [rec release];

    if (was_active) {
        mac_active = -1;
        if (mac_record_count > 0) {
            mac_load_window_state(0);
        } else {
            mac_running = 0;
            mac_next_window_id = 0;
            hollow_platform_set_dpi_scale(1.0f);
            hollow_cmd_restore(NULL, 0);
        }
    } else if (mac_active > idx) {
        mac_active--;
    }
}

static HollowWindowRecord *mac_create_window_record(int width, int height, const char *title,
                                                    int x, int y, int flags, int window_id) {
    if (mac_record_count >= HOLLOW_MAX_WINDOWS) return nil;
    if (width < 1) width = 1;
    if (height < 1) height = 1;

    HollowWindowRecord *rec = [[HollowWindowRecord alloc] init];
    if (!rec) return nil;
    rec->windowId = window_id;
    rec->title = mac_strdup(title && *title ? title : "Project Hollow");
    rec->scale = 1.0f;

    NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                              NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
    if (flags & HOLLOW_WINDOW_FRAMELESS) {
        style = NSWindowStyleMaskBorderless | NSWindowStyleMaskResizable;
    }
    NSRect contentRect = NSMakeRect(0, 0, (CGFloat)width, (CGFloat)height);
    NSWindow *win = [[NSWindow alloc] initWithContentRect:contentRect styleMask:style
                                                  backing:NSBackingStoreBuffered defer:NO];
    if (!win) {
        [rec release];
        return nil;
    }
    [win setReleasedWhenClosed:NO];
    NSString *titleStr = [NSString stringWithUTF8String:rec->title ? rec->title : "Project Hollow"];
    [win setTitle:titleStr ? titleStr : @"Project Hollow"];
    [win setBackgroundColor:[NSColor colorWithSRGBRed:24.0 / 255.0 green:24.0 / 255.0
                                                 blue:28.0 / 255.0 alpha:1.0]];
    [win setAcceptsMouseMovedEvents:YES];
    if (flags & HOLLOW_WINDOW_TOPMOST) [win setLevel:NSFloatingWindowLevel];

    HollowView *view = [[HollowView alloc] initWithFrame:contentRect];
    view->record = rec;
    [win setContentView:view];
    [view setAutoresizingMask:(NSViewWidthSizable | NSViewHeightSizable)];
    [win setDelegate:view];
    rec->window = win;
    rec->view = view;

    CGFloat scale = [win backingScaleFactor];
    if (scale > 0.01) rec->scale = (float)scale;

    if (flags & HOLLOW_WINDOW_POSITIONED) {
        NSArray *screens = [NSScreen screens];
        NSScreen *primary = [screens count] > 0 ? [screens objectAtIndex:0] : nil;
        CGFloat primaryH = primary ? primary.frame.size.height : 0.0;
        NSRect frame = [win frameRectForContentRect:contentRect];
        frame.origin.x = (CGFloat)x;
        frame.origin.y = primaryH - (CGFloat)y - frame.size.height;
        [win setFrame:frame display:NO];
    } else {
        [win center];
    }

    [win makeKeyAndOrderFront:nil];
    [win makeFirstResponder:view];
    [NSApp activateIgnoringOtherApps:YES];
    return rec;
}
/* ---------------------------------------------------------
   Client dimensions, measurement, redraw, cursor
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_create_window(int width, int height) {
    if (mac_record_count > 0) return 0;
    if (!mac_ensure_app()) return 0;
    @autoreleasepool {
        HollowWindowRecord *rec = mac_create_window_record(width, height, "Project Hollow", 0, 0, 0, 1);
        if (!rec) return 0;
        mac_next_window_id = 1;
        mac_records[mac_record_count++] = rec;
        mac_active = mac_record_count - 1;
        mac_running = 1;
        CGFloat s = [rec->window backingScaleFactor];
        hollow_platform_set_dpi_scale(s > 0.01 ? (float)s : 1.0f);
        [rec->view setNeedsDisplay:YES];
    }
    return 1;
}

HOLLOW_EXPORT int hollow_create_window_ex(int width, int height, const char *title,
                                          int x, int y, int flags) {
    int created_id = 0;
    if (mac_record_count >= HOLLOW_MAX_WINDOWS) return 0;
    if (!mac_ensure_app()) return 0;
    @autoreleasepool {
        int id = mac_next_window_id + 1;
        if (id < 1) id = 1;
        while (mac_find_id_index(id) >= 0) {
            id++;
            if (id > 100000) id = 1;
        }
        HollowWindowRecord *rec = mac_create_window_record(width, height, title, x, y, flags, id);
        if (rec) {
            mac_next_window_id = id;
            if (mac_active >= 0) mac_save_window_state();
            hollow_cmd_restore(NULL, 0);
            mac_records[mac_record_count++] = rec;
            mac_active = mac_record_count - 1;
            mac_running = 1;
            CGFloat s = [rec->window backingScaleFactor];
            hollow_platform_set_dpi_scale(s > 0.01 ? (float)s : 1.0f);
            created_id = id;
        }
    }
    return created_id;
}

HOLLOW_EXPORT int hollow_window_select(int id) {
    int idx = mac_find_id_index(id);
    if (idx < 0) {
        /* The selected window no longer exists: make poll_events() report the
           session as ended to the caller whose tick selected it. */
        mac_running = 0;
        return 0;
    }
    mac_switch_active_window(idx);
    mac_running = 1;
    return 1;
}

HOLLOW_EXPORT int hollow_window_get_id(void) {
    HollowWindowRecord *rec = mac_active_record();
    return rec ? rec->windowId : 0;
}

HOLLOW_EXPORT int hollow_window_list(int *ids, int capacity) {
    int total = mac_record_count;
    if (ids && capacity > 0) {
        int n = total < capacity ? total : capacity;
        for (int i = 0; i < n; i++) ids[i] = mac_records[i]->windowId;
    }
    return total;
}

HOLLOW_EXPORT void hollow_window_set_title(const char *title) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec || !rec->window) return;
    char *copy = mac_strdup(title ? title : "");
    if (copy) {
        free(rec->title);
        rec->title = copy;
    }
    @autoreleasepool {
        NSString *str = [NSString stringWithUTF8String:title ? title : ""];
        [rec->window setTitle:str ? str : @""];
    }
}

HOLLOW_EXPORT int hollow_window_get_title(char *buffer, int capacity) {
    HollowWindowRecord *rec = mac_active_record();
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
    HollowWindowRecord *rec = mac_active_record();
    if (!rec || !rec->window) return;
    if (width < 1) width = 1;
    if (height < 1) height = 1;
    if (rec->minWidth > 0 && width < rec->minWidth) width = rec->minWidth;
    if (rec->minHeight > 0 && height < rec->minHeight) height = rec->minHeight;
    if (rec->maxWidth > 0 && width > rec->maxWidth) width = rec->maxWidth;
    if (rec->maxHeight > 0 && height > rec->maxHeight) height = rec->maxHeight;
    @autoreleasepool {
        NSWindow *win = rec->window;
        NSRect frame = [win frame];
        NSRect content = [win contentRectForFrameRect:frame];
        NSRect wanted = NSMakeRect(content.origin.x, content.origin.y, (CGFloat)width, (CGFloat)height);
        NSRect newFrame = [win frameRectForContentRect:wanted];
        newFrame.origin.x = frame.origin.x;
        newFrame.origin.y = frame.origin.y + frame.size.height - newFrame.size.height;
        [win setFrame:newFrame display:YES];
    }
}

HOLLOW_EXPORT void hollow_window_get_size(int *width, int *height) {
    int w = 0, h = 0;
    HollowWindowRecord *rec = mac_active_record();
    if (rec && rec->window) {
        @autoreleasepool {
            NSRect bounds = [[rec->window contentView] bounds];
            w = (int)lround(bounds.size.width);
            h = (int)lround(bounds.size.height);
        }
    }
    if (width) *width = w;
    if (height) *height = h;
}

HOLLOW_EXPORT void hollow_window_set_position(int x, int y) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec || !rec->window) return;
    @autoreleasepool {
        NSWindow *win = rec->window;
        NSArray *screens = [NSScreen screens];
        NSScreen *primary = [screens count] > 0 ? [screens objectAtIndex:0] : nil;
        CGFloat primaryH = primary ? primary.frame.size.height : 0.0;
        NSRect frame = [win frame];
        frame.origin.x = (CGFloat)x;
        frame.origin.y = primaryH - (CGFloat)y - frame.size.height;
        [win setFrame:frame display:YES];
    }
}

HOLLOW_EXPORT void hollow_window_get_position(int *x, int *y) {
    int px = 0, py = 0;
    HollowWindowRecord *rec = mac_active_record();
    if (rec && rec->window) {
        @autoreleasepool {
            NSArray *screens = [NSScreen screens];
            NSScreen *primary = [screens count] > 0 ? [screens objectAtIndex:0] : nil;
            CGFloat primaryH = primary ? primary.frame.size.height : 0.0;
            NSRect frame = [rec->window frame];
            px = (int)lround(frame.origin.x);
            py = (int)lround(primaryH - (frame.origin.y + frame.size.height));
        }
    }
    if (x) *x = px;
    if (y) *y = py;
}

HOLLOW_EXPORT void hollow_window_center(void) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec || !rec->window) return;
    @autoreleasepool { [rec->window center]; }
}

HOLLOW_EXPORT void hollow_window_set_min_size(int width, int height) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec) return;
    rec->minWidth = width > 0 ? width : 0;
    rec->minHeight = height > 0 ? height : 0;
    if (!rec->window) return;
    @autoreleasepool {
        CGFloat mw = (CGFloat)(rec->minWidth > 0 ? rec->minWidth : 0);
        CGFloat mh = (CGFloat)(rec->minHeight > 0 ? rec->minHeight : 0);
        [rec->window setContentMinSize:NSMakeSize(mw, mh)];
    }
}

HOLLOW_EXPORT void hollow_window_set_max_size(int width, int height) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec) return;
    rec->maxWidth = width > 0 ? width : 0;
    rec->maxHeight = height > 0 ? height : 0;
    if (!rec->window) return;
    @autoreleasepool {
        CGFloat mw = (CGFloat)(rec->maxWidth > 0 ? rec->maxWidth : 100000);
        CGFloat mh = (CGFloat)(rec->maxHeight > 0 ? rec->maxHeight : 100000);
        [rec->window setContentMaxSize:NSMakeSize(mw, mh)];
    }
}

HOLLOW_EXPORT void hollow_window_maximize(void) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec || !rec->window) return;
    @autoreleasepool { [rec->window zoom:nil]; }
}

HOLLOW_EXPORT void hollow_window_unmaximize(void) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec || !rec->window) return;
    @autoreleasepool {
        if ([rec->window isZoomed]) [rec->window zoom:nil];
    }
}

HOLLOW_EXPORT void hollow_window_minimize(void) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec || !rec->window) return;
    @autoreleasepool { [rec->window miniaturize:nil]; }
}

HOLLOW_EXPORT void hollow_window_restore(void) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec || !rec->window) return;
    @autoreleasepool {
        NSWindow *win = rec->window;
        if ([win isZoomed]) [win zoom:nil];
        [win deminiaturize:nil];
        [win makeKeyAndOrderFront:nil];
    }
}

HOLLOW_EXPORT int hollow_window_is_maximized(void) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec || !rec->window) return 0;
    int zoomed = 0;
    @autoreleasepool { zoomed = [rec->window isZoomed] ? 1 : 0; }
    return zoomed;
}

HOLLOW_EXPORT int hollow_window_is_minimized(void) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec || !rec->window) return 0;
    int mini = 0;
    @autoreleasepool { mini = [rec->window isMiniaturized] ? 1 : 0; }
    return mini;
}

HOLLOW_EXPORT void hollow_enable_file_drop(int enabled) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec) return;
    rec->dropEnabled = enabled ? 1 : 0;
    if (!rec->view) return;
    @autoreleasepool {
        if (rec->dropEnabled) {
            if (!rec->view->dropRegistered) {
                [rec->view registerForDraggedTypes:@[ @"public.file-url" ]];
                rec->view->dropRegistered = YES;
            }
        } else if (rec->view->dropRegistered) {
            [rec->view unregisterDraggedTypes];
            rec->view->dropRegistered = NO;
        }
    }
}

/* ---------------------------------------------------------
   Event polling and fullscreen
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_poll_events(void) {
    if (!mac_app_ready) return mac_running;

    @autoreleasepool {
        for (;;) {
            NSEvent *ev = [NSApp nextEventMatchingMask:NSEventMaskAny
                                             untilDate:[NSDate distantPast]
                                                inMode:NSDefaultRunLoopMode
                                               dequeue:YES];
            if (!ev) break;
            [NSApp sendEvent:ev];
        }
        [NSApp updateWindows];
    }

    mac_poll_theme_change();

    HollowWindowRecord *rec = mac_active_record();
    if (rec) {
        mac_save_window_state();
        [rec->view setNeedsDisplay:YES];
        [rec->view displayIfNeeded];
    }
    return mac_running;
}

HOLLOW_EXPORT int hollow_is_fullscreen(void) {
    HollowWindowRecord *rec = mac_active_record();
    return rec && rec->fullscreen ? 1 : 0;
}

HOLLOW_EXPORT int hollow_set_fullscreen(int fullscreen) {
    HollowWindowRecord *rec = mac_active_record();
    if (!rec || !rec->window) return 0;
    int want = fullscreen ? 1 : 0;
    if (want == (rec->fullscreen ? 1 : 0)) return rec->fullscreen;
    @autoreleasepool {
        rec->fullscreenRequested = want;
        [rec->window toggleFullScreen:nil];
    }
    /* The native transition is asynchronous; report the requested state right
       away so the runtime can lay out its in-window fullscreen surface. */
    rec->fullscreen = want;
    return rec->fullscreen;
}

HOLLOW_EXPORT void hollow_close_window(void) {
    HollowWindowRecord *rec = mac_active_record();
    if (rec) {
        mac_remove_window_record(rec);
        return;
    }
    mac_next_window_id = 0;
    mac_running = 0;
    hollow_cmd_restore(NULL, 0);
}

/* ---------------------------------------------------------
   Client dimensions, measurement, redraw, cursor
--------------------------------------------------------- */

HOLLOW_EXPORT void hollow_get_client_size(int *w, int *h) {
    int cw = 0, ch = 0;
    HollowWindowRecord *rec = mac_active_record();
    if (rec && rec->window) {
        @autoreleasepool {
            NSRect bounds = [[rec->window contentView] bounds];
            cw = (int)lround(bounds.size.width);
            ch = (int)lround(bounds.size.height);
        }
    }
    if (w) *w = cw;
    if (h) *h = ch;
}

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

HOLLOW_EXPORT int hollow_measure_text(const char *text, int font_size) {
    if (!text) return 0;
    float scale = hollow_platform_get_dpi_scale();
    if (scale <= 0.01f) scale = 1.0f;
    int px = (int)(font_size * scale + 0.5f);
    if (px <= 0) px = 1;
    if (hollow_font_available()) {
        int width_px = hollow_font_measure(text, px, hollow_font_get_weight(), hollow_font_get_stack());
        return (int)((float)width_px / scale + 0.5f);
    }
    @autoreleasepool {
        NSString *str = [NSString stringWithUTF8String:text];
        if (!str) return 0;
        NSDictionary *attrs = @{ NSFontAttributeName: [NSFont systemFontOfSize:(CGFloat)font_size] };
        NSSize size = [str sizeWithAttributes:attrs];
        return (int)lround(size.width);
    }
}

HOLLOW_EXPORT void hollow_request_redraw(void) {
    /* Rendering happens in hollow_poll_events on every tick. */
    HollowWindowRecord *rec = mac_active_record();
    if (rec && rec->view) [rec->view setNeedsDisplay:YES];
}

HOLLOW_EXPORT void hollow_request_redraw_rect(int x, int y, int w, int h) {
    (void)x; (void)y; (void)w; (void)h;
    HollowWindowRecord *rec = mac_active_record();
    if (rec && rec->view) [rec->view setNeedsDisplay:YES];
}

HOLLOW_EXPORT int hollow_get_refresh_rate(void) {
    int hz = 0;
    @autoreleasepool {
        NSScreen *screen = nil;
        HollowWindowRecord *rec = mac_active_record();
        if (rec && rec->window) screen = [rec->window screen];
        if (!screen) screen = [NSScreen mainScreen];
        if (screen) {
            if (@available(macOS 12.0, *)) {
                hz = (int)lround([screen maximumFramesPerSecond]);
            }
        }
    }
    return hz > 0 ? hz : 60;
}

HOLLOW_EXPORT void hollow_set_cursor(int type) {
    if (type < 0 || type > 6) type = HOLLOW_CURSOR_ARROW;
    if (hollow_platform_get_cursor_type() == type) return;
    hollow_platform_set_cursor_type(type);
    @autoreleasepool {
        NSCursor *cursor = [NSCursor arrowCursor];
        switch (type) {
            case HOLLOW_CURSOR_HAND: cursor = [NSCursor pointingHandCursor]; break;
            case HOLLOW_CURSOR_IBEAM: cursor = [NSCursor IBeamCursor]; break;
            case HOLLOW_CURSOR_SIZENS: cursor = [NSCursor resizeUpDownCursor]; break;
            case HOLLOW_CURSOR_SIZEWE: cursor = [NSCursor resizeLeftRightCursor]; break;
            case HOLLOW_CURSOR_WAIT: cursor = [NSCursor arrowCursor]; break;
            case HOLLOW_CURSOR_CROSS: cursor = [NSCursor crosshairCursor]; break;
            default: cursor = [NSCursor arrowCursor]; break;
        }
        [cursor set];
    }
}

/* ---------------------------------------------------------
   Clipboard (text + PNG/RGBA image)
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_clipboard_set_text(const char *text) {
    if (!text) return 0;
    int ok = 0;
    @autoreleasepool {
        NSPasteboard *pb = [NSPasteboard generalPasteboard];
        NSString *str = [NSString stringWithUTF8String:text];
        if (pb && str) {
            [pb clearContents];
            ok = [pb setString:str forType:NSPasteboardTypeString] ? 1 : 0;
        }
    }
    return ok;
}

HOLLOW_EXPORT int hollow_clipboard_get_text(char *buffer, int capacity) {
    int required = 0;
    @autoreleasepool {
        NSPasteboard *pb = [NSPasteboard generalPasteboard];
        if (!pb) return 0;
        NSString *str = [pb stringForType:NSPasteboardTypeString];
        if (!str || [str length] == 0) return 0;
        const char *utf8 = [str UTF8String];
        if (!utf8) return 0;
        int len = (int)strlen(utf8);
        required = len + 1;
        if (buffer && capacity > 0) {
            int copy = len < capacity - 1 ? len : capacity - 1;
            if (copy > 0) memcpy(buffer, utf8, (size_t)copy);
            buffer[copy] = '\0';
        }
    }
    return required;
}

HOLLOW_EXPORT int hollow_clipboard_get_image(int *width, int *height, char *buffer, int capacity) {
    if (width) *width = 0;
    if (height) *height = 0;
    if (capacity < 0) capacity = 0;
    int required = 0;
    @autoreleasepool {
        NSPasteboard *pb = [NSPasteboard generalPasteboard];
        if (!pb) return 0;
        NSData *png = [pb dataForType:NSPasteboardTypePNG];
        if (!png || [png length] == 0) {
            NSData *tiff = [pb dataForType:NSPasteboardTypeTIFF];
            if (tiff && [tiff length] > 0) {
                NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:tiff];
                if (rep) png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            }
        }
        if (!png || [png length] == 0) return 0;
        int cw = 0, ch = 0, comp = 0;
        unsigned char *rgba = stbi_load_from_memory((const unsigned char *)[png bytes],
            (int)[png length], &cw, &ch, &comp, 4);
        if (!rgba || cw <= 0 || ch <= 0) {
            if (rgba) stbi_image_free(rgba);
            return 0;
        }
        long long bytes = (long long)cw * (long long)ch * 4;
        if (bytes > 0 && bytes <= 0x7fffffffLL) {
            required = (int)bytes;
            if (width) *width = cw;
            if (height) *height = ch;
            if (buffer && capacity >= required)
                memcpy(buffer, rgba, (size_t)required);
        }
        stbi_image_free(rgba);
    }
    return required;
}

HOLLOW_EXPORT int hollow_clipboard_set_image(int width, int height, const void *rgba) {
    if (width <= 0 || height <= 0 || !rgba) return 0;
    int ok = 0;
    @autoreleasepool {
        NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:NULL
                          pixelsWide:width
                          pixelsHigh:height
                       bitsPerSample:8
                     samplesPerPixel:4
                            hasAlpha:YES
                            isPlanar:NO
                      colorSpaceName:NSCalibratedRGBColorSpace
                         bytesPerRow:width * 4
                        bitsPerPixel:32];
        if (!rep) return 0;
        unsigned char *dst = [rep bitmapData];
        if (dst) {
            /* The app supplies non-premultiplied RGBA; NSBitmapImageRep expects
               premultiplied alpha, so premultiply while copying. */
            const unsigned char *src = (const unsigned char *)rgba;
            size_t pixels = (size_t)width * (size_t)height;
            for (size_t i = 0; i < pixels; i++) {
                unsigned int r = src[i * 4], g = src[i * 4 + 1], b = src[i * 4 + 2], a = src[i * 4 + 3];
                dst[i * 4]     = (unsigned char)((r * a + 127) / 255);
                dst[i * 4 + 1] = (unsigned char)((g * a + 127) / 255);
                dst[i * 4 + 2] = (unsigned char)((b * a + 127) / 255);
                dst[i * 4 + 3] = (unsigned char)a;
            }
            NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if (png && [png length] > 0) {
                NSPasteboard *pb = [NSPasteboard generalPasteboard];
                if (pb) {
                    [pb clearContents];
                    ok = [pb setData:png forType:NSPasteboardTypePNG] ? 1 : 0;
                }
            }
        }
        [rep release];
    }
    return ok;
}

/* ---------------------------------------------------------
   File dialogs, notifications, tray
--------------------------------------------------------- */

static NSArray *mac_parse_extensions(const char *filters) {
    NSMutableArray *exts = [NSMutableArray array];
    if (!filters || !*filters) return exts;
    /* "Label|*.ext;*.ext|Label2|*.*" -> extension list from every pattern. */
    const char *p = filters;
    while (*p) {
        const char *bar = strchr(p, '|');
        if (!bar) break;
        const char *pattern = bar + 1;
        const char *next = strchr(pattern, '|');
        size_t plen = next ? (size_t)(next - pattern) : strlen(pattern);
        char buf[1024];
        if (plen >= sizeof(buf)) plen = sizeof(buf) - 1;
        memcpy(buf, pattern, plen);
        buf[plen] = '\0';
        char *save = NULL;
        for (char *tok = strtok_r(buf, ";", &save); tok; tok = strtok_r(NULL, ";", &save)) {
            while (*tok == ' ' || *tok == '\t') tok++;
            char *end = tok + strlen(tok);
            while (end > tok && (end[-1] == ' ' || end[-1] == '\t')) end--;
            *end = '\0';
            if (tok[0] == '*' && (tok[1] == '\0' || strcmp(tok, "*.*") == 0)) {
                /* Wildcard "all files": no extension restriction. */
                return nil;
            }
            if (tok[0] == '*' && tok[1] == '.' && tok[2]) {
                NSString *ext = [NSString stringWithUTF8String:tok + 2];
                if (ext && [ext length] > 0) [exts addObject:ext];
            }
        }
        p = next ? next : pattern + plen;
        if (!next) break;
    }
    return exts;
}

static void mac_apply_filters(NSSavePanel *panel, const char *filters) {
    NSArray *exts = mac_parse_extensions(filters);
    if (exts && [exts count] > 0) {
        [panel setAllowedFileTypes:exts];
        [panel setAllowsOtherFileTypes:YES];
    }
}

HOLLOW_EXPORT int hollow_open_file_dialog(char *buffer, int capacity, const char *title, const char *filters) {
    if (buffer && capacity > 0) buffer[0] = '\0';
    int ok = 0;
    @autoreleasepool {
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        if (!panel) return 0;
        [panel setCanChooseFiles:YES];
        [panel setCanChooseDirectories:NO];
        [panel setAllowsMultipleSelection:NO];
        [panel setCanCreateDirectories:YES];
        if (title && *title) {
            NSString *t = [NSString stringWithUTF8String:title];
            if (t) [panel setTitle:t];
        }
        mac_apply_filters(panel, filters);
        if ([panel runModal] == NSModalResponseOK) {
            NSURL *url = [panel URL];
            const char *path = url ? [[url path] fileSystemRepresentation] : NULL;
            if (path && *path) {
                int len = (int)strlen(path);
                if (buffer && capacity > 0) {
                    int copy = len < capacity - 1 ? len : capacity - 1;
                    memcpy(buffer, path, (size_t)copy);
                    buffer[copy] = '\0';
                }
                ok = 1;
            }
        }
    }
    return ok;
}

HOLLOW_EXPORT int hollow_save_file_dialog(char *buffer, int capacity, const char *title,
                                          const char *default_name, const char *filters) {
    if (buffer && capacity > 0) buffer[0] = '\0';
    int ok = 0;
    @autoreleasepool {
        NSSavePanel *panel = [NSSavePanel savePanel];
        if (!panel) return 0;
        [panel setCanCreateDirectories:YES];
        if (title && *title) {
            NSString *t = [NSString stringWithUTF8String:title];
            if (t) [panel setTitle:t];
        }
        if (default_name && *default_name) {
            NSString *n = [NSString stringWithUTF8String:default_name];
            if (n) [panel setNameFieldStringValue:n];
        }
        mac_apply_filters(panel, filters);
        if ([panel runModal] == NSModalResponseOK) {
            NSURL *url = [panel URL];
            const char *path = url ? [[url path] fileSystemRepresentation] : NULL;
            if (path && *path) {
                int len = (int)strlen(path);
                if (buffer && capacity > 0) {
                    int copy = len < capacity - 1 ? len : capacity - 1;
                    memcpy(buffer, path, (size_t)copy);
                    buffer[copy] = '\0';
                }
                ok = 1;
            }
        }
    }
    return ok;
}

HOLLOW_EXPORT int hollow_pick_folder(char *buffer, int capacity) {
    if (buffer && capacity > 0) buffer[0] = '\0';
    int ok = 0;
    @autoreleasepool {
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        if (!panel) return 0;
        [panel setCanChooseFiles:NO];
        [panel setCanChooseDirectories:YES];
        [panel setAllowsMultipleSelection:NO];
        [panel setCanCreateDirectories:YES];
        [panel setTitle:@"Choose Folder"];
        if ([panel runModal] == NSModalResponseOK) {
            NSURL *url = [panel URL];
            const char *path = url ? [[url path] fileSystemRepresentation] : NULL;
            if (path && *path) {
                int len = (int)strlen(path);
                if (buffer && capacity > 0) {
                    int copy = len < capacity - 1 ? len : capacity - 1;
                    memcpy(buffer, path, (size_t)copy);
                    buffer[copy] = '\0';
                }
                ok = 1;
            }
        }
    }
    return ok;
}

HOLLOW_EXPORT int hollow_pick_file_async(int mode, const char *title, const char *filters, const char *default_name) {
    if (mode < 0 || mode > 2) return 0;
    mac_pick_request_id++;
    if (mac_pick_request_id <= 0) mac_pick_request_id = 1;
    int request_id = mac_pick_request_id;

    @autoreleasepool {
        NSSavePanel *panel = nil;
        if (mode == 1) {
            panel = [NSSavePanel savePanel];
        } else {
            NSOpenPanel *open = [NSOpenPanel openPanel];
            [open setCanChooseFiles:(mode == 0) ? YES : NO];
            [open setCanChooseDirectories:(mode == 2) ? YES : NO];
            [open setAllowsMultipleSelection:NO];
            [open setCanCreateDirectories:YES];
            panel = open;
        }
        if (!panel) {
            hollow_platform_push_pick_result(0, "");
            return request_id;
        }
        if (title && *title) {
            NSString *t = [NSString stringWithUTF8String:title];
            if (t) [panel setTitle:t];
        }
        if (mode == 1) {
            [panel setCanCreateDirectories:YES];
            if (default_name && *default_name) {
                NSString *n = [NSString stringWithUTF8String:default_name];
                if (n) [panel setNameFieldStringValue:n];
            }
        }
        mac_apply_filters(panel, filters);
        [panel retain];

        HollowWindowRecord *rec = mac_active_record();
        NSWindow *win = rec ? rec->window : nil;
        if (win) {
            [panel beginSheetModalForWindow:win completionHandler:^(NSModalResponse result) {
                char pathbuf[4096];
                pathbuf[0] = '\0';
                int ok = 0;
                if (result == NSModalResponseOK) {
                    NSURL *url = [panel URL];
                    const char *path = url ? [[url path] fileSystemRepresentation] : NULL;
                    if (path && *path) {
                        snprintf(pathbuf, sizeof(pathbuf), "%s", path);
                        ok = 1;
                    }
                }
                hollow_platform_push_pick_result(ok, pathbuf);
                [panel release];
            }];
        } else {
            NSModalResponse result = [panel runModal];
            char pathbuf[4096];
            pathbuf[0] = '\0';
            int ok = 0;
            if (result == NSModalResponseOK) {
                NSURL *url = [panel URL];
                const char *path = url ? [[url path] fileSystemRepresentation] : NULL;
                if (path && *path) {
                    snprintf(pathbuf, sizeof(pathbuf), "%s", path);
                    ok = 1;
                }
            }
            [panel release];
            hollow_platform_push_pick_result(ok, pathbuf);
        }
    }
    return request_id;
}

HOLLOW_EXPORT int hollow_notify(const char *title, const char *body) {
    @autoreleasepool {
        NSUserNotification *note = [[NSUserNotification alloc] init];
        if (!note) return 0;
        NSString *t = [NSString stringWithUTF8String:title ? title : ""];
        NSString *b = [NSString stringWithUTF8String:body ? body : ""];
        [note setTitle:t ? t : @""];
        [note setInformativeText:b ? b : @""];
        [[NSUserNotificationCenter defaultUserNotificationCenter] deliverNotification:note];
        [note release];
    }
    return 1;
}

HOLLOW_EXPORT int hollow_tray_show(const char *tooltip, const char *icon_path) {
    @autoreleasepool {
        if (mac_tray_item) {
            if (tooltip && *tooltip) {
                NSString *t = [NSString stringWithUTF8String:tooltip];
                if (t) [[mac_tray_item button] setToolTip:t];
            }
            return 1;
        }
        NSStatusBar *bar = [NSStatusBar systemStatusBar];
        if (!bar) return 0;
        NSStatusItem *item = [[bar statusItemWithLength:NSSquareStatusItemLength] retain];
        if (!item) return 0;
        NSStatusBarButton *button = [item button];
        NSImage *image = nil;
        if (icon_path && *icon_path) {
            NSString *path = [NSString stringWithUTF8String:icon_path];
            if (path) image = [[NSImage alloc] initWithContentsOfFile:path];
            if (image) {
                [image setSize:NSMakeSize(18.0, 18.0)];
                [image setTemplate:NO];
            }
        }
        if (!image) {
            if (@available(macOS 11.0, *)) {
                image = [[NSImage imageWithSystemSymbolName:@"circle.fill" accessibilityDescription:nil] retain];
                if (image) {
                    [image setSize:NSMakeSize(16.0, 16.0)];
                    [image setTemplate:YES];
                }
            }
        }
        if (!image) {
            image = [[NSImage imageNamed:NSImageNameApplicationIcon] retain];
            if (image) [image setSize:NSMakeSize(18.0, 18.0)];
        }
        if (image && button) {
            [button setImage:image];
            [image release];
        }
        if (button) {
            if (tooltip && *tooltip) {
                NSString *t = [NSString stringWithUTF8String:tooltip];
                if (t) [button setToolTip:t];
            }
            [button setTarget:mac_helpers];
            [button setAction:@selector(trayClicked:)];
            [button sendActionOn:(NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown)];
        }
        mac_tray_item = item;
    }
    return 1;
}

HOLLOW_EXPORT void hollow_tray_hide(void) {
    if (!mac_tray_item) return;
    @autoreleasepool {
        [[NSStatusBar systemStatusBar] removeStatusItem:mac_tray_item];
        [mac_tray_item release];
        mac_tray_item = nil;
    }
}

HOLLOW_EXPORT int hollow_tray_get_event(void) {
    if (mac_tray_count <= 0) return 0;
    int event = mac_tray_events[mac_tray_head];
    mac_tray_head = (mac_tray_head + 1) % MAC_TRAY_QUEUE;
    mac_tray_count--;
    return event;
}

/* ---------------------------------------------------------
   OS theme, monitors and native modules
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_get_system_theme(void) {
    int theme = 1;
    @autoreleasepool { theme = mac_query_theme(); }
    return theme;
}

HOLLOW_EXPORT int hollow_set_soft_keyboard(int visible) { (void)visible; return 0; }
HOLLOW_EXPORT int hollow_set_back_handler(int enabled) { (void)enabled; return 0; }

typedef struct MacJsonBuf { char *data; size_t len; size_t cap; } MacJsonBuf;

static void mac_json_reserve(MacJsonBuf *b, size_t extra) {
    if (b->len + extra + 1 <= b->cap) return;
    size_t next = b->cap ? b->cap * 2 : 256;
    while (next < b->len + extra + 1) next *= 2;
    char *grown = (char *)realloc(b->data, next);
    if (!grown) return;
    b->data = grown;
    b->cap = next;
}

static void mac_json_append(MacJsonBuf *b, const char *text) {
    if (!text) return;
    size_t n = strlen(text);
    mac_json_reserve(b, n);
    if (b->len + n + 1 > b->cap) return;
    memcpy(b->data + b->len, text, n);
    b->len += n;
    b->data[b->len] = '\0';
}

static void mac_json_append_escaped(MacJsonBuf *b, const char *text) {
    mac_json_append(b, "\"");
    for (const unsigned char *p = (const unsigned char *)(text ? text : ""); *p; p++) {
        if (*p == '"' || *p == '\\') {
            char pair[3] = { '\\', (char)*p, 0 };
            mac_json_append(b, pair);
        } else if (*p < 0x20) {
            char esc[8];
            snprintf(esc, sizeof(esc), "\\u%04x", *p);
            mac_json_append(b, esc);
        } else {
            char ch[2] = { (char)*p, 0 };
            mac_json_append(b, ch);
        }
    }
    mac_json_append(b, "\"");
}

static void mac_append_monitor(MacJsonBuf *b, const char *name, int x, int y, int w, int h,
                               int wx, int wy, int ww, int wh, double scale, int primary) {
    char part[512];
    if (b->len > 2) mac_json_append(b, ",");
    mac_json_append(b, "{\"name\":");
    mac_json_append_escaped(b, name);
    snprintf(part, sizeof(part),
        ",\"x\":%d,\"y\":%d,\"width\":%d,\"height\":%d,\"workX\":%d,\"workY\":%d,"
        "\"workWidth\":%d,\"workHeight\":%d,\"scale\":%.3f,\"primary\":%s}",
        x, y, w, h, wx, wy, ww, wh, scale, primary ? "true" : "false");
    mac_json_append(b, part);
}

HOLLOW_EXPORT int hollow_list_monitors(char *buffer, int capacity) {
    MacJsonBuf b;
    memset(&b, 0, sizeof(b));
    mac_json_append(&b, "[");
    int count = 0;

    @autoreleasepool {
        NSArray *screens = [NSScreen screens];
        NSUInteger n = screens ? [screens count] : 0;
        if (n > 0) {
            NSScreen *primary = [screens objectAtIndex:0];
            CGFloat primaryH = primary.frame.size.height;
            for (NSUInteger i = 0; i < n; i++) {
                NSScreen *screen = [screens objectAtIndex:i];
                NSRect frame = screen.frame;
                NSRect visible = screen.visibleFrame;
                int x = (int)lround(frame.origin.x);
                int y = (int)lround(primaryH - (frame.origin.y + frame.size.height));
                int w = (int)lround(frame.size.width);
                int h = (int)lround(frame.size.height);
                int wx = (int)lround(visible.origin.x);
                int wy = (int)lround(primaryH - (visible.origin.y + visible.size.height));
                int ww = (int)lround(visible.size.width);
                int wh = (int)lround(visible.size.height);
                double scale = (double)screen.backingScaleFactor;
                if (scale <= 0.01) scale = 1.0;
                char name[256];
                snprintf(name, sizeof(name), "Monitor %lu", (unsigned long)(i + 1));
                if (@available(macOS 10.15, *)) {
                    NSString *localized = [screen localizedName];
                    if (localized && [localized length] > 0) {
                        const char *utf8 = [localized UTF8String];
                        if (utf8 && *utf8) snprintf(name, sizeof(name), "%s", utf8);
                    }
                }
                mac_append_monitor(&b, name, x, y, w, h, wx, wy, ww, wh, scale, i == 0 ? 1 : 0);
                count++;
            }
        }
    }

    if (count == 0) {
        mac_append_monitor(&b, "Primary", 0, 0, 1920, 1080, 0, 0, 1920, 1080, 1.0, 1);
    }
    mac_json_append(&b, "]");

    const char *json = b.data ? b.data : "[]";
    int required = (int)strlen(json) + 1;
    if (buffer && capacity >= required && capacity > 0) memcpy(buffer, json, (size_t)required);
    else if (buffer && capacity > 0) buffer[0] = '\0';
    free(b.data);
    return required;
}

#define MAC_MAX_NATIVE_MODULES 32
typedef const char *(*MacPluginInvoke)(const char *, const char *);
typedef void (*MacPluginDispose)(void);
typedef struct MacNativeModule {
    void *library;
    MacPluginInvoke invoke;
    MacPluginDispose dispose;
    char *name;
} MacNativeModule;
static MacNativeModule mac_modules[MAC_MAX_NATIVE_MODULES];

HOLLOW_EXPORT int hollow_native_module_load(const char *path, const char *name) {
    const char *source = (path && *path) ? path : name;
    if (!source || !*source) return 0;
    void *lib = dlopen(source, RTLD_NOW | RTLD_LOCAL);
    if (!lib) return 0;
    MacPluginInvoke invoke = (MacPluginInvoke)(void *)dlsym(lib, "hollow_plugin_invoke");
    if (!invoke) {
        dlclose(lib);
        return 0;
    }
    MacPluginDispose dispose = (MacPluginDispose)(void *)dlsym(lib, "hollow_plugin_dispose");
    for (int i = 0; i < MAC_MAX_NATIVE_MODULES; i++) {
        if (!mac_modules[i].library) {
            mac_modules[i].library = lib;
            mac_modules[i].invoke = invoke;
            mac_modules[i].dispose = dispose;
            mac_modules[i].name = mac_strdup(name && *name ? name : source);
            return i + 1;
        }
    }
    dlclose(lib);
    return 0;
}

HOLLOW_EXPORT int hollow_native_module_call(int handle, const char *method, const char *args_json,
                                            char *buffer, int capacity) {
    if (handle <= 0 || handle > MAC_MAX_NATIVE_MODULES) return 0;
    MacNativeModule *mod = &mac_modules[handle - 1];
    if (!mod->library || !mod->invoke) return 0;
    const char *result = mod->invoke(method ? method : "", args_json ? args_json : "{}");
    const char *text = result ? result : "null";
    int required = (int)strlen(text) + 1;
    if (buffer && capacity >= required && capacity > 0) memcpy(buffer, text, (size_t)required);
    else if (buffer && capacity > 0) buffer[0] = '\0';
    return required;
}

HOLLOW_EXPORT void hollow_native_module_unload(int handle) {
    if (handle <= 0 || handle > MAC_MAX_NATIVE_MODULES) return;
    MacNativeModule *mod = &mac_modules[handle - 1];
    if (!mod->library) return;
    if (mod->dispose) mod->dispose();
    dlclose(mod->library);
    free(mod->name);
    memset(mod, 0, sizeof(*mod));
}

/* ---------------------------------------------------------
   Media playback stubs (no native macOS media engine yet)
--------------------------------------------------------- */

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
   Accessibility: macOS reads the system text scale/contrast (AppKit is
   available, but no NSAccessibility provider is wired yet). The tree is
   accepted and announcements are acknowledged; hollow_a11y_poll_action is
   shared from hollow_core.c.
--------------------------------------------------------- */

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
    int high = 0;
    @autoreleasepool {
        NSWorkspace *workspace = [NSWorkspace sharedWorkspace];
        if ([workspace respondsToSelector:@selector(accessibilityDisplayShouldIncreaseContrast)] &&
            [workspace accessibilityDisplayShouldIncreaseContrast]) {
            high = 1;
        }
    }
    return high;
}

HOLLOW_EXPORT int hollow_a11y_set_tree(const char *tree) {
    return (tree && *tree) ? 1 : 0;
}

HOLLOW_EXPORT int hollow_a11y_announce(const char *text, int priority) {
    (void)priority;
    return (text && *text) ? 1 : 0;
}