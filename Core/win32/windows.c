
/* Core/win32/windows.c — Pure C (GCC, Clang, MSVC) */

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX

#include <windows.h>
#include <shellapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <stdarg.h>

#include "../hollow.h"
#include "../common/hollow_core.c"
#include "../common/hollow_css.c"

static HWND window_handle = NULL;
static int running = 0;
static int class_registered = 0;

/* Saved windowed placement while borderless fullscreen is active. */
static int fullscreen_active = 0;
static LONG_PTR fullscreen_saved_style = 0;
static LONG_PTR fullscreen_saved_exstyle = 0;
static RECT fullscreen_saved_rect = {0, 0, 0, 0};

static HFONT font_cache[64] = {0};
static int font_cache_sz[64] = {0};
static int font_cache_n = 0;

static HBRUSH brush_cache[128] = {0};
static COLORREF brush_cache_col[128] = {0};
static int brush_cache_n = 0;

static HDC back_dc = NULL;
static HBITMAP back_bmp = NULL;
static HBITMAP back_old_bmp = NULL;

static int back_w = 0;
static int back_h = 0;
static WCHAR pending_high_surrogate = 0;

#define HOLLOW_TRAY_ICON_ID 1
#define HOLLOW_NOTIFY_ICON_ID 2
#define HOLLOW_TRAY_CALLBACK_MSG (WM_APP + 17)
#define HOLLOW_TRAY_EVENT_QUEUE 32
#define HOLLOW_NOTIFY_LINGER_MS 20000

static int tray_visible = 0;
static HICON tray_icon = NULL;
static int tray_icon_owned = 0;
static int tray_suppress_next_up = 0;

static int notify_icon_visible = 0;
static DWORD notify_shown_at = 0;

static int tray_events[HOLLOW_TRAY_EVENT_QUEUE];
static int tray_event_head = 0;
static int tray_event_count = 0;

static void push_tray_event(int event)
{
    if (tray_event_count >= HOLLOW_TRAY_EVENT_QUEUE) {
        /* Drop the oldest event so the newest interaction is never lost. */
        tray_event_head = (tray_event_head + 1) % HOLLOW_TRAY_EVENT_QUEUE;
        tray_event_count--;
    }
    tray_events[(tray_event_head + tray_event_count) % HOLLOW_TRAY_EVENT_QUEUE] = event;
    tray_event_count++;
}

static void destroy_tray_icon(void)
{
    if (tray_icon) {
        if (tray_icon_owned)
            DestroyIcon(tray_icon);
        tray_icon = NULL;
        tray_icon_owned = 0;
    }
}

static void delete_notify_icon(void)
{
    if (notify_icon_visible && window_handle) {
        NOTIFYICONDATAW data;
        ZeroMemory(&data, sizeof(data));
        data.cbSize = sizeof(data);
        data.hWnd = window_handle;
        data.uID = HOLLOW_NOTIFY_ICON_ID;
        Shell_NotifyIconW(NIM_DELETE, &data);
    }
    notify_icon_visible = 0;
    notify_shown_at = 0;
}

static void cleanup_shell_icons(void)
{
    if (window_handle) {
        if (tray_visible) {
            NOTIFYICONDATAW data;
            ZeroMemory(&data, sizeof(data));
            data.cbSize = sizeof(data);
            data.hWnd = window_handle;
            data.uID = HOLLOW_TRAY_ICON_ID;
            Shell_NotifyIconW(NIM_DELETE, &data);
        }
        delete_notify_icon();
    } else {
        notify_icon_visible = 0;
        notify_shown_at = 0;
    }
    tray_visible = 0;
    tray_suppress_next_up = 0;
    destroy_tray_icon();
}

static int current_key_modifiers(void)
{
    int modifiers = 0;
    if (GetKeyState(VK_SHIFT) & 0x8000) modifiers |= 1;
    if (GetKeyState(VK_CONTROL) & 0x8000) modifiers |= 2;
    if (GetKeyState(VK_MENU) & 0x8000) modifiers |= 4;
    if ((GetKeyState(VK_LWIN) | GetKeyState(VK_RWIN)) & 0x8000) modifiers |= 8;
    return modifiers;
}

static void push_text_codepoint(unsigned int codepoint)
{
    if (codepoint == 0 || codepoint > 0x10FFFF ||
        (codepoint >= 0xD800 && codepoint <= 0xDFFF))
        codepoint = 0xFFFD;

    hollow_platform_push_key_event(
        3, 0, current_key_modifiers(), 0, codepoint);
}

/* ---------------------------------------------------------
   DPI
--------------------------------------------------------- */

static int spx(int logical)
{
    float scale = hollow_platform_get_dpi_scale();
    if (scale <= 0.0f)
        scale = 1.0f;

    return (int)(logical * scale + 0.5f);
}

static COLORREF to_colorref(int rgb)
{
    return RGB(
        (rgb >> 16) & 255,
        (rgb >> 8) & 255,
        rgb & 255);
}

