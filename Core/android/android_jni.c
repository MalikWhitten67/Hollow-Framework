/*
 * android_jni.c — thin JNI adapter between the Android Java shell
 * (com.vaderjs.hollow.HollowNative) and the embedded QuickJS host plus the
 * Android Hollow backend. No application logic lives here.
 *
 * All methods are expected on the Android main thread.
 */
#include <jni.h>
#include <android/log.h>
#include <android/native_window.h>
#include <android/native_window_jni.h>

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "android_internal.h"
#include "../quickjs/hollow_quickjs.h"

#define LOG_TAG "HollowJNI"

static HollowQuickJs *g_runtime = NULL;

static void android_log_sink(void *user, const char *message) {
    (void)user;
    if (message) __android_log_print(ANDROID_LOG_INFO, "HollowJS", "%s", message);
}

/* Converts a Java String (UTF-16) to standard UTF-8, including surrogate pairs. */
static char *jstring_to_utf8(JNIEnv *env, jstring value) {
    if (!value) return NULL;
    jsize length = (*env)->GetStringLength(env, value);
    const jchar *chars = (*env)->GetStringChars(env, value, NULL);
    if (!chars) return NULL;

    /* Worst case: 3 bytes per UTF-16 unit plus NUL. */
    char *out = (char *)malloc((size_t)length * 3u + 1u);
    if (!out) {
        (*env)->ReleaseStringChars(env, value, chars);
        return NULL;
    }

    size_t used = 0;
    for (jsize i = 0; i < length; i++) {
        uint32_t cp = chars[i];
        if (cp >= 0xD800u && cp <= 0xDBFFu && i + 1 < length) {
            uint32_t low = chars[i + 1];
            if (low >= 0xDC00u && low <= 0xDFFFu) {
                cp = 0x10000u + ((cp - 0xD800u) << 10) + (low - 0xDC00u);
                i++;
            }
        }
        if (cp < 0x80u) {
            out[used++] = (char)cp;
        } else if (cp < 0x800u) {
            out[used++] = (char)(0xC0u | (cp >> 6));
            out[used++] = (char)(0x80u | (cp & 0x3Fu));
        } else if (cp < 0x10000u) {
            out[used++] = (char)(0xE0u | (cp >> 12));
            out[used++] = (char)(0x80u | ((cp >> 6) & 0x3Fu));
            out[used++] = (char)(0x80u | (cp & 0x3Fu));
        } else {
            out[used++] = (char)(0xF0u | (cp >> 18));
            out[used++] = (char)(0x80u | ((cp >> 12) & 0x3Fu));
            out[used++] = (char)(0x80u | ((cp >> 6) & 0x3Fu));
            out[used++] = (char)(0x80u | (cp & 0x3Fu));
        }
        if (cp == 0) out[used - 1] = ' '; /* JS source cannot contain NUL here */
    }
    out[used] = '\0';
    (*env)->ReleaseStringChars(env, value, chars);
    return out;
}

/* ---------------------------------------------------------------
   Java host hooks and cached method IDs
   --------------------------------------------------------------- */

static JavaVM *g_vm = NULL;
static jclass g_java_class = NULL;
static jmethodID g_mid_clip_get_text = NULL;
static jmethodID g_mid_clip_set_text = NULL;
static jmethodID g_mid_clip_get_png = NULL;
static jmethodID g_mid_clip_set_png = NULL;
static jmethodID g_mid_notify = NULL;
static jmethodID g_mid_pick_async = NULL;
static jmethodID g_mid_soft_keyboard = NULL;
static jmethodID g_mid_back_handler = NULL;
static jmethodID g_mid_theme = NULL;
static jmethodID g_mid_call_native = NULL;
static jmethodID g_mid_http = NULL;

