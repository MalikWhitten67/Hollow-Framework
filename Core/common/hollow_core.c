#include "../hollow.h"
#include <stdlib.h>
#include <string.h>
#include <math.h>

/* Shared font engine (stb_truetype/stb_image based). Included here so every
   backend gets the same registry, fallback stack, measurement and color glyph
   rasterizer without extra translation units. */
#include "hollow_font.c"

#define MAX_COMMANDS 16384
#define MAX_TEXT_BYTES 1024
#define MAX_KEY_EVENTS 256

typedef struct HollowKeyEvent {
    int type;
    int key_code;
    int modifiers;
    int repeat;
    unsigned int codepoint;
} HollowKeyEvent;

static HollowKeyEvent key_events[MAX_KEY_EVENTS];
static int key_event_read = 0;
static int key_event_write = 0;
static int key_event_count = 0;
static int dropped_key_events = 0;

static HollowCommand *commands = NULL;
static int command_cap = 0;
static int command_count = 0;
static int dropped_commands = 0;
static float transform_matrix[6] = {1.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f};
static int transform_active = 0;

static HollowCommand *alloc_command(void) {
    if (command_count >= MAX_COMMANDS) { dropped_commands++; return NULL; }
    if (command_count >= command_cap) {
        int next_cap = command_cap > 0 ? command_cap * 2 : 512;
        if (next_cap > MAX_COMMANDS) next_cap = MAX_COMMANDS;
        HollowCommand *grown = (HollowCommand *)realloc(commands, (size_t)next_cap * sizeof(HollowCommand));
        if (!grown) { dropped_commands++; return NULL; }
        commands = grown;
        command_cap = next_cap;
    }
    HollowCommand *c = &commands[command_count++];
    memset(c, 0, sizeof(*c));
    if (transform_active) {
        c->has_transform = 1;
        memcpy(c->transform, transform_matrix, sizeof(c->transform));
    }
    return c;
}

static int clip_x = 0, clip_y = 0, clip_w = 0, clip_h = 0;
static int clip_radius = 0;

static int click_pending = 0, click_x = 0, click_y = 0;
static int right_click_pending = 0, right_click_x = 0, right_click_y = 0;
static int mouse_down = 0, mouse_move_pending = 0, mouse_x = 0, mouse_y = 0;
static int scroll_pending = 0, scroll_delta = 0, scroll_x = 0, scroll_y = 0;
static int resized_flag = 0;
static int cursor_type = 0;
static float dpi_scale = 1.0f;

/* Internal accessors for platform backends */
int  hollow_cmd_count(void) { return command_count; }
HollowCommand *hollow_cmd_at(int i) { return &commands[i]; }
float hollow_platform_get_dpi_scale(void) { return dpi_scale; }
void hollow_platform_set_dpi_scale(float s) { dpi_scale = s; }
int hollow_platform_get_cursor_type(void) { return cursor_type; }
void hollow_platform_set_cursor_type(int t) { cursor_type = t; }

void hollow_platform_push_click(int x, int y) {
    click_x = x; click_y = y; click_pending = 1; mouse_down = 1;
}
void hollow_platform_push_right_click(int x, int y) {
    right_click_x = x; right_click_y = y; right_click_pending = 1;
}
void hollow_platform_push_mouse_move(int x, int y) {
    mouse_x = x; mouse_y = y; mouse_move_pending = 1;
}
void hollow_platform_push_mouse_up(void) { mouse_down = 0; }
void hollow_platform_push_scroll(int x, int y, int delta) {
    scroll_x = x; scroll_y = y; scroll_delta += delta; scroll_pending = 1;
}
void hollow_platform_push_resize(void) { resized_flag = 1; }

void hollow_platform_push_key_event(
    int type, int key_code, int modifiers, int repeat, unsigned int codepoint)
{
    if (key_event_count >= MAX_KEY_EVENTS) {
        dropped_key_events++;
        return;
    }

    HollowKeyEvent *event = &key_events[key_event_write];
    event->type = type;
    event->key_code = key_code;
    event->modifiers = modifiers;
    event->repeat = repeat;
    event->codepoint = codepoint;

    key_event_write = (key_event_write + 1) % MAX_KEY_EVENTS;
    key_event_count++;
}

