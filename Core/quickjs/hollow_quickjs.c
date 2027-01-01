#define _XOPEN_SOURCE 700
/*
 * hollow_quickjs.c — embedded QuickJS host for Hollow bundles.
 *
 * Installs __hollowNative (flat wrappers over the Hollow C ABI) and
 * __hollowHost (platform, timers, log, clock) and owns a small virtual timer
 * queue that the platform pumps from its frame callback (Choreographer on
 * Android, the test harness on Linux).
 */
#include "hollow_quickjs.h"
#include "vendor/quickjs.h"
#include "../hollow.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <dirent.h>
#include <errno.h>
#include <sys/stat.h>
#include <unistd.h>

#define HOLLOW_MAX_TIMERS 256
#define HOLLOW_MAX_CALLBACKS_PER_PUMP 512
#define HOLLOW_STYLE_BUFFER 65536
#define HOLLOW_FOLDER_BUFFER 32768

typedef struct HollowTimer {
    int id;
    int active;
    long long due_ms;
    JSValue callback;
    struct HollowTimer *next;
} HollowTimer;

struct HollowQuickJs {
    JSRuntime *js_rt;
    JSContext *ctx;
    HollowQuickJsLogFn log_fn;
    void *log_user;
    long long now_ms;
    int next_timer_id;
    int timer_count;
    HollowTimer *timers;
    int destroyed;
    /* Android app files directory: extracted APK assets and cached images. */
    char asset_dir[1024];
    char cache_dir[1024];
    HollowQuickJsHttpFn http_handler;
    void *http_user;
    HollowQuickJsNativeCallFn native_caller;
    void *native_user;
};

/* ---------------------------------------------------------------
   Logging and exceptions
   --------------------------------------------------------------- */

static void rt_log(HollowQuickJs *rt, const char *message) {
    if (!message) return;
    if (rt && rt->log_fn) {
        rt->log_fn(rt->log_user, message);
    } else {
        fprintf(stderr, "[hollow] %s\n", message);
    }
}

static HollowQuickJs *rt_from(JSContext *ctx) {
    return (HollowQuickJs *)JS_GetContextOpaque(ctx);
}

static void report_exception(JSContext *ctx, HollowQuickJs *rt) {
    JSValue exc = JS_GetException(ctx);
    const char *text = JS_ToCString(ctx, exc);
    if (!text) {
        JS_FreeValue(ctx, exc);
        rt_log(rt, "JS exception (unprintable)");
        return;
    }

    char buffer[4096];
    JSValue stack = JS_GetPropertyStr(ctx, exc, "stack");
    const char *stack_text = NULL;
    if (!JS_IsUndefined(stack) && !JS_IsNull(stack)) {
        stack_text = JS_ToCString(ctx, stack);
    }

    if (stack_text && *stack_text) {
        snprintf(buffer, sizeof(buffer), "JS error: %s\n%s", text, stack_text);
    } else {
        snprintf(buffer, sizeof(buffer), "JS error: %s", text);
    }
    rt_log(rt, buffer);

    if (stack_text) JS_FreeCString(ctx, stack_text);
    JS_FreeValue(ctx, stack);
    JS_FreeCString(ctx, text);
    JS_FreeValue(ctx, exc);
}

/* ---------------------------------------------------------------
   Argument helpers
   --------------------------------------------------------------- */

static int arg_i32(JSContext *ctx, int argc, JSValueConst *argv, int i) {
    int32_t v = 0;
    if (i < argc) JS_ToInt32(ctx, &v, argv[i]);
    return (int)v;
}

static double arg_f64(JSContext *ctx, int argc, JSValueConst *argv, int i) {
    double v = 0;
    if (i < argc) JS_ToFloat64(ctx, &v, argv[i]);
    return v;
}

static const char *arg_str(JSContext *ctx, int argc, JSValueConst *argv, int i, const char *fallback) {
    if (i >= argc) return fallback;
    const char *s = JS_ToCString(ctx, argv[i]);
    return s ? s : fallback;
}

static void free_str(JSContext *ctx, const char *s, const char *fallback) {
    if (s && s != fallback) JS_FreeCString(ctx, s);
}

/* ---------------------------------------------------------------
   __hollowNative: CSS engine
   --------------------------------------------------------------- */

static JSValue js_css_reset(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_css_reset();
    return JS_UNDEFINED;
}

static JSValue js_css_clear_stylesheets(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_css_clear_stylesheets();
    return JS_UNDEFINED;
}

static JSValue js_css_reset_tree(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_css_reset_tree();
    return JS_UNDEFINED;
}

static JSValue js_css_add_stylesheet(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *source = arg_str(ctx, argc, argv, 0, "");
    int result = hollow_css_add_stylesheet(source);
    free_str(ctx, source, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_css_set_viewport(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_css_set_viewport((float)arg_f64(ctx, argc, argv, 0), (float)arg_f64(ctx, argc, argv, 1));
    return JS_UNDEFINED;
}

static JSValue js_css_begin_tree(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    return JS_NewInt32(ctx, hollow_css_begin_tree(arg_i32(ctx, argc, argv, 0)));
}

static JSValue js_css_set_node(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    int index = arg_i32(ctx, argc, argv, 0);
    int parent = arg_i32(ctx, argc, argv, 1);
    const char *tag = arg_str(ctx, argc, argv, 2, "");
    const char *id = arg_str(ctx, argc, argv, 3, "");
    const char *classes = arg_str(ctx, argc, argv, 4, "");
    const char *inline_style = arg_str(ctx, argc, argv, 5, "");
    int result = hollow_css_set_node(index, parent, tag, id, classes, inline_style);
    free_str(ctx, inline_style, "");
    free_str(ctx, classes, "");
    free_str(ctx, id, "");
    free_str(ctx, tag, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_css_set_attribute(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *name = arg_str(ctx, argc, argv, 1, "");
    const char *value = arg_str(ctx, argc, argv, 2, "");
    int result = hollow_css_set_attribute(arg_i32(ctx, argc, argv, 0), name, value);
    free_str(ctx, value, "");
    free_str(ctx, name, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_css_set_text_content(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    return JS_NewInt32(ctx, hollow_css_set_text_content(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1)));
}

static JSValue js_css_compute(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_css_compute());
}

static JSValue js_css_get_node_count(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_css_get_node_count());
}

static JSValue js_css_get_property(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *property = arg_str(ctx, argc, argv, 1, "");
    char buffer[512];
    int found = hollow_css_get_property(arg_i32(ctx, argc, argv, 0), property, buffer, (int)sizeof(buffer));
    free_str(ctx, property, "");
    if (!found) return JS_NULL;
    buffer[sizeof(buffer) - 1] = '\0';
    return JS_NewString(ctx, buffer);
}

static JSValue js_css_get_computed_style(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    char *buffer = (char *)malloc(HOLLOW_STYLE_BUFFER);
    if (!buffer) return JS_NewStringLen(ctx, "", 0);
    int length = hollow_css_get_computed_style(arg_i32(ctx, argc, argv, 0), buffer, HOLLOW_STYLE_BUFFER);
    if (length < 0) length = 0;
    if (length > HOLLOW_STYLE_BUFFER - 1) length = HOLLOW_STYLE_BUFFER - 1;
    JSValue result = JS_NewStringLen(ctx, buffer, (size_t)length);
    free(buffer);
    return result;
}

static JSValue js_css_get_applied_style(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    char *buffer = (char *)malloc(HOLLOW_STYLE_BUFFER);
    if (!buffer) return JS_NewStringLen(ctx, "", 0);
    int length = hollow_css_get_applied_style(arg_i32(ctx, argc, argv, 0), buffer, HOLLOW_STYLE_BUFFER);
    if (length < 0) length = 0;
    if (length > HOLLOW_STYLE_BUFFER - 1) length = HOLLOW_STYLE_BUFFER - 1;
    JSValue result = JS_NewStringLen(ctx, buffer, (size_t)length);
    free(buffer);
    return result;
}

static JSValue js_css_get_diagnostic(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    char buffer[1024];
    buffer[0] = '\0';
    hollow_css_get_diagnostic(buffer, (int)sizeof(buffer));
    buffer[sizeof(buffer) - 1] = '\0';
    return JS_NewString(ctx, buffer);
}

/* ---------------------------------------------------------------
   __hollowNative: window, lifecycle, clipboard
   --------------------------------------------------------------- */

static JSValue js_create_window(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    return JS_NewInt32(ctx, hollow_create_window(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1)));
}

static JSValue js_poll_events(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_poll_events());
}

static JSValue js_close_window(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_close_window();
    return JS_UNDEFINED;
}

static JSValue js_get_client_width(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_get_client_width());
}

static JSValue js_get_client_height(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_get_client_height());
}

static JSValue js_consume_resized(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_consume_resized());
}

static JSValue js_request_redraw(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_request_redraw();
    return JS_UNDEFINED;
}

static JSValue js_request_redraw_rect(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_request_redraw_rect(
        arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1),
        arg_i32(ctx, argc, argv, 2), arg_i32(ctx, argc, argv, 3));
    return JS_UNDEFINED;
}

static JSValue js_get_scale_factor(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewFloat64(ctx, (double)hollow_get_scale_factor());
}

static JSValue js_get_refresh_rate(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_get_refresh_rate());
}

static JSValue js_set_cursor(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_set_cursor(arg_i32(ctx, argc, argv, 0));
    return JS_UNDEFINED;
}