static JNIEnv *jni_env(void) {
    if (!g_vm) return NULL;
    JNIEnv *env = NULL;
    if ((*g_vm)->GetEnv(g_vm, (void **)&env, JNI_VERSION_1_6) == JNI_OK) return env;
    if ((*g_vm)->AttachCurrentThread(g_vm, &env, NULL) == JNI_OK) return env;
    return NULL;
}

static void jni_clear_exception(JNIEnv *env) {
    if (env && (*env)->ExceptionCheck(env)) (*env)->ExceptionClear(env);
}

/* UTF-8 (including 4-byte scalar values and lone surrogates) to a Java String. */
static jstring utf8_to_jstring(JNIEnv *env, const char *text) {
    if (!text) return NULL;
    size_t len = strlen(text);
    jchar *units = (jchar *)malloc((len * 2u + 1u) * sizeof(jchar));
    if (!units) return NULL;
    jsize count = 0;
    const unsigned char *p = (const unsigned char *)text;
    const unsigned char *end = p + len;
    while (p < end) {
        uint32_t cp = 0xFFFD;
        unsigned char c = *p++;
        if (c < 0x80u) cp = c;
        else if ((c & 0xE0u) == 0xC0u && p < end) { cp = ((uint32_t)(c & 0x1Fu) << 6) | (p[0] & 0x3Fu); p++; }
        else if ((c & 0xF0u) == 0xE0u && p + 1 < end) { cp = ((uint32_t)(c & 0x0Fu) << 12) | ((uint32_t)(p[0] & 0x3Fu) << 6) | (p[1] & 0x3Fu); p += 2; }
        else if ((c & 0xF8u) == 0xF0u && p + 2 < end) { cp = ((uint32_t)(c & 0x07u) << 18) | ((uint32_t)(p[0] & 0x3Fu) << 12) | ((uint32_t)(p[1] & 0x3Fu) << 6) | (p[2] & 0x3Fu); p += 3; }
        if (cp <= 0xFFFFu) {
            units[count++] = (jchar)cp;
        } else {
            cp -= 0x10000u;
            units[count++] = (jchar)(0xD800u + (cp >> 10));
            units[count++] = (jchar)(0xDC00u + (cp & 0x3FFu));
        }
    }
    jstring result = (*env)->NewString(env, units, count);
    free(units);
    return result;
}

static jbyteArray bytes_to_jbytearray(JNIEnv *env, const unsigned char *data, int len) {
    if (len < 0) len = 0;
    jbyteArray array = (*env)->NewByteArray(env, len);
    if (!array) return NULL;
    if (len > 0 && data) (*env)->SetByteArrayRegion(env, array, 0, len, (const jbyte *)data);
    return array;
}

static unsigned char *jbytearray_to_bytes(JNIEnv *env, jbyteArray array, int *out_len) {
    if (out_len) *out_len = 0;
    if (!array) return NULL;
    jsize len = (*env)->GetArrayLength(env, array);
    if (len <= 0) return NULL;
    unsigned char *data = (unsigned char *)malloc((size_t)len);
    if (!data) return NULL;
    (*env)->GetByteArrayRegion(env, array, 0, len, (jbyte *)data);
    if (out_len) *out_len = (int)len;
    return data;
}

static int jni_clipboard_set_text(void *user, const char *text) {
    (void)user;
    JNIEnv *env = jni_env();
    if (!env || !g_java_class || !g_mid_clip_set_text) return 0;
    jstring jtext = utf8_to_jstring(env, text ? text : "");
    if (!jtext) return 0;
    jboolean ok = (*env)->CallStaticBooleanMethod(env, g_java_class, g_mid_clip_set_text, jtext);
    jni_clear_exception(env);
    (*env)->DeleteLocalRef(env, jtext);
    return ok ? 1 : 0;
}

static char *jni_clipboard_get_text(void *user) {
    (void)user;
    JNIEnv *env = jni_env();
    if (!env || !g_java_class || !g_mid_clip_get_text) return NULL;
    jstring result = (jstring)(*env)->CallStaticObjectMethod(env, g_java_class, g_mid_clip_get_text);
    jni_clear_exception(env);
    if (!result) return NULL;
    char *text = jstring_to_utf8(env, result);
    (*env)->DeleteLocalRef(env, result);
    return text;
}