static HollowKeyEvent *hollow_peek_key_event(void)
{
    return key_event_count > 0 ? &key_events[key_event_read] : NULL;
}

HOLLOW_EXPORT int hollow_has_key_event(void) {
    return key_event_count > 0;
}
HOLLOW_EXPORT int hollow_get_key_event_type(void) {
    HollowKeyEvent *e = hollow_peek_key_event(); return e ? e->type : 0;
}
HOLLOW_EXPORT int hollow_get_key_event_key_code(void) {
    HollowKeyEvent *e = hollow_peek_key_event(); return e ? e->key_code : 0;
}
HOLLOW_EXPORT int hollow_get_key_event_modifiers(void) {
    HollowKeyEvent *e = hollow_peek_key_event(); return e ? e->modifiers : 0;
}
HOLLOW_EXPORT int hollow_get_key_event_repeat(void) {
    HollowKeyEvent *e = hollow_peek_key_event(); return e ? e->repeat : 0;
}
HOLLOW_EXPORT int hollow_get_key_event_codepoint(void) {
    HollowKeyEvent *e = hollow_peek_key_event(); return e ? (int)e->codepoint : 0;
}
HOLLOW_EXPORT void hollow_pop_key_event(void) {
    if (key_event_count <= 0) return;
    key_event_read = (key_event_read + 1) % MAX_KEY_EVENTS;
    key_event_count--;
}
HOLLOW_EXPORT int hollow_get_dropped_key_events(void) {
    return dropped_key_events;
}

HOLLOW_EXPORT int hollow_register_font(const char *family, const char *path) {
    return hollow_font_register(family, path);
}

HOLLOW_EXPORT void hollow_set_font_family(const char *families, int weight) {
    hollow_font_set_stack(families, weight);
}

HOLLOW_EXPORT void hollow_clear_commands(void) {
    command_count = 0;
    dropped_commands = 0;
    transform_active = 0;
    transform_matrix[0] = 1.0f; transform_matrix[1] = 0.0f; transform_matrix[2] = 0.0f;
    transform_matrix[3] = 1.0f; transform_matrix[4] = 0.0f; transform_matrix[5] = 0.0f;
}
HOLLOW_EXPORT int hollow_dropped_commands(void) { return dropped_commands; }

HOLLOW_EXPORT void hollow_set_clip(int x, int y, int w, int h) {
    clip_x = x; clip_y = y; clip_w = w; clip_h = h; clip_radius = 0;
}
HOLLOW_EXPORT void hollow_set_clip_round_rect(int x, int y, int w, int h, int radius) {
    clip_x = x; clip_y = y; clip_w = w; clip_h = h;
    clip_radius = radius > 0 ? radius : 0;
}
HOLLOW_EXPORT void hollow_clear_clip(void) {
    clip_x = clip_y = clip_w = clip_h = 0;
    clip_radius = 0;
}

HOLLOW_EXPORT void hollow_set_transform(float a, float b, float c, float d, float e, float f) {
    transform_active = 0;
    transform_matrix[0] = 1.0f; transform_matrix[1] = 0.0f; transform_matrix[2] = 0.0f;
    transform_matrix[3] = 1.0f; transform_matrix[4] = 0.0f; transform_matrix[5] = 0.0f;
    if (a == 1.0f && b == 0.0f && c == 0.0f && d == 1.0f && e == 0.0f && f == 0.0f)
        return;
    transform_matrix[0] = a; transform_matrix[1] = b; transform_matrix[2] = c;
    transform_matrix[3] = d; transform_matrix[4] = e; transform_matrix[5] = f;
    transform_active = 1;
}

HOLLOW_EXPORT void hollow_fill_rect(int x, int y, int w, int h, int color) {
    HollowCommand *c = alloc_command();
    if (!c) return;
    c->type = HOLLOW_CMD_RECT;
    c->x = x; c->y = y; c->width = w; c->height = h;
    c->color = color;
    c->clip_x = clip_x; c->clip_y = clip_y; c->clip_w = clip_w; c->clip_h = clip_h;
    c->clip_radius = clip_radius;
}

