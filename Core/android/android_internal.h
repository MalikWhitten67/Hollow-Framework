#ifndef HOLLOW_ANDROID_INTERNAL_H
#define HOLLOW_ANDROID_INTERNAL_H

#ifdef __cplusplus
extern "C" {
#endif

struct ANativeWindow;

/* Touch actions pushed from the Android view. */
#define HOLLOW_TOUCH_DOWN   0
#define HOLLOW_TOUCH_MOVE   1
#define HOLLOW_TOUCH_UP     2
#define HOLLOW_TOUCH_CANCEL 3

/* Surface lifecycle. set_surface takes ownership of one ANativeWindow ref. */
void hollow_android_set_surface(struct ANativeWindow *window, int width, int height, float density);
void hollow_android_resize_surface(int width, int height, float density);
void hollow_android_clear_surface(void);
int  hollow_android_has_surface(void);

/* Input forwarding in physical pixels. */
void hollow_android_touch(int action, float x, float y);
void hollow_android_key(int type, int key_code, int modifiers, int repeat, unsigned int codepoint);
void hollow_android_text_input(unsigned int codepoint);

/* Lifecycle. */
int  hollow_android_is_running(void);
void hollow_android_shutdown(void);

/* Host hooks installed by android_jni.c so the C backend can reach Java
   services (clipboard, notifications, async picker, IME, Back button, theme,
   native module reflection and HTTP). Every callback is optional; a NULL
   callback makes the corresponding C export report "unsupported". Text and
   PNG callbacks return malloc'ed buffers that the C backend frees. */
typedef struct HollowAndroidHooks {
    void *user;
    int (*clipboard_set_text)(void *user, const char *text);
    char *(*clipboard_get_text)(void *user);
    int (*clipboard_set_png)(void *user, const unsigned char *png, int length);
    unsigned char *(*clipboard_get_png)(void *user, int *length);
    void (*notify)(void *user, const char *title, const char *body);
    int (*pick_async)(void *user, int mode, const char *title, const char *filters, const char *default_name);
    int (*set_soft_keyboard)(void *user, int visible);
    int (*set_back_handler)(void *user, int enabled);
    int (*get_system_theme)(void *user);
    char *(*call_native)(void *user, const char *module, const char *method, const char *args_json);
    char *(*http_request)(void *user, const char *method, const char *url, const char *headers_json, const char *body);
} HollowAndroidHooks;

void hollow_android_set_hooks(const HollowAndroidHooks *hooks);

/* Pushed from Java/JNI after asynchronous results. */
void hollow_android_push_pick_result(int ok, const char *path);
void hollow_android_handle_back(void);
void hollow_android_push_theme(void);
void hollow_android_set_back_enabled(int enabled);
int hollow_android_back_handler_enabled(void);

#ifdef __cplusplus
}
#endif

#endif /* HOLLOW_ANDROID_INTERNAL_H */