static int jni_clipboard_set_png(void *user, const unsigned char *png, int length) {
    (void)user;
    JNIEnv *env = jni_env();
    if (!env || !g_java_class || !g_mid_clip_set_png) return 0;
    jbyteArray array = bytes_to_jbytearray(env, png, length);
    if (!array) return 0;
    jboolean ok = (*env)->CallStaticBooleanMethod(env, g_java_class, g_mid_clip_set_png, array);
    jni_clear_exception(env);
    (*env)->DeleteLocalRef(env, array);
    return ok ? 1 : 0;
}

static unsigned char *jni_clipboard_get_png(void *user, int *length) {
    (void)user;
    if (length) *length = 0;
    JNIEnv *env = jni_env();
    if (!env || !g_java_class || !g_mid_clip_get_png) return NULL;
    jbyteArray array = (jbyteArray)(*env)->CallStaticObjectMethod(env, g_java_class, g_mid_clip_get_png);
    jni_clear_exception(env);
    if (!array) return NULL;
    unsigned char *data = jbytearray_to_bytes(env, array, length);
    (*env)->DeleteLocalRef(env, array);
    return data;
}

static void jni_notify(void *user, const char *title, const char *body) {
    (void)user;
    JNIEnv *env = jni_env();
    if (!env || !g_java_class || !g_mid_notify) return;
    jstring jtitle = utf8_to_jstring(env, title ? title : "");
    jstring jbody = utf8_to_jstring(env, body ? body : "");
    if (jtitle && jbody) (*env)->CallStaticVoidMethod(env, g_java_class, g_mid_notify, jtitle, jbody);
    jni_clear_exception(env);
    if (jtitle) (*env)->DeleteLocalRef(env, jtitle);
    if (jbody) (*env)->DeleteLocalRef(env, jbody);
}

static int jni_pick_async(void *user, int mode, const char *title, const char *filters, const char *default_name) {
    (void)user;
    JNIEnv *env = jni_env();
    if (!env || !g_java_class || !g_mid_pick_async) return 0;
    jstring jtitle = utf8_to_jstring(env, title ? title : "");
    jstring jfilters = utf8_to_jstring(env, filters ? filters : "");
    jstring jname = utf8_to_jstring(env, default_name ? default_name : "");
    jboolean ok = JNI_FALSE;
    if (jtitle && jfilters && jname)
        ok = (*env)->CallStaticBooleanMethod(env, g_java_class, g_mid_pick_async,
                                            (jint)mode, jtitle, jfilters, jname);
    jni_clear_exception(env);
    if (jtitle) (*env)->DeleteLocalRef(env, jtitle);
    if (jfilters) (*env)->DeleteLocalRef(env, jfilters);
    if (jname) (*env)->DeleteLocalRef(env, jname);
    return ok ? 1 : 0;
}

static int jni_set_soft_keyboard(void *user, int visible) {
    (void)user;
    JNIEnv *env = jni_env();
    if (!env || !g_java_class || !g_mid_soft_keyboard) return 0;
    (*env)->CallStaticVoidMethod(env, g_java_class, g_mid_soft_keyboard, visible ? JNI_TRUE : JNI_FALSE);
    jni_clear_exception(env);
    return 1;
}

static int jni_set_back_handler(void *user, int enabled) {
    (void)user;
    JNIEnv *env = jni_env();
    if (!env || !g_java_class || !g_mid_back_handler) return 0;
    (*env)->CallStaticVoidMethod(env, g_java_class, g_mid_back_handler, enabled ? JNI_TRUE : JNI_FALSE);
    jni_clear_exception(env);
    return 1;
}

