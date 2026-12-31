/*
 * hollow_font.c - shared desktop/Android font engine.
 *
 * Included by hollow_core.c so every backend (and the test stub) gets the
 * same font registry, fallback stack, measurement and rasterizer. Uses the
 * public-domain stb_truetype.h and stb_image.h vendored next to this file.
 *
 * Supported glyph sources:
 *   - TrueType/OpenType outlines (stb_truetype), including OpenType CFF? no:
 *     stb_truetype handles TrueType glyf outlines only.
 *   - COLR v0 + CPAL layered color glyphs (Segoe UI Emoji and similar).
 *   - CBDT/CBLC PNG bitmap strikes (Noto Color Emoji), decoded via stb_image.
 *
 * Font stacks are comma-separated CSS families. Registered families win;
 * generic families (sans-serif, serif, monospace, emoji, system-ui) expand to
 * platform defaults, and every codepoint falls back through the stack and
 * then all loaded fonts if its primary font lacks a glyph.
 */
#ifndef HOLLOW_FONT_C
#define HOLLOW_FONT_C

#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define STB_TRUETYPE_IMPLEMENTATION
#include "stb_truetype.h"
#define STB_IMAGE_IMPLEMENTATION
#include "stb_image.h"

#ifndef HOLLOW_FONT_MAX_FONTS
#define HOLLOW_FONT_MAX_FONTS 64
#endif
#define HOLLOW_FONT_FAMILY 64
#define HOLLOW_FONT_PATH 1024

typedef struct HollowFont {
    char family[HOLLOW_FONT_FAMILY];
    int weight;
    unsigned char *data;
    size_t size;
    stbtt_fontinfo info;
    int ok;
    int is_emoji;
    const unsigned char *colr;
    uint32_t colr_len;
    const unsigned char *cpal;
    uint32_t cpal_len;
    const unsigned char *cblc;
    uint32_t cblc_len;
    const unsigned char *cbdt;
    uint32_t cbdt_len;
} HollowFont;

static HollowFont hf_fonts[HOLLOW_FONT_MAX_FONTS];
static int hf_font_count = 0;
static int hf_defaults_loaded = 0;
static char hf_stack[512] = "";
static int hf_weight = 400;

static uint16_t hf_u16(const unsigned char *p) { return (uint16_t)((p[0] << 8) | p[1]); }
static uint32_t hf_u32(const unsigned char *p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}
static int hf_ci_equal(const char *a, const char *b) {
    while (*a && *b) {
        int ca = (unsigned char)*a, cb = (unsigned char)*b;
        if (ca >= 'A' && ca <= 'Z') ca += 32;
        if (cb >= 'A' && cb <= 'Z') cb += 32;
        if (ca != cb) return 0;
        a++; b++;
    }
    return *a == 0 && *b == 0;
}
static void hf_copy(char *dst, size_t cap, const char *src) {
    if (!cap) return;
    if (!src) { dst[0] = 0; return; }
    size_t n = strlen(src);
    if (n >= cap) n = cap - 1;
    memcpy(dst, src, n);
    dst[n] = 0;
}

static const unsigned char *hf_find_table(const unsigned char *data, size_t size, const char *tag, uint32_t *out_len) {
    if (!data || size < 12) return NULL;
    uint16_t count = hf_u16(data + 4);
    if (12 + (size_t)count * 16 > size) return NULL;
    for (uint16_t i = 0; i < count; i++) {
        const unsigned char *rec = data + 12 + (size_t)i * 16;
        if (memcmp(rec, tag, 4) == 0) {
            uint32_t offset = hf_u32(rec + 8);
            uint32_t length = hf_u32(rec + 12);
            if (offset > size) return NULL;
            if (offset + length > size) length = (uint32_t)(size - offset);
            if (out_len) *out_len = length;
            return data + offset;
        }
    }
    return NULL;
}

static int hf_font_supports_color(const HollowFont *f) {
    return f->colr || (f->cblc && f->cbdt);
}

static void hf_free_font(HollowFont *f) {
    if (!f) return;
    free(f->data);
    memset(f, 0, sizeof(*f));
}

static int hf_add_font(const char *family, const char *path, int weight) {
    if (!family || !*family || !path || !*path) return 0;
    FILE *file = fopen(path, "rb");
    if (!file) return 0;
    if (fseek(file, 0, SEEK_END) != 0) { fclose(file); return 0; }
    long length = ftell(file);
    if (length <= 0 || length > 64L * 1024L * 1024L) { fclose(file); return 0; }
    rewind(file);
    unsigned char *data = (unsigned char *)malloc((size_t)length);
    if (!data) { fclose(file); return 0; }
    size_t got = fread(data, 1, (size_t)length, file);
    fclose(file);
    if (got != (size_t)length) { free(data); return 0; }

    /* Reject files stb_truetype cannot initialize (only sfnt TrueType/CFF;
       bitmap-only emoji fonts still carry cmap/head/hhea/maxp/hmtx tables and
       initialize fine in stb_truetype). */
    stbtt_fontinfo info;
    if (!stbtt_InitFont(&info, data, stbtt_GetFontOffsetForIndex(data, 0))) {
        free(data);
        return 0;
    }

    /* Replace an existing registration with the same family and weight. */
    for (int i = 0; i < hf_font_count; i++) {
        if (hf_fonts[i].weight == weight && hf_fonts[i].family[0] && hf_ci_equal(hf_fonts[i].family, family)) {
            hf_free_font(&hf_fonts[i]);
            hf_copy(hf_fonts[i].family, sizeof(hf_fonts[i].family), family);
            hf_fonts[i].weight = weight;
            hf_fonts[i].data = data;
            hf_fonts[i].size = got;
            hf_fonts[i].info = info;
            hf_fonts[i].ok = 1;
            goto setup_tables;
        }
    }
    if (hf_font_count >= HOLLOW_FONT_MAX_FONTS) { free(data); return 0; }
    HollowFont *f = &hf_fonts[hf_font_count++];
    memset(f, 0, sizeof(*f));
    hf_copy(f->family, sizeof(f->family), family);
    f->weight = weight;
    f->data = data;
    f->size = got;
    f->info = info;
    f->ok = 1;

setup_tables:;
    HollowFont *nf = NULL;
    for (int i = 0; i < hf_font_count; i++) {
        if (hf_fonts[i].data == data) { nf = &hf_fonts[i]; break; }
    }
    if (!nf) return 0;
    nf->colr = hf_find_table(data, got, "COLR", &nf->colr_len);
    nf->cpal = hf_find_table(data, got, "CPAL", &nf->cpal_len);
    if (!nf->cpal) nf->colr = NULL;
    nf->cblc = hf_find_table(data, got, "CBLC", &nf->cblc_len);
    nf->cbdt = hf_find_table(data, got, "CBDT", &nf->cbdt_len);
    if (!nf->cblc || !nf->cbdt) { nf->cblc = NULL; nf->cbdt = NULL; }
    nf->is_emoji = hf_font_supports_color(nf) || strstr(nf->family, "Emoji") != NULL || strstr(nf->family, "emoji") != NULL;
    return 1;
}