static JSValue js_clipboard_set_text(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *text = arg_str(ctx, argc, argv, 0, "");
    int result = hollow_clipboard_set_text(text);
    free_str(ctx, text, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_clipboard_get_text(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    int required = hollow_clipboard_get_text(NULL, 0);
    if (required <= 0 || required > (1 << 20)) return JS_NULL;
    char *buffer = (char *)malloc((size_t)required);
    if (!buffer) return JS_NULL;
    int written = hollow_clipboard_get_text(buffer, required);
    JSValue result = JS_NULL;
    if (written > 0) {
        size_t length = (size_t)written;
        if (length > (size_t)required) length = (size_t)required;
        if (length > 0 && buffer[length - 1] == '\0') length--;
        result = JS_NewStringLen(ctx, buffer, length);
    }
    free(buffer);
    return result;
}

static JSValue js_pick_folder(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    char *buffer = (char *)malloc(HOLLOW_FOLDER_BUFFER);
    if (!buffer) return JS_NULL;
    buffer[0] = '\0';
    int ok = hollow_pick_folder(buffer, HOLLOW_FOLDER_BUFFER);
    JSValue result = JS_NULL;
    if (ok) {
        buffer[HOLLOW_FOLDER_BUFFER - 1] = '\0';
        result = JS_NewString(ctx, buffer);
    }
    free(buffer);
    return result;
}

static JSValue js_open_file_dialog(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *title = arg_str(ctx, argc, argv, 0, "");
    const char *filters = arg_str(ctx, argc, argv, 1, "");
    char *buffer = (char *)malloc(HOLLOW_FOLDER_BUFFER);
    if (!buffer) {
        free_str(ctx, filters, "");
        free_str(ctx, title, "");
        return JS_NULL;
    }
    buffer[0] = '\0';
    int ok = hollow_open_file_dialog(buffer, HOLLOW_FOLDER_BUFFER, title, filters);
    free_str(ctx, filters, "");
    free_str(ctx, title, "");
    JSValue result = JS_NULL;
    if (ok) {
        buffer[HOLLOW_FOLDER_BUFFER - 1] = '\0';
        result = JS_NewString(ctx, buffer);
    }
    free(buffer);
    return result;
}

static JSValue js_save_file_dialog(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *title = arg_str(ctx, argc, argv, 0, "");
    const char *default_name = arg_str(ctx, argc, argv, 1, "");
    const char *filters = arg_str(ctx, argc, argv, 2, "");
    char *buffer = (char *)malloc(HOLLOW_FOLDER_BUFFER);
    if (!buffer) {
        free_str(ctx, filters, "");
        free_str(ctx, default_name, "");
        free_str(ctx, title, "");
        return JS_NULL;
    }
    buffer[0] = '\0';
    int ok = hollow_save_file_dialog(buffer, HOLLOW_FOLDER_BUFFER, title, default_name, filters);
    free_str(ctx, filters, "");
    free_str(ctx, default_name, "");
    free_str(ctx, title, "");
    JSValue result = JS_NULL;
    if (ok) {
        buffer[HOLLOW_FOLDER_BUFFER - 1] = '\0';
        result = JS_NewString(ctx, buffer);
    }
    free(buffer);
    return result;
}

static JSValue js_notify(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *title = arg_str(ctx, argc, argv, 0, "");
    const char *body = arg_str(ctx, argc, argv, 1, "");
    int result = hollow_notify(title, body);
    free_str(ctx, body, "");
    free_str(ctx, title, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_tray_show(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *tooltip = arg_str(ctx, argc, argv, 0, "");
    const char *icon_path = arg_str(ctx, argc, argv, 1, "");
    int result = hollow_tray_show(tooltip, icon_path);
    free_str(ctx, icon_path, "");
    free_str(ctx, tooltip, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_tray_hide(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_tray_hide();
    return JS_UNDEFINED;
}

static JSValue js_tray_get_event(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_tray_get_event());
}

/* ---------------------------------------------------------------
   __hollowNative: window fullscreen
   --------------------------------------------------------------- */

static JSValue js_set_fullscreen(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    return JS_NewInt32(ctx, hollow_set_fullscreen(arg_i32(ctx, argc, argv, 0)));
}

static JSValue js_is_fullscreen(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_is_fullscreen());
}

/* ---------------------------------------------------------------
   __hollowNative: multiple windows, window controls, lifecycle, drag-drop,
   deep links and clipboard images
   --------------------------------------------------------------- */

static JSValue js_create_window_ex(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *title = arg_str(ctx, argc, argv, 2, "");
    int result = hollow_create_window_ex(
        arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1), title,
        arg_i32(ctx, argc, argv, 3), arg_i32(ctx, argc, argv, 4),
        arg_i32(ctx, argc, argv, 5));
    free_str(ctx, title, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_window_select(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    return JS_NewInt32(ctx, hollow_window_select(arg_i32(ctx, argc, argv, 0)));
}

static JSValue js_window_get_id(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_window_get_id());
}

static JSValue js_window_list(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    int capacity = arg_i32(ctx, argc, argv, 0);
    if (capacity <= 0) capacity = 64;
    if (capacity > 256) capacity = 256;
    int total = hollow_window_list(NULL, 0);
    int count = total > 0 ? (total < capacity ? total : capacity) : 0;
    JSValue array = JS_NewArray(ctx);
    if (count > 0) {
        int ids[256];
        int written = hollow_window_list(ids, count);
        if (written < 0) written = 0;
        if (written > count) written = count;
        for (int i = 0; i < written; i++)
            JS_SetPropertyUint32(ctx, array, (uint32_t)i, JS_NewInt32(ctx, ids[i]));
    }
    return array;
}

static JSValue js_window_set_title(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *title = arg_str(ctx, argc, argv, 0, "");
    hollow_window_set_title(title);
    free_str(ctx, title, "");
    return JS_UNDEFINED;
}

static JSValue js_window_get_title(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    int required = hollow_window_get_title(NULL, 0);
    if (required <= 0 || required > (1 << 16)) return JS_NewString(ctx, "");
    if (required == 1) return JS_NewString(ctx, "");
    char *buffer = (char *)malloc((size_t)required);
    if (!buffer) return JS_NewString(ctx, "");
    int written = hollow_window_get_title(buffer, required);
    size_t length = written > 0 ? (size_t)written : 0;
    if (length > (size_t)required) length = (size_t)required;
    if (length > 0 && buffer[length - 1] == '\0') length--;
    JSValue result = JS_NewStringLen(ctx, buffer, length);
    free(buffer);
    return result;
}

static JSValue js_window_set_size(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_window_set_size(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1));
    return JS_UNDEFINED;
}

static JSValue js_window_get_size(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    int width = 0, height = 0;
    hollow_window_get_size(&width, &height);
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "width", JS_NewInt32(ctx, width));
    JS_SetPropertyStr(ctx, obj, "height", JS_NewInt32(ctx, height));
    return obj;
}

static JSValue js_window_set_position(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_window_set_position(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1));
    return JS_UNDEFINED;
}

static JSValue js_window_get_position(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    int x = 0, y = 0;
    hollow_window_get_position(&x, &y);
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "x", JS_NewInt32(ctx, x));
    JS_SetPropertyStr(ctx, obj, "y", JS_NewInt32(ctx, y));
    return obj;
}

static JSValue js_window_center(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_window_center();
    return JS_UNDEFINED;
}

static JSValue js_window_set_min_size(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_window_set_min_size(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1));
    return JS_UNDEFINED;
}

static JSValue js_window_set_max_size(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_window_set_max_size(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1));
    return JS_UNDEFINED;
}

static JSValue js_window_maximize(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_window_maximize();
    return JS_UNDEFINED;
}

static JSValue js_window_unmaximize(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_window_unmaximize();
    return JS_UNDEFINED;
}

static JSValue js_window_minimize(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_window_minimize();
    return JS_UNDEFINED;
}

static JSValue js_window_restore(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_window_restore();
    return JS_UNDEFINED;
}

static JSValue js_window_is_maximized(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_window_is_maximized());
}

static JSValue js_window_is_minimized(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_window_is_minimized());
}

static JSValue js_poll_lifecycle_event(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_poll_lifecycle_event());
}

static JSValue js_enable_file_drop(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_enable_file_drop(arg_i32(ctx, argc, argv, 0));
    return JS_UNDEFINED;
}

static JSValue js_drop_event_count(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_drop_event_count());
}

static JSValue js_drop_file_count(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_drop_file_count());
}

static JSValue js_get_drop_file(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    int index = arg_i32(ctx, argc, argv, 0);
    int required = hollow_get_drop_file(index, NULL, 0);
    if (required < 0 || required > (1 << 16)) return JS_NULL;
    char *buffer = (char *)malloc((size_t)required + 1);
    if (!buffer) return JS_NULL;
    int written = hollow_get_drop_file(index, buffer, required + 1);
    JSValue result = JS_NULL;
    if (written >= 0) {
        size_t length = (size_t)written;
        if (length > (size_t)required + 1) length = (size_t)required + 1;
        result = JS_NewStringLen(ctx, buffer, length);
    }
    free(buffer);
    return result;
}

static JSValue js_get_drop_position(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    int x = 0, y = 0;
    hollow_get_drop_position(&x, &y);
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "x", JS_NewInt32(ctx, x));
    JS_SetPropertyStr(ctx, obj, "y", JS_NewInt32(ctx, y));
    return obj;
}

static JSValue js_drop_event_pop(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_drop_event_pop();
    return JS_UNDEFINED;
}

static JSValue js_poll_url(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    int required = hollow_poll_url(NULL, 0);
    if (required <= 0 || required > (1 << 16)) return JS_NULL;
    char *buffer = (char *)malloc((size_t)required);
    if (!buffer) return JS_NULL;
    int written = hollow_poll_url(buffer, required);
    JSValue result = JS_NULL;
    if (written > 0) {
        size_t length = (size_t)written;
        if (length > (size_t)required) length = (size_t)required;
        if (length > 0 && buffer[length - 1] == '\0') length--;
        result = JS_NewStringLen(ctx, buffer, length);
    }
    free(buffer);
    return result;
}

