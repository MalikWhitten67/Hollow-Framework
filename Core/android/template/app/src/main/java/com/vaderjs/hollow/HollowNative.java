package com.vaderjs.hollow;

import android.view.Surface;

/**
 * Thin Java surface over libhollow.so. Every method resolves to the matching
 * JNI export in Core/android/android_jni.c and must be called on the main thread.
 */
final class HollowNative {
    static {
        System.loadLibrary("hollow");
    }

    private HollowNative() {}

    static native boolean nativeStart(String source, String platform, long nowMs, String assetDir, String cacheDir);
    /** Pumps QuickJS timers/jobs; returns 1 while the app should keep ticking. */
    static native int nativePump(long nowMs);
    static native boolean nativeHasPending();
    static native void nativeDestroy();

    static native void nativeAttachSurface(Surface surface, int width, int height, float density);
    static native void nativeResizeSurface(int width, int height, float density);
    static native void nativeDetachSurface();

    static native void nativeTouch(int action, float x, float y);
    static native void nativeKey(int type, int keyCode, int modifiers, int repeat, int codepoint);
    static native void nativeText(int codepoint);
}