static void hf_try_default(const char *family, const char *path, int weight) {
    if (!path || !*path) return;
    /* Skip silently when the platform file is absent. */
    FILE *file = fopen(path, "rb");
    if (!file) return;
    fclose(file);
    hf_add_font(family, path, weight);
}

#if defined(_WIN32)
static const char *hf_env(const char *name) {
    const char *value = getenv(name);
    return value && *value ? value : NULL;
}
#endif

static void hf_load_defaults(void) {
    if (hf_defaults_loaded) return;
    hf_defaults_loaded = 1;
#if defined(_WIN32)
    const char *windir = hf_env("WINDIR");
    if (!windir) windir = "C:\\Windows";
    char p[HOLLOW_FONT_PATH];
#define HF_WIN(file) (snprintf(p, sizeof(p), "%s\\Fonts\\%s", windir, file), p)
    hf_try_default("Segoe UI", HF_WIN("segoeui.ttf"), 400);
    hf_try_default("Segoe UI", HF_WIN("segoeuib.ttf"), 700);
    hf_try_default("Segoe UI Symbol", HF_WIN("seguisym.ttf"), 400);
    hf_try_default("Segoe UI Emoji", HF_WIN("seguiemj.ttf"), 400);
    hf_try_default("Consolas", HF_WIN("consola.ttf"), 400);
    hf_try_default("Consolas", HF_WIN("consolab.ttf"), 700);
    hf_try_default("Georgia", HF_WIN("georgia.ttf"), 400);
    hf_try_default("Arial", HF_WIN("arial.ttf"), 400);
    hf_try_default("Arial", HF_WIN("arialbd.ttf"), 700);
#undef HF_WIN
#elif defined(__ANDROID__)
    hf_try_default("Roboto", "/system/fonts/Roboto-Regular.ttf", 400);
    hf_try_default("Roboto", "/system/fonts/Roboto-Bold.ttf", 700);
    hf_try_default("Roboto", "/system/fonts/Roboto-Medium.ttf", 500);
    hf_try_default("Noto Sans", "/system/fonts/NotoSans-Regular.ttf", 400);
    hf_try_default("Noto Sans", "/system/fonts/NotoSans-Bold.ttf", 700);
    hf_try_default("Noto Sans Symbols", "/system/fonts/NotoSansSymbols-Regular.ttf", 400);
    hf_try_default("Noto Sans Symbols 2", "/system/fonts/NotoSansSymbols2-Regular.ttf", 400);
    hf_try_default("Noto Color Emoji", "/system/fonts/NotoColorEmoji.ttf", 400);
    hf_try_default("Roboto Mono", "/system/fonts/RobotoMono-Regular.ttf", 400);
    hf_try_default("Droid Sans Fallback", "/system/fonts/DroidSansFallback.ttf", 400);
#else
    static const struct { const char *path; const char *family; int weight; } candidates[] = {
        { "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "DejaVu Sans", 400 },
        { "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", "Liberation Sans", 400 },
        { "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf", "Liberation Sans", 400 },
        { "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf", "Noto Sans", 400 },
        { "/usr/share/fonts/TTF/DejaVuSans.ttf", "DejaVu Sans", 400 },
        { "/usr/share/fonts/dejavu/DejaVuSans.ttf", "DejaVu Sans", 400 },
        { "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "DejaVu Sans", 700 },
        { "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf", "Liberation Sans", 700 },
        { "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf", "Liberation Sans", 700 },
        { "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf", "Noto Sans", 700 },
        { "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf", "DejaVu Sans", 700 },
        { "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", "DejaVu Sans Mono", 400 },
        { "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf", "Liberation Mono", 400 },
        { "/usr/share/fonts/truetype/noto/NotoSansMono-Regular.ttf", "Noto Sans Mono", 400 },
        { "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", "DejaVu Serif", 400 },
        { "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf", "Liberation Serif", 400 },
        { "/usr/share/fonts/truetype/noto/NotoSerif-Regular.ttf", "Noto Serif", 400 },
        { "/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf", "Noto Color Emoji", 400 },
        { "/usr/share/fonts/noto/NotoColorEmoji.ttf", "Noto Color Emoji", 400 },
        { "/usr/share/fonts/google-noto-emoji/NotoColorEmoji.ttf", "Noto Color Emoji", 400 },
        { "/usr/share/fonts/truetype/noto-emoji/NotoColorEmoji.ttf", "Noto Color Emoji", 400 },
        { "/usr/share/fonts/noto-emoji/NotoColorEmoji.ttf", "Noto Color Emoji", 400 },
        { "/usr/share/fonts/truetype/noto/NotoSansSymbols2-Regular.ttf", "Noto Sans Symbols 2", 400 },
        { "/usr/share/fonts/truetype/noto/NotoSansSymbols-Regular.ttf", "Noto Sans Symbols", 400 },
    };
    /* First hit per family/weight wins: the table is ordered with the most
       common distro paths first, and hf_add_font replaces same family+weight. */
    for (size_t i = 0; i < sizeof(candidates) / sizeof(candidates[0]); i++) {
        hf_try_default(candidates[i].family, candidates[i].path, candidates[i].weight);
    }
    /* Older/fallback locations for the main families. */
    static const struct { const char *path; const char *family; int weight; } extra[] = {
        { "/usr/share/fonts/TTF/DejaVuSansMono.ttf", "DejaVu Sans Mono", 400 },
        { "/usr/share/fonts/TTF/DejaVuSerif.ttf", "DejaVu Serif", 400 },
        { "/usr/share/fonts/truetype/freefont/FreeSans.ttf", "FreeSans", 400 },
        { "/usr/share/fonts/gnu-free/FreeSans.ttf", "FreeSans", 400 },
    };
    for (size_t i = 0; i < sizeof(extra) / sizeof(extra[0]); i++) {
        hf_try_default(extra[i].family, extra[i].path, extra[i].weight);
    }
#endif
}

int hollow_font_register(const char *family, const char *path) {
    hf_load_defaults();
    return hf_add_font(family, path, 400);
}

void hollow_font_set_stack(const char *families, int weight) {
    hf_copy(hf_stack, sizeof(hf_stack), families ? families : "");
    if (weight <= 0) weight = 400;
    if (weight < 100) weight = 100;
    if (weight > 900) weight = 900;
    hf_weight = weight;
}

const char *hollow_font_get_stack(void) { return hf_stack; }
int hollow_font_get_weight(void) { return hf_weight; }

int hollow_font_available(void) {
    hf_load_defaults();
    return hf_font_count > 0;
}

int hollow_font_has_color(void) {
    hf_load_defaults();
    for (int i = 0; i < hf_font_count; i++) if (hf_font_supports_color(&hf_fonts[i])) return 1;
    return 0;
}

static int hf_font_weight_match(const HollowFont *f, int weight) {
    if (weight >= 600) return f->weight == 700 ? 3 : (f->weight == 500 ? 2 : (f->weight == 400 ? 1 : 0));
    return f->weight == 400 ? 3 : (f->weight == 500 ? 2 : (f->weight == 700 ? 1 : 0));
}

static int hf_is_emoji_cp(int cp) {
    return (cp >= 0x1F000 && cp <= 0x1FAFF) ||
           (cp >= 0x2600 && cp <= 0x27BF) ||
           (cp >= 0x2300 && cp <= 0x23FF) ||
           (cp >= 0x2B00 && cp <= 0x2BFF) ||
           (cp >= 0x1F1E6 && cp <= 0x1F1FF) ||
           cp == 0x2764 || cp == 0x203C || cp == 0x2049 || cp == 0x2122 || cp == 0x2139;
}

static int hf_glyph_index(HollowFont *f, int cp) {
    if (!f || !f->ok || cp <= 0) return 0;
    int glyph = stbtt_FindGlyphIndex(&f->info, cp);
    if (glyph > 0) return glyph;
    return 0;
}

static int hf_find_in_family(const char *name, int weight, int cp, int require_color) {
    int best = -1, best_score = -1;
    for (int i = 0; i < hf_font_count; i++) {
        HollowFont *f = &hf_fonts[i];
        if (!f->ok) continue;
        if (!hf_ci_equal(f->family, name)) continue;
        if (require_color && !hf_font_supports_color(f)) continue;
        if (!hf_glyph_index(f, cp)) continue;
        int score = hf_font_weight_match(f, weight);
        if (score > best_score) { best = i; best_score = score; }
    }
    return best;
}

static int hf_find_any_color(int weight, int cp) {
    int best = -1, best_score = -1;
    for (int i = 0; i < hf_font_count; i++) {
        HollowFont *f = &hf_fonts[i];
        if (!f->ok || !hf_font_supports_color(f)) continue;
        if (!hf_glyph_index(f, cp)) continue;
        int score = hf_font_weight_match(f, weight) + 10;
        if (score > best_score) { best = i; best_score = score; }
    }
    return best;
}

static int hf_find_any(int weight, int cp, int exclude) {
    int best = -1, best_score = -1;
    for (int i = 0; i < hf_font_count; i++) {
        if (i == exclude) continue;
        HollowFont *f = &hf_fonts[i];
        if (!f->ok) continue;
        if (!hf_glyph_index(f, cp)) continue;
        /* Plain defaults (sans/serif/mono) are registered first; prefer them
           over emoji fonts for non-emoji codepoints. */
        int score = hf_font_weight_match(f, weight) + (hf_font_supports_color(f) ? 0 : 5) - (i > 12 ? 1 : 0);
        if (score > best_score) { best = i; best_score = score; }
    }
    return best;
}

/* Expands a generic CSS family into candidate registered family names. */
static int hf_generic_name(const char *name, int *is_mono, int *is_serif, int *is_emoji) {
    *is_mono = *is_serif = *is_emoji = 0;
    if (hf_ci_equal(name, "monospace") || hf_ci_equal(name, "ui-monospace")) { *is_mono = 1; return 1; }
    if (hf_ci_equal(name, "serif") || hf_ci_equal(name, "ui-serif")) { *is_serif = 1; return 1; }
    if (hf_ci_equal(name, "emoji")) { *is_emoji = 1; return 1; }
    if (hf_ci_equal(name, "sans-serif") || hf_ci_equal(name, "system-ui") || hf_ci_equal(name, "ui-sans-serif")) return 1;
    return 0;
}

/* Picks the font for one codepoint by walking the CSS family stack, then all
 * loaded fonts. Returns registry index or -1. */
static int hf_pick_font(const char *families, int weight, int cp, int glyph_out[1]) {
    if (glyph_out) *glyph_out = 0;
    int emoji_cp = hf_is_emoji_cp(cp);
    if (emoji_cp) {
        int ci = hf_find_any_color(weight, cp);
        if (ci >= 0) { if (glyph_out) *glyph_out = hf_glyph_index(&hf_fonts[ci], cp); return ci; }
    }
    const char *stack = families && *families ? families : hf_stack;
    const char *p = stack;
    while (p && *p) {
        while (*p == ' ' || *p == '\t' || *p == ',') p++;
        if (!*p) break;
        char name[HOLLOW_FONT_FAMILY * 2];
        size_t n = 0;
        while (*p && *p != ',') {
            if (n < sizeof(name) - 1) name[n++] = *p;
            p++;
        }
        name[n] = 0;
        /* Trim whitespace and surrounding quotes. */
        char *s = name;
        while (*s == ' ' || *s == '\t' || *s == '"' || *s == '\'') s++;
        char *e = s + strlen(s);
        while (e > s && (e[-1] == ' ' || e[-1] == '\t' || e[-1] == '"' || e[-1] == '\'')) e--;
        *e = 0;
        if (!*s) continue;
        int mono, serif, emoji;
        if (hf_generic_name(s, &mono, &serif, &emoji)) {
            if (emoji || emoji_cp) {
                int ci = hf_find_any_color(weight, cp);
                if (ci >= 0) { if (glyph_out) *glyph_out = hf_glyph_index(&hf_fonts[ci], cp); return ci; }
            }
            if (mono) {
                for (int i = 0; i < hf_font_count; i++) {
                    if (strstr(hf_fonts[i].family, "Mono") || strstr(hf_fonts[i].family, "Consolas")) {
                        if (hf_glyph_index(&hf_fonts[i], cp)) { if (glyph_out) *glyph_out = hf_glyph_index(&hf_fonts[i], cp); return i; }
                    }
                }
            } else if (serif) {
                for (int i = 0; i < hf_font_count; i++) {
                    if (strstr(hf_fonts[i].family, "Serif") || strstr(hf_fonts[i].family, "Georgia") || strstr(hf_fonts[i].family, "Times")) {
                        if (hf_glyph_index(&hf_fonts[i], cp)) { if (glyph_out) *glyph_out = hf_glyph_index(&hf_fonts[i], cp); return i; }
                    }
                }
            }
            continue;
        }
        int fi = hf_find_in_family(s, weight, cp, 0);
        if (fi >= 0) { if (glyph_out) *glyph_out = hf_glyph_index(&hf_fonts[fi], cp); return fi; }
    }
    int any = hf_find_any(weight, cp, -1);
    if (any >= 0) { if (glyph_out) *glyph_out = hf_glyph_index(&hf_fonts[any], cp); return any; }
    return -1;
}

/* Decodes one UTF-8 codepoint; advances *index. Invalid bytes become '?'. */
static int hf_utf8_next(const unsigned char *s, size_t len, size_t *index) {
    unsigned char b = s[*index];
    if (b < 0x80) { (*index)++; return b; }
    int need = 0, cp = 0;
    if ((b & 0xE0) == 0xC0) { need = 1; cp = b & 0x1F; }
    else if ((b & 0xF0) == 0xE0) { need = 2; cp = b & 0x0F; }
    else if ((b & 0xF8) == 0xF0) { need = 3; cp = b & 0x07; }
    else { (*index)++; return '?'; }
    if (*index + (size_t)need >= len + 1 && *index + (size_t)need > len) { (*index)++; return '?'; }
    if (*index + (size_t)need >= len) { (*index) = len; return '?'; }
    for (int i = 1; i <= need; i++) {
        unsigned char c = s[*index + (size_t)i];
        if ((c & 0xC0) != 0x80) { (*index)++; return '?'; }
        cp = (cp << 6) | (c & 0x3F);
    }
    *index += (size_t)need + 1;
    return cp;
}

static float hf_scale_for(const HollowFont *f, int px) {
    return stbtt_ScaleForPixelHeight(&f->info, (float)(px > 0 ? px : 1));
}

static float hf_advance(HollowFont *f, int glyph, float scale, int px) {
    int advance = 0, lsb = 0;
    stbtt_GetGlyphHMetrics(&f->info, glyph, &advance, &lsb);
    float a = (float)advance * scale;
    if (a <= 0.01f) a = (float)px * 0.6f;
    return a;
}

int hollow_font_measure(const char *text, int px, int weight, const char *families) {
    hf_load_defaults();
    if (!text || !*text || px <= 0 || hf_font_count == 0) return 0;
    if (weight <= 0) weight = hf_weight;
    const unsigned char *s = (const unsigned char *)text;
    size_t len = strlen(text), i = 0;
    float width = 0.0f;
    int prev_font = -1, prev_glyph = 0;
    while (i < len) {
        int cp = hf_utf8_next(s, len, &i);
        if (cp == '\n' || cp == '\r') break;
        if (cp == 0xFE0F || cp == 0xFE0E || cp == 0x200D || cp == 0x200B) continue;
        int glyph = 0;
        int fi = hf_pick_font(families, weight, cp, &glyph);
        if (fi < 0) { width += (float)px * 0.55f; prev_font = -1; continue; }
        HollowFont *f = &hf_fonts[fi];
        if (cp == '\t') { width += (float)px * 2.2f; prev_font = -1; continue; }
        float scale = hf_scale_for(f, px);
        if (prev_font == fi && prev_glyph > 0) {
            width += (float)stbtt_GetGlyphKernAdvance(&f->info, prev_glyph, glyph) * scale;
        }
        width += hf_advance(f, glyph, scale, px);
        prev_font = fi; prev_glyph = glyph;
    }
    return (int)(width + 0.5f);
}

void hollow_font_metrics(int px, int weight, const char *families, int *ascent, int *descent) {
    hf_load_defaults();
    int a = (int)((float)(px > 0 ? px : 1) * 0.85f + 0.5f);
    int d = (int)((float)(px > 0 ? px : 1) * 0.25f + 0.5f);
    /* Prefer the first available font in the stack (or defaults). */
    int probe[1] = {0};
    int fi = hf_pick_font(families, weight > 0 ? weight : hf_weight, 'A', probe);
    if (fi < 0) fi = hf_font_count > 0 ? 0 : -1;
    if (fi >= 0) {
        HollowFont *f = &hf_fonts[fi];
        float scale = hf_scale_for(f, px > 0 ? px : 1);
        int ia = 0, id = 0, il = 0;
        stbtt_GetFontVMetrics(&f->info, &ia, &id, &il);
        float fa = (float)(-ia) * scale, fd = (float)id * scale;
        if (fa > 0.0f && fa < (float)px * 2.0f) a = (int)(fa + 0.5f);
        if (fd >= 0.0f && fd < (float)px * 1.0f) d = (int)(fd + 0.5f);
    }
    if (a < 1) a = px;
    if (d < 0) d = 0;
    if (ascent) *ascent = a;
    if (descent) *descent = d;
}

/* -------------------------------------------------------------------------
 * Bitmap (CBDT/CBLC) and COLR/CPAL color glyph support
 * ------------------------------------------------------------------------- */

typedef struct {
    unsigned char *rgba;
    int w, h;
} HfBitmap;

/* Finds the PNG payload for a glyph in CBDT/CBLC; returns pointer/len or 0. */
static int hf_cbdt_png(const HollowFont *f, int glyph, const unsigned char **png, uint32_t *png_len, int *out_w, int *out_h) {
    if (!f->cblc || !f->cbdt || f->cblc_len < 8) return 0;
    const unsigned char *cblc = f->cblc;
    uint32_t num_sizes = hf_u32(cblc + 4);
    int best_strike = -1;
    int best_ppem = 0;
    for (uint32_t s = 0; s < num_sizes; s++) {
        size_t off = 8 + (size_t)s * 48;
        if (off + 48 > f->cblc_len) break;
        const unsigned char *rec = cblc + off;
        uint16_t first = hf_u16(rec + 40), last = hf_u16(rec + 42);
        if (glyph < first || glyph > last) continue;
        int ppem = (int)rec[45] ? (int)rec[45] : (int)rec[44];
        if (ppem >= best_ppem) {
            best_ppem = ppem; best_strike = (int)s;
        }
    }
    if (best_strike < 0) return 0;
    const unsigned char *srec = cblc + 8 + (size_t)best_strike * 48;
    uint32_t array = hf_u32(srec + 0);
    uint32_t n_sub = hf_u32(srec + 8);
    for (uint32_t k = 0; k < n_sub; k++) {
        size_t aoff = (size_t)array + (size_t)k * 8;
        if (aoff + 8 > f->cblc_len) break;
        uint16_t first = hf_u16(cblc + aoff), last = hf_u16(cblc + aoff + 2);
        uint32_t add = hf_u32(cblc + aoff + 4);
        if (glyph < first || glyph > last) continue;
        size_t soff = (size_t)array + add;
        if (soff + 8 > f->cblc_len) return 0;
        uint16_t index_format = hf_u16(cblc + soff);
        uint16_t image_format = hf_u16(cblc + soff + 2);
        uint32_t image_offset = hf_u32(cblc + soff + 4);
        uint32_t rel = 0;
        int found = 0;
        uint32_t index = (uint32_t)(glyph - first);
        if (index_format == 1) {
            size_t ooff = soff + 8 + (size_t)index * 4;
            if (ooff + 4 <= f->cblc_len) { rel = hf_u32(cblc + ooff); found = 1; }
        } else if (index_format == 2) {
            size_t ooff = soff + 8;
            if (ooff + 4 <= f->cblc_len) { rel = index * hf_u32(cblc + ooff); found = 1; }
        } else if (index_format == 3) {
            size_t ooff = soff + 8 + (size_t)index * 2;
            if (ooff + 2 <= f->cblc_len) { rel = hf_u16(cblc + ooff); found = 1; }
        } else if (index_format == 4) {
            size_t ooff = soff + 8;
            if (ooff + 4 + (size_t)(last - first + 1) * 2 <= f->cblc_len) {
                uint32_t pairs = hf_u32(cblc + ooff);
                const unsigned char *codes = cblc + ooff + 4;
                const unsigned char *offsets = codes + (size_t)pairs * 2;
                for (uint32_t p = 0; p < pairs; p++) {
                    if (hf_u16(codes + p * 2) == (uint16_t)glyph) {
                        size_t ooff2 = (size_t)(offsets - cblc) + (size_t)p * 2;
                        if (ooff2 + 2 <= f->cblc_len) { rel = hf_u16(cblc + ooff2); found = 1; }
                        break;
                    }
                }
            }
        }
        if (!found) return 0;
        size_t goff = (size_t)image_offset + rel;
        /* image_offset is relative to the start of the CBDT table. */
        if (goff > f->cbdt_len) return 0;
        const unsigned char *g = f->cbdt + goff;
        uint32_t remain = (uint32_t)(f->cbdt_len - goff);
        int data_len_off = 5;
        int w = 0, h = 0;
        if (image_format == 17) {
            if (remain < 9) return 0;
            w = g[0]; h = g[1];
            data_len_off = 5;
        } else if (image_format == 18) {
            if (remain < 12) return 0;
            w = g[0]; h = g[1];
            data_len_off = 8;
        } else if (image_format == 19) {
            if (remain < 4) return 0;
            data_len_off = 0;
            int ppem = srec[45] ? srec[45] : srec[44];
            w = ppem; h = ppem;
        } else {
            return 0;
        }
        uint32_t png_size = hf_u32(g + data_len_off);
        if (png_size == 0 || png_size > remain - (uint32_t)data_len_off - 4) return 0;
        *png = g + data_len_off + 4;
        *png_len = png_size;
        if (out_w) *out_w = w;
        if (out_h) *out_h = h;
        return 1;
    }
    return 0;
}

static int hf_load_cbdt_bitmap(HollowFont *f, int glyph, HfBitmap *out) {
    const unsigned char *png = NULL;
    uint32_t png_len = 0;
    int bw = 0, bh = 0;
    if (!hf_cbdt_png(f, glyph, &png, &png_len, &bw, &bh)) return 0;
    int w = 0, h = 0, comp = 0;
    stbi_uc *pixels = stbi_load_from_memory(png, (int)png_len, &w, &h, &comp, 4);
    if (!pixels || w <= 0 || h <= 0) { if (pixels) stbi_image_free(pixels); return 0; }
    out->rgba = (unsigned char *)malloc((size_t)w * (size_t)h * 4);
    if (!out->rgba) { stbi_image_free(pixels); return 0; }
    memcpy(out->rgba, pixels, (size_t)w * (size_t)h * 4);
    stbi_image_free(pixels);
    out->w = w; out->h = h;
    return 1;
}

/* Resolves CPAL palette colors: BGRA records. palette_index 0xFFFF means foreground. */
static int hf_cpal_color(const HollowFont *f, int palette_index, unsigned char rgba[4]) {
    if (!f->cpal || f->cpal_len < 12) return 0;
    int entries = hf_u16(f->cpal + 2);
    int palettes = hf_u16(f->cpal + 4);
    uint32_t records_offset = hf_u32(f->cpal + 8);
    if (entries <= 0 || palettes <= 0) return 0;
    int palette = 0; /* first palette */
    int idx = palette_index;
    if (idx < 0 || idx >= entries) idx = idx % entries;
    if ((size_t)12 + (size_t)palettes * 2 + (size_t)palette * 2 > f->cpal_len) return 0;
    int first_color = hf_u16(f->cpal + 12 + palette * 2);
    size_t off = (size_t)records_offset + (size_t)(first_color + idx) * 4;
    if (off + 4 > f->cpal_len) return 0;
    rgba[0] = f->cpal[off + 2];
    rgba[1] = f->cpal[off + 1];
    rgba[2] = f->cpal[off + 0];
    rgba[3] = f->cpal[off + 3];
    return 1;
}

static void hf_blend_pixel(unsigned char *buf, int bw, int bh, int x, int y, int r, int g, int b, float alpha) {
    if (x < 0 || y < 0 || x >= bw || y >= bh || alpha <= 0.0f) return;
    if (alpha > 1.0f) alpha = 1.0f;
    unsigned char *p = buf + ((size_t)y * (size_t)bw + (size_t)x) * 4;
    float da = (float)p[3] / 255.0f;
    float sa = alpha;
    float oa = sa + da * (1.0f - sa);
    if (oa <= 0.0001f) { p[0] = p[1] = p[2] = p[3] = 0; return; }
    p[0] = (unsigned char)(((float)r * sa + (float)p[0] * da * (1.0f - sa)) / oa + 0.5f);
    p[1] = (unsigned char)(((float)g * sa + (float)p[1] * da * (1.0f - sa)) / oa + 0.5f);
    p[2] = (unsigned char)(((float)b * sa + (float)p[2] * da * (1.0f - sa)) / oa + 0.5f);
    p[3] = (unsigned char)(oa * 255.0f + 0.5f);
}

/* Draws a source RGBA bitmap scaled to dst_w x dst_h at (dx, dy), nearest/bilinear. */
static void hf_draw_rgba_scaled(unsigned char *dst, int dw, int dh, const unsigned char *src, int sw, int sh,
                                int dx, int dy, int target_w, int target_h, float opacity) {
    if (sw <= 0 || sh <= 0 || target_w <= 0 || target_h <= 0) return;
    for (int y = 0; y < target_h; y++) {
        float fy = ((float)y + 0.5f) * (float)sh / (float)target_h - 0.5f;
        int y0 = (int)floorf(fy); float ty = fy - (float)y0;
        if (y0 < 0) { y0 = 0; ty = 0.0f; }
        int y1 = y0 + 1; if (y1 >= sh) { y1 = sh - 1; ty = 0.0f; }
        for (int x = 0; x < target_w; x++) {
            float fx = ((float)x + 0.5f) * (float)sw / (float)target_w - 0.5f;
            int x0 = (int)floorf(fx); float tx = fx - (float)x0;
            if (x0 < 0) { x0 = 0; tx = 0.0f; }
            int x1 = x0 + 1; if (x1 >= sw) { x1 = sw - 1; tx = 0.0f; }
            const unsigned char *p00 = src + ((size_t)y0 * sw + x0) * 4;
            const unsigned char *p10 = src + ((size_t)y0 * sw + x1) * 4;
            const unsigned char *p01 = src + ((size_t)y1 * sw + x0) * 4;
            const unsigned char *p11 = src + ((size_t)y1 * sw + x1) * 4;
            float w00 = (1.0f - tx) * (1.0f - ty), w10 = tx * (1.0f - ty), w01 = (1.0f - tx) * ty, w11 = tx * ty;
            float a = ((float)p00[3] * w00 + (float)p10[3] * w10 + (float)p01[3] * w01 + (float)p11[3] * w11) / 255.0f;
            if (a <= 0.003f) continue;
            /* Un-premultiply the interpolated color. */
            float r = ((float)p00[0] * p00[3] * w00 + (float)p10[0] * p10[3] * w10 + (float)p01[0] * p01[3] * w01 + (float)p11[0] * p11[3] * w11) / (255.0f * a);
            float g = ((float)p00[1] * p00[3] * w00 + (float)p10[1] * p10[3] * w10 + (float)p01[1] * p01[3] * w01 + (float)p11[1] * p11[3] * w11) / (255.0f * a);
            float b = ((float)p00[2] * p00[3] * w00 + (float)p10[2] * p10[3] * w10 + (float)p01[2] * p01[3] * w01 + (float)p11[2] * p11[3] * w11) / (255.0f * a);
            hf_blend_pixel(dst, dw, dh, dx + x, dy + y, (int)r, (int)g, (int)b, a * opacity);
        }
    }
}

/* COLR v0 base-glyph lookup: fills layer range, returns 1 when found. */
static int hf_colr_layers(const HollowFont *f, int glyph, int *first_layer, int *num_layers) {
    if (!f->colr || f->colr_len < 14) return 0;
    const unsigned char *c = f->colr;
    uint16_t version = hf_u16(c);
    if (version != 0) return 0;
    uint16_t num_base = hf_u16(c + 2);
    uint32_t base_off = hf_u32(c + 4);
    uint32_t layer_off = hf_u32(c + 8);
    uint16_t total_layers = hf_u16(c + 12);
    (void)layer_off; (void)total_layers;
    for (uint16_t i = 0; i < num_base; i++) {
        size_t off = (size_t)base_off + (size_t)i * 6;
        if (off + 6 > f->colr_len) break;
        if (hf_u16(c + off) == (uint16_t)glyph) {
            *first_layer = hf_u16(c + off + 2);
            *num_layers = hf_u16(c + off + 4);
            return 1;
        }
    }
    return 0;
}

static int hf_colr_layer_record(const HollowFont *f, int index, int *glyph_id, int *palette_index) {
    if (!f->colr || f->colr_len < 14) return 0;
    uint32_t layer_off = hf_u32(f->colr + 8);
    size_t off = (size_t)layer_off + (size_t)index * 4;
    if (off + 4 > f->colr_len) return 0;
    *glyph_id = hf_u16(f->colr + off);
    *palette_index = hf_u16(f->colr + off + 2);
    return 1;
}

/* -------------------------------------------------------------------------
 * Text run rendering
 * ------------------------------------------------------------------------- */

#define HF_MAX_CP 1024
#define HF_MAX_LAYERS 64

typedef struct {
    int cp;
    int font;   /* registry index */
    int glyph;
    float advance;
} HfItem;

static int hf_itemize(const char *text, int px, int weight, const char *families, HfItem *items, int max_items) {
    const unsigned char *s = (const unsigned char *)text;
    size_t len = strlen(text), i = 0;
    int count = 0;
    while (i < len && count < max_items) {
        int cp = hf_utf8_next(s, len, &i);
        if (cp == '\n' || cp == '\r') break;
        if (cp == 0xFE0F || cp == 0xFE0E || cp == 0x200D || cp == 0x200B) continue;
        int glyph = 0;
        int fi = hf_pick_font(families, weight, cp, &glyph);
        HfItem *it = &items[count++];
        it->cp = cp; it->font = fi; it->glyph = glyph;
        if (fi < 0) { it->advance = (float)px * 0.55f; continue; }
        HollowFont *f = &hf_fonts[fi];
        if (cp == '\t') { it->advance = (float)px * 2.2f; continue; }
        float scale = hf_scale_for(f, px);
        it->advance = hf_advance(f, glyph, scale, px);
        if (count >= 2 && cp != '\t') {
            HfItem *prev = &items[count - 2];
            if (prev->font == fi && prev->glyph > 0 && prev->cp != '\t') {
                it->advance += (float)stbtt_GetGlyphKernAdvance(&f->info, prev->glyph, glyph) * scale;
            }
        }
    }
    return count;
}

/* Renders text into a freshly allocated straight-RGBA buffer. Returns NULL
 * when no fonts are loaded. Caller frees with hollow_font_free(). */
unsigned char *hollow_font_render(const char *text, int px, int weight, int color, int max_width,
                                  const char *families, int *out_w, int *out_h) {
    hf_load_defaults();
    if (out_w) *out_w = 0;
    if (out_h) *out_h = 0;
    if (!text || !*text || px <= 0) return NULL;
    if (hf_font_count == 0) return NULL;
    if (weight <= 0) weight = hf_weight;

    int ascent = 0, descent = 0;
    hollow_font_metrics(px, weight, families, &ascent, &descent);
    int text_h = ascent + descent + 2;
    if (text_h < 1) text_h = 1;

    HfItem items[HF_MAX_CP];
    int count = hf_itemize(text, px, weight, families, items, HF_MAX_CP);
    float total = 0.0f;
    for (int i = 0; i < count; i++) total += items[i].advance;

    /* max_width clips the run (text-overflow: ellipsis is resolved in the
       paint stage, which measures with the same engine); no dots are added. */
    int draw_count = count;

    int buf_w = (int)(total + 0.999f) + 1;
    if (max_width > 0 && buf_w > max_width + 1) buf_w = max_width + 1;
    if (buf_w < 1) buf_w = 1;
    unsigned char *buf = (unsigned char *)calloc((size_t)buf_w * (size_t)text_h * 4, 1);
    if (!buf) return NULL;

    unsigned int alpha_byte = ((unsigned int)color >> 24) & 0xFFu;
    float text_alpha = alpha_byte ? (float)alpha_byte / 255.0f : 1.0f;
    int fr = (color >> 16) & 0xFF, fg = (color >> 8) & 0xFF, fb = color & 0xFF;
    int baseline = ascent + 1;
    float pen_x = 0.0f;
    int clip_x = max_width > 0 ? max_width : buf_w;

    int ink_left = 0;
    for (int index = 0; index < draw_count; index++) {
        HfItem *it = &items[index];
        if (it->font < 0) { pen_x += it->advance; continue; }
        HollowFont *f = &hf_fonts[it->font];
        int glyph = it->glyph;
        if (it->cp == '\t') { pen_x += it->advance; continue; }
        float scale = hf_scale_for(f, px);

        int drew_color = 0;
        if (hf_font_supports_color(f)) {
            /* 1) CBDT/CBLC PNG bitmap strike. */
            HfBitmap bmp;
            memset(&bmp, 0, sizeof(bmp));
            if (f->cblc && f->cbdt && hf_load_cbdt_bitmap(f, glyph, &bmp)) {
                int target = px;
                int target_w = target, target_h = target;
                if (bmp.w != bmp.h) {
                    if (bmp.w > bmp.h) target_h = target * bmp.h / bmp.w;
                    else target_w = target * bmp.w / bmp.h;
                }
                int dx = (int)(pen_x + 0.5f);
                int dy = baseline - target_h + descent / 2;
                hf_draw_rgba_scaled(buf, buf_w, text_h, bmp.rgba, bmp.w, bmp.h, dx, dy, target_w, target_h, text_alpha);
                free(bmp.rgba);
                drew_color = 1;
            }
            /* 2) COLR v0 layered glyphs. */
            if (!drew_color && f->colr) {
                int first_layer = 0, num_layers = 0;
                if (hf_colr_layers(f, glyph, &first_layer, &num_layers) && num_layers > 0) {
                    if (num_layers > HF_MAX_LAYERS) num_layers = HF_MAX_LAYERS;
                    int any_layer = 0, missing_layer = 0;
                    for (int layer = 0; layer < num_layers; layer++) {
                        int lgid = 0, pidx = 0;
                        if (!hf_colr_layer_record(f, first_layer + layer, &lgid, &pidx) || lgid <= 0) continue;
                        unsigned char lr = (unsigned char)fr, lg = (unsigned char)fg, lb = (unsigned char)fb, la = 255;
                        if (pidx != 0xFFFF) {
                            unsigned char c[4];
                            if (hf_cpal_color(f, pidx, c)) { lr = c[0]; lg = c[1]; lb = c[2]; la = c[3]; }
                        }
                        int x0 = 0, y0 = 0, x1 = 0, y1 = 0;
                        stbtt_GetGlyphBitmapBox(&f->info, lgid, scale, scale, &x0, &y0, &x1, &y1);
                        int gw = x1 - x0, gh = y1 - y0;
                        if (gw <= 0 || gh <= 0) continue;
                        unsigned char *mask = (unsigned char *)malloc((size_t)gw * (size_t)gh);
                        if (!mask) continue;
                        stbtt_MakeGlyphBitmap(&f->info, mask, gw, gh, gw, scale, scale, lgid);
                        int ox = (int)(pen_x + 0.5f) + x0, oy = baseline + y0;
                        for (int yy = 0; yy < gh; yy++) {
                            for (int xx = 0; xx < gw; xx++) {
                                int cov = mask[(size_t)yy * gw + xx];
                                if (!cov) continue;
                                hf_blend_pixel(buf, buf_w, text_h, ox + xx, oy + yy, lr, lg, lb,
                                               ((float)cov / 255.0f) * ((float)la / 255.0f) * text_alpha);
                            }
                        }
                        free(mask);
                        any_layer = 1;
                    }
                    if (any_layer) drew_color = 1;
                    else missing_layer = 1;
                    (void)missing_layer;
                }
            }
        }
        if (!drew_color) {
            int x0 = 0, y0 = 0, x1 = 0, y1 = 0;
            stbtt_GetGlyphBitmapBox(&f->info, glyph, scale, scale, &x0, &y0, &x1, &y1);
            int gw = x1 - x0, gh = y1 - y0;
            if (gw > 0 && gh > 0) {
                unsigned char *mask = (unsigned char *)malloc((size_t)gw * (size_t)gh);
                if (mask) {
                    stbtt_MakeGlyphBitmap(&f->info, mask, gw, gh, gw, scale, scale, glyph);
                    int ox = (int)(pen_x + 0.5f) + x0, oy = baseline + y0;
                    for (int yy = 0; yy < gh; yy++) {
                        for (int xx = 0; xx < gw; xx++) {
                            int cov = mask[(size_t)yy * gw + xx];
                            if (!cov) continue;
                            hf_blend_pixel(buf, buf_w, text_h, ox + xx, oy + yy, fr, fg, fb,
                                           ((float)cov / 255.0f) * text_alpha);
                        }
                    }
                    free(mask);
                }
            }
        }
        pen_x += it->advance;
        if (pen_x >= (float)clip_x) break;
    }

    (void)ink_left;
    if (out_w) *out_w = buf_w;
    if (out_h) *out_h = text_h;
    return buf;
}

void hollow_font_free(void *pointer) { free(pointer); }

#endif /* HOLLOW_FONT_C */