static void init_dpi(void)
{
    HMODULE u32 = GetModuleHandleW(L"user32.dll");

    if (u32)
    {
        typedef BOOL(WINAPI * Fn)(DPI_AWARENESS_CONTEXT);

        Fn fn = (Fn)GetProcAddress(
            u32,
            "SetProcessDpiAwarenessContext");

        if (fn && fn(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
            return;
    }

    SetProcessDPIAware();
}

static void update_dpi(HWND hwnd)
{
    HMODULE u32 = GetModuleHandleW(L"user32.dll");

    if (u32)
    {
        typedef UINT(WINAPI * Fn)(HWND);

        Fn fn = (Fn)GetProcAddress(u32, "GetDpiForWindow");

        if (fn)
        {
            UINT dpi = fn(hwnd);

            if (dpi > 0)
            {
                hollow_platform_set_dpi_scale(dpi / 96.0f);
                return;
            }
        }
    }

    HDC dc = GetDC(NULL);

    if (dc)
    {
        int dpi = GetDeviceCaps(dc, LOGPIXELSX);
        ReleaseDC(NULL, dc);

        if (dpi > 0)
            hollow_platform_set_dpi_scale(dpi / 96.0f);
    }
}

/* ---------------------------------------------------------
   Resource caches
--------------------------------------------------------- */

static HFONT get_font(int size_px)
{
    if (size_px <= 0)
        size_px = 1;

    for (int i = 0; i < font_cache_n; i++)
    {
        if (font_cache_sz[i] == size_px)
            return font_cache[i];
    }

    if (font_cache_n >= 64)
        return NULL;

    HFONT f = CreateFontW(
        -size_px,
        0, 0, 0,
        FW_NORMAL,
        FALSE, FALSE, FALSE,
        DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS,
        CLIP_DEFAULT_PRECIS,
        CLEARTYPE_QUALITY,
        DEFAULT_PITCH,
        L"Segoe UI");

    if (!f)
        return NULL;

    font_cache_sz[font_cache_n] = size_px;
    font_cache[font_cache_n] = f;
    font_cache_n++;

    return f;
}

static HBRUSH get_brush(COLORREF color)
{
    for (int i = 0; i < brush_cache_n; i++)
    {
        if (brush_cache_col[i] == color)
            return brush_cache[i];
    }

    if (brush_cache_n >= 128)
        return NULL;

    HBRUSH b = CreateSolidBrush(color);

    if (!b)
        return NULL;

    brush_cache_col[brush_cache_n] = color;
    brush_cache[brush_cache_n] = b;
    brush_cache_n++;

    return b;
}

static void free_resource_caches(void)
{
    for (int i = 0; i < font_cache_n; i++)
    {
        if (font_cache[i])
            DeleteObject(font_cache[i]);

        font_cache[i] = NULL;
    }

    for (int i = 0; i < brush_cache_n; i++)
    {
        if (brush_cache[i])
            DeleteObject(brush_cache[i]);

        brush_cache[i] = NULL;
    }

    font_cache_n = 0;
    brush_cache_n = 0;
}

/* ---------------------------------------------------------
   Backbuffer
--------------------------------------------------------- */

static void free_backbuffer(void)
{
    if (back_dc && back_old_bmp)
    {
        SelectObject(back_dc, back_old_bmp);
    }

    back_old_bmp = NULL;

    if (back_bmp)
    {
        DeleteObject(back_bmp);
        back_bmp = NULL;
    }

    if (back_dc)
    {
        DeleteDC(back_dc);
        back_dc = NULL;
    }

    back_w = 0;
    back_h = 0;
}

static int ensure_backbuffer(HWND hwnd, int w, int h)
{
    if (w <= 0 || h <= 0)
        return 0;

    if (back_dc && back_bmp && back_old_bmp &&
        back_w == w && back_h == h)
    {
        return 1;
    }

    free_backbuffer();

    HDC screen = GetDC(hwnd);

    if (!screen)
        return 0;

    HDC new_dc = CreateCompatibleDC(screen);

    if (!new_dc)
    {
        ReleaseDC(hwnd, screen);
        return 0;
    }

    BITMAPINFO bmi = {0};

    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = w;
    bmi.bmiHeader.biHeight = -h;
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;

    void *bits = NULL;

    HBITMAP new_bmp = CreateDIBSection(
        screen,
        &bmi,
        DIB_RGB_COLORS,
        &bits,
        NULL,
        0);

    ReleaseDC(hwnd, screen);

    if (!new_bmp || !bits)
    {
        if (new_bmp)
            DeleteObject(new_bmp);

        DeleteDC(new_dc);
        return 0;
    }

    HGDIOBJ old = SelectObject(new_dc, new_bmp);

    if (!old || old == HGDI_ERROR)
    {
        DeleteObject(new_bmp);
        DeleteDC(new_dc);
        return 0;
    }

    back_dc = new_dc;
    back_bmp = new_bmp;
    back_old_bmp = (HBITMAP)old;

    back_w = w;
    back_h = h;

    return 1;
}

/* ---------------------------------------------------------
   Anti-aliased rounded rectangles (GDI+ flat API)
--------------------------------------------------------- */
typedef struct GpGraphics GpGraphics;
typedef struct GpPath GpPath;
typedef struct GpBrush GpBrush;
typedef struct GpPen GpPen;
typedef struct GpImage GpImage;
typedef struct GpMatrix GpMatrix;
typedef struct GpFont GpFont;
typedef struct GpFontFamily GpFontFamily;
typedef struct GpStringFormat GpStringFormat;
typedef struct GpImageAttributes GpImageAttributes;
typedef int GpStatus;
typedef struct GdipRectI { int X, Y, Width, Height; } GdipRectI;
typedef struct GdipRectF { float X, Y, Width, Height; } GdipRectF;
typedef struct GdiplusStartupInput {
    UINT32 GdiplusVersion;
    void *DebugEventCallback;
    BOOL SuppressBackgroundThread;
    BOOL SuppressExternalCodecs;
} GdiplusStartupInput;

static HMODULE gdiplus_module = NULL;
static ULONG_PTR gdiplus_token = 0;
static int gdiplus_attempted = 0;

typedef GpStatus (WINAPI *FnGdipCreateFromHDC)(HDC, GpGraphics **);
typedef GpStatus (WINAPI *FnGdipDeleteGraphics)(GpGraphics *);
typedef GpStatus (WINAPI *FnGdipSetSmoothingMode)(GpGraphics *, int);
typedef GpStatus (WINAPI *FnGdipSetPageUnit)(GpGraphics *, int);
typedef GpStatus (WINAPI *FnGdipCreatePath)(int, GpPath **);
typedef GpStatus (WINAPI *FnGdipAddPathArc)(GpPath *, float, float, float, float, float, float);
typedef GpStatus (WINAPI *FnGdipAddPathLine)(GpPath *, float, float, float, float);
typedef GpStatus (WINAPI *FnGdipClosePathFigure)(GpPath *);
typedef GpStatus (WINAPI *FnGdipCreateSolidFill)(unsigned int, GpBrush **);
typedef GpStatus (WINAPI *FnGdipFillPath)(GpGraphics *, GpBrush *, GpPath *);
typedef GpStatus (WINAPI *FnGdipCreatePen1)(unsigned int, float, int, GpPen **);
typedef GpStatus (WINAPI *FnGdipDrawPath)(GpGraphics *, GpPen *, GpPath *);
typedef GpStatus (WINAPI *FnGdipDeleteBrush)(GpBrush *);
typedef GpStatus (WINAPI *FnGdipDeletePen)(GpPen *);
typedef GpStatus (WINAPI *FnGdipDeletePath)(GpPath *);
typedef GpStatus (WINAPI *FnGdipLoadImageFromFile)(const WCHAR *, GpImage **);
typedef GpStatus (WINAPI *FnGdipDrawImageRectI)(GpGraphics *, GpImage *, int, int, int, int);
typedef GpStatus (WINAPI *FnGdipCreateMatrix2)(float, float, float, float, float, float, GpMatrix **);
typedef GpStatus (WINAPI *FnGdipDeleteMatrix)(GpMatrix *);
typedef GpStatus (WINAPI *FnGdipSetWorldTransform)(GpGraphics *, GpMatrix *);
typedef GpStatus (WINAPI *FnGdipResetWorldTransform)(GpGraphics *);
typedef GpStatus (WINAPI *FnGdipFillRectangleI)(GpGraphics *, GpBrush *, int, int, int, int);
typedef GpStatus (WINAPI *FnGdipCreateLineBrushFromRectI)(const GdipRectI *, unsigned int, unsigned int, int, int, GpBrush **);
typedef GpStatus (WINAPI *FnGdipCreateFontFamilyFromName)(const WCHAR *, void *, GpFontFamily **);
typedef GpStatus (WINAPI *FnGdipDeleteFontFamily)(GpFontFamily *);
typedef GpStatus (WINAPI *FnGdipCreateFont)(const GpFontFamily *, float, int, int, GpFont **);
typedef GpStatus (WINAPI *FnGdipDeleteFont)(GpFont *);
typedef GpStatus (WINAPI *FnGdipCreateStringFormat)(int, int, GpStringFormat **);
typedef GpStatus (WINAPI *FnGdipDeleteStringFormat)(GpStringFormat *);
typedef GpStatus (WINAPI *FnGdipSetStringFormatFlags)(GpStringFormat *, int);
typedef GpStatus (WINAPI *FnGdipSetStringFormatTrimming)(GpStringFormat *, int);
typedef GpStatus (WINAPI *FnGdipSetStringFormatAlign)(GpStringFormat *, int);
typedef GpStatus (WINAPI *FnGdipDrawString)(GpGraphics *, const WCHAR *, int, const GpFont *, const GdipRectF *, const GpStringFormat *, const GpBrush *);
typedef GpStatus (WINAPI *FnGdipSetClipPath)(GpGraphics *, GpPath *, int);
typedef GpStatus (WINAPI *FnGdipResetClip)(GpGraphics *);
typedef GpStatus (WINAPI *FnGdipCreateImageAttributes)(GpImageAttributes **);
typedef GpStatus (WINAPI *FnGdipDisposeImageAttributes)(GpImageAttributes *);
typedef GpStatus (WINAPI *FnGdipSetImageAttributesColorMatrix)(GpImageAttributes *, int, const void *, const void *, int);
typedef GpStatus (WINAPI *FnGdipDrawImageRectRectI)(GpGraphics *, GpImage *, int, int, int, int, int, int, int, int, int, GpImageAttributes *, void *, void *);
typedef GpStatus (WINAPI *FnGdipGetImageWidth)(GpImage *, UINT *);
typedef GpStatus (WINAPI *FnGdipGetImageHeight)(GpImage *, UINT *);
typedef GpStatus (WINAPI *FnGdipCreateBitmapFromScan0)(int, int, int, int, void *, GpImage **);
typedef GpStatus (WINAPI *FnGdipDisposeImage)(GpImage *);

static FnGdipCreateFromHDC pGdipCreateFromHDC;
static FnGdipDeleteGraphics pGdipDeleteGraphics;
static FnGdipSetSmoothingMode pGdipSetSmoothingMode;
static FnGdipSetPageUnit pGdipSetPageUnit;
static FnGdipCreatePath pGdipCreatePath;
static FnGdipAddPathArc pGdipAddPathArc;
static FnGdipAddPathLine pGdipAddPathLine;
static FnGdipClosePathFigure pGdipClosePathFigure;
static FnGdipCreateSolidFill pGdipCreateSolidFill;
static FnGdipFillPath pGdipFillPath;
static FnGdipCreatePen1 pGdipCreatePen1;
static FnGdipDrawPath pGdipDrawPath;
static FnGdipDeleteBrush pGdipDeleteBrush;
static FnGdipDeletePen pGdipDeletePen;
static FnGdipDeletePath pGdipDeletePath;
static FnGdipLoadImageFromFile pGdipLoadImageFromFile;
static FnGdipDrawImageRectI pGdipDrawImageRectI;
static FnGdipCreateMatrix2 pGdipCreateMatrix2;
static FnGdipDeleteMatrix pGdipDeleteMatrix;
static FnGdipSetWorldTransform pGdipSetWorldTransform;
static FnGdipResetWorldTransform pGdipResetWorldTransform;
static FnGdipFillRectangleI pGdipFillRectangleI;
static FnGdipCreateLineBrushFromRectI pGdipCreateLineBrushFromRectI;
static FnGdipCreateFontFamilyFromName pGdipCreateFontFamilyFromName;
static FnGdipDeleteFontFamily pGdipDeleteFontFamily;
static FnGdipCreateFont pGdipCreateFont;
static FnGdipDeleteFont pGdipDeleteFont;
static FnGdipCreateStringFormat pGdipCreateStringFormat;
static FnGdipDeleteStringFormat pGdipDeleteStringFormat;
static FnGdipSetStringFormatFlags pGdipSetStringFormatFlags;
static FnGdipSetStringFormatTrimming pGdipSetStringFormatTrimming;
static FnGdipSetStringFormatAlign pGdipSetStringFormatAlign;
static FnGdipDrawString pGdipDrawString;
static FnGdipSetClipPath pGdipSetClipPath;
static FnGdipResetClip pGdipResetClip;
static FnGdipCreateImageAttributes pGdipCreateImageAttributes;
static FnGdipDisposeImageAttributes pGdipDisposeImageAttributes;
static FnGdipSetImageAttributesColorMatrix pGdipSetImageAttributesColorMatrix;
static FnGdipDrawImageRectRectI pGdipDrawImageRectRectI;
static FnGdipGetImageWidth pGdipGetImageWidth;
static FnGdipGetImageHeight pGdipGetImageHeight;
static FnGdipCreateBitmapFromScan0 pGdipCreateBitmapFromScan0;
static FnGdipDisposeImage pGdipDisposeImage;

static int init_gdiplus(void)
{
    if (gdiplus_attempted)
        return gdiplus_token != 0;
    gdiplus_attempted = 1;

    gdiplus_module = LoadLibraryW(L"gdiplus.dll");
    if (!gdiplus_module)
        return 0;

#define LOAD_GDIP(name) p##name = (Fn##name)GetProcAddress(gdiplus_module, #name)
    LOAD_GDIP(GdipCreateFromHDC);
    LOAD_GDIP(GdipDeleteGraphics);
    LOAD_GDIP(GdipSetSmoothingMode);
    LOAD_GDIP(GdipSetPageUnit);
    LOAD_GDIP(GdipCreatePath);
    LOAD_GDIP(GdipAddPathArc);
    LOAD_GDIP(GdipAddPathLine);
    LOAD_GDIP(GdipClosePathFigure);
    LOAD_GDIP(GdipCreateSolidFill);
    LOAD_GDIP(GdipFillPath);
    LOAD_GDIP(GdipCreatePen1);
    LOAD_GDIP(GdipDrawPath);
    LOAD_GDIP(GdipDeleteBrush);
    LOAD_GDIP(GdipDeletePen);
    LOAD_GDIP(GdipDeletePath);
    LOAD_GDIP(GdipLoadImageFromFile);
    LOAD_GDIP(GdipDrawImageRectI);
    LOAD_GDIP(GdipCreateMatrix2);
    LOAD_GDIP(GdipDeleteMatrix);
    LOAD_GDIP(GdipSetWorldTransform);
    LOAD_GDIP(GdipResetWorldTransform);
    LOAD_GDIP(GdipFillRectangleI);
    LOAD_GDIP(GdipCreateLineBrushFromRectI);
    LOAD_GDIP(GdipCreateFontFamilyFromName);
    LOAD_GDIP(GdipDeleteFontFamily);
    LOAD_GDIP(GdipCreateFont);
    LOAD_GDIP(GdipDeleteFont);
    LOAD_GDIP(GdipCreateStringFormat);
    LOAD_GDIP(GdipDeleteStringFormat);
    LOAD_GDIP(GdipSetStringFormatFlags);
    LOAD_GDIP(GdipSetStringFormatTrimming);
    LOAD_GDIP(GdipSetStringFormatAlign);
    LOAD_GDIP(GdipDrawString);
    LOAD_GDIP(GdipSetClipPath);
    LOAD_GDIP(GdipResetClip);
    LOAD_GDIP(GdipCreateImageAttributes);
    LOAD_GDIP(GdipDisposeImageAttributes);
    LOAD_GDIP(GdipSetImageAttributesColorMatrix);
    LOAD_GDIP(GdipDrawImageRectRectI);
    LOAD_GDIP(GdipGetImageWidth);
    LOAD_GDIP(GdipGetImageHeight);
    LOAD_GDIP(GdipCreateBitmapFromScan0);
    LOAD_GDIP(GdipDisposeImage);
#undef LOAD_GDIP

    if (!pGdipCreateFromHDC || !pGdipDeleteGraphics ||
        !pGdipSetSmoothingMode || !pGdipSetPageUnit ||
        !pGdipCreatePath || !pGdipAddPathArc || !pGdipAddPathLine ||
        !pGdipClosePathFigure || !pGdipCreateSolidFill ||
        !pGdipFillPath || !pGdipCreatePen1 || !pGdipDrawPath ||
        !pGdipDeleteBrush || !pGdipDeletePen || !pGdipDeletePath ||
        !pGdipLoadImageFromFile || !pGdipDrawImageRectI ||
        !pGdipCreateMatrix2 || !pGdipDeleteMatrix ||
        !pGdipSetWorldTransform ||
        !pGdipFillRectangleI || !pGdipCreateLineBrushFromRectI ||
        !pGdipCreateFontFamilyFromName || !pGdipDeleteFontFamily ||
        !pGdipCreateFont || !pGdipDeleteFont ||
        !pGdipCreateStringFormat || !pGdipDeleteStringFormat ||
        !pGdipSetStringFormatFlags || !pGdipSetStringFormatTrimming ||
        !pGdipSetStringFormatAlign || !pGdipDrawString ||
        !pGdipSetClipPath || !pGdipResetClip ||
        !pGdipCreateImageAttributes || !pGdipDisposeImageAttributes ||
        !pGdipSetImageAttributesColorMatrix || !pGdipDrawImageRectRectI ||
        !pGdipGetImageWidth || !pGdipGetImageHeight ||
        !pGdipCreateBitmapFromScan0 || !pGdipDisposeImage)
        return 0;

    typedef GpStatus (WINAPI *FnGdiplusStartup)(
        ULONG_PTR *, const GdiplusStartupInput *, void *);
    FnGdiplusStartup startup =
        (FnGdiplusStartup)GetProcAddress(gdiplus_module, "GdiplusStartup");
    if (!startup)
        return 0;

    GdiplusStartupInput input = {1, NULL, FALSE, FALSE};
    return startup(&gdiplus_token, &input, NULL) == 0 && gdiplus_token != 0;
}

typedef struct HollowCachedImage {
    WCHAR path[MAX_PATH];
    GpImage *image;
} HollowCachedImage;

static HollowCachedImage hollow_image_cache[128];
static int hollow_image_cache_count = 0;

static GpImage *get_gdiplus_image(const char *utf8_path)
{
    if (!utf8_path || !*utf8_path || !init_gdiplus()) return NULL;
    WCHAR path[MAX_PATH];
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8_path, -1, path, MAX_PATH);
    if (n <= 0) return NULL;

    for (int i = 0; i < hollow_image_cache_count; i++)
        if (lstrcmpiW(hollow_image_cache[i].path, path) == 0)
            return hollow_image_cache[i].image;

    GpImage *image = NULL;
    if (pGdipLoadImageFromFile(path, &image) != 0 || !image) return NULL;
    if (hollow_image_cache_count < 128) {
        int i = hollow_image_cache_count++;
        lstrcpynW(hollow_image_cache[i].path, path, MAX_PATH);
        hollow_image_cache[i].image = image;
    }
    return image;
}

/* Paint colors are 0xRRGGBB (legacy opaque) or 0xAARRGGBB with a non-zero
   alpha byte (motion-stage opacity); a zero alpha byte means legacy opaque. */
static unsigned int argb_color(int color)
{
    unsigned int u = (unsigned int)color;
    unsigned int alpha = (u >> 24) & 0xffu;
    return (alpha ? (alpha << 24) : 0xff000000u) | (u & 0xffffffu);
}

static int color_is_translucent(int color)
{
    unsigned int alpha = ((unsigned int)color >> 24) & 0xffu;
    return alpha > 0 && alpha < 255;
}

/* Image opacity is stored as 1..255 in c->color (0 = legacy opaque). */
static int image_alpha(const HollowCommand *c)
{
    int alpha = c->color;
    if (alpha <= 0) return 255;
    if (alpha > 255) return 255;
    return alpha;
}

typedef struct HollowColorMatrix { float m[5][5]; } HollowColorMatrix;

/* Draws an image through GDI+, scaling its alpha with an ImageAttributes
   color matrix when the motion stage requested partial opacity. */
static GpStatus draw_gdiplus_image_alpha(GpGraphics *graphics, GpImage *image, int x, int y, int w, int h, int alpha)
{
    if (alpha >= 255 || alpha <= 0)
        return pGdipDrawImageRectI(graphics, image, x, y, w, h);
    GpImageAttributes *attrs = NULL;
    if (pGdipCreateImageAttributes(&attrs) != 0 || !attrs)
        return -1;
    HollowColorMatrix matrix = {{{1, 0, 0, 0, 0}, {0, 1, 0, 0, 0}, {0, 0, 1, 0, 0}, {0, 0, 0, (float)alpha / 255.0f, 0}, {0, 0, 0, 0, 1}}};
    UINT src_w = 0, src_h = 0;
    pGdipGetImageWidth(image, &src_w);
    pGdipGetImageHeight(image, &src_h);
    pGdipSetImageAttributesColorMatrix(attrs, 0, &matrix, NULL, 0);
    GpStatus status = pGdipDrawImageRectRectI(
        graphics, image, x, y, w, h, 0, 0, (int)src_w, (int)src_h,
        2 /* UnitPixel */, attrs, NULL, NULL);
    pGdipDisposeImageAttributes(attrs);
    return status;
}

static void draw_image_file_aa(HDC dc, const char *path, int x, int y, int w, int h)
{
    if (w <= 0 || h <= 0) return;
    GpImage *image = get_gdiplus_image(path);
    if (!image) return;
    GpGraphics *graphics = NULL;
    if (pGdipCreateFromHDC(dc, &graphics) != 0 || !graphics) return;
    pGdipSetPageUnit(graphics, 2);
    pGdipSetSmoothingMode(graphics, 4);
    pGdipDrawImageRectI(graphics, image, x, y, w, h);
    pGdipDeleteGraphics(graphics);
}

/* Builds a rounded-rectangle path in device coordinates (radius clamped to
   half the shorter side). */
static int build_round_rect_path(
    float left, float top, float w, float h, float r, GpPath **out)
{
    if (pGdipCreatePath(0, out) != 0 || !*out)
        return 0;

    GpPath *path = *out;
    float right = left + w;
    float bottom = top + h;
    if (r < 0) r = 0;
    float limit = (w < h ? w : h) / 2.0f;
    if (r > limit) r = limit;

    /*
     * GDI+ paths use device coordinates here. Keep the path positioned at
     * the command's actual x/y; a 0-based path would stack every surface
     * at the top-left corner of the backbuffer.
     */
    if (r <= 0.5f) {
        pGdipAddPathLine(path, left, top, right, top);
        pGdipAddPathLine(path, right, top, right, bottom);
        pGdipAddPathLine(path, right, bottom, left, bottom);
        pGdipAddPathLine(path, left, bottom, left, top);
    } else {
        pGdipAddPathArc(path, left, top, 2*r, 2*r, 180, 90);
        pGdipAddPathLine(path, left+r, top, right-r, top);
        pGdipAddPathArc(path, right-2*r, top, 2*r, 2*r, 270, 90);
        pGdipAddPathLine(path, right, top+r, right, bottom-r);
        pGdipAddPathArc(path, right-2*r, bottom-2*r, 2*r, 2*r, 0, 90);
        pGdipAddPathLine(path, right-r, bottom, left+r, bottom);
        pGdipAddPathArc(path, left, bottom-2*r, 2*r, 2*r, 90, 90);
        pGdipAddPathLine(path, left, bottom-r, left, top+r);
    }
    pGdipClosePathFigure(path);
    return 1;
}

static void paint_round_rect_path(
    GpGraphics *graphics, GpPath *path,
    int color, int border_width, int border_color)
{
    GpBrush *brush = NULL;
    GpPen *pen = NULL;
    int has_fill = (unsigned int)color != HOLLOW_COLOR_NONE;
    int has_border = border_width > 0 &&
        (unsigned int)border_color != HOLLOW_COLOR_NONE;

    if (has_fill &&
        pGdipCreateSolidFill(argb_color(color), &brush) == 0 && brush)
        pGdipFillPath(graphics, brush, path);

    if (has_border &&
        pGdipCreatePen1(argb_color(border_color),
                        (float)spx(border_width), 2, &pen) == 0 && pen)
        pGdipDrawPath(graphics, pen, path);

    if (pen) pGdipDeletePen(pen);
    if (brush) pGdipDeleteBrush(brush);
}

static int draw_round_rect_aa(
    HDC dc, int x, int y, int w, int h, int radius,
    int color, int border_width, int border_color)
{
    if (!init_gdiplus())
        return 0;

    GpGraphics *graphics = NULL;
    GpPath *path = NULL;
    int ok = 0;

    if (pGdipCreateFromHDC(dc, &graphics) != 0 || !graphics)
        goto cleanup;
    pGdipSetPageUnit(graphics, 2);       /* UnitPixel */
    pGdipSetSmoothingMode(graphics, 4);  /* SmoothingModeAntiAlias */

    if (!build_round_rect_path((float)x, (float)y, (float)w, (float)h, (float)radius, &path))
        goto cleanup;

    paint_round_rect_path(graphics, path, color, border_width, border_color);
    ok = 1;

cleanup:
    if (path) pGdipDeletePath(path);
    if (graphics) pGdipDeleteGraphics(graphics);
    return ok;
}

/* Paints a box-shadow with layered rounded rectangles: outer shadows are a
   stack of progressively larger, translucent rounded fills (a cheap Gaussian
   falloff); inset shadows fill the box excluding a stack of progressively
   smaller inner holes. alpha is solved so N layers reach the requested ARGB
   alpha at the densest point. Returns 1 when something was painted. */
static int paint_shadow_gdiplus(
    GpGraphics *graphics,
    float x, float y, float w, float h, float r,
    int color, float blur, float dx, float dy, float spread, int inset)
{
    unsigned int uc = (unsigned int)color;
    unsigned int alpha = (uc >> 24) & 0xffu;
    unsigned int rgb = uc & 0xffffffu;
    if (alpha == 0 || w <= 0.0f || h <= 0.0f) return 0;

    int layers = blur > 0.5f ? 10 : 1;
    float target = (float)alpha / 255.0f;
    float layer_alpha = layers > 1 ? 1.0f - powf(1.0f - target, 1.0f / (float)layers) : target;
    unsigned int layer_color = ((unsigned int)(layer_alpha * 255.0f + 0.5f) << 24) | rgb;

    if (!inset) {
        float bx = x + dx - spread;
        float by = y + dy - spread;
        float bw = w + 2.0f * spread;
        float bh = h + 2.0f * spread;
        float br = r + spread;
        if (br < 0.0f) br = 0.0f;
        for (int i = 0; i < layers; i++) {
            float e = blur * (float)(layers - 1 - i) / (float)layers;
            GpPath *path = NULL;
            GpBrush *brush = NULL;
            if (build_round_rect_path(bx - e, by - e, bw + 2.0f * e, bh + 2.0f * e, br + e, &path)) {
                if (pGdipCreateSolidFill(layer_color, &brush) == 0 && brush) {
                    pGdipFillPath(graphics, brush, path);
                    pGdipDeleteBrush(brush);
                }
                pGdipDeletePath(path);
            }
        }
        return 1;
    }

    GpPath *outer = NULL;
    if (!build_round_rect_path(x, y, w, h, r, &outer)) return 0;
    int painted = 0;
    for (int i = 0; i < layers; i++) {
        float e = blur * (float)(layers - 1 - i) / (float)layers;
        float hx = x + dx + spread - e;
        float hy = y + dy + spread - e;
        float hw = w - 2.0f * spread + 2.0f * e;
        float hh = h - 2.0f * spread + 2.0f * e;
        float hr = r - spread + e;
        if (hr < 0.0f) hr = 0.0f;
        GpPath *hole = NULL;
        GpBrush *brush = NULL;
        pGdipResetClip(graphics);
        pGdipSetClipPath(graphics, outer, 1 /* CombineModeIntersect */);
        if (hw > 0.0f && hh > 0.0f && build_round_rect_path(hx, hy, hw, hh, hr, &hole)) {
            pGdipSetClipPath(graphics, hole, 4 /* CombineModeExclude */);
        }
        if (pGdipCreateSolidFill(layer_color, &brush) == 0 && brush) {
            pGdipFillRectangleI(graphics, brush, (int)floorf(x), (int)floorf(y),
                                (int)ceilf(w) + 1, (int)ceilf(h) + 1);
            pGdipDeleteBrush(brush);
            painted = 1;
        }
        if (hole) pGdipDeletePath(hole);
    }
    pGdipResetClip(graphics);
    pGdipDeletePath(outer);
    return painted;
}

static int draw_shadow_aa(HDC dc, const HollowCommand *c)
{
    if (!init_gdiplus()) return 0;
    GpGraphics *graphics = NULL;
    if (pGdipCreateFromHDC(dc, &graphics) != 0 || !graphics) return 0;
    pGdipSetPageUnit(graphics, 2);
    pGdipSetSmoothingMode(graphics, 4);
    int ok = paint_shadow_gdiplus(
        graphics,
        (float)spx(c->x), (float)spx(c->y), (float)spx(c->width), (float)spx(c->height),
        (float)spx(c->border_radius), c->color,
        (float)spx(c->shadow_blur), (float)spx(c->shadow_dx), (float)spx(c->shadow_dy),
        (float)spx(c->shadow_spread), c->shadow_inset);
    pGdipDeleteGraphics(graphics);
    return ok;
}

/*
 * Draws one command through GDI+. With transformed != 0 the command's affine
 * matrix is applied as the world transform; without it the command is painted
 * untransformed (used for translucent geometry, where GDI cannot blend).
 * Coordinates are device pixels (spx), matching the GDI path; only the
 * translation is scaled by the DPI factor inside the matrix. Returns 1 when
 * the command was handled; 0 lets the caller fall back to GDI.
 */
/* Rasterizes a text command with the shared font engine and draws the
   straight-RGBA result through GDI+ as a 32bpp ARGB bitmap (the scan0 buffer
   is converted in place to BGRA). Returns 1 when the text was drawn. */
static int draw_text_engine_gdiplus(GpGraphics *graphics, const HollowCommand *c, int x_px, int y_px)
{
    if (!graphics || !c || !c->text[0] || c->font_size <= 0) return 0;
    int px = spx(c->font_size);
    if (px <= 0) return 0;
    int max_w = c->max_width > 0 ? spx(c->max_width) : 0;
    int weight = c->font_weight > 0 ? c->font_weight : 400;
    int w = 0, h = 0;
    unsigned char *rgba = hollow_font_render(c->text, px, weight, c->color, max_w, c->font_family, &w, &h);
    if (!rgba) return 0;
    if (w <= 0 || h <= 0) {
        hollow_font_free(rgba);
        return 0;
    }
    for (size_t i = 0; i < (size_t)w * (size_t)h; i++) {
        unsigned char tmp = rgba[i * 4 + 0];
        rgba[i * 4 + 0] = rgba[i * 4 + 2];
        rgba[i * 4 + 2] = tmp;
    }
    GpImage *bitmap = NULL;
    int drawn = 0;
    if (pGdipCreateBitmapFromScan0(w, h, w * 4, 0x26200A /* PixelFormat32bppARGB */, rgba, &bitmap) == 0 && bitmap) {
        if (pGdipDrawImageRectI(graphics, bitmap, x_px, y_px, w, h) == 0) drawn = 1;
        pGdipDisposeImage(bitmap);
    }
    hollow_font_free(rgba);
    return drawn;
}

static int draw_gdiplus_command(HDC dc, const HollowCommand *c, int transformed)
{
    if (!init_gdiplus())
        return 0;

    GpGraphics *graphics = NULL;
    GpMatrix *matrix = NULL;
    int ok = 0;
    float scale = hollow_platform_get_dpi_scale();

    if (pGdipCreateFromHDC(dc, &graphics) != 0 || !graphics)
        goto cleanup;
    pGdipSetPageUnit(graphics, 2);       /* UnitPixel */
    pGdipSetSmoothingMode(graphics, 4);  /* SmoothingModeAntiAlias */

    if (transformed) {
        if (pGdipCreateMatrix2(
                c->transform[0], c->transform[1],
                c->transform[2], c->transform[3],
                c->transform[4] * scale, c->transform[5] * scale,
                &matrix) != 0 || !matrix)
            goto cleanup;
        if (pGdipSetWorldTransform(graphics, matrix) != 0)
            goto cleanup;
    }

    switch (c->type) {
    case HOLLOW_CMD_RECT: {
        int w = spx(c->width), h = spx(c->height);
        if (w <= 0 || h <= 0) { ok = 1; break; }
        GpBrush *brush = NULL;
        if (pGdipCreateSolidFill(argb_color(c->color), &brush) == 0 && brush) {
            if (pGdipFillRectangleI(graphics, brush, spx(c->x), spx(c->y), w, h) == 0)
                ok = 1;
            pGdipDeleteBrush(brush);
        }
        break;
    }
    case HOLLOW_CMD_ROUNDRECT: {
        int w = spx(c->width), h = spx(c->height);
        if (w <= 0 || h <= 0) { ok = 1; break; }
        GpPath *path = NULL;
        if (build_round_rect_path((float)spx(c->x), (float)spx(c->y), (float)w, (float)h,
                                  (float)spx(c->border_radius), &path)) {
            paint_round_rect_path(graphics, path,
                                  c->color, c->border_width, c->border_color);
            pGdipDeletePath(path);
            ok = 1;
        }
        break;
    }
    case HOLLOW_CMD_SHADOW: {
        if (paint_shadow_gdiplus(
                graphics,
                (float)spx(c->x), (float)spx(c->y), (float)spx(c->width), (float)spx(c->height),
                (float)spx(c->border_radius), c->color,
                (float)spx(c->shadow_blur), (float)spx(c->shadow_dx), (float)spx(c->shadow_dy),
                (float)spx(c->shadow_spread), c->shadow_inset))
            ok = 1;
        break;
    }
    case HOLLOW_CMD_GRADIENT: {
        GdipRectI rect = { spx(c->x), spx(c->y), spx(c->width), spx(c->height) };
        if (rect.Width <= 0 || rect.Height <= 0) { ok = 1; break; }
        GpBrush *brush = NULL;
        if (pGdipCreateLineBrushFromRectI(
                &rect,
                argb_color(c->color),
                argb_color(c->border_color),
                c->border_width ? 1 : 0, /* vertical : horizontal */
                4,                        /* WrapModeClamp */
                &brush) == 0 && brush) {
            if (pGdipFillRectangleI(graphics, brush, rect.X, rect.Y, rect.Width, rect.Height) == 0)
                ok = 1;
            pGdipDeleteBrush(brush);
        }
        break;
    }
    case HOLLOW_CMD_IMAGE: {
        if (!c->text[0] || c->src_w != 0 || c->src_h != 0)
            break; /* raw DIB blits have no GDI+ transformed path */
        int w = spx(c->width), h = spx(c->height);
        if (w <= 0 || h <= 0) { ok = 1; break; }
        GpImage *image = get_gdiplus_image(c->text);
        if (image && draw_gdiplus_image_alpha(graphics, image, spx(c->x), spx(c->y), w, h, image_alpha(c)) == 0)
            ok = 1;
        break;
    }
    case HOLLOW_CMD_TEXT: {
        if (!c->text[0] || c->font_size <= 0) { ok = 1; break; }
        if (hollow_font_available() &&
            draw_text_engine_gdiplus(graphics, c, spx(c->x), spx(c->y))) {
            ok = 1;
            break;
        }
        GpFontFamily *family = NULL;
        GpFont *font = NULL;
        GpStringFormat *format = NULL;
        GpBrush *brush = NULL;
        WCHAR wtext[1024];
        int n = MultiByteToWideChar(CP_UTF8, 0, c->text, -1, wtext, 1024);
        float px = (float)spx(c->font_size);
        if (n > 0 && px > 0.0f &&
            pGdipCreateFontFamilyFromName(L"Segoe UI", NULL, &family) == 0 && family &&
            pGdipCreateFont(family, px, 0 /* regular */, 2 /* unit pixel */, &font) == 0 && font &&
            pGdipCreateStringFormat(0, 0, &format) == 0 && format &&
            pGdipCreateSolidFill(argb_color(c->color), &brush) == 0 && brush) {
            pGdipSetStringFormatFlags(format, c->text_wrap ? 0 : 0x00001000 /* NoWrap */);
            pGdipSetStringFormatTrimming(format, c->max_width > 0 ? 3 /* EllipsisCharacter */ : 0);
            pGdipSetStringFormatAlign(format, c->text_align == 1 ? 1 : (c->text_align == 2 ? 2 : 0));
            GdipRectF layout;
            layout.X = (float)spx(c->x);
            layout.Y = (float)spx(c->y);
            layout.Width = (float)(c->max_width > 0 ? spx(c->max_width) : 100000);
            layout.Height = (float)spx(c->height > 0 ? c->height : c->font_size * 4);
            if (layout.Width <= 0.0f) layout.Width = 100000.0f;
            if (layout.Height <= 0.0f) layout.Height = px * 4.0f;
            if (pGdipDrawString(graphics, wtext, -1, font, &layout, format, brush) == 0)
                ok = 1;
        }
        if (brush) pGdipDeleteBrush(brush);
        if (format) pGdipDeleteStringFormat(format);
        if (font) pGdipDeleteFont(font);
        if (family) pGdipDeleteFontFamily(family);
        break;
    }
    default:
        break;
    }

cleanup:
    if (matrix) pGdipDeleteMatrix(matrix);
    if (graphics) pGdipDeleteGraphics(graphics);
    return ok;
}

/* ---------------------------------------------------------
   Drawing primitives
--------------------------------------------------------- */

static void draw_round_rect_c(
    HDC dc,
    int px,
    int py,
    int pw,
    int ph,
    int pr,
    int color,
    int border_width,
    int border_color)
{
    if (pw <= 0 || ph <= 0)
        return;

    int maxr = (pw < ph ? pw : ph) / 2;
    if (pr < 0) pr = 0;
    if (pr > maxr) pr = maxr;
    if (draw_round_rect_aa(dc, px, py, pw, ph, pr, color, border_width, border_color))
        return;

    if (pr < 0)
        pr = 0;
    if (pr > maxr)
        pr = maxr;

    int has_fill = (unsigned int)color != HOLLOW_COLOR_NONE;
    int has_border = border_width > 0 &&
        (unsigned int)border_color != HOLLOW_COLOR_NONE;

    if (!has_fill && !has_border)
        return;

    HBRUSH brush = has_fill ? get_brush(to_colorref(color)) : NULL;

    if (brush)
    {
        HGDIOBJ old_brush = SelectObject(dc, brush);
        HGDIOBJ old_pen = SelectObject(
            dc,
            GetStockObject(NULL_PEN));

        RoundRect(
            dc,
            px,
            py,
            px + pw,
            py + ph,
            pr * 2,
            pr * 2);

        SelectObject(dc, old_brush);
        SelectObject(dc, old_pen);
    }

    if (has_border)
    {
        HPEN pen = CreatePen(
            PS_SOLID,
            spx(border_width),
            to_colorref(border_color));

        if (pen)
        {
            HGDIOBJ old_pen = SelectObject(dc, pen);
            HGDIOBJ old_brush = SelectObject(
                dc,
                GetStockObject(NULL_BRUSH));

            RoundRect(
                dc,
                px,
                py,
                px + pw,
                py + ph,
                pr * 2,
                pr * 2);

            SelectObject(dc, old_pen);
            SelectObject(dc, old_brush);

            DeleteObject(pen);
        }
    }
}

/* ---------------------------------------------------------
   Rendering
--------------------------------------------------------- */

/* Implemented in windows_media.c (included below). Draws a decoded video
   frame referenced by a HOLLOW_CMD_IMAGE command with src_w = -media_id. */
static void hollow_media_render_frame(HDC dc, int id, int x, int y, int w, int h);

/* True when a command carries partial opacity that GDI's opaque drawing
   paths cannot blend; such commands are painted through GDI+ instead. */
static int command_needs_gdiplus(const HollowCommand *c)
{
    switch (c->type)
    {
    case HOLLOW_CMD_RECT:
    case HOLLOW_CMD_TEXT:
        return color_is_translucent(c->color);
    case HOLLOW_CMD_ROUNDRECT:
        return color_is_translucent(c->color) ||
               (c->border_width > 0 && color_is_translucent(c->border_color));
    case HOLLOW_CMD_GRADIENT:
        return color_is_translucent(c->color) || color_is_translucent(c->border_color);
    case HOLLOW_CMD_IMAGE:
        return c->src_w == 0 && c->src_h == 0 && c->text[0] != '\0' &&
               c->color > 0 && c->color < 255;
    default:
        return 0;
    }
}

static void render_commands(HDC dc, const RECT *dirty)
{
    int saved = SaveDC(dc);

    if (!saved)
        return;

    IntersectClipRect(
        dc,
        dirty->left,
        dirty->top,
        dirty->right,
        dirty->bottom);

    HBRUSH bg = get_brush(RGB(24, 24, 28));

    if (bg)
        FillRect(dc, dirty, bg);

    SetBkMode(dc, TRANSPARENT);

    int count = hollow_cmd_count();

    for (int i = 0; i < count; i++)
    {
        HollowCommand *c = hollow_cmd_at(i);

        if (!c)
            continue;

        int cmd_saved = 0;

        if (c->clip_w > 0 && c->clip_h > 0)
        {
            cmd_saved = SaveDC(dc);

            if (cmd_saved)
            {
                int clip_left = spx(c->clip_x);
                int clip_top = spx(c->clip_y);
                int clip_right = spx(c->clip_x + c->clip_w);
                int clip_bottom = spx(c->clip_y + c->clip_h);
                int clip_round = 0;

                if (c->clip_radius > 0)
                {
                    clip_round = spx(c->clip_radius);
                    int max_round = ((clip_right - clip_left) < (clip_bottom - clip_top)
                                         ? (clip_right - clip_left)
                                         : (clip_bottom - clip_top)) / 2;
                    if (clip_round > max_round)
                        clip_round = max_round;
                }

                if (clip_round > 0)
                {
                    /* GDI+ Graphics created from the HDC and the GDI paths all
                       honor the DC clip region, so a round region clips every
                       untransformed and transformed draw path below. */
                    HRGN rgn = CreateRoundRectRgn(
                        clip_left, clip_top, clip_right, clip_bottom,
                        clip_round * 2, clip_round * 2);
                    if (rgn)
                    {
                        ExtSelectClipRgn(dc, rgn, RGN_AND);
                        DeleteObject(rgn);
                    }
                    else
                    {
                        IntersectClipRect(dc, clip_left, clip_top, clip_right, clip_bottom);
                    }
                }
                else
                {
                    IntersectClipRect(dc, clip_left, clip_top, clip_right, clip_bottom);
                }
            }
        }

        /* Transformed commands are drawn through GDI+ with the command's
           affine matrix as the world transform; the GDI paths below cannot
           rotate or skew. Translucent geometry (motion-stage opacity) also
           goes through GDI+ so alpha blends. Clipping above stays
           axis-aligned and untransformed. */
        if ((c->has_transform || command_needs_gdiplus(c)) &&
            draw_gdiplus_command(dc, c, c->has_transform))
        {
            if (cmd_saved)
                RestoreDC(dc, cmd_saved);
            continue;
        }

        switch (c->type)
        {

        case HOLLOW_CMD_RECT:
        {
            HBRUSH b = get_brush(to_colorref(c->color));

            if (b)
            {
                RECT r = {
                    spx(c->x),
                    spx(c->y),
                    spx(c->x + c->width),
                    spx(c->y + c->height)};

                FillRect(dc, &r, b);
            }

            break;
        }

        case HOLLOW_CMD_TEXT:
        {
            if (hollow_font_available() && init_gdiplus()) {
                GpGraphics *text_g = NULL;
                if (pGdipCreateFromHDC(dc, &text_g) == 0 && text_g) {
                    int drawn = draw_text_engine_gdiplus(text_g, c, spx(c->x), spx(c->y));
                    pGdipDeleteGraphics(text_g);
                    if (drawn) break;
                }
            }
            HFONT f = get_font(spx(c->font_size));

            if (!f || c->text[0] == '\0')
                break;

            SetTextColor(dc, to_colorref(c->color));

            HFONT old = (HFONT)SelectObject(dc, f);

            WCHAR wtext[1024];

            int n = MultiByteToWideChar(
                CP_UTF8,
                0,
                c->text,
                -1,
                wtext,
                1024);

            if (n > 0)
            {
                int tx = spx(c->x);
                int ty = spx(c->y);

                DWORD flags = DT_TOP | DT_END_ELLIPSIS;

                if (c->text_align == 1)
                    flags |= DT_CENTER;
                else if (c->text_align == 2)
                    flags |= DT_RIGHT;
                else
                    flags |= DT_LEFT;

                if (c->text_wrap)
                    flags |= DT_WORDBREAK;
                else
                    flags |= DT_SINGLELINE;

                if (c->max_width > 0 || c->text_wrap)
                {
                    int rh = c->height > 0
                                 ? c->height
                                 : c->font_size * 4;

                    RECT r = {
                        tx,
                        ty,
                        tx + spx(
                                 c->max_width > 0
                                     ? c->max_width
                                     : 100000),
                        ty + spx(rh)};

                    DrawTextW(dc, wtext, -1, &r, flags);
                }
                else
                {
                    TextOutW(
                        dc,
                        tx,
                        ty,
                        wtext,
                        lstrlenW(wtext));
                }
            }

            SelectObject(dc, old);
            break;
        }

        case HOLLOW_CMD_GRADIENT:
        {
            TRIVERTEX vertices[2];
            vertices[0].x = spx(c->x);
            vertices[0].y = spx(c->y);
            vertices[1].x = spx(c->x + c->width);
            vertices[1].y = spx(c->y + c->height);
            vertices[0].Red = (COLOR16)(((c->color >> 16) & 255) * 257);
            vertices[0].Green = (COLOR16)(((c->color >> 8) & 255) * 257);
            vertices[0].Blue = (COLOR16)((c->color & 255) * 257);
            vertices[0].Alpha = 0xffff;
            vertices[1].Red = (COLOR16)(((c->border_color >> 16) & 255) * 257);
            vertices[1].Green = (COLOR16)(((c->border_color >> 8) & 255) * 257);
            vertices[1].Blue = (COLOR16)((c->border_color & 255) * 257);
            vertices[1].Alpha = 0xffff;
            GRADIENT_RECT gradient = {0, 1};
            GradientFill(dc, vertices, 2, &gradient, 1,
                c->border_width ? GRADIENT_FILL_RECT_V : GRADIENT_FILL_RECT_H);
            break;
        }

        case HOLLOW_CMD_ROUNDRECT:
            draw_round_rect_c(
                dc,
                spx(c->x),
                spx(c->y),
                spx(c->width),
                spx(c->height),
                spx(c->border_radius),
                c->color,
                c->border_width,
                c->border_color);
            break;

        case HOLLOW_CMD_SHADOW:
            draw_shadow_aa(dc, c);
            break;

        case HOLLOW_CMD_LINE:
        {
            HPEN pen = CreatePen(
                PS_SOLID,
                spx(c->border_width > 0 ? c->border_width : 1),
                to_colorref(c->color));

            if (pen)
            {
                HGDIOBJ old = SelectObject(dc, pen);

                MoveToEx(dc, spx(c->x), spx(c->y), NULL);

                LineTo(
                    dc,
                    spx(c->x + c->width),
                    spx(c->y + c->height));

                SelectObject(dc, old);
                DeleteObject(pen);
            }

            break;
        }

        case HOLLOW_CMD_CIRCLE:
        {
            HBRUSH fill = get_brush(to_colorref(c->color));

            HPEN border = NULL;

            if (c->border_width > 0)
            {
                border = CreatePen(
                    PS_SOLID,
                    spx(c->border_width),
                    to_colorref(c->border_color));
            }

            HGDIOBJ old_brush = SelectObject(
                dc,
                fill ? fill : GetStockObject(NULL_BRUSH));

            HGDIOBJ old_pen = SelectObject(
                dc,
                border ? border : GetStockObject(NULL_PEN));

            Ellipse(
                dc,
                spx(c->x),
                spx(c->y),
                spx(c->x + c->width),
                spx(c->y + c->height));

            SelectObject(dc, old_pen);
            SelectObject(dc, old_brush);

            if (border)
                DeleteObject(border);

            break;
        }

        case HOLLOW_CMD_IMAGE:
        {
            if (c->src_w < 0 && c->text[0] == '\0') {
                hollow_media_render_frame(dc, -c->src_w,
                    spx(c->x), spx(c->y), spx(c->width), spx(c->height));
            } else if (c->text[0] != '\0' && c->src_w == 0 && c->src_h == 0) {
                draw_image_file_aa(dc, c->text,
                    spx(c->x), spx(c->y), spx(c->width), spx(c->height));
            } else if (c->text[0] != '\0' && c->src_w > 0 && c->src_h > 0)
            {
                BITMAPINFO bmi = {0};

                bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
                bmi.bmiHeader.biWidth = c->src_w;
                bmi.bmiHeader.biHeight = -c->src_h;
                bmi.bmiHeader.biPlanes = 1;
                bmi.bmiHeader.biBitCount = 32;
                bmi.bmiHeader.biCompression = BI_RGB;

                StretchDIBits(
                    dc,
                    spx(c->x),
                    spx(c->y),
                    spx(c->width),
                    spx(c->height),
                    0,
                    0,
                    c->src_w,
                    c->src_h,
                    c->text,
                    &bmi,
                    DIB_RGB_COLORS,
                    SRCCOPY);
            }

            break;
        }

        default:
            break;
        }

        if (cmd_saved)
            RestoreDC(dc, cmd_saved);
    }

    RestoreDC(dc, saved);
}


/* ---------------------------------------------------------
   Multiple windows and per-window state
--------------------------------------------------------- */

#define HOLLOW_MAX_WINDOWS 16
#define HOLLOW_URL_MAGIC 0x484F4C55u

typedef struct HollowWinRecord {
    HWND hwnd;
    int id;
    char *title;
    int min_w, min_h, max_w, max_h; /* logical client px, 0 = unset */
    HollowCommand *saved_cmds;
    int saved_cmd_count;
    int drop_enabled;
    int pending_resize;
    int minimized;
    int fullscreen;
    LONG_PTR fullscreen_saved_style;
    LONG_PTR fullscreen_saved_exstyle;
    RECT fullscreen_saved_rect;
} HollowWinRecord;

static HollowWinRecord win_records[HOLLOW_MAX_WINDOWS];
static int win_count = 0;
static int win_active = -1;
static int win_next_id = 0;

static WCHAR *utf8_to_wide_alloc(const char *text);
static LRESULT CALLBACK window_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp);
static int win32_uia_handle_wm_getobject(HWND hwnd, WPARAM wp, LPARAM lp, LRESULT *out);