static int jni_get_system_theme(void *user) {
    (void)user;
    JNIEnv *env = jni_env();
    if (!env || !g_java_class || !g_mid_theme) return 0;
    jint theme = (*env)->CallStaticIntMethod(env, g_java_class, g_mid_theme);
    jni_clear_exception(env);
    return (int)theme;
}

static char *jni_call_native(void *user, const char *module, const char *method, const char *args_json) {
    (void)user;
    JNIEnv *env = jni_env();
    if (!env || !g_java_class || !g_mid_call_native) return NULL;
    jstring jmodule = utf8_to_jstring(env, module ? module : "");
    jstring jmethod = utf8_to_jstring(env, method ? method : "");
    jstring jargs = utf8_to_jstring(env, args_json ? args_json : "{}");
    jstring result = NULL;
    if (jmodule && jmethod && jargs)
        result = (jstring)(*env)->CallStaticObjectMethod(env, g_java_class, g_mid_call_native, jmodule, jmethod, jargs);
    jni_clear_exception(env);
    char *out = result ? jstring_to_utf8(env, result) : NULL;
    if (result) (*env)->DeleteLocalRef(env, result);
    if (jmodule) (*env)->DeleteLocalRef(env, jmodule);
    if (jmethod) (*env)->DeleteLocalRef(env, jmethod);
    if (jargs) (*env)->DeleteLocalRef(env, jargs);
    return out;
}

static char *jni_http_request(void *user, const char *method, const char *url, const char *headers_json, const char *body) {
    (void)user;
    JNIEnv *env = jni_env();
    if (!env || !g_java_class || !g_mid_http) return NULL;
    jstring jmethod = utf8_to_jstring(env, method ? method : "GET");
    jstring jurl = utf8_to_jstring(env, url ? url : "");
    jstring jheaders = utf8_to_jstring(env, headers_json ? headers_json : "{}");
    jstring jbody = utf8_to_jstring(env, body ? body : "");
    jstring result = NULL;
    if (jmethod && jurl && jheaders && jbody)
        result = (jstring)(*env)->CallStaticObjectMethod(env, g_java_class, g_mid_http, jmethod, jurl, jheaders, jbody);
    jni_clear_exception(env);
    char *out = result ? jstring_to_utf8(env, result) : NULL;
    if (result) (*env)->DeleteLocalRef(env, result);
    if (jmethod) (*env)->DeleteLocalRef(env, jmethod);
    if (jurl) (*env)->DeleteLocalRef(env, jurl);
    if (jheaders) (*env)->DeleteLocalRef(env, jheaders);
    if (jbody) (*env)->DeleteLocalRef(env, jbody);
    return out;
}

static char *jni_quickjs_http(void *user, const char *method, const char *url, const char *headers_json, const char *body) {
    return jni_http_request(user, method, url, headers_json, body);
}

static char *jni_quickjs_native(void *user, const char *module, const char *method, const char *args_json) {
    return jni_call_native(user, module, method, args_json);
}

static const HollowAndroidHooks g_jni_hooks = {
    NULL,
    jni_clipboard_set_text,
    jni_clipboard_get_text,
    jni_clipboard_set_png,
    jni_clipboard_get_png,
    jni_notify,
    jni_pick_async,
    jni_set_soft_keyboard,
    jni_set_back_handler,
    jni_get_system_theme,
    jni_call_native,
    jni_http_request,
};