HOLLOW_EXPORT void hollow_fill_gradient_rect(int x, int y, int w, int h, int from, int to, int vertical) {
    HollowCommand *c = alloc_command();
    if (!c) return;
    c->type = HOLLOW_CMD_GRADIENT;
    c->x = x; c->y = y; c->width = w; c->height = h;
    c->color = from; c->border_color = to; c->border_width = vertical ? 1 : 0;
    c->clip_x = clip_x; c->clip_y = clip_y; c->clip_w = clip_w; c->clip_h = clip_h;
    c->clip_radius = clip_radius;
}

HOLLOW_EXPORT void hollow_fill_round_rect(
    int x, int y, int w, int h, int color,
    int radius, int border_width, int border_color)
{
    HollowCommand *c = alloc_command();
    if (!c) return;
    c->type = HOLLOW_CMD_ROUNDRECT;
    c->x = x; c->y = y; c->width = w; c->height = h;
    c->color = color;
    c->border_radius = radius;
    c->border_width = border_width;
    c->border_color = border_color;
    c->clip_x = clip_x; c->clip_y = clip_y; c->clip_w = clip_w; c->clip_h = clip_h;
    c->clip_radius = clip_radius;
}

HOLLOW_EXPORT void hollow_fill_shadow(
    int x, int y, int w, int h, int radius, int color,
    int blur, int dx, int dy, int spread, int inset)
{
    HollowCommand *c = alloc_command();
    if (!c) return;
    c->type = HOLLOW_CMD_SHADOW;
    c->x = x; c->y = y; c->width = w; c->height = h;
    c->color = color;
    c->border_radius = radius;
    c->shadow_blur = blur > 0 ? blur : 0;
    c->shadow_dx = dx; c->shadow_dy = dy; c->shadow_spread = spread;
    c->shadow_inset = inset ? 1 : 0;
    c->clip_x = clip_x; c->clip_y = clip_y; c->clip_w = clip_w; c->clip_h = clip_h;
    c->clip_radius = clip_radius;
}

HOLLOW_EXPORT void hollow_draw_text(
    int x, int y, const char *text, int font_size, int color, int max_width)
{
    if (!text) return;
    HollowCommand *c = alloc_command();
    if (!c) return;
    c->type = HOLLOW_CMD_TEXT;
    c->x = x; c->y = y;
    c->font_size = font_size;
    c->color = color;
    c->max_width = max_width;
    c->clip_x = clip_x; c->clip_y = clip_y; c->clip_w = clip_w; c->clip_h = clip_h;
    c->clip_radius = clip_radius;
    {
        const char *stack = hollow_font_get_stack();
        if (stack && *stack) {
            size_t n = strlen(stack);
            if (n >= sizeof(c->font_family)) n = sizeof(c->font_family) - 1;
            memcpy(c->font_family, stack, n);
            c->font_family[n] = '\0';
        }
        c->font_weight = hollow_font_get_weight();
    }

    size_t len = strlen(text);
    if (len >= MAX_TEXT_BYTES) len = MAX_TEXT_BYTES - 1;
    memcpy(c->text, text, len);
    c->text[len] = '\0';
    c->text_utf8_len = (unsigned int)len;
}

HOLLOW_EXPORT void hollow_draw_image_file(int x, int y, int w, int h, const char *path) {
    if (!path || !*path || w <= 0 || h <= 0) return;
    HollowCommand *c = alloc_command();
    if (!c) return;
    c->type = HOLLOW_CMD_IMAGE;
    c->x = x; c->y = y; c->width = w; c->height = h;
    c->clip_x = clip_x; c->clip_y = clip_y; c->clip_w = clip_w; c->clip_h = clip_h;
    c->clip_radius = clip_radius;
    /* The runtime smuggles a paint-stage opacity byte as a trailing
       "\x1F<alpha 1..255>" suffix (file paths never contain a unit
       separator). Strip it from the stored path and keep the alpha in
       c->color: 0 means legacy fully opaque, otherwise the alpha byte. */
    const char *separator = strchr(path, '\x1F');
    size_t len = separator ? (size_t)(separator - path) : strlen(path);
    if (len >= MAX_TEXT_BYTES) len = MAX_TEXT_BYTES - 1;
    memcpy(c->text, path, len);
    c->text[len] = '\0';
    c->text_utf8_len = (unsigned int)len;
    c->color = 0;
    if (separator) {
        int alpha = atoi(separator + 1);
        if (alpha < 1) alpha = 1;
        if (alpha > 255) alpha = 255;
        c->color = alpha;
    }
}