static HollowWinRecord *active_record(void) {
    if (win_active < 0 || win_active >= win_count) return NULL;
    return &win_records[win_active];
}

static int find_window_index(HWND hwnd) {
    if (!hwnd) return -1;
    for (int i = 0; i < win_count; i++)
        if (win_records[i].hwnd == hwnd) return i;
    return -1;
}

static int find_window_id_index(int id) {
    for (int i = 0; i < win_count; i++)
        if (win_records[i].id == id) return i;
    return -1;
}

/* Copies the live (selected window's) command queue and fullscreen
   placement into the active record before switching away. */
static void save_active_window_state(void) {
    if (win_active < 0 || win_active >= win_count) return;
    HollowWinRecord *cur = &win_records[win_active];
    free(cur->saved_cmds);
    cur->saved_cmds = hollow_cmd_save(&cur->saved_cmd_count);
    cur->fullscreen = fullscreen_active;
    cur->fullscreen_saved_style = fullscreen_saved_style;
    cur->fullscreen_saved_exstyle = fullscreen_saved_exstyle;
    cur->fullscreen_saved_rect = fullscreen_saved_rect;
}

/* Makes record index the selected window (index < 0 selects nothing). */
static void load_window_state(int index) {
    if (index >= 0 && index < win_count) {
        HollowWinRecord *next = &win_records[index];
        win_active = index;
        window_handle = next->hwnd;
        running = 1;
        fullscreen_active = next->fullscreen;
        fullscreen_saved_style = next->fullscreen_saved_style;
        fullscreen_saved_exstyle = next->fullscreen_saved_exstyle;
        fullscreen_saved_rect = next->fullscreen_saved_rect;
        hollow_cmd_restore(next->saved_cmds, next->saved_cmd_count);
        free(next->saved_cmds);
        next->saved_cmds = NULL;
        next->saved_cmd_count = 0;
        update_dpi(next->hwnd);
        free_backbuffer();
        if (next->pending_resize) {
            next->pending_resize = 0;
            hollow_platform_push_resize();
        }
    } else {
        win_active = -1;
        window_handle = NULL;
        running = 0;
        fullscreen_active = 0;
        hollow_cmd_restore(NULL, 0);
        free_backbuffer();
    }
}

