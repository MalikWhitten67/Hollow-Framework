/*
 * Minimal NDK header stand-in for host compile checks of the Android C files.
 * NOT used in the Android build: the real NDK supplies this header.
 */
#ifndef ANDROID_NATIVE_WINDOW_JNI_H
#define ANDROID_NATIVE_WINDOW_JNI_H

#include <jni.h>
#include <android/native_window.h>

#ifdef __cplusplus
extern "C" {
#endif

ANativeWindow *ANativeWindow_fromSurface(JNIEnv *env, jobject surface);

#ifdef __cplusplus
}
#endif

#endif /* ANDROID_NATIVE_WINDOW_JNI_H */