static const uint8_t *arg_bytes(JSContext *ctx, JSValueConst value, size_t *out_len, JSValue *keep_alive) {
    *keep_alive = JS_UNDEFINED;
    *out_len = 0;
    if (JS_IsUndefined(value) || JS_IsNull(value)) return NULL;
    size_t size = 0;
    uint8_t *data = JS_GetArrayBuffer(ctx, &size, value);
    if (data) {
        *out_len = size;
        *keep_alive = JS_DupValue(ctx, value);
        return data;
    }
    JS_FreeValue(ctx, JS_GetException(ctx));
    size_t offset = 0, length = 0;
    JSValue buffer = JS_GetTypedArrayBuffer(ctx, value, &offset, &length, NULL);
    if (JS_IsException(buffer)) {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return NULL;
    }
    data = JS_GetArrayBuffer(ctx, &size, buffer);
    if (!data || offset > size || length > size - offset) {
        JS_FreeValue(ctx, JS_GetException(ctx));
        JS_FreeValue(ctx, buffer);
        return NULL;
    }
    *out_len = length;
    *keep_alive = buffer;
    return data + offset;
}

static JSValue js_clipboard_get_image(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    int width = 0, height = 0;
    int required = hollow_clipboard_get_image(&width, &height, NULL, 0);
    if (required <= 0 || width <= 0 || height <= 0) return JS_NULL;
    char *buffer = (char *)malloc((size_t)required);
    if (!buffer) return JS_NULL;
    int written = hollow_clipboard_get_image(&width, &height, buffer, required);
    if (written <= 0 || width <= 0 || height <= 0) {
        free(buffer);
        return JS_NULL;
    }
    size_t length = (size_t)written;
    if (length > (size_t)required) length = (size_t)required;
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "width", JS_NewInt32(ctx, width));
    JS_SetPropertyStr(ctx, obj, "height", JS_NewInt32(ctx, height));
    JS_SetPropertyStr(ctx, obj, "rgba", JS_NewArrayBufferCopy(ctx, (const uint8_t *)buffer, length));
    free(buffer);
    return obj;
}

static JSValue js_clipboard_set_image(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    int width = arg_i32(ctx, argc, argv, 0);
    int height = arg_i32(ctx, argc, argv, 1);
    if (argc < 3 || width <= 0 || height <= 0) return JS_NewInt32(ctx, 0);
    size_t length = 0;
    JSValue keep = JS_UNDEFINED;
    const uint8_t *data = arg_bytes(ctx, argv[2], &length, &keep);
    if (!data) return JS_NewInt32(ctx, 0);
    long long required = (long long)width * (long long)height * 4LL;
    int result = 0;
    if (required > 0 && required <= 64LL * 1024 * 1024 && length >= (size_t)required)
        result = hollow_clipboard_set_image(width, height, data);
    JS_FreeValue(ctx, keep);
    return JS_NewInt32(ctx, result);
}

/* ---------------------------------------------------------------
   __hollowNative: native media playback
   --------------------------------------------------------------- */

static JSValue js_media_create(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *src = arg_str(ctx, argc, argv, 1, "");
    int result = hollow_media_create(
        arg_i32(ctx, argc, argv, 0), src,
        arg_i32(ctx, argc, argv, 2), arg_i32(ctx, argc, argv, 3),
        arg_i32(ctx, argc, argv, 4),
        (float)arg_f64(ctx, argc, argv, 5), (float)arg_f64(ctx, argc, argv, 6));
    free_str(ctx, src, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_media_destroy(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_media_destroy(arg_i32(ctx, argc, argv, 0));
    return JS_UNDEFINED;
}

static JSValue js_media_play(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_media_play(arg_i32(ctx, argc, argv, 0));
    return JS_UNDEFINED;
}

static JSValue js_media_pause(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_media_pause(arg_i32(ctx, argc, argv, 0));
    return JS_UNDEFINED;
}

static JSValue js_media_stop(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_media_stop(arg_i32(ctx, argc, argv, 0));
    return JS_UNDEFINED;
}

static JSValue js_media_seek(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_media_seek(arg_i32(ctx, argc, argv, 0), (float)arg_f64(ctx, argc, argv, 1));
    return JS_UNDEFINED;
}

static JSValue js_media_set_volume(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_media_set_volume(arg_i32(ctx, argc, argv, 0), (float)arg_f64(ctx, argc, argv, 1));
    return JS_UNDEFINED;
}

static JSValue js_media_set_muted(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_media_set_muted(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1));
    return JS_UNDEFINED;
}

static JSValue js_media_set_loop(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_media_set_loop(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1));
    return JS_UNDEFINED;
}

static JSValue js_media_get_status(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    char buffer[2048];
    buffer[0] = '\0';
    if (!hollow_media_get_status(arg_i32(ctx, argc, argv, 0), buffer, (int)sizeof(buffer)))
        return JS_NULL;
    buffer[sizeof(buffer) - 1] = '\0';
    return JS_NewString(ctx, buffer);
}

static JSValue js_media_draw(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_media_draw(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1),
                      arg_i32(ctx, argc, argv, 2), arg_i32(ctx, argc, argv, 3),
                      arg_i32(ctx, argc, argv, 4));
    return JS_UNDEFINED;
}

/* ---------------------------------------------------------------
   __hollowNative: command queue
   --------------------------------------------------------------- */

static JSValue js_clear_commands(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_clear_commands();
    return JS_UNDEFINED;
}

static JSValue js_dropped_commands(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_dropped_commands());
}

static JSValue js_set_clip(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_set_clip(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1),
                    arg_i32(ctx, argc, argv, 2), arg_i32(ctx, argc, argv, 3));
    return JS_UNDEFINED;
}

static JSValue js_set_clip_round_rect(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_set_clip_round_rect(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1),
                               arg_i32(ctx, argc, argv, 2), arg_i32(ctx, argc, argv, 3),
                               arg_i32(ctx, argc, argv, 4));
    return JS_UNDEFINED;
}

static JSValue js_clear_clip(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    hollow_clear_clip();
    return JS_UNDEFINED;
}

static JSValue js_set_transform(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_set_transform((float)arg_f64(ctx, argc, argv, 0), (float)arg_f64(ctx, argc, argv, 1),
                         (float)arg_f64(ctx, argc, argv, 2), (float)arg_f64(ctx, argc, argv, 3),
                         (float)arg_f64(ctx, argc, argv, 4), (float)arg_f64(ctx, argc, argv, 5));
    return JS_UNDEFINED;
}

static JSValue js_fill_rect(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_fill_rect(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1),
                     arg_i32(ctx, argc, argv, 2), arg_i32(ctx, argc, argv, 3),
                     arg_i32(ctx, argc, argv, 4));
    return JS_UNDEFINED;
}

static JSValue js_fill_gradient_rect(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_fill_gradient_rect(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1),
                              arg_i32(ctx, argc, argv, 2), arg_i32(ctx, argc, argv, 3),
                              arg_i32(ctx, argc, argv, 4), arg_i32(ctx, argc, argv, 5),
                              arg_i32(ctx, argc, argv, 6));
    return JS_UNDEFINED;
}

static JSValue js_fill_round_rect(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_fill_round_rect(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1),
                           arg_i32(ctx, argc, argv, 2), arg_i32(ctx, argc, argv, 3),
                           arg_i32(ctx, argc, argv, 4), arg_i32(ctx, argc, argv, 5),
                           arg_i32(ctx, argc, argv, 6), arg_i32(ctx, argc, argv, 7));
    return JS_UNDEFINED;
}

static JSValue js_fill_shadow(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_fill_shadow(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1),
                       arg_i32(ctx, argc, argv, 2), arg_i32(ctx, argc, argv, 3),
                       arg_i32(ctx, argc, argv, 4), arg_i32(ctx, argc, argv, 5),
                       arg_i32(ctx, argc, argv, 6), arg_i32(ctx, argc, argv, 7),
                       arg_i32(ctx, argc, argv, 8), arg_i32(ctx, argc, argv, 9),
                       arg_i32(ctx, argc, argv, 10));
    return JS_UNDEFINED;
}

static JSValue js_draw_text(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *text = arg_str(ctx, argc, argv, 2, "");
    hollow_draw_text(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1), text,
                     arg_i32(ctx, argc, argv, 3), arg_i32(ctx, argc, argv, 4),
                     arg_i32(ctx, argc, argv, 5));
    free_str(ctx, text, "");
    return JS_UNDEFINED;
}

static JSValue js_draw_image_file(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *path = arg_str(ctx, argc, argv, 4, "");
    hollow_draw_image_file(arg_i32(ctx, argc, argv, 0), arg_i32(ctx, argc, argv, 1),
                           arg_i32(ctx, argc, argv, 2), arg_i32(ctx, argc, argv, 3), path);
    free_str(ctx, path, "");
    return JS_UNDEFINED;
}

static JSValue js_measure_text(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *text = arg_str(ctx, argc, argv, 0, "");
    int width = hollow_measure_text(text, arg_i32(ctx, argc, argv, 1));
    free_str(ctx, text, "");
    return JS_NewInt32(ctx, width);
}

static JSValue js_register_font(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *family = arg_str(ctx, argc, argv, 0, "");
    const char *path = arg_str(ctx, argc, argv, 1, "");
    int ok = hollow_register_font(family, path);
    free_str(ctx, family, "");
    free_str(ctx, path, "");
    return JS_NewInt32(ctx, ok);
}

static JSValue js_set_font_family(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *families = arg_str(ctx, argc, argv, 0, "");
    hollow_set_font_family(families, arg_i32(ctx, argc, argv, 1));
    free_str(ctx, families, "");
    return JS_UNDEFINED;
}

/* ---------------------------------------------------------------
   __hollowNative: pointer, scroll, keyboard
   --------------------------------------------------------------- */

#define JS_I32_GETTER(fn_name, c_name) \
    static JSValue fn_name(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) { \
        (void)this_val; (void)argc; (void)argv; return JS_NewInt32(ctx, c_name()); }

#define JS_VOID_CALL(fn_name, c_name) \
    static JSValue fn_name(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) { \
        (void)this_val; (void)argc; (void)argv; c_name(); return JS_UNDEFINED; }