/* Caches the JavaVM, the HollowNative class and every helper method ID. */
static int jni_cache_java(JNIEnv *env, jclass clazz) {
    if ((*env)->GetJavaVM(env, &g_vm) != JNI_OK || !g_vm) return 0;
    if (g_java_class) {
        (*env)->DeleteGlobalRef(env, g_java_class);
        g_java_class = NULL;
    }
    g_java_class = (jclass)(*env)->NewGlobalRef(env, clazz);
    if (!g_java_class) return 0;
    g_mid_clip_get_text = (*env)->GetStaticMethodID(env, g_java_class, "clipboardGetText", "()Ljava/lang/String;");
    g_mid_clip_set_text = (*env)->GetStaticMethodID(env, g_java_class, "clipboardSetText", "(Ljava/lang/String;)Z");
    g_mid_clip_get_png = (*env)->GetStaticMethodID(env, g_java_class, "clipboardGetPng", "()[B");
    g_mid_clip_set_png = (*env)->GetStaticMethodID(env, g_java_class, "clipboardSetPng", "([B)Z");
    g_mid_notify = (*env)->GetStaticMethodID(env, g_java_class, "notifyUser", "(Ljava/lang/String;Ljava/lang/String;)V");
    g_mid_pick_async = (*env)->GetStaticMethodID(env, g_java_class, "pickAsync", "(ILjava/lang/String;Ljava/lang/String;Ljava/lang/String;)Z");
    g_mid_soft_keyboard = (*env)->GetStaticMethodID(env, g_java_class, "setSoftKeyboard", "(Z)V");
    g_mid_back_handler = (*env)->GetStaticMethodID(env, g_java_class, "setBackHandler", "(Z)V");
    g_mid_theme = (*env)->GetStaticMethodID(env, g_java_class, "getSystemTheme", "()I");
    g_mid_call_native = (*env)->GetStaticMethodID(env, g_java_class, "callNative", "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;");
    g_mid_http = (*env)->GetStaticMethodID(env, g_java_class, "httpRequest", "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;");
    if ((*env)->ExceptionCheck(env)) {
        (*env)->ExceptionClear(env);
        __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "failed to resolve HollowNative helper methods");
        return 0;
    }
    return 1;
}

JNIEXPORT jboolean JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeStart(
    JNIEnv *env, jclass clazz, jstring source, jstring platform, jlong now_ms,
    jstring asset_dir, jstring cache_dir)
{
    if (g_runtime) {
        hollow_quickjs_destroy(g_runtime);
        g_runtime = NULL;
    }
    g_java_class = NULL;
    int java_ok = jni_cache_java(env, clazz);
    if (!java_ok) {
        __android_log_print(ANDROID_LOG_WARN, LOG_TAG, "Java host hooks unavailable; clipboard/notifications disabled");
    }
    hollow_android_set_hooks(java_ok ? &g_jni_hooks : NULL);
    char *js = jstring_to_utf8(env, source);
    char *plat = jstring_to_utf8(env, platform);
    char *assets = jstring_to_utf8(env, asset_dir);
    char *cache = jstring_to_utf8(env, cache_dir);
    if (!js) {
        __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "bundle source is null");
        free(plat);
        free(assets);
        free(cache);
        return JNI_FALSE;
    }

    HollowQuickJs *rt = hollow_quickjs_create(plat ? plat : "android", android_log_sink, NULL);
    free(plat);
    if (!rt) {
        __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "failed to create QuickJS runtime");
        free(js);
        free(assets);
        free(cache);
        return JNI_FALSE;
    }
    /* Android app directories: extracted APK assets and the image cache. */
    hollow_quickjs_set_directories(rt, assets, cache);
    /* Filesystem/networking/native helpers in __hollowHost use the Java shell. */
    if (java_ok) {
        hollow_quickjs_set_http_handler(rt, jni_quickjs_http, NULL);
        hollow_quickjs_set_native_caller(rt, jni_quickjs_native, NULL);
    }
    if (assets && *assets) {
        __android_log_print(ANDROID_LOG_INFO, LOG_TAG, "assets: %s", assets);
    }
    free(assets);
    free(cache);

    /* Seed the shared clock before the bundle can arm timers. */
    hollow_quickjs_pump(rt, (long long)now_ms);
    int ok = hollow_quickjs_eval(rt, js, strlen(js), "hollow-app.js");
    free(js);
    if (!ok) {
        __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "bundle evaluation failed");
        hollow_quickjs_destroy(rt);
        return JNI_FALSE;
    }

    g_runtime = rt;
    __android_log_print(ANDROID_LOG_INFO, LOG_TAG, "Hollow bundle started");
    return JNI_TRUE;
}