HOLLOW_EXPORT int hollow_has_click(void) { return click_pending; }
HOLLOW_EXPORT int hollow_get_click_x(void) { return (int)(click_x / dpi_scale + 0.5f); }
HOLLOW_EXPORT int hollow_get_click_y(void) { return (int)(click_y / dpi_scale + 0.5f); }
HOLLOW_EXPORT void hollow_clear_click(void) { click_pending = 0; }

HOLLOW_EXPORT int hollow_has_right_click(void) { return right_click_pending; }
HOLLOW_EXPORT int hollow_get_right_click_x(void) { return (int)(right_click_x / dpi_scale + 0.5f); }
HOLLOW_EXPORT int hollow_get_right_click_y(void) { return (int)(right_click_y / dpi_scale + 0.5f); }
HOLLOW_EXPORT void hollow_clear_right_click(void) { right_click_pending = 0; }

HOLLOW_EXPORT int hollow_is_mouse_down(void) { return mouse_down; }
HOLLOW_EXPORT int hollow_has_mouse_move(void) { return mouse_move_pending; }
HOLLOW_EXPORT int hollow_get_mouse_x(void) { return (int)(mouse_x / dpi_scale + 0.5f); }
HOLLOW_EXPORT int hollow_get_mouse_y(void) { return (int)(mouse_y / dpi_scale + 0.5f); }
HOLLOW_EXPORT void hollow_clear_mouse_move(void) { mouse_move_pending = 0; }

HOLLOW_EXPORT int hollow_has_scroll(void) { return scroll_pending; }
HOLLOW_EXPORT int hollow_get_scroll_delta(void) {
    int d = scroll_delta; scroll_delta = 0; scroll_pending = 0; return d;
}
HOLLOW_EXPORT int hollow_get_scroll_x(void) { return (int)(scroll_x / dpi_scale + 0.5f); }
HOLLOW_EXPORT int hollow_get_scroll_y(void) { return (int)(scroll_y / dpi_scale + 0.5f); }

HOLLOW_EXPORT float hollow_get_scale_factor(void) { return dpi_scale; }
HOLLOW_EXPORT int hollow_consume_resized(void) {
    int r = resized_flag; resized_flag = 0; return r;
}

/* ---------------------------------------------------------
   App lifecycle, drag-and-drop, deep links and multi-window helpers
--------------------------------------------------------- */

#define HOLLOW_MAX_LIFECYCLE_EVENTS 256
#define HOLLOW_MAX_DROP_FILES 256

typedef struct HollowLifecycleEvent {
    int type;
    int window_id;
} HollowLifecycleEvent;

static HollowLifecycleEvent lifecycle_events[HOLLOW_MAX_LIFECYCLE_EVENTS];
static int lifecycle_read = 0;
static int lifecycle_write = 0;
static int lifecycle_count = 0;

/* Internal: backends enqueue lifecycle events as they happen. */
void hollow_platform_push_lifecycle(int type, int window_id) {
    if (type <= 0 || type > 255 || window_id < 0 || window_id > 0x7FFFFF) return;
    if (lifecycle_count >= HOLLOW_MAX_LIFECYCLE_EVENTS) {
        lifecycle_read = (lifecycle_read + 1) % HOLLOW_MAX_LIFECYCLE_EVENTS;
        lifecycle_count--;
    }
    lifecycle_events[lifecycle_write].type = type;
    lifecycle_events[lifecycle_write].window_id = window_id;
    lifecycle_write = (lifecycle_write + 1) % HOLLOW_MAX_LIFECYCLE_EVENTS;
    lifecycle_count++;
}

