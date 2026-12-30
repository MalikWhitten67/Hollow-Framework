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

#ifdef __cplusplus
}
#endif

#endif /* HOLLOW_ANDROID_INTERNAL_H */