static void switch_active_window(int index) {
    if (index == win_active) return;
    save_active_window_state();
    load_window_state(index);
}

static void remove_window_record(HWND hwnd) {
    int idx = find_window_index(hwnd);
    if (idx < 0) return;
    int was_active = (idx == win_active);
    int id = win_records[idx].id;
    hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_QUIT, id);
    free(win_records[idx].saved_cmds);
    win_records[idx].saved_cmds = NULL;
    free(win_records[idx].title);
    win_records[idx].title = NULL;
    for (int i = idx; i < win_count - 1; i++) win_records[i] = win_records[i + 1];
    win_count--;
    memset(&win_records[win_count], 0, sizeof(HollowWinRecord));
    if (was_active) {
        win_active = -1;
        window_handle = NULL;
        running = 0;
        fullscreen_active = 0;
        if (win_count > 0) {
            load_window_state(0);
        } else {
            hollow_cmd_restore(NULL, 0);
            free_backbuffer();
            free_resource_caches();
            win_next_id = 0;
            PostQuitMessage(0);
        }
    } else if (win_active > idx) {
        win_active--;
    }
}

static HWND create_hollow_hwnd(int width, int height, const char *title,
                               int x, int y, int flags) {
    init_dpi();
    HINSTANCE inst = GetModuleHandleW(NULL);
    if (!class_registered) {
        WNDCLASSW wc = {0};
        wc.lpfnWndProc = window_proc;
        wc.hInstance = inst;
        wc.lpszClassName = L"HollowWindow";
        wc.hCursor = LoadCursorW(NULL, MAKEINTRESOURCEW(32512));
        if (!RegisterClassW(&wc)) return NULL;
        class_registered = 1;
    }
    int frameless = (flags & HOLLOW_WINDOW_FRAMELESS) != 0;
    DWORD style = frameless ? WS_POPUP : WS_OVERLAPPEDWINDOW;
    DWORD exstyle = 0;
    if (flags & HOLLOW_WINDOW_TOPMOST) exstyle |= WS_EX_TOPMOST;
    if (width < 1) width = 1;
    if (height < 1) height = 1;
    RECT desired = {0, 0, spx(width), spx(height)};
    if (!AdjustWindowRectEx(&desired, style, FALSE, exstyle)) return NULL;
    WCHAR *wide_title = utf8_to_wide_alloc(title && title[0] ? title : "Project Hollow");
    int px = CW_USEDEFAULT;
    int py = CW_USEDEFAULT;
    if (flags & HOLLOW_WINDOW_POSITIONED) {
        px = spx(x);
        py = spx(y);
    }
    HWND hwnd = CreateWindowExW(
        exstyle, L"HollowWindow",
        wide_title ? wide_title : L"Project Hollow",
        style, px, py,
        desired.right - desired.left, desired.bottom - desired.top,
        NULL, NULL, inst, NULL);
    if (wide_title) free(wide_title);
    return hwnd;
}

static int register_window_record(HWND hwnd, const char *title, int id) {
    if (!hwnd || win_count >= HOLLOW_MAX_WINDOWS) return -1;
    HollowWinRecord *rec = &win_records[win_count];
    memset(rec, 0, sizeof(*rec));
    rec->hwnd = hwnd;
    rec->id = id;
    rec->title = hollow_strdup(title && title[0] ? title : "Project Hollow");
    if (!rec->title) rec->title = hollow_strdup("");
    win_count++;
    return win_count - 1;
}

static void show_new_window(HWND hwnd) {
    /* The first ShowWindow call on a process ignores its nCmdShow argument
       when the launcher supplied STARTUPINFO.wShowWindow (VS Code and other
       ConPTY terminals pass SW_HIDE, which left the window invisible).
       Consume that first call, then show and focus the window explicitly. */
    ShowWindow(hwnd, SW_SHOWDEFAULT);
    ShowWindow(hwnd, SW_SHOW);
    SetForegroundWindow(hwnd);
    UpdateWindow(hwnd);
}

static void set_window_drop_enabled(HWND hwnd, int enabled) {
    DragAcceptFiles(hwnd, enabled ? TRUE : FALSE);
    HMODULE u32 = GetModuleHandleW(L"user32.dll");
    if (u32) {
        typedef BOOL (WINAPI *ChangeFilterFn)(HWND, UINT, DWORD, void *);
        ChangeFilterFn fn = (ChangeFilterFn)GetProcAddress(u32, "ChangeWindowMessageFilterEx");
        if (fn) {
            fn(hwnd, WM_DROPFILES, 1 /* MSGFLT_ALLOW */, NULL);
            fn(hwnd, WM_COPYDATA, 1, NULL);
            fn(hwnd, 0x0049 /* WM_COPYGLOBALDATA */, 1, NULL);
        }
    }
}