HOLLOW_EXPORT int hollow_poll_lifecycle_event(void) {
    if (lifecycle_count <= 0) return 0;
    HollowLifecycleEvent ev = lifecycle_events[lifecycle_read];
    lifecycle_read = (lifecycle_read + 1) % HOLLOW_MAX_LIFECYCLE_EVENTS;
    lifecycle_count--;
    return ((ev.window_id & 0xFFFFFF) << 8) | (ev.type & 0xFF);
}

typedef struct HollowDropBatch {
    char **files;
    int count;
    int x;
    int y;
    struct HollowDropBatch *next;
} HollowDropBatch;

static HollowDropBatch *drop_head = NULL;
static HollowDropBatch *drop_tail = NULL;
static int drop_batch_count = 0;

static char *hollow_strdup(const char *src) {
    if (!src) return NULL;
    size_t len = strlen(src);
    char *copy = (char *)malloc(len + 1);
    if (!copy) return NULL;
    memcpy(copy, src, len + 1);
    return copy;
}

/* Internal: backends push one dropped batch (UTF-8 paths, logical position). */
void hollow_platform_push_drop(const char **paths, int count, int x, int y) {
    if (!paths || count <= 0) return;
    if (count > HOLLOW_MAX_DROP_FILES) count = HOLLOW_MAX_DROP_FILES;
    HollowDropBatch *batch = (HollowDropBatch *)calloc(1, sizeof(HollowDropBatch));
    if (!batch) return;
    batch->files = (char **)calloc((size_t)count, sizeof(char *));
    if (!batch->files) { free(batch); return; }
    for (int i = 0; i < count; i++) {
        if (!paths[i] || !paths[i][0]) continue;
        char *copy = hollow_strdup(paths[i]);
        if (copy) batch->files[batch->count++] = copy;
    }
    if (batch->count == 0) {
        free(batch->files);
        free(batch);
        return;
    }
    batch->x = x;
    batch->y = y;
    batch->next = NULL;
    if (drop_tail) drop_tail->next = batch;
    else drop_head = batch;
    drop_tail = batch;
    drop_batch_count++;
}

HOLLOW_EXPORT int hollow_drop_event_count(void) {
    return drop_batch_count;
}

HOLLOW_EXPORT int hollow_drop_file_count(void) {
    return drop_head ? drop_head->count : 0;
}

HOLLOW_EXPORT int hollow_get_drop_file(int index, char *buffer, int capacity) {
    if (!drop_head || index < 0 || index >= drop_head->count) return -1;
    const char *path = drop_head->files[index];
    int len = (int)strlen(path);
    if (buffer && capacity > 0) {
        int copy = len < capacity - 1 ? len : capacity - 1;
        memcpy(buffer, path, (size_t)copy);
        buffer[copy] = '\0';
    }
    return len;
}

HOLLOW_EXPORT void hollow_get_drop_position(int *x, int *y) {
    if (x) *x = drop_head ? drop_head->x : 0;
    if (y) *y = drop_head ? drop_head->y : 0;
}

HOLLOW_EXPORT void hollow_drop_event_pop(void) {
    if (!drop_head) return;
    HollowDropBatch *batch = drop_head;
    drop_head = batch->next;
    if (!drop_head) drop_tail = NULL;
    for (int i = 0; i < batch->count; i++) free(batch->files[i]);
    free(batch->files);
    free(batch);
    if (drop_batch_count > 0) drop_batch_count--;
}

typedef struct HollowUrlNode {
    char *url;
    struct HollowUrlNode *next;
} HollowUrlNode;

static HollowUrlNode *url_head = NULL;
static HollowUrlNode *url_tail = NULL;