JS_I32_GETTER(js_has_click, hollow_has_click)
JS_I32_GETTER(js_get_click_x, hollow_get_click_x)
JS_I32_GETTER(js_get_click_y, hollow_get_click_y)
JS_VOID_CALL(js_clear_click, hollow_clear_click)
JS_I32_GETTER(js_has_right_click, hollow_has_right_click)
JS_I32_GETTER(js_get_right_click_x, hollow_get_right_click_x)
JS_I32_GETTER(js_get_right_click_y, hollow_get_right_click_y)
JS_VOID_CALL(js_clear_right_click, hollow_clear_right_click)
JS_I32_GETTER(js_is_mouse_down, hollow_is_mouse_down)
JS_I32_GETTER(js_has_mouse_move, hollow_has_mouse_move)
JS_I32_GETTER(js_get_mouse_x, hollow_get_mouse_x)
JS_I32_GETTER(js_get_mouse_y, hollow_get_mouse_y)
JS_VOID_CALL(js_clear_mouse_move, hollow_clear_mouse_move)
JS_I32_GETTER(js_has_scroll, hollow_has_scroll)
JS_I32_GETTER(js_get_scroll_delta, hollow_get_scroll_delta)
JS_I32_GETTER(js_get_scroll_x, hollow_get_scroll_x)
JS_I32_GETTER(js_get_scroll_y, hollow_get_scroll_y)
JS_I32_GETTER(js_has_key_event, hollow_has_key_event)
JS_I32_GETTER(js_get_key_event_type, hollow_get_key_event_type)
JS_I32_GETTER(js_get_key_event_key_code, hollow_get_key_event_key_code)
JS_I32_GETTER(js_get_key_event_modifiers, hollow_get_key_event_modifiers)
JS_I32_GETTER(js_get_key_event_repeat, hollow_get_key_event_repeat)
JS_I32_GETTER(js_get_key_event_codepoint, hollow_get_key_event_codepoint)
JS_VOID_CALL(js_pop_key_event, hollow_pop_key_event)
JS_I32_GETTER(js_get_dropped_key_events, hollow_get_dropped_key_events)

/* ---------------------------------------------------------------
   __hollowHost: timers, clock, log
   --------------------------------------------------------------- */

static void free_timer(HollowQuickJs *rt, HollowTimer *timer) {
    if (!timer) return;
    if (timer->active) JS_FreeValue(rt->ctx, timer->callback);
    timer->active = 0;
    timer->callback = JS_UNDEFINED;
}

static JSValue js_host_now(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    HollowQuickJs *rt = rt_from(ctx);
    return JS_NewFloat64(ctx, (double)(rt ? rt->now_ms : 0));
}

static JSValue js_host_set_timeout(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    if (!rt) return JS_ThrowInternalError(ctx, "Hollow host is not initialized");
    if (argc < 1 || !JS_IsFunction(ctx, argv[0])) {
        return JS_ThrowTypeError(ctx, "setTimeout requires a callback function");
    }
    double delay = arg_f64(ctx, argc, argv, 1);
    if (!(delay >= 0)) delay = 0;           /* also catches NaN */
    if (delay > 3600000) delay = 3600000;

    HollowTimer *slot = NULL;
    if (rt->timer_count < HOLLOW_MAX_TIMERS) {
        slot = (HollowTimer *)calloc(1, sizeof(HollowTimer));
        if (slot) rt->timer_count++;
    }
    if (!slot) {
        for (HollowTimer *t = rt->timers; t; t = t->next) {
            if (!t->active) { slot = t; break; }
        }
    }
    if (!slot) return JS_ThrowInternalError(ctx, "Hollow: too many active timers");

    int id = rt->next_timer_id++;
    if (rt->next_timer_id <= 0) rt->next_timer_id = 1;
    slot->id = id;
    slot->active = 1;
    slot->due_ms = rt->now_ms + (long long)(delay + 0.5);
    slot->callback = JS_DupValue(ctx, argv[0]);
    /* Link freshly allocated slots at the head; reused slots are already linked. */
    int linked = 0;
    for (HollowTimer *t = rt->timers; t; t = t->next) { if (t == slot) { linked = 1; break; } }
    if (!linked) { slot->next = rt->timers; rt->timers = slot; }
    return JS_NewInt32(ctx, id);
}

static JSValue js_host_clear_timeout(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    if (!rt) return JS_UNDEFINED;
    int id = arg_i32(ctx, argc, argv, 0);
    for (HollowTimer *t = rt->timers; t; t = t->next) {
        if (t->active && t->id == id) { free_timer(rt, t); break; }
    }
    return JS_UNDEFINED;
}

static JSValue js_host_log(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    const char *message = arg_str(ctx, argc, argv, 0, "");
    rt_log(rt, message);
    free_str(ctx, message, "");
    return JS_UNDEFINED;
}

/* ---------------------------------------------------------------
   __hollowHost: app asset and image cache helpers
   --------------------------------------------------------------- */

static int host_file_exists(const char *path) {
    struct stat st;
    if (!path || !*path) return 0;
    if (stat(path, &st) != 0) return 0;
    return S_ISREG(st.st_mode) ? 1 : 0;
}

/* Rejects absolute or parent-escaping names so JS cannot read outside the
   asset/cache directories. Backslashes are treated as separators. */
static int host_safe_relative(const char *name) {
    if (!name || !*name) return 0;
    const char *p = name;
    while (*p) {
        const char *seg = p;
        while (*p && *p != '/' && *p != '\\') p++;
        size_t len = (size_t)(p - seg);
        if (len == 2 && seg[0] == '.' && seg[1] == '.') return 0;
        if (*p) p++;
    }
    return 1;
}

static void host_clean_name(const char *input, char *out, size_t cap) {
    if (!cap) return;
    while (input[0] == '.' && input[1] == '/') input += 2;
    while (*input == '/') input++;
    snprintf(out, cap, "%s", input);
    for (char *p = out; *p; p++) {
        if (*p == '\\') *p = '/';
    }
}

static JSValue js_host_resolve_path(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    const char *input = arg_str(ctx, argc, argv, 0, "");
    JSValue result = JS_NULL;
    if (input && *input) {
        if (input[0] == '/' && host_file_exists(input)) {
            result = JS_NewString(ctx, input);
        } else if (rt && rt->asset_dir[0]) {
            char name[1024];
            host_clean_name(input, name, sizeof(name));
            if (host_safe_relative(name)) {
                char joined[2048];
                snprintf(joined, sizeof(joined), "%s/%s", rt->asset_dir, name);
                if (host_file_exists(joined)) result = JS_NewString(ctx, joined);
            }
        }
    }
    free_str(ctx, input, "");
    return result;
}