static void handle_drop_files(HDROP hdrop) {
    if (!hdrop) return;
    UINT count = DragQueryFileW(hdrop, 0xFFFFFFFFu, NULL, 0);
    POINT pt;
    pt.x = 0;
    pt.y = 0;
    DragQueryPoint(hdrop, &pt);
    float s = hollow_platform_get_dpi_scale();
    if (s <= 0.0f) s = 1.0f;
    int lx = (int)(pt.x / s + 0.5f);
    int ly = (int)(pt.y / s + 0.5f);
    if (count > 0) {
        if (count > 256) count = 256;
        const char **paths = (const char **)calloc((size_t)count, sizeof(char *));
        if (paths) {
            int stored = 0;
            for (UINT i = 0; i < count; i++) {
                UINT len = DragQueryFileW(hdrop, i, NULL, 0);
                if (len == 0) continue;
                WCHAR *wide = (WCHAR *)malloc(((size_t)len + 1) * sizeof(WCHAR));
                if (!wide) continue;
                if (DragQueryFileW(hdrop, i, wide, len + 1) > 0) {
                    int u8len = WideCharToMultiByte(CP_UTF8, 0, wide, -1, NULL, 0, NULL, NULL);
                    if (u8len > 0) {
                        char *u8 = (char *)malloc((size_t)u8len);
                        if (u8 && WideCharToMultiByte(CP_UTF8, 0, wide, -1, u8, u8len, NULL, NULL) > 0)
                            paths[stored++] = u8;
                        else
                            free(u8);
                    }
                }
                free(wide);
            }
            if (stored > 0) hollow_platform_push_drop(paths, stored, lx, ly);
            for (int i = 0; i < stored; i++) free((void *)paths[i]);
            free(paths);
        }
    }
    DragFinish(hdrop);
}

/* ---------------------------------------------------------
   Window procedure
--------------------------------------------------------- */

static LRESULT CALLBACK window_proc(
    HWND hwnd,
    UINT msg,
    WPARAM wp,
    LPARAM lp)
{
    switch (msg)
    {

    case HOLLOW_TRAY_CALLBACK_MSG:
        switch ((UINT)LOWORD(lp)) {
        case WM_LBUTTONDOWN:
            tray_suppress_next_up = 0;
            break;
        case WM_LBUTTONUP:
            if (tray_suppress_next_up)
                tray_suppress_next_up = 0;
            else
                push_tray_event(HOLLOW_TRAY_EVENT_CLICK);
            break;
        case WM_LBUTTONDBLCLK:
            tray_suppress_next_up = 1;
            push_tray_event(HOLLOW_TRAY_EVENT_DOUBLE_CLICK);
            break;
        case WM_RBUTTONUP:
        case WM_CONTEXTMENU:
            push_tray_event(HOLLOW_TRAY_EVENT_RIGHT_CLICK);
            break;
        case NIN_BALLOONUSERCLICK:
            push_tray_event(HOLLOW_TRAY_EVENT_NOTIFICATION_CLICK);
            break;
        default:
            break;
        }
        return 0;

    case WM_ERASEBKGND:
        return 1;

    case WM_CLOSE:
        DestroyWindow(hwnd);
        return 0;

    case WM_SIZE:
    {
        int idx = find_window_index(hwnd);
        HollowWinRecord *rec = idx >= 0 ? &win_records[idx] : NULL;
        if (rec) {
            if (wp == SIZE_MINIMIZED) {
                if (!rec->minimized) {
                    rec->minimized = 1;
                    hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_BACKGROUND, rec->id);
                }
                rec->pending_resize = 1;
            } else {
                if (rec->minimized) {
                    rec->minimized = 0;
                    hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_FOREGROUND, rec->id);
                }
                if (idx == win_active) hollow_platform_push_resize();
                else rec->pending_resize = 1;
            }
        } else {
            hollow_platform_push_resize();
        }
        InvalidateRect(hwnd, NULL, FALSE);
        return 0;
    }

    case WM_DPICHANGED:
    {
        RECT *s = (RECT *)lp;

        SetWindowPos(
            hwnd,
            NULL,
            s->left,
            s->top,
            s->right - s->left,
            s->bottom - s->top,
            SWP_NOZORDER | SWP_NOACTIVATE);

        update_dpi(hwnd);

        free_backbuffer();

        hollow_platform_push_resize();

        InvalidateRect(hwnd, NULL, FALSE);

        return 0;
    }

    case WM_LBUTTONDOWN:
    {
        int x = (int)(short)LOWORD(lp);
        int y = (int)(short)HIWORD(lp);

        float s = hollow_platform_get_dpi_scale();

        if (s <= 0.0f)
            s = 1.0f;

        SetCapture(hwnd);

        hollow_platform_push_click(
            (int)(x / s + 0.5f),
            (int)(y / s + 0.5f));

        return 0;
    }

    case WM_LBUTTONUP:
        if (GetCapture() == hwnd)
            ReleaseCapture();

        hollow_platform_push_mouse_up();
        return 0;

    case WM_RBUTTONDOWN:
    {
        int x = (int)(short)LOWORD(lp);
        int y = (int)(short)HIWORD(lp);

        float s = hollow_platform_get_dpi_scale();

        if (s <= 0.0f)
            s = 1.0f;

        hollow_platform_push_right_click(
            (int)(x / s + 0.5f),
            (int)(y / s + 0.5f));

        return 0;
    }

    case WM_MOUSEMOVE:
    {
        int x = (int)(short)LOWORD(lp);
        int y = (int)(short)HIWORD(lp);

        float s = hollow_platform_get_dpi_scale();

        if (s <= 0.0f)
            s = 1.0f;

        hollow_platform_push_mouse_move(
            (int)(x / s + 0.5f),
            (int)(y / s + 0.5f));

        return 0;
    }

    case WM_MOUSEWHEEL:
    {
        POINT pt;

        pt.x = (LONG)(short)LOWORD(lp);
        pt.y = (LONG)(short)HIWORD(lp);

        ScreenToClient(hwnd, &pt);

        float s = hollow_platform_get_dpi_scale();

        if (s <= 0.0f)
            s = 1.0f;

        int delta = GET_WHEEL_DELTA_WPARAM(wp);

        hollow_platform_push_scroll(
            (int)(pt.x / s + 0.5f),
            (int)(pt.y / s + 0.5f),
            delta > 0 ? 1 : -1);

        return 0;
    }

    case WM_KEYDOWN:
    case WM_SYSKEYDOWN:
        hollow_platform_push_key_event(
            1,
            (int)wp,
            current_key_modifiers(),
            (int)((((ULONG_PTR)lp) >> 30) & 1),
            0);

        /* Keep system-key behavior (Alt+F4, system menu) native. */
        if (msg == WM_KEYDOWN)
            return 0;
        break;

    case WM_KEYUP:
    case WM_SYSKEYUP:
        hollow_platform_push_key_event(
            2, (int)wp, current_key_modifiers(), 0, 0);

        if (msg == WM_KEYUP)
            return 0;
        break;

    case WM_CHAR:
    {
        WCHAR ch = (WCHAR)wp;

        if (ch >= 0xD800 && ch <= 0xDBFF) {
            if (pending_high_surrogate)
                push_text_codepoint(0xFFFD);
            pending_high_surrogate = ch;
        } else if (ch >= 0xDC00 && ch <= 0xDFFF) {
            if (pending_high_surrogate) {
                unsigned int cp = 0x10000u
                    + (((unsigned int)pending_high_surrogate - 0xD800u) << 10)
                    + ((unsigned int)ch - 0xDC00u);
                pending_high_surrogate = 0;
                push_text_codepoint(cp);
            } else {
                push_text_codepoint(0xFFFD);
            }
        } else {
            if (pending_high_surrogate) {
                pending_high_surrogate = 0;
                push_text_codepoint(0xFFFD);
            }
            push_text_codepoint((unsigned int)ch);
        }

        return 0;
    }

    case WM_UNICHAR:
        if (wp == UNICODE_NOCHAR)
            return TRUE;
        if (pending_high_surrogate) {
            pending_high_surrogate = 0;
            push_text_codepoint(0xFFFD);
        }
        push_text_codepoint((unsigned int)wp);
        return 0;

    case WM_SETFOCUS:
    {
        int idx = find_window_index(hwnd);
        if (idx >= 0)
            hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_FOCUS, win_records[idx].id);
        return 0;
    }

    case WM_KILLFOCUS:
    {
        int idx = find_window_index(hwnd);
        if (idx >= 0)
            hollow_platform_push_lifecycle(HOLLOW_LIFECYCLE_BLUR, win_records[idx].id);
        pending_high_surrogate = 0;
        break;
    }

    case WM_SETTINGCHANGE:
    case WM_THEMECHANGED:
    {
        if (msg == WM_THEMECHANGED || (lp && lstrcmpiW((LPCWSTR)lp, L"ImmersiveColorSet") == 0)) {
            int theme = hollow_get_system_theme();
            if (theme == 1 || theme == 2) hollow_platform_push_appearance(theme);
        }
        break;
    }

    case WM_GETMINMAXINFO:
    {
        int idx = find_window_index(hwnd);
        if (idx >= 0) {
            HollowWinRecord *rec = &win_records[idx];
            MINMAXINFO *mmi = (MINMAXINFO *)lp;
            DWORD style = (DWORD)GetWindowLongPtrW(hwnd, GWL_STYLE);
            DWORD ex = (DWORD)GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            if (mmi && (rec->min_w > 0 || rec->min_h > 0)) {
                RECT r = {0, 0, spx(rec->min_w > 0 ? rec->min_w : 1),
                          spx(rec->min_h > 0 ? rec->min_h : 1)};
                if (AdjustWindowRectEx(&r, style, FALSE, ex)) {
                    if (rec->min_w > 0)
                        mmi->ptMinTrackSize.x = r.right - r.left;
                    if (rec->min_h > 0)
                        mmi->ptMinTrackSize.y = r.bottom - r.top;
                }
            }
            if (mmi && (rec->max_w > 0 || rec->max_h > 0)) {
                RECT r = {0, 0, spx(rec->max_w > 0 ? rec->max_w : 1),
                          spx(rec->max_h > 0 ? rec->max_h : 1)};
                if (AdjustWindowRectEx(&r, style, FALSE, ex)) {
                    if (rec->max_w > 0)
                        mmi->ptMaxTrackSize.x = r.right - r.left;
                    if (rec->max_h > 0)
                        mmi->ptMaxTrackSize.y = r.bottom - r.top;
                }
            }
        }
        return 0;
    }

    case WM_GETOBJECT:
    {
        LRESULT uia_result = 0;
        if (win32_uia_handle_wm_getobject(hwnd, wp, lp, &uia_result))
            return uia_result;
        break;
    }

    case WM_DROPFILES:
        handle_drop_files((HDROP)wp);
        return 0;

    case WM_COPYDATA:
    {
        COPYDATASTRUCT *cds = (COPYDATASTRUCT *)lp;
        if (cds && cds->dwData == (ULONG_PTR)HOLLOW_URL_MAGIC && cds->lpData && cds->cbData > 0) {
            int len = (int)cds->cbData;
            if (len > 8192) len = 8192;
            char *url = (char *)malloc((size_t)len + 1);
            if (url) {
                memcpy(url, cds->lpData, (size_t)len);
                url[len] = '\0';
                hollow_platform_push_url(url);
                free(url);
            }
            return TRUE;
        }
        break;
    }

    case WM_SETCURSOR:
    {
        if (LOWORD(lp) == HTCLIENT)
        {
            int c = hollow_platform_get_cursor_type();

            LPCWSTR id = MAKEINTRESOURCEW(32512);

            switch (c)
            {
            case HOLLOW_CURSOR_HAND:
                id = MAKEINTRESOURCEW(32649);
                break;

            case HOLLOW_CURSOR_IBEAM:
                id = MAKEINTRESOURCEW(32513);
                break;

            case HOLLOW_CURSOR_SIZENS:
                id = MAKEINTRESOURCEW(32645);
                break;

            case HOLLOW_CURSOR_SIZEWE:
                id = MAKEINTRESOURCEW(32644);
                break;

            case HOLLOW_CURSOR_WAIT:
                id = MAKEINTRESOURCEW(32514);
                break;

            case HOLLOW_CURSOR_CROSS:
                id = MAKEINTRESOURCEW(32515);
                break;
            }

            SetCursor(LoadCursorW(NULL, id));

            return TRUE;
        }

        break;
    }

    case WM_DESTROY:
        if (win_count <= 1)
            cleanup_shell_icons();
        remove_window_record(hwnd);
        return 0;

    case WM_PAINT:
    {
        PAINTSTRUCT ps;

        HDC dc = BeginPaint(hwnd, &ps);

        if (!dc)
            return 0;

        RECT area;

        if (!GetClientRect(hwnd, &area))
        {
            EndPaint(hwnd, &ps);
            return 0;
        }

        int w = area.right - area.left;
        int h = area.bottom - area.top;

        if (w <= 0 || h <= 0)
        {
            EndPaint(hwnd, &ps);
            return 0;
        }

        if (!ensure_backbuffer(hwnd, w, h))
        {
            EndPaint(hwnd, &ps);
            return 0;
        }

        /* A non-selected window's paint temporarily swaps its saved commands
           into the shared paint queue, then restores the selected window's. */
        int paint_idx = find_window_index(hwnd);
        int swapped = 0;
        HollowWinRecord *paint_active = active_record();
        HollowWinRecord *paint_self = paint_idx >= 0 ? &win_records[paint_idx] : NULL;
        if (paint_self && paint_active && paint_idx != win_active)
        {
            save_active_window_state();
            hollow_cmd_restore(paint_self->saved_cmds, paint_self->saved_cmd_count);
            swapped = 1;
        }

        render_commands(back_dc, &ps.rcPaint);

        if (swapped && paint_active)
        {
            hollow_cmd_restore(paint_active->saved_cmds, paint_active->saved_cmd_count);
            free(paint_active->saved_cmds);
            paint_active->saved_cmds = NULL;
            paint_active->saved_cmd_count = 0;
        }

        BitBlt(
            dc,
            ps.rcPaint.left,
            ps.rcPaint.top,
            ps.rcPaint.right - ps.rcPaint.left,
            ps.rcPaint.bottom - ps.rcPaint.top,
            back_dc,
            ps.rcPaint.left,
            ps.rcPaint.top,
            SRCCOPY);

        EndPaint(hwnd, &ps);

        return 0;
    }
    }

    return DefWindowProcW(hwnd, msg, wp, lp);
}

/* ---------------------------------------------------------
   Native file dialogs, notifications and tray icon
--------------------------------------------------------- */

#include <shlobj.h>
#include <shobjidl.h>
#include <objbase.h>

static WCHAR *utf8_to_wide_alloc(const char *text)
{
    if (!text)
        return NULL;

    int needed = MultiByteToWideChar(
        CP_UTF8, MB_ERR_INVALID_CHARS, text, -1, NULL, 0);
    if (needed <= 0)
        return NULL;

    WCHAR *wide = (WCHAR *)malloc((size_t)needed * sizeof(WCHAR));
    if (!wide)
        return NULL;

    if (MultiByteToWideChar(
            CP_UTF8, MB_ERR_INVALID_CHARS, text, -1, wide, needed) <= 0) {
        free(wide);
        return NULL;
    }
    return wide;
}

static int wide_to_utf8_buffer(const WCHAR *text, char *buffer, int capacity)
{
    if (!text || !buffer || capacity < 2)
        return 0;

    int required = WideCharToMultiByte(
        CP_UTF8, 0, text, -1, NULL, 0, NULL, NULL);
    if (required <= 0 || required > capacity)
        return 0;

    return WideCharToMultiByte(
        CP_UTF8, 0, text, -1, buffer, capacity, NULL, NULL) > 0;
}