/* Internal: backends enqueue an incoming deep-link URL. */
void hollow_platform_push_url(const char *url) {
    if (!url || !*url) return;
    HollowUrlNode *node = (HollowUrlNode *)calloc(1, sizeof(HollowUrlNode));
    if (!node) return;
    node->url = hollow_strdup(url);
    if (!node->url) { free(node); return; }
    if (url_tail) url_tail->next = node;
    else url_head = node;
    url_tail = node;
}

HOLLOW_EXPORT int hollow_poll_url(char *buffer, int capacity) {
    if (!url_head) return 0;
    const char *url = url_head->url;
    int required = (int)strlen(url) + 1;
    if (!buffer || capacity < required) return required;
    memcpy(buffer, url, (size_t)required);
    HollowUrlNode *node = url_head;
    url_head = node->next;
    if (!url_head) url_tail = NULL;
    free(node->url);
    free(node);
    return required;
}

/* Asynchronous picker results and OS appearance changes. Backends push both
   through the shared FIFO queues and the TS runtime polls them from its tick. */

typedef struct HollowPickResult {
    char *path;
    int ok;
    struct HollowPickResult *next;
} HollowPickResult;

static HollowPickResult *pick_head = NULL;
static HollowPickResult *pick_tail = NULL;

/* Internal: backends enqueue a completed async pick (ok = 0 cancel/error). */
void hollow_platform_push_pick_result(int ok, const char *path) {
    HollowPickResult *node = (HollowPickResult *)calloc(1, sizeof(HollowPickResult));
    if (!node) return;
    node->ok = ok && path && *path ? 1 : 0;
    if (node->ok) {
        node->path = hollow_strdup(path);
        if (!node->path) { free(node); return; }
    }
    if (pick_tail) pick_tail->next = node;
    else pick_head = node;
    pick_tail = node;
}

HOLLOW_EXPORT int hollow_poll_pick_result(char *buffer, int capacity) {
    if (!pick_head) return 0;
    HollowPickResult *node = pick_head;
    if (!node->ok) {
        pick_head = node->next;
        if (!pick_head) pick_tail = NULL;
        free(node);
        return -1;
    }
    int required = (int)strlen(node->path) + 1;
    if (!buffer || capacity < required) return required;
    memcpy(buffer, node->path, (size_t)required);
    pick_head = node->next;
    if (!pick_head) pick_tail = NULL;
    free(node->path);
    free(node);
    return 1;
}

#define HOLLOW_MAX_APPEARANCE_EVENTS 64
static int appearance_events[HOLLOW_MAX_APPEARANCE_EVENTS];
static int appearance_read = 0;
static int appearance_write = 0;
static int appearance_count = 0;

/* Internal: backends enqueue 1 = light, 2 = dark when the OS theme changes. */
void hollow_platform_push_appearance(int theme) {
    if (theme != 1 && theme != 2) return;
    if (appearance_count > 0) {
        int last = (appearance_write + HOLLOW_MAX_APPEARANCE_EVENTS - 1) % HOLLOW_MAX_APPEARANCE_EVENTS;
        if (appearance_events[last] == theme) return;
    }
    if (appearance_count >= HOLLOW_MAX_APPEARANCE_EVENTS) {
        appearance_read = (appearance_read + 1) % HOLLOW_MAX_APPEARANCE_EVENTS;
        appearance_count--;
    }
    appearance_events[appearance_write] = theme;
    appearance_write = (appearance_write + 1) % HOLLOW_MAX_APPEARANCE_EVENTS;
    appearance_count++;
}

HOLLOW_EXPORT int hollow_poll_appearance_event(void) {
    if (appearance_count <= 0) return 0;
    int theme = appearance_events[appearance_read];
    appearance_read = (appearance_read + 1) % HOLLOW_MAX_APPEARANCE_EVENTS;
    appearance_count--;
    return theme;
}

/* Accessibility action queue. Assistive-technology providers (UIA on Windows,
   AT-SPI on Linux, tests through the stub) enqueue JSON actions such as
   {"action":"invoke","id":"save"} and the TS runtime drains them each frame
   through hollow_a11y_poll_action(). */
typedef struct HollowA11yActionNode {
    char *json;
    struct HollowA11yActionNode *next;
} HollowA11yActionNode;