static const char HOST_B64_CHARS[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static JSValue js_host_read_file_base64(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *path = arg_str(ctx, argc, argv, 0, "");
    long long max_bytes = (long long)arg_f64(ctx, argc, argv, 1);
    if (max_bytes <= 0 || max_bytes > 64LL * 1024LL * 1024LL) max_bytes = 8LL * 1024LL * 1024LL;
    JSValue result = JS_NULL;
    FILE *file = (path && *path) ? fopen(path, "rb") : NULL;
    if (file) {
        if (fseek(file, 0, SEEK_END) == 0) {
            long size = ftell(file);
            if (size >= 0 && fseek(file, 0, SEEK_SET) == 0) {
                size_t read_size = (size_t)size;
                if ((long long)read_size > max_bytes) read_size = (size_t)max_bytes;
                unsigned char *data = (unsigned char *)malloc(read_size ? read_size : 1);
                if (data && fread(data, 1, read_size, file) == read_size) {
                    size_t out_len = ((read_size + 2) / 3) * 4;
                    char *encoded = (char *)malloc(out_len + 1);
                    if (encoded) {
                        size_t o = 0;
                        for (size_t i = 0; i < read_size; i += 3) {
                            unsigned int b0 = data[i];
                            unsigned int b1 = i + 1 < read_size ? data[i + 1] : 0;
                            unsigned int b2 = i + 2 < read_size ? data[i + 2] : 0;
                            encoded[o++] = HOST_B64_CHARS[b0 >> 2];
                            encoded[o++] = HOST_B64_CHARS[((b0 & 3u) << 4) | (b1 >> 4)];
                            encoded[o++] = i + 1 < read_size ? HOST_B64_CHARS[((b1 & 15u) << 2) | (b2 >> 6)] : '=';
                            encoded[o++] = i + 2 < read_size ? HOST_B64_CHARS[b2 & 63u] : '=';
                        }
                        encoded[o] = '\0';
                        result = JS_NewStringLen(ctx, encoded, o);
                        free(encoded);
                    }
                }
                free(data);
            }
        }
        fclose(file);
    }
    free_str(ctx, path, "");
    return result;
}

static int host_b64_value(int c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

static JSValue js_host_write_cache_file(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    const char *name = arg_str(ctx, argc, argv, 0, "");
    const char *encoded = arg_str(ctx, argc, argv, 1, "");
    JSValue result = JS_NULL;
    if (rt && rt->cache_dir[0] && name && *name && host_safe_relative(name) && encoded) {
        size_t len = strlen(encoded);
        unsigned char *out = (unsigned char *)malloc(len / 4 * 3 + 4);
        if (out) {
            size_t n = 0;
            int buffer = 0, bits = 0, bad = 0;
            for (size_t i = 0; i < len; i++) {
                int c = (unsigned char)encoded[i];
                if (c == '=' || c == '\r' || c == '\n' || c == ' ' || c == '\t') continue;
                int v = host_b64_value(c);
                if (v < 0) { bad = 1; break; }
                buffer = (buffer << 6) | v;
                bits += 6;
                if (bits >= 8) {
                    bits -= 8;
                    out[n++] = (unsigned char)((buffer >> bits) & 0xFF);
                }
            }
            if (!bad) {
                char path[2048];
                snprintf(path, sizeof(path), "%s/%s", rt->cache_dir, name);
                FILE *file = fopen(path, "wb");
                if (file) {
                    int ok = fwrite(out, 1, n, file) == n;
                    fclose(file);
                    if (ok) result = JS_NewString(ctx, path);
                }
            }
            free(out);
        }
    }
    free_str(ctx, encoded, "");
    free_str(ctx, name, "");
    return result;
}

static JSValue js_host_delete_file(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    const char *path = arg_str(ctx, argc, argv, 0, "");
    if (rt && rt->cache_dir[0] && path) {
        size_t dir_len = strlen(rt->cache_dir);
        if (strncmp(path, rt->cache_dir, dir_len) == 0 && path[dir_len] == '/') {
            struct stat st;
            if (stat(path, &st) == 0 && S_ISREG(st.st_mode)) unlink(path);
        }
    }
    free_str(ctx, path, "");
    return JS_UNDEFINED;
}

static JSValue js_host_clear_cache_files(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    HollowQuickJs *rt = rt_from(ctx);
    if (rt && rt->cache_dir[0]) {
        DIR *dir = opendir(rt->cache_dir);
        if (dir) {
            struct dirent *entry;
            while ((entry = readdir(dir)) != NULL) {
                if (entry->d_name[0] == '.') continue;
                char path[2048];
                snprintf(path, sizeof(path), "%s/%s", rt->cache_dir, entry->d_name);
                unlink(path);
            }
            closedir(dir);
        }
    }
    return JS_UNDEFINED;
}

/* ---------------------------------------------------------------
   __hollowHost: filesystem, networking and native modules
   --------------------------------------------------------------- */

static void host_copy_dirname(const char *path, char *out, size_t cap) {
    if (!cap) return;
    out[0] = '\0';
    if (!path || !*path) return;
    snprintf(out, cap, "%s", path);
    size_t len = strlen(out);
    while (len > 1 && out[len - 1] == '/') out[--len] = '\0';
    char *slash = strrchr(out, '/');
    if (slash) {
        if (slash == out) out[1] = '\0';
        else *slash = '\0';
    } else {
        out[0] = '\0';
    }
}

static void host_data_dir(HollowQuickJs *rt, char *out, size_t cap) {
    out[0] = '\0';
    if (rt && rt->asset_dir[0]) host_copy_dirname(rt->asset_dir, out, cap);
    if (!out[0]) {
        const char *override = getenv("HOLLOW_DATA_DIR");
        if (override && *override) snprintf(out, cap, "%s", override);
        else {
            const char *home = getenv("HOME");
            snprintf(out, cap, "%s", (home && *home) ? home : ".");
        }
    }
}

static void host_resolve_app_path(HollowQuickJs *rt, const char *input, char *out, size_t cap) {
    if (!cap) return;
    out[0] = '\0';
    if (!input || !*input) { host_data_dir(rt, out, cap); return; }
    if (input[0] == '/') { snprintf(out, cap, "%s", input); return; }
    char root[1024];
    host_data_dir(rt, root, sizeof(root));
    while (input[0] == '.' && input[1] == '/') input += 2;
    snprintf(out, cap, "%s/%s", root, input);
}

static char *host_b64_encode_alloc(const unsigned char *data, size_t read_size, size_t *out_len) {
    size_t out_len_calc = ((read_size + 2) / 3) * 4;
    char *encoded = (char *)malloc(out_len_calc + 1);
    if (!encoded) return NULL;
    size_t o = 0;
    for (size_t i = 0; i < read_size; i += 3) {
        unsigned int b0 = data[i];
        unsigned int b1 = i + 1 < read_size ? data[i + 1] : 0;
        unsigned int b2 = i + 2 < read_size ? data[i + 2] : 0;
        encoded[o++] = HOST_B64_CHARS[b0 >> 2];
        encoded[o++] = HOST_B64_CHARS[((b0 & 3u) << 4) | (b1 >> 4)];
        encoded[o++] = i + 1 < read_size ? HOST_B64_CHARS[((b1 & 15u) << 2) | (b2 >> 6)] : '=';
        encoded[o++] = i + 2 < read_size ? HOST_B64_CHARS[b2 & 63u] : '=';
    }
    encoded[o] = '\0';
    if (out_len) *out_len = o;
    return encoded;
}

static unsigned char *host_b64_decode_alloc(const char *encoded, size_t *out_len) {
    if (out_len) *out_len = 0;
    if (!encoded) return NULL;
    size_t len = strlen(encoded);
    unsigned char *out = (unsigned char *)malloc(len / 4 * 3 + 4);
    if (!out) return NULL;
    size_t n = 0;
    int buffer = 0, bits = 0;
    for (size_t i = 0; i < len; i++) {
        int c = (unsigned char)encoded[i];
        if (c == '=' || c == '\r' || c == '\n' || c == ' ' || c == '\t') continue;
        int v = host_b64_value(c);
        if (v < 0) { free(out); return NULL; }
        buffer = (buffer << 6) | v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[n++] = (unsigned char)((buffer >> bits) & 0xFF);
        }
    }
    if (out_len) *out_len = n;
    return out;
}

static int host_mkdir_p(const char *path) {
    if (!path || !*path) return 0;
    char temp[2048];
    snprintf(temp, sizeof(temp), "%s", path);
    size_t len = strlen(temp);
    if (len == 0 || len >= sizeof(temp)) return 0;
    while (len > 1 && temp[len - 1] == '/') temp[--len] = '\0';
    for (char *p = temp + 1; *p; p++) {
        if (*p == '/') {
            *p = '\0';
            if (mkdir(temp, 0755) != 0 && errno != EEXIST) return 0;
            *p = '/';
        }
    }
    if (mkdir(temp, 0755) != 0 && errno != EEXIST) return 0;
    struct stat st;
    return stat(temp, &st) == 0 && S_ISDIR(st.st_mode);
}

static int host_remove_recursive(const char *path) {
    struct stat st;
    if (lstat(path, &st) != 0) return 0;
    if (!S_ISDIR(st.st_mode)) return unlink(path) == 0;
    DIR *dir = opendir(path);
    if (!dir) return 0;
    int ok = 1;
    struct dirent *entry;
    while ((entry = readdir(dir)) != NULL) {
        if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) continue;
        char child[2048];
        snprintf(child, sizeof(child), "%s/%s", path, entry->d_name);
        if (!host_remove_recursive(child)) ok = 0;
    }
    closedir(dir);
    if (rmdir(path) != 0) ok = 0;
    return ok;
}

static JSValue js_host_fs_paths(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    HollowQuickJs *rt = rt_from(ctx);
    char data[1024], cache[1024], temp[1024];
    host_data_dir(rt, data, sizeof(data));
    snprintf(cache, sizeof(cache), "%s", (rt && rt->cache_dir[0]) ? rt->cache_dir : data);
    const char *tmp = getenv("TMPDIR");
    if (!tmp || !*tmp) tmp = getenv("TEMP");
    if (!tmp || !*tmp) tmp = "/tmp";
    snprintf(temp, sizeof(temp), "%s", tmp);
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "dataDir", JS_NewString(ctx, data));
    JS_SetPropertyStr(ctx, obj, "cacheDir", JS_NewString(ctx, cache));
    JS_SetPropertyStr(ctx, obj, "tempDir", JS_NewString(ctx, temp));
    JS_SetPropertyStr(ctx, obj, "assetsDir", JS_NewString(ctx, (rt && rt->asset_dir[0]) ? rt->asset_dir : ""));
    return obj;
}

static JSValue js_host_fs_read_base64(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    const char *input = arg_str(ctx, argc, argv, 0, "");
    long long max_bytes = (long long)arg_f64(ctx, argc, argv, 1);
    if (max_bytes <= 0 || max_bytes > 128LL * 1024LL * 1024LL) max_bytes = 64LL * 1024LL * 1024LL;
    char path[2048];
    host_resolve_app_path(rt, input, path, sizeof(path));
    JSValue result = JS_NULL;
    FILE *file = (path[0]) ? fopen(path, "rb") : NULL;
    if (file) {
        if (fseek(file, 0, SEEK_END) == 0) {
            long size = ftell(file);
            if (size >= 0 && fseek(file, 0, SEEK_SET) == 0) {
                size_t read_size = (size_t)size;
                if ((long long)read_size > max_bytes) read_size = (size_t)max_bytes;
                unsigned char *data = (unsigned char *)malloc(read_size ? read_size : 1);
                if (data && fread(data, 1, read_size, file) == read_size) {
                    size_t out_len = 0;
                    char *encoded = host_b64_encode_alloc(data, read_size, &out_len);
                    if (encoded) {
                        result = JS_NewStringLen(ctx, encoded, out_len);
                        free(encoded);
                    }
                }
                free(data);
            }
        }
        fclose(file);
    }
    free_str(ctx, input, "");
    return result;
}

static JSValue js_host_fs_write_base64(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    const char *input = arg_str(ctx, argc, argv, 0, "");
    const char *encoded = arg_str(ctx, argc, argv, 1, "");
    char path[2048];
    host_resolve_app_path(rt, input, path, sizeof(path));
    size_t len = 0;
    unsigned char *data = host_b64_decode_alloc(encoded, &len);
    int ok = 0;
    if (data && path[0]) {
        char parent[2048];
        host_copy_dirname(path, parent, sizeof(parent));
        if (parent[0]) host_mkdir_p(parent);
        FILE *file = fopen(path, "wb");
        if (file) {
            ok = (len == 0) || fwrite(data, 1, len, file) == len;
            if (fclose(file) != 0) ok = 0;
        }
    }
    free(data);
    free_str(ctx, encoded, "");
    free_str(ctx, input, "");
    return JS_NewInt32(ctx, ok);
}

static JSValue js_host_fs_stat(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    const char *input = arg_str(ctx, argc, argv, 0, "");
    char path[2048];
    host_resolve_app_path(rt, input, path, sizeof(path));
    struct stat st;
    JSValue result = JS_NULL;
    if (path[0] && stat(path, &st) == 0) {
        result = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, result, "path", JS_NewString(ctx, path));
        JS_SetPropertyStr(ctx, result, "isFile", JS_NewBool(ctx, S_ISREG(st.st_mode) ? 1 : 0));
        JS_SetPropertyStr(ctx, result, "isDirectory", JS_NewBool(ctx, S_ISDIR(st.st_mode) ? 1 : 0));
        JS_SetPropertyStr(ctx, result, "size", JS_NewFloat64(ctx, (double)st.st_size));
        JS_SetPropertyStr(ctx, result, "mtimeMs", JS_NewFloat64(ctx, (double)st.st_mtime * 1000.0));
    }
    free_str(ctx, input, "");
    return result;
}

