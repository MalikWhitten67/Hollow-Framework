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

JNIEXPORT jboolean JNICALL
Java_com_vaderjs_hollow_HollowNative_nativeStart(
    JNIEnv *env, jclass clazz, jstring source, jstring platform, jlong now_ms,
    jstring asset_dir, jstring cache_dir)
{
    (void)clazz;
    if (g_runtime) {
        hollow_quickjs_destroy(g_runtime);
        g_runtime = NULL;
    }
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