static HollowA11yActionNode *a11y_action_head = NULL;
static HollowA11yActionNode *a11y_action_tail = NULL;
static int a11y_action_count = 0;
#define HOLLOW_MAX_A11Y_ACTIONS 256

/* Internal: backends enqueue one JSON action string (capped at 256 pending). */
void hollow_platform_push_a11y_action(const char *json) {
    if (!json || !*json) return;
    if (a11y_action_count >= HOLLOW_MAX_A11Y_ACTIONS) return;
    HollowA11yActionNode *node = (HollowA11yActionNode *)calloc(1, sizeof(HollowA11yActionNode));
    if (!node) return;
    node->json = hollow_strdup(json);
    if (!node->json) { free(node); return; }
    if (a11y_action_tail) a11y_action_tail->next = node;
    else a11y_action_head = node;
    a11y_action_tail = node;
    a11y_action_count++;
}

/* Returns 0 when no action is queued. With a NULL/short buffer it returns the
   required size (including the NUL) without popping; otherwise it copies the
   action into buffer, pops it and returns 1. */
HOLLOW_EXPORT int hollow_a11y_poll_action(char *buffer, int capacity) {
    if (!a11y_action_head) return 0;
    const char *json = a11y_action_head->json;
    int required = (int)strlen(json) + 1;
    if (!buffer || capacity < required) return required;
    memcpy(buffer, json, (size_t)required);
    HollowA11yActionNode *node = a11y_action_head;
    a11y_action_head = node->next;
    if (!a11y_action_head) a11y_action_tail = NULL;
    a11y_action_count--;
    free(node->json);
    free(node);
    return 1;
}

/* Internal: save/restore the shared paint command queue so backends can keep
   one command buffer per OS window and swap it when the active window
   changes. */
HollowCommand *hollow_cmd_save(int *out_count) {
    int n = command_count;
    HollowCommand *copy = NULL;
    if (n > 0) {
        copy = (HollowCommand *)malloc((size_t)n * sizeof(HollowCommand));
        if (copy) memcpy(copy, commands, (size_t)n * sizeof(HollowCommand));
        else n = 0;
    }
    if (out_count) *out_count = n;
    return copy;
}

void hollow_cmd_restore(const HollowCommand *src, int count) {
    if (count < 0) count = 0;
    if (count > MAX_COMMANDS) count = MAX_COMMANDS;
    if (count > 0 && src) {
        if (count > command_cap) {
            HollowCommand *grown = (HollowCommand *)realloc(
                commands, (size_t)count * sizeof(HollowCommand));
            if (!grown) { command_count = 0; return; }
            commands = grown;
            command_cap = count;
        }
        memcpy(commands, src, (size_t)count * sizeof(HollowCommand));
        command_count = count;
    } else {
        command_count = 0;
    }
    transform_active = 0;
    transform_matrix[0] = 1.0f; transform_matrix[1] = 0.0f; transform_matrix[2] = 0.0f;
    transform_matrix[3] = 1.0f; transform_matrix[4] = 0.0f; transform_matrix[5] = 0.0f;
}

/* ---------------------------------------------------------
   Minimal RGBA PNG encoder (stored deflate blocks) shared by the
   clipboard-image implementations. Returns a malloc'd PNG file
   (free with free()) or NULL, and writes the byte length to out_len.
--------------------------------------------------------- */

static unsigned int hollow_png_crc32(const unsigned char *data, int len) {
    unsigned int crc = 0xFFFFFFFFu;
    for (int i = 0; i < len; i++) {
        crc ^= data[i];
        for (int k = 0; k < 8; k++)
            crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
    }
    return crc ^ 0xFFFFFFFFu;
}

static unsigned int hollow_png_adler32(const unsigned char *data, int len) {
    unsigned int a = 1, b = 0;
    for (int i = 0; i < len; i++) {
        a = (a + data[i]) % 65521u;
        b = (b + a) % 65521u;
    }
    return (b << 16) | a;
}