static JSValue js_host_fs_list(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    const char *input = arg_str(ctx, argc, argv, 0, "");
    char path[2048];
    host_resolve_app_path(rt, input, path, sizeof(path));
    JSValue result = JS_NULL;
    DIR *dir = path[0] ? opendir(path) : NULL;
    if (dir) {
        result = JS_NewArray(ctx);
        unsigned int index = 0;
        struct dirent *entry;
        while ((entry = readdir(dir)) != NULL) {
            if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) continue;
            char child[2048];
            snprintf(child, sizeof(child), "%s/%s", path, entry->d_name);
            struct stat st;
            if (stat(child, &st) != 0) continue;
            JSValue item = JS_NewObject(ctx);
            JS_SetPropertyStr(ctx, item, "name", JS_NewString(ctx, entry->d_name));
            JS_SetPropertyStr(ctx, item, "path", JS_NewString(ctx, child));
            JS_SetPropertyStr(ctx, item, "isFile", JS_NewBool(ctx, S_ISREG(st.st_mode) ? 1 : 0));
            JS_SetPropertyStr(ctx, item, "isDirectory", JS_NewBool(ctx, S_ISDIR(st.st_mode) ? 1 : 0));
            JS_SetPropertyStr(ctx, item, "size", JS_NewFloat64(ctx, (double)st.st_size));
            JS_SetPropertyUint32(ctx, result, index++, item);
        }
        closedir(dir);
    }
    free_str(ctx, input, "");
    return result;
}

static JSValue js_host_fs_mkdir(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    const char *input = arg_str(ctx, argc, argv, 0, "");
    (void)argc; (void)argv;
    char path[2048];
    host_resolve_app_path(rt, input, path, sizeof(path));
    int ok = path[0] ? host_mkdir_p(path) : 0;
    free_str(ctx, input, "");
    return JS_NewInt32(ctx, ok);
}

static JSValue js_host_fs_remove(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    const char *input = arg_str(ctx, argc, argv, 0, "");
    int recursive = arg_i32(ctx, argc, argv, 1) ? 1 : 0;
    char path[2048];
    host_resolve_app_path(rt, input, path, sizeof(path));
    int ok = 0;
    if (path[0]) {
        struct stat st;
        if (lstat(path, &st) == 0) ok = (S_ISDIR(st.st_mode) && recursive) ? host_remove_recursive(path) : (unlink(path) == 0 || rmdir(path) == 0);
    }
    free_str(ctx, input, "");
    return JS_NewInt32(ctx, ok);
}

static JSValue js_host_fs_rename(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    const char *from = arg_str(ctx, argc, argv, 0, "");
    const char *to = arg_str(ctx, argc, argv, 1, "");
    char from_path[2048], to_path[2048];
    host_resolve_app_path(rt, from, from_path, sizeof(from_path));
    host_resolve_app_path(rt, to, to_path, sizeof(to_path));
    int ok = 0;
    if (from_path[0] && to_path[0]) {
        char parent[2048];
        host_copy_dirname(to_path, parent, sizeof(parent));
        if (parent[0]) host_mkdir_p(parent);
        ok = rename(from_path, to_path) == 0;
    }
    free_str(ctx, to, "");
    free_str(ctx, from, "");
    return JS_NewInt32(ctx, ok);
}

static JSValue js_host_http_request(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    if (!rt || !rt->http_handler) return JS_NULL;
    const char *method = arg_str(ctx, argc, argv, 0, "GET");
    const char *url = arg_str(ctx, argc, argv, 1, "");
    const char *headers = arg_str(ctx, argc, argv, 2, "{}");
    const char *body = arg_str(ctx, argc, argv, 3, "");
    char *response = rt->http_handler(rt->http_user, method, url, headers, body);
    JSValue result = JS_NULL;
    if (response) {
        result = JS_NewString(ctx, response);
        free(response);
    }
    free_str(ctx, body, "");
    free_str(ctx, headers, "{}");
    free_str(ctx, url, "");
    free_str(ctx, method, "GET");
    return result;
}

static JSValue js_host_call_native(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    HollowQuickJs *rt = rt_from(ctx);
    if (!rt || !rt->native_caller) return JS_NULL;
    const char *module = arg_str(ctx, argc, argv, 0, "");
    const char *method = arg_str(ctx, argc, argv, 1, "");
    const char *args = arg_str(ctx, argc, argv, 2, "{}");
    char *response = rt->native_caller(rt->native_user, module, method, args);
    JSValue result = JS_NULL;
    if (response) {
        result = JS_NewString(ctx, response);
        free(response);
    }
    free_str(ctx, args, "{}");
    free_str(ctx, method, "");
    free_str(ctx, module, "");
    return result;
}

/* ---------------------------------------------------------------
   Bridge installation
   --------------------------------------------------------------- */


/* ---------------------------------------------------------------
   __hollowNative: async picker, appearance, monitors, native modules
   --------------------------------------------------------------- */

static JSValue js_pick_file_async(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *title = arg_str(ctx, argc, argv, 1, "");
    const char *filters = arg_str(ctx, argc, argv, 2, "");
    const char *default_name = arg_str(ctx, argc, argv, 3, "");
    int result = hollow_pick_file_async(arg_i32(ctx, argc, argv, 0), title, filters, default_name);
    free_str(ctx, default_name, "");
    free_str(ctx, filters, "");
    free_str(ctx, title, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_poll_pick_result(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    int required = hollow_poll_pick_result(NULL, 0);
    if (required == 0) return JS_NewInt32(ctx, 0);
    if (required < 0) return JS_NewInt32(ctx, -1);
    if (required > (1 << 16)) return JS_NewInt32(ctx, -1);
    char *buffer = (char *)malloc((size_t)required);
    if (!buffer) return JS_NewInt32(ctx, 0);
    int result = hollow_poll_pick_result(buffer, required);
    JSValue out;
    if (result == 1) out = JS_NewString(ctx, buffer);
    else out = JS_NewInt32(ctx, result);
    free(buffer);
    return out;
}

static JSValue js_get_system_theme(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_get_system_theme());
}

static JSValue js_poll_appearance_event(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_poll_appearance_event());
}

static JSValue js_set_soft_keyboard(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    return JS_NewInt32(ctx, hollow_set_soft_keyboard(arg_i32(ctx, argc, argv, 0)));
}

static JSValue js_set_back_handler(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    return JS_NewInt32(ctx, hollow_set_back_handler(arg_i32(ctx, argc, argv, 0)));
}

static JSValue js_list_monitors(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    int required = hollow_list_monitors(NULL, 0);
    if (required <= 0 || required > (1 << 20)) return JS_NewString(ctx, "[]");
    char *buffer = (char *)malloc((size_t)required);
    if (!buffer) return JS_NewString(ctx, "[]");
    JSValue result = JS_NewString(ctx, "[]");
    if (hollow_list_monitors(buffer, required) > 0)
        result = JS_NewString(ctx, buffer);
    free(buffer);
    return result;
}

static JSValue js_get_text_scale(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewFloat64(ctx, (double)hollow_get_text_scale());
}

static JSValue js_get_high_contrast(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    return JS_NewInt32(ctx, hollow_get_high_contrast());
}