JNIEXPORT jint JNICALL
Java_com_vaderjs_hollow_HollowNative_nativePump(JNIEnv *env, jclass clazz, jlong now_ms)
{
    (void)env; (void)clazz;
    if (!g_runtime) return 0;
    hollow_quickjs_pump(g_runtime, (long long)now_ms);
    /* Keep ticking while the Hollow window is alive or JS still has timers
     * (for example an async startup that has not created its window yet). */
    return (hollow_android_is_running() || hollow_quickjs_has_pending(g_runtime)) ? 1 : 0;
}

JNIEXPORT jboolean JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeHasPending(JNIEnv *env, jclass clazz)
{
    (void)env; (void)clazz;
    return (g_runtime && hollow_quickjs_has_pending(g_runtime)) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeDestroy(JNIEnv *env, jclass clazz)
{
    (void)env; (void)clazz;
    hollow_android_shutdown();
    hollow_android_clear_surface();
    if (g_runtime) {
        hollow_quickjs_destroy(g_runtime);
        g_runtime = NULL;
    }
    __android_log_print(ANDROID_LOG_INFO, LOG_TAG, "Hollow runtime destroyed");
}

JNIEXPORT void JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeAttachSurface(
    JNIEnv *env, jclass clazz, jobject surface, jint width, jint height, jfloat density)
{
    (void)clazz;
    if (!surface) return;
    ANativeWindow *window = ANativeWindow_fromSurface(env, surface);
    if (!window) {
        __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "ANativeWindow_fromSurface failed");
        return;
    }
    hollow_android_set_surface(window, (int)width, (int)height, (float)density);
}

JNIEXPORT void JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeResizeSurface(
    JNIEnv *env, jclass clazz, jint width, jint height, jfloat density)
{
    (void)env; (void)clazz;
    hollow_android_resize_surface((int)width, (int)height, (float)density);
}

JNIEXPORT void JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeDetachSurface(JNIEnv *env, jclass clazz)
{
    (void)env; (void)clazz;
    hollow_android_clear_surface();
}

JNIEXPORT void JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeTouch(
    JNIEnv *env, jclass clazz, jint action, jfloat x, jfloat y)
{
    (void)env; (void)clazz;
    hollow_android_touch((int)action, (float)x, (float)y);
}

JNIEXPORT void JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeKey(
    JNIEnv *env, jclass clazz, jint type, jint key_code, jint modifiers, jint repeat, jint codepoint)
{
    (void)env; (void)clazz;
    hollow_android_key((int)type, (int)key_code, (int)modifiers, (int)repeat, (unsigned int)codepoint);
}

JNIEXPORT void JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeText(JNIEnv *env, jclass clazz, jint codepoint)
{
    (void)env; (void)clazz;
    if (codepoint > 0) hollow_android_text_input((unsigned int)codepoint);
}

JNIEXPORT jboolean JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeBackPressed(JNIEnv *env, jclass clazz)
{
    (void)env; (void)clazz;
    if (!hollow_android_back_handler_enabled()) return JNI_FALSE;
    hollow_android_handle_back();
    return JNI_TRUE;
}

JNIEXPORT void JNICALL
Java_com_vaderjs_hollow_HollowNative_nativePickResult(JNIEnv *env, jclass clazz, jboolean ok, jstring path)
{
    (void)clazz;
    char *utf8 = path ? jstring_to_utf8(env, path) : NULL;
    hollow_android_push_pick_result(ok ? 1 : 0, utf8 ? utf8 : "");
    free(utf8);
}

JNIEXPORT void JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeThemeChanged(JNIEnv *env, jclass clazz)
{
    (void)env; (void)clazz;
    hollow_android_push_theme();
}