static void hollow_png_put_be32(unsigned char *p, unsigned int v) {
    p[0] = (unsigned char)(v >> 24);
    p[1] = (unsigned char)(v >> 16);
    p[2] = (unsigned char)(v >> 8);
    p[3] = (unsigned char)v;
}

static int hollow_png_write_chunk(unsigned char *out, int pos, const char type[4],
                                  const unsigned char *data, int len) {
    hollow_png_put_be32(out + pos, (unsigned int)len);
    memcpy(out + pos + 4, type, 4);
    if (len > 0 && data) memcpy(out + pos + 8, data, (size_t)len);
    unsigned int crc = hollow_png_crc32(out + pos + 4, len + 4);
    hollow_png_put_be32(out + pos + 8 + len, crc);
    return pos + 12 + len;
}

#define HOLLOW_PNG_MAX_DIM 32768

unsigned char *hollow_encode_png_rgba(const unsigned char *rgba, int width, int height, int *out_len) {
    if (out_len) *out_len = 0;
    if (!rgba || width <= 0 || height <= 0 ||
        width > HOLLOW_PNG_MAX_DIM || height > HOLLOW_PNG_MAX_DIM)
        return NULL;
    long long row_bytes = (long long)width * 4 + 1;
    long long raw_ll = row_bytes * (long long)height;
    if (raw_ll <= 0 || raw_ll > 256LL * 1024 * 1024) return NULL;
    int raw_len = (int)raw_ll;
    int blocks = (raw_len + 65534) / 65535;
    int idat_len = 2 + raw_len + blocks * 5 + 4;
    int total = 8 + 25 + 12 + idat_len + 12;
    unsigned char *out = (unsigned char *)malloc((size_t)total);
    if (!out) return NULL;
    unsigned char *raw = (unsigned char *)malloc((size_t)raw_len);
    unsigned char *idat = (unsigned char *)malloc((size_t)idat_len);
    if (!raw || !idat) {
        free(raw);
        free(idat);
        free(out);
        return NULL;
    }
    for (int y = 0; y < height; y++) {
        unsigned char *dst = raw + (size_t)y * (size_t)row_bytes;
        dst[0] = 0;
        memcpy(dst + 1, rgba + (size_t)y * (size_t)width * 4, (size_t)width * 4);
    }
    static const unsigned char sig[8] = { 137, 80, 78, 71, 13, 10, 26, 10 };
    memcpy(out, sig, 8);
    int pos = 8;
    unsigned char ihdr[13];
    hollow_png_put_be32(ihdr, (unsigned int)width);
    hollow_png_put_be32(ihdr + 4, (unsigned int)height);
    ihdr[8] = 8;  /* bit depth */
    ihdr[9] = 6;  /* RGBA */
    ihdr[10] = 0; /* deflate */
    ihdr[11] = 0; /* filter */
    ihdr[12] = 0; /* no interlace */
    pos = hollow_png_write_chunk(out, pos, "IHDR", ihdr, 13);

    int ip = 0;
    idat[ip++] = 0x78;
    idat[ip++] = 0x01;
    int off = 0;
    while (off < raw_len) {
        int chunk = raw_len - off;
        if (chunk > 65535) chunk = 65535;
        int final_block = (off + chunk >= raw_len);
        idat[ip++] = (unsigned char)(final_block ? 1 : 0);
        idat[ip++] = (unsigned char)(chunk & 0xFF);
        idat[ip++] = (unsigned char)((chunk >> 8) & 0xFF);
        int nlen = (~chunk) & 0xFFFF;
        idat[ip++] = (unsigned char)(nlen & 0xFF);
        idat[ip++] = (unsigned char)((nlen >> 8) & 0xFF);
        memcpy(idat + ip, raw + off, (size_t)chunk);
        ip += chunk;
        off += chunk;
    }
    hollow_png_put_be32(idat + ip, hollow_png_adler32(raw, raw_len));
    ip += 4;
    pos = hollow_png_write_chunk(out, pos, "IDAT", idat, ip);
    pos = hollow_png_write_chunk(out, pos, "IEND", NULL, 0);
    free(idat);
    free(raw);
    if (out_len) *out_len = pos;
    return out;
}