static JSValue js_a11y_set_tree(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *tree = arg_str(ctx, argc, argv, 0, "");
    int result = hollow_a11y_set_tree(tree);
    free_str(ctx, tree, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_a11y_announce(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *text = arg_str(ctx, argc, argv, 0, "");
    int result = hollow_a11y_announce(text, arg_i32(ctx, argc, argv, 1));
    free_str(ctx, text, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_a11y_poll_action(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    int required = hollow_a11y_poll_action(NULL, 0);
    if (required <= 0 || required > (1 << 20)) return JS_NULL;
    char *buffer = (char *)malloc((size_t)required);
    if (!buffer) return JS_NULL;
    JSValue result = JS_NULL;
    if (hollow_a11y_poll_action(buffer, required) == 1)
        result = JS_NewString(ctx, buffer);
    free(buffer);
    return result;
}

static JSValue js_native_module_load(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *path = arg_str(ctx, argc, argv, 0, "");
    const char *name = arg_str(ctx, argc, argv, 1, "");
    int result = hollow_native_module_load(path, name);
    free_str(ctx, name, "");
    free_str(ctx, path, "");
    return JS_NewInt32(ctx, result);
}

static JSValue js_native_module_call(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    const char *method = arg_str(ctx, argc, argv, 1, "");
    const char *args = arg_str(ctx, argc, argv, 2, "{}");
    int required = hollow_native_module_call(arg_i32(ctx, argc, argv, 0), method, args, NULL, 0);
    JSValue result = JS_NULL;
    if (required > 0 && required < (1 << 20)) {
        char *buffer = (char *)malloc((size_t)required);
        if (buffer && hollow_native_module_call(arg_i32(ctx, argc, argv, 0), method, args, buffer, required) > 0)
            result = JS_NewString(ctx, buffer);
        free(buffer);
    }
    free_str(ctx, args, "{}");
    free_str(ctx, method, "");
    return result;
}

static JSValue js_native_module_unload(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    hollow_native_module_unload(arg_i32(ctx, argc, argv, 0));
    return JS_UNDEFINED;
}

static void add_fn(JSContext *ctx, JSValue obj, const char *name, JSCFunction *fn, int length) {
    JS_SetPropertyStr(ctx, obj, name, JS_NewCFunction(ctx, fn, name, length));
}

static void install_native(JSContext *ctx) {
    JSValue global = JS_GetGlobalObject(ctx);
    JSValue native = JS_NewObject(ctx);

    add_fn(ctx, native, "hollow_css_reset", js_css_reset, 0);
    add_fn(ctx, native, "hollow_css_clear_stylesheets", js_css_clear_stylesheets, 0);
    add_fn(ctx, native, "hollow_css_reset_tree", js_css_reset_tree, 0);
    add_fn(ctx, native, "hollow_css_add_stylesheet", js_css_add_stylesheet, 1);
    add_fn(ctx, native, "hollow_css_set_viewport", js_css_set_viewport, 2);
    add_fn(ctx, native, "hollow_css_begin_tree", js_css_begin_tree, 1);
    add_fn(ctx, native, "hollow_css_set_node", js_css_set_node, 6);
    add_fn(ctx, native, "hollow_css_set_attribute", js_css_set_attribute, 3);
    add_fn(ctx, native, "hollow_css_set_text_content", js_css_set_text_content, 2);
    add_fn(ctx, native, "hollow_css_compute", js_css_compute, 0);
    add_fn(ctx, native, "hollow_css_get_node_count", js_css_get_node_count, 0);
    add_fn(ctx, native, "hollow_css_get_property", js_css_get_property, 2);
    add_fn(ctx, native, "hollow_css_get_computed_style", js_css_get_computed_style, 1);
    add_fn(ctx, native, "hollow_css_get_applied_style", js_css_get_applied_style, 1);
    add_fn(ctx, native, "hollow_css_get_diagnostic", js_css_get_diagnostic, 0);

    add_fn(ctx, native, "hollow_create_window", js_create_window, 2);
    add_fn(ctx, native, "hollow_poll_events", js_poll_events, 0);
    add_fn(ctx, native, "hollow_close_window", js_close_window, 0);
    add_fn(ctx, native, "hollow_set_fullscreen", js_set_fullscreen, 1);
    add_fn(ctx, native, "hollow_is_fullscreen", js_is_fullscreen, 0);
    add_fn(ctx, native, "hollow_create_window_ex", js_create_window_ex, 6);
    add_fn(ctx, native, "hollow_window_select", js_window_select, 1);
    add_fn(ctx, native, "hollow_window_get_id", js_window_get_id, 0);
    add_fn(ctx, native, "hollow_window_list", js_window_list, 1);
    add_fn(ctx, native, "hollow_window_set_title", js_window_set_title, 1);
    add_fn(ctx, native, "hollow_window_get_title", js_window_get_title, 0);
    add_fn(ctx, native, "hollow_window_set_size", js_window_set_size, 2);
    add_fn(ctx, native, "hollow_window_get_size", js_window_get_size, 0);
    add_fn(ctx, native, "hollow_window_set_position", js_window_set_position, 2);
    add_fn(ctx, native, "hollow_window_get_position", js_window_get_position, 0);
    add_fn(ctx, native, "hollow_window_center", js_window_center, 0);
    add_fn(ctx, native, "hollow_window_set_min_size", js_window_set_min_size, 2);
    add_fn(ctx, native, "hollow_window_set_max_size", js_window_set_max_size, 2);
    add_fn(ctx, native, "hollow_window_maximize", js_window_maximize, 0);
    add_fn(ctx, native, "hollow_window_unmaximize", js_window_unmaximize, 0);
    add_fn(ctx, native, "hollow_window_minimize", js_window_minimize, 0);
    add_fn(ctx, native, "hollow_window_restore", js_window_restore, 0);
    add_fn(ctx, native, "hollow_window_is_maximized", js_window_is_maximized, 0);
    add_fn(ctx, native, "hollow_window_is_minimized", js_window_is_minimized, 0);
    add_fn(ctx, native, "hollow_poll_lifecycle_event", js_poll_lifecycle_event, 0);
    add_fn(ctx, native, "hollow_enable_file_drop", js_enable_file_drop, 1);
    add_fn(ctx, native, "hollow_drop_event_count", js_drop_event_count, 0);
    add_fn(ctx, native, "hollow_drop_file_count", js_drop_file_count, 0);
    add_fn(ctx, native, "hollow_get_drop_file", js_get_drop_file, 1);
    add_fn(ctx, native, "hollow_get_drop_position", js_get_drop_position, 0);
    add_fn(ctx, native, "hollow_drop_event_pop", js_drop_event_pop, 0);
    add_fn(ctx, native, "hollow_poll_url", js_poll_url, 0);
    add_fn(ctx, native, "hollow_clipboard_get_image", js_clipboard_get_image, 0);
    add_fn(ctx, native, "hollow_clipboard_set_image", js_clipboard_set_image, 3);
    add_fn(ctx, native, "hollow_pick_file_async", js_pick_file_async, 4);
    add_fn(ctx, native, "hollow_poll_pick_result", js_poll_pick_result, 0);
    add_fn(ctx, native, "hollow_get_system_theme", js_get_system_theme, 0);
    add_fn(ctx, native, "hollow_poll_appearance_event", js_poll_appearance_event, 0);
    add_fn(ctx, native, "hollow_set_soft_keyboard", js_set_soft_keyboard, 1);
    add_fn(ctx, native, "hollow_set_back_handler", js_set_back_handler, 1);
    add_fn(ctx, native, "hollow_list_monitors", js_list_monitors, 0);
    add_fn(ctx, native, "hollow_native_module_load", js_native_module_load, 2);
    add_fn(ctx, native, "hollow_native_module_call", js_native_module_call, 3);
    add_fn(ctx, native, "hollow_native_module_unload", js_native_module_unload, 1);
    add_fn(ctx, native, "hollow_get_text_scale", js_get_text_scale, 0);
    add_fn(ctx, native, "hollow_get_high_contrast", js_get_high_contrast, 0);
    add_fn(ctx, native, "hollow_a11y_set_tree", js_a11y_set_tree, 1);
    add_fn(ctx, native, "hollow_a11y_announce", js_a11y_announce, 2);
    add_fn(ctx, native, "hollow_a11y_poll_action", js_a11y_poll_action, 0);
    add_fn(ctx, native, "hollow_get_client_width", js_get_client_width, 0);
    add_fn(ctx, native, "hollow_get_client_height", js_get_client_height, 0);
    add_fn(ctx, native, "hollow_consume_resized", js_consume_resized, 0);
    add_fn(ctx, native, "hollow_request_redraw", js_request_redraw, 0);
    add_fn(ctx, native, "hollow_request_redraw_rect", js_request_redraw_rect, 4);
    add_fn(ctx, native, "hollow_get_scale_factor", js_get_scale_factor, 0);
    add_fn(ctx, native, "hollow_get_refresh_rate", js_get_refresh_rate, 0);
    add_fn(ctx, native, "hollow_set_cursor", js_set_cursor, 1);

    add_fn(ctx, native, "hollow_clipboard_set_text", js_clipboard_set_text, 1);
    add_fn(ctx, native, "hollow_clipboard_get_text", js_clipboard_get_text, 0);
    add_fn(ctx, native, "hollow_pick_folder", js_pick_folder, 0);
    add_fn(ctx, native, "hollow_open_file_dialog", js_open_file_dialog, 2);
    add_fn(ctx, native, "hollow_save_file_dialog", js_save_file_dialog, 3);
    add_fn(ctx, native, "hollow_notify", js_notify, 2);
    add_fn(ctx, native, "hollow_tray_show", js_tray_show, 2);
    add_fn(ctx, native, "hollow_tray_hide", js_tray_hide, 0);
    add_fn(ctx, native, "hollow_tray_get_event", js_tray_get_event, 0);

    add_fn(ctx, native, "hollow_media_create", js_media_create, 7);
    add_fn(ctx, native, "hollow_media_destroy", js_media_destroy, 1);
    add_fn(ctx, native, "hollow_media_play", js_media_play, 1);
    add_fn(ctx, native, "hollow_media_pause", js_media_pause, 1);
    add_fn(ctx, native, "hollow_media_stop", js_media_stop, 1);
    add_fn(ctx, native, "hollow_media_seek", js_media_seek, 2);
    add_fn(ctx, native, "hollow_media_set_volume", js_media_set_volume, 2);
    add_fn(ctx, native, "hollow_media_set_muted", js_media_set_muted, 2);
    add_fn(ctx, native, "hollow_media_set_loop", js_media_set_loop, 2);
    add_fn(ctx, native, "hollow_media_get_status", js_media_get_status, 1);
    add_fn(ctx, native, "hollow_media_draw", js_media_draw, 5);

    add_fn(ctx, native, "hollow_clear_commands", js_clear_commands, 0);
    add_fn(ctx, native, "hollow_dropped_commands", js_dropped_commands, 0);
    add_fn(ctx, native, "hollow_set_clip", js_set_clip, 4);
    add_fn(ctx, native, "hollow_set_clip_round_rect", js_set_clip_round_rect, 5);
    add_fn(ctx, native, "hollow_clear_clip", js_clear_clip, 0);
    add_fn(ctx, native, "hollow_set_transform", js_set_transform, 6);
    add_fn(ctx, native, "hollow_fill_rect", js_fill_rect, 5);
    add_fn(ctx, native, "hollow_fill_gradient_rect", js_fill_gradient_rect, 7);
    add_fn(ctx, native, "hollow_fill_round_rect", js_fill_round_rect, 8);
    add_fn(ctx, native, "hollow_fill_shadow", js_fill_shadow, 11);
    add_fn(ctx, native, "hollow_draw_text", js_draw_text, 6);
    add_fn(ctx, native, "hollow_draw_image_file", js_draw_image_file, 5);
    add_fn(ctx, native, "hollow_measure_text", js_measure_text, 2);
    add_fn(ctx, native, "hollow_register_font", js_register_font, 2);
    add_fn(ctx, native, "hollow_set_font_family", js_set_font_family, 2);

    add_fn(ctx, native, "hollow_has_click", js_has_click, 0);
    add_fn(ctx, native, "hollow_get_click_x", js_get_click_x, 0);
    add_fn(ctx, native, "hollow_get_click_y", js_get_click_y, 0);
    add_fn(ctx, native, "hollow_clear_click", js_clear_click, 0);
    add_fn(ctx, native, "hollow_has_right_click", js_has_right_click, 0);
    add_fn(ctx, native, "hollow_get_right_click_x", js_get_right_click_x, 0);
    add_fn(ctx, native, "hollow_get_right_click_y", js_get_right_click_y, 0);
    add_fn(ctx, native, "hollow_clear_right_click", js_clear_right_click, 0);
    add_fn(ctx, native, "hollow_is_mouse_down", js_is_mouse_down, 0);
    add_fn(ctx, native, "hollow_has_mouse_move", js_has_mouse_move, 0);
    add_fn(ctx, native, "hollow_get_mouse_x", js_get_mouse_x, 0);
    add_fn(ctx, native, "hollow_get_mouse_y", js_get_mouse_y, 0);
    add_fn(ctx, native, "hollow_clear_mouse_move", js_clear_mouse_move, 0);
    add_fn(ctx, native, "hollow_has_scroll", js_has_scroll, 0);
    add_fn(ctx, native, "hollow_get_scroll_delta", js_get_scroll_delta, 0);
    add_fn(ctx, native, "hollow_get_scroll_x", js_get_scroll_x, 0);
    add_fn(ctx, native, "hollow_get_scroll_y", js_get_scroll_y, 0);

    add_fn(ctx, native, "hollow_has_key_event", js_has_key_event, 0);
    add_fn(ctx, native, "hollow_get_key_event_type", js_get_key_event_type, 0);
    add_fn(ctx, native, "hollow_get_key_event_key_code", js_get_key_event_key_code, 0);
    add_fn(ctx, native, "hollow_get_key_event_modifiers", js_get_key_event_modifiers, 0);
    add_fn(ctx, native, "hollow_get_key_event_repeat", js_get_key_event_repeat, 0);
    add_fn(ctx, native, "hollow_get_key_event_codepoint", js_get_key_event_codepoint, 0);
    add_fn(ctx, native, "hollow_pop_key_event", js_pop_key_event, 0);
    add_fn(ctx, native, "hollow_get_dropped_key_events", js_get_dropped_key_events, 0);

    JS_SetPropertyStr(ctx, global, "__hollowNative", native);
    JS_FreeValue(ctx, global);
}

static void install_host(JSContext *ctx, const char *platform) {
    JSValue global = JS_GetGlobalObject(ctx);
    JSValue host = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, host, "platform", JS_NewString(ctx, platform ? platform : "unknown"));
    add_fn(ctx, host, "setTimeout", js_host_set_timeout, 2);
    add_fn(ctx, host, "clearTimeout", js_host_clear_timeout, 1);
    add_fn(ctx, host, "log", js_host_log, 1);
    add_fn(ctx, host, "now", js_host_now, 0);
    add_fn(ctx, host, "resolvePath", js_host_resolve_path, 1);
    add_fn(ctx, host, "readFileBase64", js_host_read_file_base64, 2);
    add_fn(ctx, host, "writeCacheFile", js_host_write_cache_file, 2);
    add_fn(ctx, host, "deleteFile", js_host_delete_file, 1);
    add_fn(ctx, host, "clearCacheFiles", js_host_clear_cache_files, 0);
    add_fn(ctx, host, "fsPaths", js_host_fs_paths, 0);
    add_fn(ctx, host, "fsReadBase64", js_host_fs_read_base64, 2);
    add_fn(ctx, host, "fsWriteBase64", js_host_fs_write_base64, 2);
    add_fn(ctx, host, "fsStat", js_host_fs_stat, 1);
    add_fn(ctx, host, "fsList", js_host_fs_list, 1);
    add_fn(ctx, host, "fsMkdir", js_host_fs_mkdir, 1);
    add_fn(ctx, host, "fsRemove", js_host_fs_remove, 2);
    add_fn(ctx, host, "fsRename", js_host_fs_rename, 2);
    add_fn(ctx, host, "httpRequest", js_host_http_request, 4);
    add_fn(ctx, host, "callNative", js_host_call_native, 3);
    JS_SetPropertyStr(ctx, global, "__hollowHost", host);
    JS_FreeValue(ctx, global);
}

/* ---------------------------------------------------------------
   Public API
   --------------------------------------------------------------- */

HollowQuickJs *hollow_quickjs_create(
    const char *platform, HollowQuickJsLogFn log_fn, void *log_user)
{
    HollowQuickJs *rt = (HollowQuickJs *)calloc(1, sizeof(HollowQuickJs));
    if (!rt) return NULL;
    rt->log_fn = log_fn;
    rt->log_user = log_user;
    rt->next_timer_id = 1;

    rt->js_rt = JS_NewRuntime();
    if (!rt->js_rt) { free(rt); return NULL; }
    /* Keep the runtime's own memory bounded on mobile; bundles are small. */
    JS_SetMemoryLimit(rt->js_rt, 64 * 1024 * 1024);
    JS_SetMaxStackSize(rt->js_rt, 2 * 1024 * 1024);

    rt->ctx = JS_NewContext(rt->js_rt);
    if (!rt->ctx) {
        JS_FreeRuntime(rt->js_rt);
        free(rt);
        return NULL;
    }
    JS_SetContextOpaque(rt->ctx, rt);

    install_native(rt->ctx);
    install_host(rt->ctx, platform);
    return rt;
}

void hollow_quickjs_set_directories(HollowQuickJs *rt, const char *asset_dir, const char *cache_dir) {
    if (!rt) return;
    snprintf(rt->asset_dir, sizeof(rt->asset_dir), "%s", asset_dir ? asset_dir : "");
    snprintf(rt->cache_dir, sizeof(rt->cache_dir), "%s", cache_dir ? cache_dir : "");
}

void hollow_quickjs_set_http_handler(HollowQuickJs *rt, HollowQuickJsHttpFn handler, void *user) {
    if (!rt) return;
    rt->http_handler = handler;
    rt->http_user = user;
}

void hollow_quickjs_set_native_caller(HollowQuickJs *rt, HollowQuickJsNativeCallFn caller, void *user) {
    if (!rt) return;
    rt->native_caller = caller;
    rt->native_user = user;
}

void hollow_quickjs_destroy(HollowQuickJs *rt) {
    if (!rt) return;
    rt->destroyed = 1;
    for (HollowTimer *t = rt->timers; t;) {
        HollowTimer *next = t->next;
        free_timer(rt, t);
        free(t);
        t = next;
    }
    rt->timers = NULL;
    rt->timer_count = 0;

    if (rt->ctx) {
        JS_FreeContext(rt->ctx);
        rt->ctx = NULL;
    }
    if (rt->js_rt) {
        JS_FreeRuntime(rt->js_rt);
        rt->js_rt = NULL;
    }
    free(rt);
}

int hollow_quickjs_eval(
    HollowQuickJs *rt, const char *source, size_t length, const char *filename)
{
    if (!rt || !rt->ctx || !source) return 0;
    JSValue value = JS_Eval(rt->ctx, source, length, filename ? filename : "<hollow-app>",
                            JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(value)) {
        report_exception(rt->ctx, rt);
        return 0;
    }
    JS_FreeValue(rt->ctx, value);
    /* Run promise reactions scheduled by top-level code (for example an async
     * launchApp() that awaits initNative() before creating its window). */
    int guard = 0;
    int err = 0;
    JSContext *ctx1 = NULL;
    while (guard++ < 256 && (err = JS_ExecutePendingJob(rt->js_rt, &ctx1)) > 0) {
        /* jobs ran */
    }
    if (err < 0) {
        report_exception(ctx1 ? ctx1 : rt->ctx, rt);
        return 0;
    }
    return 1;
}

int hollow_quickjs_pump(HollowQuickJs *rt, long long now_ms) {
    if (!rt || !rt->ctx) return 0;
    if (now_ms > rt->now_ms) rt->now_ms = now_ms;

    int ran = 0;
    for (int guard = 0; guard < HOLLOW_MAX_CALLBACKS_PER_PUMP; guard++) {
        int did_work = 0;

        /* 1. Drain promise / microtask jobs first. */
        for (;;) {
            JSContext *ctx1 = NULL;
            int err = JS_ExecutePendingJob(rt->js_rt, &ctx1);
            if (err > 0) { did_work = 1; ran++; continue; }
            if (err < 0) { report_exception(ctx1 ? ctx1 : rt->ctx, rt); did_work = 1; }
            break;
        }

        /* 2. Run the earliest timer that is due. */
        HollowTimer *best = NULL;
        for (HollowTimer *t = rt->timers; t; t = t->next) {
            if (!t->active || t->due_ms > rt->now_ms) continue;
            if (!best || t->due_ms < best->due_ms || (t->due_ms == best->due_ms && t->id < best->id)) {
                best = t;
            }
        }
        if (best) {
            JSValue callback = best->callback;      /* transfer ownership to the call */
            best->active = 0;
            best->callback = JS_UNDEFINED;
            JSValue result = JS_Call(rt->ctx, callback, JS_UNDEFINED, 0, NULL);
            JS_FreeValue(rt->ctx, callback);
            if (JS_IsException(result)) {
                report_exception(rt->ctx, rt);
            } else {
                JS_FreeValue(rt->ctx, result);
            }
            did_work = 1;
            ran++;
        }

        if (!did_work) break;
    }
    return ran;
}

int hollow_quickjs_has_pending(HollowQuickJs *rt) {
    if (!rt || !rt->ctx) return 0;
    if (JS_IsJobPending(rt->js_rt)) return 1;
    for (HollowTimer *t = rt->timers; t; t = t->next) {
        if (t->active) return 1;
    }
    return 0;
}

long long hollow_quickjs_next_timeout(HollowQuickJs *rt) {
    if (!rt) return -1;
    long long earliest = -1;
    for (HollowTimer *t = rt->timers; t; t = t->next) {
        if (!t->active) continue;
        if (earliest < 0 || t->due_ms < earliest) earliest = t->due_ms;
    }
    return earliest;
}