static void copy_utf8_to_wide(const char *text, WCHAR *out, int capacity, const WCHAR *fallback)
{
    if (!out || capacity <= 0)
        return;

    out[0] = L'\0';
    if (text && *text) {
        WCHAR *wide = utf8_to_wide_alloc(text);
        if (wide) {
            lstrcpynW(out, wide, capacity);
            free(wide);
            return;
        }
    }
    if (fallback)
        lstrcpynW(out, fallback, capacity);
}

static void free_filter_specs(COMDLG_FILTERSPEC *specs, UINT count)
{
    if (!specs)
        return;
    for (UINT i = 0; i < count; i++) {
        free((void *)specs[i].pszName);
        free((void *)specs[i].pszSpec);
    }
    free(specs);
}

/* Parses "Label|pattern;pattern|Label2|pattern" into COM filter specs. */
static UINT build_filter_specs(const char *filters, COMDLG_FILTERSPEC **out_specs)
{
    *out_specs = NULL;
    const char *source = (filters && *filters) ? filters : "All files|*.*";

    size_t length = strlen(source);
    char *copy = (char *)malloc(length + 1);
    if (!copy)
        return 0;
    memcpy(copy, source, length + 1);

    UINT capacity = 2;
    for (size_t i = 0; i < length; i++) {
        if (copy[i] == '|')
            capacity++;
    }
    COMDLG_FILTERSPEC *specs = (COMDLG_FILTERSPEC *)calloc(capacity, sizeof(COMDLG_FILTERSPEC));
    if (!specs) {
        free(copy);
        return 0;
    }

    UINT count = 0;
    char *cursor = copy;
    while (cursor && *cursor && count < capacity) {
        char *sep = strchr(cursor, '|');
        if (!sep)
            break;
        *sep = '\0';
        char *label = cursor;
        char *spec_text = sep + 1;
        char *next = strchr(spec_text, '|');
        if (next)
            *next = '\0';

        if (*label && *spec_text) {
            WCHAR *wide_label = utf8_to_wide_alloc(label);
            WCHAR *wide_spec = utf8_to_wide_alloc(spec_text);
            if (wide_label && wide_spec) {
                specs[count].pszName = wide_label;
                specs[count].pszSpec = wide_spec;
                count++;
            } else {
                free(wide_label);
                free(wide_spec);
            }
        }

        if (!next)
            break;
        cursor = next + 1;
    }

    free(copy);
    if (count == 0) {
        free(specs);
        return 0;
    }
    *out_specs = specs;
    return count;
}

static int show_file_dialog(int save, int folder, char *buffer, int capacity,
                            const char *title, const char *default_name,
                            const char *filters)
{
    if (!buffer || capacity < 2)
        return 0;

    buffer[0] = '\0';

    HRESULT hr = CoInitializeEx(
        NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    int uninitialize = SUCCEEDED(hr);
    if (!uninitialize && hr != RPC_E_CHANGED_MODE)
        return 0;

    IFileDialog *dialog = NULL;
    const CLSID *clsid = save ? &CLSID_FileSaveDialog : &CLSID_FileOpenDialog;
    hr = CoCreateInstance(
        clsid, NULL, CLSCTX_INPROC_SERVER, &IID_IFileDialog, (void **)&dialog);
    if (FAILED(hr) || !dialog) {
        if (uninitialize)
            CoUninitialize();
        return 0;
    }

    DWORD options = 0;
    if (SUCCEEDED(dialog->lpVtbl->GetOptions(dialog, &options))) {
        options |= FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR;
        if (folder)
            options |= FOS_PICKFOLDERS;
        else if (save)
            options |= FOS_OVERWRITEPROMPT | FOS_NOREADONLYRETURN;
        else
            options |= FOS_FILEMUSTEXIST;
        dialog->lpVtbl->SetOptions(dialog, options);
    }

    const char *effective_title = title;
    if ((!effective_title || !*effective_title) && folder)
        effective_title = "Select a project folder";

    WCHAR *wide_title = NULL;
    if (effective_title && *effective_title) {
        wide_title = utf8_to_wide_alloc(effective_title);
        if (wide_title)
            dialog->lpVtbl->SetTitle(dialog, wide_title);
    }

    WCHAR *wide_name = NULL;
    if (save && default_name && *default_name) {
        wide_name = utf8_to_wide_alloc(default_name);
        if (wide_name)
            dialog->lpVtbl->SetFileName(dialog, wide_name);
    }

    COMDLG_FILTERSPEC *filter_specs = NULL;
    UINT filter_count = build_filter_specs(filters, &filter_specs);
    if (filter_count > 0)
        dialog->lpVtbl->SetFileTypes(dialog, filter_count, filter_specs);

    int result = 0;
    PWSTR selected_path = NULL;
    hr = dialog->lpVtbl->Show(dialog, window_handle);
    if (SUCCEEDED(hr)) {
        IShellItem *item = NULL;
        hr = dialog->lpVtbl->GetResult(dialog, &item);
        if (SUCCEEDED(hr) && item) {
            if (SUCCEEDED(item->lpVtbl->GetDisplayName(
                    item, SIGDN_FILESYSPATH, &selected_path)) && selected_path) {
                result = wide_to_utf8_buffer(selected_path, buffer, capacity);
            }
            item->lpVtbl->Release(item);
        }
    }

    if (selected_path)
        CoTaskMemFree(selected_path);
    free(wide_name);
    free(wide_title);
    free_filter_specs(filter_specs, filter_count);
    dialog->lpVtbl->Release(dialog);
    if (uninitialize)
        CoUninitialize();

    if (!result)
        buffer[0] = '\0';
    return result;
}

HOLLOW_EXPORT int hollow_open_file_dialog(
    char *buffer, int capacity, const char *title, const char *filters)
{
    return show_file_dialog(0, 0, buffer, capacity, title, NULL, filters);
}

HOLLOW_EXPORT int hollow_save_file_dialog(
    char *buffer, int capacity, const char *title,
    const char *default_name, const char *filters)
{
    return show_file_dialog(1, 0, buffer, capacity, title, default_name, filters);
}

HOLLOW_EXPORT int hollow_pick_folder(char *buffer, int capacity)
{
    return show_file_dialog(0, 1, buffer, capacity, NULL, NULL, NULL);
}

/* ---------------------------------------------------------
   System tray icon and notifications
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_tray_show(const char *tooltip, const char *icon_path)
{
    if (!window_handle)
        return 0;

    HICON icon = NULL;
    int owned = 0;
    if (icon_path && *icon_path) {
        WCHAR *wide_path = utf8_to_wide_alloc(icon_path);
        if (wide_path) {
            icon = (HICON)LoadImageW(
                NULL, wide_path, IMAGE_ICON,
                GetSystemMetrics(SM_CXSMICON),
                GetSystemMetrics(SM_CYSMICON),
                LR_LOADFROMFILE);
            free(wide_path);
            if (icon)
                owned = 1;
        }
    }
    if (!icon)
        icon = LoadIconW(NULL, MAKEINTRESOURCEW(32512));

    NOTIFYICONDATAW data;
    ZeroMemory(&data, sizeof(data));
    data.cbSize = sizeof(data);
    data.hWnd = window_handle;
    data.uID = HOLLOW_TRAY_ICON_ID;
    data.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
    data.uCallbackMessage = HOLLOW_TRAY_CALLBACK_MSG;
    data.hIcon = icon;
    copy_utf8_to_wide(tooltip, data.szTip, 128, L"Hollow");

    int ok = 0;
    if (tray_visible) {
        ok = Shell_NotifyIconW(NIM_MODIFY, &data) != 0;
        if (!ok) {
            NOTIFYICONDATAW remove_data;
            ZeroMemory(&remove_data, sizeof(remove_data));
            remove_data.cbSize = sizeof(remove_data);
            remove_data.hWnd = window_handle;
            remove_data.uID = HOLLOW_TRAY_ICON_ID;
            Shell_NotifyIconW(NIM_DELETE, &remove_data);
            tray_visible = 0;
            ok = Shell_NotifyIconW(NIM_ADD, &data) != 0;
        }
    } else {
        ok = Shell_NotifyIconW(NIM_ADD, &data) != 0;
    }

    if (!ok) {
        if (owned)
            DestroyIcon(icon);
        return 0;
    }

    HICON previous = tray_icon;
    int previous_owned = tray_icon_owned;
    tray_icon = icon;
    tray_icon_owned = owned;
    tray_visible = 1;
    if (previous && previous_owned && previous != icon)
        DestroyIcon(previous);
    return 1;
}

HOLLOW_EXPORT void hollow_tray_hide(void)
{
    if (tray_visible && window_handle) {
        NOTIFYICONDATAW data;
        ZeroMemory(&data, sizeof(data));
        data.cbSize = sizeof(data);
        data.hWnd = window_handle;
        data.uID = HOLLOW_TRAY_ICON_ID;
        Shell_NotifyIconW(NIM_DELETE, &data);
    }
    tray_visible = 0;
    tray_suppress_next_up = 0;
    destroy_tray_icon();
}

HOLLOW_EXPORT int hollow_tray_get_event(void)
{
    if (tray_event_count <= 0)
        return 0;
    int event = tray_events[tray_event_head];
    tray_event_head = (tray_event_head + 1) % HOLLOW_TRAY_EVENT_QUEUE;
    tray_event_count--;
    return event;
}

HOLLOW_EXPORT int hollow_notify(const char *title, const char *body)
{
    if (!window_handle)
        return 0;

    NOTIFYICONDATAW data;
    ZeroMemory(&data, sizeof(data));
    data.cbSize = sizeof(data);
    data.hWnd = window_handle;
    data.uFlags = NIF_INFO;
    data.dwInfoFlags = NIIF_INFO;
    copy_utf8_to_wide(title, data.szInfoTitle, 64, L"Hollow");
    copy_utf8_to_wide(body, data.szInfo, 256, L"");

    if (tray_visible) {
        data.uID = HOLLOW_TRAY_ICON_ID;
        return Shell_NotifyIconW(NIM_MODIFY, &data) ? 1 : 0;
    }

    data.uID = HOLLOW_NOTIFY_ICON_ID;
    data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_STATE | NIF_INFO;
    data.uCallbackMessage = HOLLOW_TRAY_CALLBACK_MSG;
    data.hIcon = LoadIconW(NULL, MAKEINTRESOURCEW(32512));
    data.dwState = NIS_HIDDEN;
    data.dwStateMask = NIS_HIDDEN;

    if (!notify_icon_visible) {
        if (!Shell_NotifyIconW(NIM_ADD, &data))
            return 0;
        notify_icon_visible = 1;
    } else if (!Shell_NotifyIconW(NIM_MODIFY, &data)) {
        return 0;
    }

    notify_shown_at = GetTickCount();
    return 1;
}

static void cleanup_notification_icon(void)
{
    if (!notify_icon_visible)
        return;
    if (window_handle && GetTickCount() - notify_shown_at < HOLLOW_NOTIFY_LINGER_MS)
        return;
    delete_notify_icon();
}

/* ---------------------------------------------------------
   Native media playback (Windows Media Foundation)
--------------------------------------------------------- */

static void hollow_win32_media_tick(void);
#include "windows_media.c"

/* ---------------------------------------------------------
   Public API
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_create_window(int width, int height)
{
    if (win_count > 0)
        return 0;

    HWND hwnd = create_hollow_hwnd(width, height, "Project Hollow",
                                   CW_USEDEFAULT, CW_USEDEFAULT, 0);
    if (!hwnd)
        return 0;

    win_next_id = 1;
    int idx = register_window_record(hwnd, "Project Hollow", 1);
    if (idx < 0) {
        DestroyWindow(hwnd);
        return 0;
    }

    /* Drop stale WM_QUIT messages so re-created windows keep polling. */
    MSG stale;
    while (PeekMessageW(&stale, NULL, WM_QUIT, WM_QUIT, PM_REMOVE)) {}

    switch_active_window(idx);
    window_handle = hwnd;
    running = 1;
    show_new_window(hwnd);
    return 1;
}

HOLLOW_EXPORT int hollow_create_window_ex(int width, int height, const char *title,
                                          int x, int y, int flags)
{
    if (win_count >= HOLLOW_MAX_WINDOWS)
        return 0;

    HWND hwnd = create_hollow_hwnd(width, height, title, x, y, flags);
    if (!hwnd)
        return 0;

    int id = ++win_next_id;
    if (id <= 0)
        id = win_next_id = 1;
    while (find_window_id_index(id) >= 0)
        id = ++win_next_id;

    int idx = register_window_record(hwnd, title, id);
    if (idx < 0) {
        DestroyWindow(hwnd);
        return 0;
    }

    MSG stale;
    while (PeekMessageW(&stale, NULL, WM_QUIT, WM_QUIT, PM_REMOVE)) {}

    switch_active_window(idx);
    window_handle = hwnd;
    running = 1;
    show_new_window(hwnd);
    return id;
}

HOLLOW_EXPORT int hollow_window_select(int id)
{
    int idx = find_window_id_index(id);
    if (idx < 0) {
        /* The selected window no longer exists: make poll_events() report the
           session as ended to the caller whose tick selected it. */
        running = 0;
        return 0;
    }
    switch_active_window(idx);
    window_handle = win_records[idx].hwnd;
    running = 1;
    return 1;
}

HOLLOW_EXPORT int hollow_window_get_id(void)
{
    HollowWinRecord *rec = active_record();
    return rec ? rec->id : 0;
}

HOLLOW_EXPORT int hollow_window_list(int *ids, int capacity)
{
    int total = win_count;
    if (ids && capacity > 0) {
        int n = total < capacity ? total : capacity;
        for (int i = 0; i < n; i++)
            ids[i] = win_records[i].id;
    }
    return total;
}

HOLLOW_EXPORT void hollow_window_set_title(const char *title)
{
    HollowWinRecord *rec = active_record();
    if (!rec || !rec->hwnd)
        return;
    char *copy = hollow_strdup(title ? title : "");
    if (copy) {
        free(rec->title);
        rec->title = copy;
    }
    WCHAR *wide = utf8_to_wide_alloc(title ? title : "");
    if (wide) {
        SetWindowTextW(rec->hwnd, wide);
        free(wide);
    }
}

HOLLOW_EXPORT int hollow_window_get_title(char *buffer, int capacity)
{
    HollowWinRecord *rec = active_record();
    if (!rec)
        return 0;
    const char *title = rec->title ? rec->title : "";
    int len = (int)strlen(title);
    int required = len + 1;
    if (buffer && capacity > 0) {
        int copy = len < capacity - 1 ? len : capacity - 1;
        if (copy > 0)
            memcpy(buffer, title, (size_t)copy);
        buffer[copy] = '\0';
    }
    return required;
}

HOLLOW_EXPORT void hollow_window_set_size(int width, int height)
{
    HollowWinRecord *rec = active_record();
    if (!rec || !rec->hwnd)
        return;
    if (width < 1) width = 1;
    if (height < 1) height = 1;
    if (rec->min_w > 0 && width < rec->min_w) width = rec->min_w;
    if (rec->min_h > 0 && height < rec->min_h) height = rec->min_h;
    if (rec->max_w > 0 && width > rec->max_w) width = rec->max_w;
    if (rec->max_h > 0 && height > rec->max_h) height = rec->max_h;
    DWORD style = (DWORD)GetWindowLongPtrW(rec->hwnd, GWL_STYLE);
    DWORD ex = (DWORD)GetWindowLongPtrW(rec->hwnd, GWL_EXSTYLE);
    RECT r = {0, 0, spx(width), spx(height)};
    if (!AdjustWindowRectEx(&r, style, FALSE, ex))
        return;
    SetWindowPos(rec->hwnd, NULL, 0, 0,
                 r.right - r.left, r.bottom - r.top,
                 SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
}

HOLLOW_EXPORT void hollow_window_get_size(int *width, int *height)
{
    int w = 0;
    int h = 0;
    HollowWinRecord *rec = active_record();
    if (rec && rec->hwnd) {
        RECT r;
        if (GetClientRect(rec->hwnd, &r)) {
            float s = hollow_platform_get_dpi_scale();
            if (s <= 0.0f) s = 1.0f;
            w = (int)((r.right - r.left) / s + 0.5f);
            h = (int)((r.bottom - r.top) / s + 0.5f);
        }
    }
    if (width) *width = w;
    if (height) *height = h;
}

HOLLOW_EXPORT void hollow_window_set_position(int x, int y)
{
    HollowWinRecord *rec = active_record();
    if (!rec || !rec->hwnd)
        return;
    SetWindowPos(rec->hwnd, NULL, spx(x), spx(y), 0, 0,
                 SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
}

HOLLOW_EXPORT void hollow_window_get_position(int *x, int *y)
{
    int px = 0;
    int py = 0;
    HollowWinRecord *rec = active_record();
    if (rec && rec->hwnd) {
        RECT r;
        if (GetWindowRect(rec->hwnd, &r)) {
            float s = hollow_platform_get_dpi_scale();
            if (s <= 0.0f) s = 1.0f;
            px = (int)(r.left / s + 0.5f);
            py = (int)(r.top / s + 0.5f);
        }
    }
    if (x) *x = px;
    if (y) *y = py;
}

HOLLOW_EXPORT void hollow_window_center(void)
{
    HollowWinRecord *rec = active_record();
    if (!rec || !rec->hwnd)
        return;
    HMONITOR monitor = MonitorFromWindow(rec->hwnd, MONITOR_DEFAULTTONEAREST);
    MONITORINFO info;
    ZeroMemory(&info, sizeof(info));
    info.cbSize = sizeof(info);
    RECT wr;
    if (!GetWindowRect(rec->hwnd, &wr))
        return;
    int w = wr.right - wr.left;
    int h = wr.bottom - wr.top;
    int x = 0;
    int y = 0;
    if (monitor && GetMonitorInfoW(monitor, &info)) {
        x = info.rcWork.left + (info.rcWork.right - info.rcWork.left - w) / 2;
        y = info.rcWork.top + (info.rcWork.bottom - info.rcWork.top - h) / 2;
    } else {
        int sw = GetSystemMetrics(SM_CXSCREEN);
        int sh = GetSystemMetrics(SM_CYSCREEN);
        x = (sw - w) / 2;
        y = (sh - h) / 2;
    }
    SetWindowPos(rec->hwnd, NULL, x, y, 0, 0,
                 SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
}

HOLLOW_EXPORT void hollow_window_set_min_size(int width, int height)
{
    HollowWinRecord *rec = active_record();
    if (!rec)
        return;
    rec->min_w = width > 0 ? width : 0;
    rec->min_h = height > 0 ? height : 0;
}

HOLLOW_EXPORT void hollow_window_set_max_size(int width, int height)
{
    HollowWinRecord *rec = active_record();
    if (!rec)
        return;
    rec->max_w = width > 0 ? width : 0;
    rec->max_h = height > 0 ? height : 0;
}

HOLLOW_EXPORT void hollow_window_maximize(void)
{
    HollowWinRecord *rec = active_record();
    if (rec && rec->hwnd)
        ShowWindow(rec->hwnd, SW_SHOWMAXIMIZED);
}

HOLLOW_EXPORT void hollow_window_unmaximize(void)
{
    HollowWinRecord *rec = active_record();
    if (rec && rec->hwnd && IsZoomed(rec->hwnd))
        ShowWindow(rec->hwnd, SW_RESTORE);
}

HOLLOW_EXPORT void hollow_window_minimize(void)
{
    HollowWinRecord *rec = active_record();
    if (rec && rec->hwnd)
        ShowWindow(rec->hwnd, SW_MINIMIZE);
}

HOLLOW_EXPORT void hollow_window_restore(void)
{
    HollowWinRecord *rec = active_record();
    if (rec && rec->hwnd)
        ShowWindow(rec->hwnd, SW_RESTORE);
}

HOLLOW_EXPORT int hollow_window_is_maximized(void)
{
    HollowWinRecord *rec = active_record();
    return rec && rec->hwnd && IsZoomed(rec->hwnd) ? 1 : 0;
}

HOLLOW_EXPORT int hollow_window_is_minimized(void)
{
    HollowWinRecord *rec = active_record();
    return rec && rec->hwnd && IsIconic(rec->hwnd) ? 1 : 0;
}

HOLLOW_EXPORT void hollow_enable_file_drop(int enabled)
{
    HollowWinRecord *rec = active_record();
    if (!rec || !rec->hwnd)
        return;
    rec->drop_enabled = enabled ? 1 : 0;
    set_window_drop_enabled(rec->hwnd, rec->drop_enabled);
}

HOLLOW_EXPORT void hollow_get_client_size(int *w, int *h)
{
    if (!w || !h)
        return;

    if (window_handle)
    {
        RECT r;

        if (GetClientRect(window_handle, &r))
        {
            float s = hollow_platform_get_dpi_scale();

            if (s <= 0.0f)
                s = 1.0f;

            *w = (int)((r.right - r.left) / s + 0.5f);
            *h = (int)((r.bottom - r.top) / s + 0.5f);

            return;
        }
    }

    *w = 0;
    *h = 0;
}

HOLLOW_EXPORT int hollow_get_client_width(void)
{
    int w = 0;
    int h = 0;

    hollow_get_client_size(&w, &h);

    return w;
}

HOLLOW_EXPORT int hollow_get_client_height(void)
{
    int w = 0;
    int h = 0;

    hollow_get_client_size(&w, &h);

    return h;
}

HOLLOW_EXPORT int hollow_measure_text(
    const char *text,
    int font_size)
{
    if (!text)
        return 0;

    if (hollow_font_available()) {
        float s = hollow_platform_get_dpi_scale();
        if (s <= 0.0f) s = 1.0f;
        int width_px = hollow_font_measure(text, spx(font_size), hollow_font_get_weight(), hollow_font_get_stack());
        return (int)((float)width_px / s + 0.5f);
    }

    HDC dc = GetDC(NULL);

    if (!dc)
        return 0;

    HFONT f = get_font(spx(font_size));

    if (!f)
    {
        ReleaseDC(NULL, dc);
        return 0;
    }

    HFONT old = (HFONT)SelectObject(dc, f);

    WCHAR wt[1024];

    int n = MultiByteToWideChar(
        CP_UTF8,
        0,
        text,
        -1,
        wt,
        1024);

    SIZE sz = {0};

    if (n > 0)
    {
        GetTextExtentPoint32W(
            dc,
            wt,
            lstrlenW(wt),
            &sz);
    }

    SelectObject(dc, old);

    ReleaseDC(NULL, dc);

    float s = hollow_platform_get_dpi_scale();

    if (s <= 0.0f)
        s = 1.0f;

    return (int)(sz.cx / s + 0.5f);
}

HOLLOW_EXPORT void hollow_request_redraw(void)
{
    if (window_handle)
        InvalidateRect(window_handle, NULL, FALSE);
}

HOLLOW_EXPORT void hollow_request_redraw_rect(
    int x,
    int y,
    int w,
    int h)
{
    if (!window_handle)
        return;

    RECT r = {
        spx(x),
        spx(y),
        spx(x + w),
        spx(y + h)};

    InvalidateRect(window_handle, &r, FALSE);
}

HOLLOW_EXPORT void hollow_set_cursor(int type)
{
    if (hollow_platform_get_cursor_type() != type)
    {
        hollow_platform_set_cursor_type(type);

        if (window_handle)
        {
            POINT pt;

            GetCursorPos(&pt);

            SetCursorPos(pt.x, pt.y);
        }
    }
}

HOLLOW_EXPORT int hollow_poll_events(void)
{
    MSG msg;

    while (PeekMessageW(
        &msg,
        NULL,
        0,
        0,
        PM_REMOVE))
    {
        if (msg.message == WM_QUIT)
        {
            running = 0;
            continue;
        }

        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    cleanup_notification_icon();
    hollow_win32_media_tick();
    return running;
}

HOLLOW_EXPORT void hollow_close_window(void)
{
    HollowWinRecord *rec = active_record();
    if (!rec || !rec->hwnd) {
        running = 0;
        return;
    }
    /* WM_DESTROY removes the record, selects a remaining window (if any) or
       posts WM_QUIT when the last window closes. */
    DestroyWindow(rec->hwnd);
}

HOLLOW_EXPORT int hollow_is_fullscreen(void)
{
    return fullscreen_active;
}

HOLLOW_EXPORT int hollow_set_fullscreen(int fullscreen)
{
    if (!window_handle)
        return 0;

    int want = fullscreen ? 1 : 0;

    if (want == fullscreen_active)
        return fullscreen_active;

    if (want)
    {
        HMONITOR monitor = MonitorFromWindow(window_handle, MONITOR_DEFAULTTONEAREST);
        MONITORINFO info;

        ZeroMemory(&info, sizeof(info));
        info.cbSize = sizeof(info);

        if (!monitor || !GetMonitorInfoW(monitor, &info))
            return fullscreen_active;

        if (!GetWindowRect(window_handle, &fullscreen_saved_rect))
            fullscreen_saved_rect = info.rcMonitor;

        fullscreen_saved_style = GetWindowLongPtrW(window_handle, GWL_STYLE);
        fullscreen_saved_exstyle = GetWindowLongPtrW(window_handle, GWL_EXSTYLE);

        LONG_PTR style = (fullscreen_saved_style & ~(LONG_PTR)WS_OVERLAPPEDWINDOW)
            | (LONG_PTR)(WS_POPUP | WS_VISIBLE);
        LONG_PTR exstyle = fullscreen_saved_exstyle
            & ~(LONG_PTR)(WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE
                | WS_EX_CLIENTEDGE | WS_EX_STATICEDGE);

        SetWindowLongPtrW(window_handle, GWL_STYLE, style);
        SetWindowLongPtrW(window_handle, GWL_EXSTYLE, exstyle);

        SetWindowPos(
            window_handle,
            HWND_TOP,
            info.rcMonitor.left,
            info.rcMonitor.top,
            info.rcMonitor.right - info.rcMonitor.left,
            info.rcMonitor.bottom - info.rcMonitor.top,
            SWP_NOOWNERZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW);

        fullscreen_active = 1;
    }
    else
    {
        SetWindowLongPtrW(window_handle, GWL_STYLE, fullscreen_saved_style);
        SetWindowLongPtrW(window_handle, GWL_EXSTYLE, fullscreen_saved_exstyle);

        SetWindowPos(
            window_handle,
            NULL,
            fullscreen_saved_rect.left,
            fullscreen_saved_rect.top,
            fullscreen_saved_rect.right - fullscreen_saved_rect.left,
            fullscreen_saved_rect.bottom - fullscreen_saved_rect.top,
            SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);

        fullscreen_active = 0;
    }

    return fullscreen_active;
}

/* ---------------------------------------------------------
   System clipboard (UTF-8 <-> CF_UNICODETEXT)
--------------------------------------------------------- */

HOLLOW_EXPORT int hollow_clipboard_set_text(const char *utf8)
{
    if (!window_handle || !utf8)
        return 0;

    int wide_count = MultiByteToWideChar(
        CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, NULL, 0);

    if (wide_count <= 0)
        return 0;

    HGLOBAL memory = GlobalAlloc(
        GMEM_MOVEABLE, (SIZE_T)wide_count * sizeof(WCHAR));

    if (!memory)
        return 0;

    WCHAR *wide = (WCHAR *)GlobalLock(memory);
    if (!wide) {
        GlobalFree(memory);
        return 0;
    }

    int converted = MultiByteToWideChar(
        CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, wide, wide_count);

    GlobalUnlock(memory);

    if (converted <= 0 || !OpenClipboard(window_handle)) {
        GlobalFree(memory);
        return 0;
    }

    int success = 0;
    if (EmptyClipboard() && SetClipboardData(CF_UNICODETEXT, memory)) {
        success = 1;
        memory = NULL; /* Clipboard owns the allocation now. */
    }

    CloseClipboard();
    if (memory)
        GlobalFree(memory);

    return success;
}

/* Returns required UTF-8 buffer size including NUL, or 0 if unavailable. */
HOLLOW_EXPORT int hollow_clipboard_get_text(char *buffer, int capacity)
{
    if (!window_handle || !OpenClipboard(window_handle))
        return 0;

    HANDLE handle = GetClipboardData(CF_UNICODETEXT);
    if (!handle) {
        CloseClipboard();
        return 0;
    }

    const WCHAR *wide = (const WCHAR *)GlobalLock(handle);
    if (!wide) {
        CloseClipboard();
        return 0;
    }

    int required = WideCharToMultiByte(
        CP_UTF8, 0, wide, -1, NULL, 0, NULL, NULL);

    if (required > 0 && buffer && capacity >= required) {
        WideCharToMultiByte(
            CP_UTF8, 0, wide, -1, buffer, capacity, NULL, NULL);
    }

    GlobalUnlock(handle);
    CloseClipboard();

    return required;
}

/* ---------------------------------------------------------
   Clipboard images (RGBA <-> CF_DIB / PNG)
--------------------------------------------------------- */

#ifndef CF_DIBV5
#define CF_DIBV5 17
#endif

static unsigned char *dib_to_rgba(const unsigned char *dib, int dib_size, int *out_w, int *out_h) {
    if (!dib || dib_size < 40 || !out_w || !out_h) return NULL;
    int header_size = 0;
    memcpy(&header_size, dib, 4);
    if (header_size < 40 || header_size > dib_size) return NULL;
    int w = 0, h_raw = 0;
    unsigned short bpp = 0;
    unsigned int compression = 0;
    memcpy(&w, dib + 4, 4);
    memcpy(&h_raw, dib + 8, 4);
    memcpy(&bpp, dib + 14, 2);
    memcpy(&compression, dib + 16, 4);
    if (w <= 0 || h_raw == 0 || w > HOLLOW_PNG_MAX_DIM) return NULL;
    int h = h_raw < 0 ? -h_raw : h_raw;
    if (h <= 0 || h > HOLLOW_PNG_MAX_DIM) return NULL;
    if (bpp != 24 && bpp != 32) return NULL;
    if (compression != 0 && compression != 3) return NULL;
    int top_down = h_raw < 0;
    long long bytes_needed = (long long)w * h * 4;
    if (bytes_needed > 256LL * 1024 * 1024) return NULL;
    int stride = ((w * (int)bpp + 31) / 32) * 4;
    long long pixel_bytes = (long long)stride * h;
    if ((long long)header_size + pixel_bytes > (long long)dib_size) return NULL;
    const unsigned char *pix = dib + header_size;
    unsigned char *rgba = (unsigned char *)malloc((size_t)bytes_needed);
    if (!rgba) return NULL;
    int any_alpha = 0;
    for (int y = 0; y < h; y++) {
        int sy = top_down ? y : (h - 1 - y);
        const unsigned char *src = pix + (size_t)sy * (size_t)stride;
        unsigned char *dst = rgba + (size_t)y * (size_t)w * 4;
        for (int x = 0; x < w; x++) {
            if (bpp == 32) {
                dst[x * 4 + 0] = src[x * 4 + 2];
                dst[x * 4 + 1] = src[x * 4 + 1];
                dst[x * 4 + 2] = src[x * 4 + 0];
                dst[x * 4 + 3] = src[x * 4 + 3];
                if (src[x * 4 + 3] != 0) any_alpha = 1;
            } else {
                dst[x * 4 + 0] = src[x * 3 + 2];
                dst[x * 4 + 1] = src[x * 3 + 1];
                dst[x * 4 + 2] = src[x * 3 + 0];
                dst[x * 4 + 3] = 255;
            }
        }
    }
    if (bpp == 32 && !any_alpha) {
        size_t n = (size_t)w * (size_t)h;
        for (size_t i = 0; i < n; i++) rgba[i * 4 + 3] = 255;
    }
    *out_w = w;
    *out_h = h;
    return rgba;
}

HOLLOW_EXPORT int hollow_clipboard_get_image(int *width, int *height, char *buffer, int capacity) {
    if (width) *width = 0;
    if (height) *height = 0;
    if (!width || !height || !window_handle) return 0;
    if (!OpenClipboard(window_handle)) return 0;

    int w = 0, h = 0;
    unsigned char *rgba = NULL;

    UINT png_fmt = RegisterClipboardFormatW(L"PNG");
    if (png_fmt) {
        HANDLE hnd = GetClipboardData(png_fmt);
        if (hnd) {
            SIZE_T size = GlobalSize(hnd);
            const unsigned char *data = (const unsigned char *)GlobalLock(hnd);
            if (data && size > 0) {
                int cw = 0, ch = 0, comp = 0;
                unsigned char *dec = stbi_load_from_memory(data, (int)size, &cw, &ch, &comp, 4);
                if (dec && cw > 0 && ch > 0) {
                    rgba = dec;
                    w = cw;
                    h = ch;
                } else if (dec) {
                    stbi_image_free(dec);
                }
            }
            if (data) GlobalUnlock(hnd);
        }
    }

    if (!rgba) {
        UINT formats[2];
        formats[0] = (UINT)CF_DIBV5;
        formats[1] = (UINT)CF_DIB;
        for (int f = 0; f < 2 && !rgba; f++) {
            HANDLE hnd = GetClipboardData(formats[f]);
            if (!hnd) continue;
            SIZE_T size = GlobalSize(hnd);
            const unsigned char *data = (const unsigned char *)GlobalLock(hnd);
            if (data && size > 0)
                rgba = dib_to_rgba(data, (int)size, &w, &h);
            if (data) GlobalUnlock(hnd);
        }
    }

    CloseClipboard();
    if (!rgba || w <= 0 || h <= 0) {
        if (rgba) stbi_image_free(rgba);
        return 0;
    }
    long long bytes = (long long)w * h * 4;
    if (bytes <= 0 || bytes > 0x7fffffffLL) {
        stbi_image_free(rgba);
        return 0;
    }
    int required = (int)bytes;
    *width = w;
    *height = h;
    if (buffer && capacity >= required)
        memcpy(buffer, rgba, (size_t)required);
    stbi_image_free(rgba);
    return required;
}

HOLLOW_EXPORT int hollow_clipboard_set_image(int width, int height, const void *rgba) {
    if (!rgba || width <= 0 || height <= 0 || !window_handle) return 0;
    if (width > HOLLOW_PNG_MAX_DIM || height > HOLLOW_PNG_MAX_DIM) return 0;
    long long pixel_bytes = (long long)width * height * 4;
    if (pixel_bytes <= 0 || pixel_bytes > 64LL * 1024 * 1024) return 0;

    int png_len = 0;
    unsigned char *png = hollow_encode_png_rgba((const unsigned char *)rgba, width, height, &png_len);

    HGLOBAL dib_mem = GlobalAlloc(GMEM_MOVEABLE, (SIZE_T)(40 + pixel_bytes));
    if (dib_mem) {
        unsigned char *dib = (unsigned char *)GlobalLock(dib_mem);
        if (!dib) {
            GlobalFree(dib_mem);
            dib_mem = NULL;
        } else {
            BITMAPINFOHEADER *hdr = (BITMAPINFOHEADER *)dib;
            memset(hdr, 0, sizeof(*hdr));
            hdr->biSize = sizeof(BITMAPINFOHEADER);
            hdr->biWidth = width;
            hdr->biHeight = height; /* bottom-up DIB */
            hdr->biPlanes = 1;
            hdr->biBitCount = 32;
            hdr->biCompression = BI_RGB;
            hdr->biSizeImage = (DWORD)pixel_bytes;
            unsigned char *dst = dib + sizeof(BITMAPINFOHEADER);
            const unsigned char *src = (const unsigned char *)rgba;
            for (int y = 0; y < height; y++) {
                const unsigned char *row = src + (size_t)(height - 1 - y) * (size_t)width * 4;
                unsigned char *out = dst + (size_t)y * (size_t)width * 4;
                for (int x = 0; x < width; x++) {
                    out[x * 4 + 0] = row[x * 4 + 2];
                    out[x * 4 + 1] = row[x * 4 + 1];
                    out[x * 4 + 2] = row[x * 4 + 0];
                    out[x * 4 + 3] = row[x * 4 + 3];
                }
            }
            GlobalUnlock(dib_mem);
        }
    }

    HGLOBAL png_mem = NULL;
    if (png && png_len > 0) {
        png_mem = GlobalAlloc(GMEM_MOVEABLE, (SIZE_T)png_len);
        if (png_mem) {
            void *dst = GlobalLock(png_mem);
            if (dst) {
                memcpy(dst, png, (size_t)png_len);
                GlobalUnlock(png_mem);
            } else {
                GlobalFree(png_mem);
                png_mem = NULL;
            }
        }
    }
    free(png);

    if (!dib_mem && !png_mem) return 0;
    if (!OpenClipboard(window_handle)) {
        if (dib_mem) GlobalFree(dib_mem);
        if (png_mem) GlobalFree(png_mem);
        return 0;
    }
    int success = 0;
    if (EmptyClipboard()) {
        if (dib_mem && SetClipboardData(CF_DIB, dib_mem)) {
            dib_mem = NULL;
            success = 1;
        }
        if (png_mem) {
            UINT fmt = RegisterClipboardFormatW(L"PNG");
            if (fmt && SetClipboardData(fmt, png_mem)) {
                png_mem = NULL;
                success = 1;
            }
        }
    }
    CloseClipboard();
    if (dib_mem) GlobalFree(dib_mem);
    if (png_mem) GlobalFree(png_mem);
    return success;
}

HOLLOW_EXPORT int hollow_get_refresh_rate(void)
{
    DEVMODEW dm;
    memset(&dm, 0, sizeof(dm));
    dm.dmSize = sizeof(dm);
    if (EnumDisplaySettingsW(NULL, ENUM_CURRENT_SETTINGS, &dm) && dm.dmDisplayFrequency >= 30) {
        return (int)dm.dmDisplayFrequency;
    }
    return 60;
}


/* ---------------------------------------------------------
   Async picker results, OS appearance, monitors and native modules
--------------------------------------------------------- */

static int win_pick_request_id = 0;

HOLLOW_EXPORT int hollow_pick_file_async(int mode, const char *title, const char *filters, const char *default_name)
{
    if (mode < 0 || mode > 2) return 0;
    char *buffer = (char *)calloc(1, 32768);
    if (!buffer) return 0;
    int ok = 0;
    if (mode == 1)
        ok = show_file_dialog(1, 0, buffer, 32768, title, default_name, filters);
    else if (mode == 2)
        ok = show_file_dialog(0, 1, buffer, 32768, title, NULL, NULL);
    else
        ok = show_file_dialog(0, 0, buffer, 32768, title, NULL, filters);
    win_pick_request_id++;
    if (win_pick_request_id <= 0) win_pick_request_id = 1;
    hollow_platform_push_pick_result(ok, buffer);
    free(buffer);
    return win_pick_request_id;
}

HOLLOW_EXPORT int hollow_get_system_theme(void)
{
    DWORD value = 1;
    DWORD size = sizeof(value);
    DWORD type = 0;
    HKEY key = NULL;
    LONG rc = RegOpenKeyExW(HKEY_CURRENT_USER,
        L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        0, KEY_READ, &key);
    if (rc != ERROR_SUCCESS || !key) return 0;
    rc = RegQueryValueExW(key, L"AppsUseLightTheme", NULL, &type, (LPBYTE)&value, &size);
    RegCloseKey(key);
    if (rc != ERROR_SUCCESS || type != REG_DWORD) return 0;
    return value == 0 ? 2 : 1;
}

HOLLOW_EXPORT int hollow_set_soft_keyboard(int visible) { (void)visible; return 0; }
HOLLOW_EXPORT int hollow_set_back_handler(int enabled) { (void)enabled; return 0; }

typedef struct WinJsonBuf {
    char *data;
    size_t len;
    size_t cap;
} WinJsonBuf;

static void win_json_reserve(WinJsonBuf *b, size_t extra)
{
    if (b->len + extra + 1 <= b->cap) return;
    size_t next = b->cap ? b->cap * 2 : 256;
    while (next < b->len + extra + 1) next *= 2;
    char *grown = (char *)realloc(b->data, next);
    if (!grown) return;
    b->data = grown;
    b->cap = next;
}

static void win_json_append(WinJsonBuf *b, const char *text)
{
    if (!text) return;
    size_t n = strlen(text);
    win_json_reserve(b, n);
    if (b->len + n + 1 > b->cap) return;
    memcpy(b->data + b->len, text, n);
    b->len += n;
    b->data[b->len] = '\0';
}

static void win_json_appendf(WinJsonBuf *b, const char *fmt, ...)
{
    char temp[512];
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(temp, sizeof(temp), fmt, ap);
    va_end(ap);
    if (n > 0) win_json_append(b, temp);
}

static void win_json_append_escaped(WinJsonBuf *b, const char *text)
{
    win_json_append(b, "\"");
    for (const unsigned char *p = (const unsigned char *)(text ? text : ""); *p; p++) {
        if (*p == '"' || *p == '\\') { char pair[3] = { '\\', (char)*p, 0 }; win_json_append(b, pair); }
        else if (*p == '\n') win_json_append(b, "\\n");
        else if (*p == '\r') win_json_append(b, "\\r");
        else if (*p == '\t') win_json_append(b, "\\t");
        else if (*p < 0x20) win_json_appendf(b, "\\u%04x", *p);
        else { char ch[2] = { (char)*p, 0 }; win_json_append(b, ch); }
    }
    win_json_append(b, "\"");
}

static BOOL CALLBACK win_monitor_enum(HMONITOR monitor, HDC hdc, LPRECT rect, LPARAM user)
{
    (void)hdc; (void)rect;
    WinJsonBuf *b = (WinJsonBuf *)user;
    MONITORINFOEXW mi;
    ZeroMemory(&mi, sizeof(mi));
    mi.cbSize = sizeof(mi);
    if (!GetMonitorInfoW(monitor, (LPMONITORINFO)&mi)) return TRUE;

    typedef HRESULT (WINAPI *GetDpiForMonitorFn)(HMONITOR, int, UINT *, UINT *);
    static GetDpiForMonitorFn get_dpi = NULL;
    static int tried_dpi = 0;
    if (!tried_dpi) {
        tried_dpi = 1;
        HMODULE shcore = LoadLibraryW(L"shcore.dll");
        if (shcore) get_dpi = (GetDpiForMonitorFn)(void *)GetProcAddress(shcore, "GetDpiForMonitor");
    }
    UINT dpi_x = 96, dpi_y = 96;
    if (!get_dpi || FAILED(get_dpi(monitor, 0, &dpi_x, &dpi_y)) || dpi_x == 0) dpi_x = 96;
    double scale = (double)dpi_x / 96.0;
    if (scale < 0.5 || scale > 8.0) scale = 1.0;

    int x = (int)((double)mi.rcMonitor.left / scale);
    int y = (int)((double)mi.rcMonitor.top / scale);
    int w = (int)((double)(mi.rcMonitor.right - mi.rcMonitor.left) / scale + 0.5);
    int h = (int)((double)(mi.rcMonitor.bottom - mi.rcMonitor.top) / scale + 0.5);
    int wx = (int)((double)mi.rcWork.left / scale);
    int wy = (int)((double)mi.rcWork.top / scale);
    int ww = (int)((double)(mi.rcWork.right - mi.rcWork.left) / scale + 0.5);
    int wh = (int)((double)(mi.rcWork.bottom - mi.rcWork.top) / scale + 0.5);

    char name[256];
    int name_len = WideCharToMultiByte(CP_UTF8, 0, mi.szDevice, -1, name, sizeof(name), NULL, NULL);
    if (name_len <= 0) name[0] = '\0';

    if (b->len > 2) win_json_append(b, ",");
    win_json_append(b, "{\"name\":");
    win_json_append_escaped(b, name);
    win_json_appendf(b, ",\"x\":%d,\"y\":%d,\"width\":%d,\"height\":%d,\"workX\":%d,\"workY\":%d,\"workWidth\":%d,\"workHeight\":%d,\"scale\":%.3f,\"primary\":%s}",
        x, y, w, h, wx, wy, ww, wh, scale,
        (mi.dwFlags & MONITORINFOF_PRIMARY) ? "true" : "false");
    return TRUE;
}

static int win_copy_buffer(const char *text, char *buffer, int capacity)
{
    int required = (int)strlen(text ? text : "") + 1;
    if (buffer && capacity >= required && capacity > 0) memcpy(buffer, text, (size_t)required);
    else if (buffer && capacity > 0) buffer[0] = '\0';
    return required;
}

HOLLOW_EXPORT int hollow_list_monitors(char *buffer, int capacity)
{
    WinJsonBuf b;
    ZeroMemory(&b, sizeof(b));
    win_json_append(&b, "[");
    EnumDisplayMonitors(NULL, NULL, win_monitor_enum, (LPARAM)&b);
    win_json_append(&b, "]");
    int required = win_copy_buffer(b.data ? b.data : "[]", buffer, capacity);
    free(b.data);
    return required;
}

#define WIN_MAX_NATIVE_MODULES 32
typedef const char *(__cdecl *HollowPluginInvoke)(const char *, const char *);
typedef void (__cdecl *HollowPluginDispose)(void);
typedef struct WinNativeModule {
    HMODULE library;
    HollowPluginInvoke invoke;
    HollowPluginDispose dispose;
    char *name;
} WinNativeModule;
static WinNativeModule win_modules[WIN_MAX_NATIVE_MODULES];

HOLLOW_EXPORT int hollow_native_module_load(const char *path, const char *name)
{
    const char *source = (path && *path) ? path : name;
    if (!source || !*source) return 0;
    WCHAR *wide = utf8_to_wide_alloc(source);
    if (!wide) return 0;
    HMODULE lib = LoadLibraryW(wide);
    free(wide);
    if (!lib) return 0;
    HollowPluginInvoke invoke = (HollowPluginInvoke)(void *)GetProcAddress(lib, "hollow_plugin_invoke");
    if (!invoke) { FreeLibrary(lib); return 0; }
    HollowPluginDispose dispose = (HollowPluginDispose)(void *)GetProcAddress(lib, "hollow_plugin_dispose");
    for (int i = 0; i < WIN_MAX_NATIVE_MODULES; i++) {
        if (!win_modules[i].library) {
            win_modules[i].library = lib;
            win_modules[i].invoke = invoke;
            win_modules[i].dispose = dispose;
            win_modules[i].name = hollow_strdup(name && *name ? name : source);
            return i + 1;
        }
    }
    FreeLibrary(lib);
    return 0;
}

HOLLOW_EXPORT int hollow_native_module_call(int handle, const char *method, const char *args_json, char *buffer, int capacity)
{
    if (handle <= 0 || handle > WIN_MAX_NATIVE_MODULES) return 0;
    WinNativeModule *mod = &win_modules[handle - 1];
    if (!mod->library || !mod->invoke) return 0;
    const char *result = mod->invoke(method ? method : "", args_json ? args_json : "{}");
    return win_copy_buffer(result ? result : "null", buffer, capacity);
}

HOLLOW_EXPORT void hollow_native_module_unload(int handle)
{
    if (handle <= 0 || handle > WIN_MAX_NATIVE_MODULES) return;
    WinNativeModule *mod = &win_modules[handle - 1];
    if (!mod->library) return;
    if (mod->dispose) mod->dispose();
    FreeLibrary(mod->library);
    free(mod->name);
    ZeroMemory(mod, sizeof(*mod));
}

#include "uia_bridge.c"
