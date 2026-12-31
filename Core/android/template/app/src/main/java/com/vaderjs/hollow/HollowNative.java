package com.vaderjs.hollow;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import android.util.Log;
import android.view.Surface;
import android.view.inputmethod.InputMethodManager;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Thin Java surface over libhollow.so. Every native method resolves to the
 * matching JNI export in Core/android/android_jni.c and must be called on the
 * main thread. The static helper methods below are called back from native
 * code through the JNI adapter installed in android_jni.c.
 */
final class HollowNative {
    private static final String TAG = "Hollow";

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

    /** Returns true when JS claimed the Back button (a Back lifecycle event was queued). */
    static native boolean nativeBackPressed();
    static native void nativePickResult(boolean ok, String path);
    static native void nativeThemeChanged();

    /** Set by MainActivity while it is alive. */
    private static volatile MainActivity activity;

    static void setActivity(MainActivity value) {
        activity = value;
    }

    // ----- Clipboard ---------------------------------------------------------

    static String clipboardGetText() {
        MainActivity host = activity;
        if (host == null) return null;
        try {
            ClipboardManager manager = (ClipboardManager) host.getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager == null || !manager.hasPrimaryClip()) return null;
            ClipData clip = manager.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) return null;
            CharSequence text = clip.getItemAt(0).coerceToText(host);
            return text != null ? text.toString() : null;
        } catch (Throwable error) {
            Log.w(TAG, "clipboardGetText", error);
            return null;
        }
    }

    static boolean clipboardSetText(String text) {
        MainActivity host = activity;
        if (host == null) return false;
        try {
            ClipboardManager manager = (ClipboardManager) host.getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager == null) return false;
            manager.setPrimaryClip(ClipData.newPlainText("Hollow", text == null ? "" : text));
            return true;
        } catch (Throwable error) {
            Log.w(TAG, "clipboardSetText", error);
            return false;
        }
    }

    /** Reads the primary clip's image URI (including our own provider) as PNG bytes. */
    static byte[] clipboardGetPng() {
        MainActivity host = activity;
        if (host == null) return null;
        try {
            ClipboardManager manager = (ClipboardManager) host.getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager == null || !manager.hasPrimaryClip()) return null;
            ClipData clip = manager.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) return null;
            Uri uri = clip.getItemAt(0).getUri();
            if (uri == null) return null;
            String type = host.getContentResolver().getType(uri);
            if (type != null && !type.startsWith("image/")) return null;
            try (InputStream in = host.getContentResolver().openInputStream(uri)) {
                if (in == null) return null;
                byte[] bytes = readAll(in);
                return bytes.length > 0 ? bytes : null;
            }
        } catch (Throwable error) {
            Log.w(TAG, "clipboardGetPng", error);
            return null;
        }
    }

    /** Publishes PNG bytes through HollowClipboardProvider so other apps can paste. */
    static boolean clipboardSetPng(byte[] png) {
        MainActivity host = activity;
        if (host == null || png == null || png.length == 0) return false;
        try {
            File directory = new File(host.getCacheDir(), "clipboard");
            if (!directory.exists() && !directory.mkdirs() && !directory.isDirectory()) return false;
            String name = "hollow-clip-" + System.currentTimeMillis() + ".png";
            File file = new File(directory, name);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(png);
            }
            Uri uri = Uri.parse("content://" + HollowClipboardProvider.AUTHORITY + "/" + name);
            ClipboardManager manager = (ClipboardManager) host.getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager == null) return false;
            ClipData clip = new ClipData("Hollow image", new String[] { "image/png" }, new ClipData.Item(uri));
            manager.setPrimaryClip(clip);
            return true;
        } catch (Throwable error) {
            Log.w(TAG, "clipboardSetPng", error);
            return false;
        }
    }

    // ----- Notifications, picker, keyboard, Back, theme ----------------------

    static void notifyUser(String title, String body) {
        MainActivity host = activity;
        if (host == null) return;
        try {
            NotificationManager manager = (NotificationManager) host.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return;
            String channelId = "hollow-notifications";
            Notification.Builder builder;
            if (Build.VERSION.SDK_INT >= 26) {
                if (manager.getNotificationChannel(channelId) == null) {
                    manager.createNotificationChannel(new NotificationChannel(
                            channelId, "Hollow", NotificationManager.IMPORTANCE_DEFAULT));
                }
                builder = new Notification.Builder(host, channelId);
            } else {
                builder = new Notification.Builder(host);
            }
            builder.setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle(title == null ? "" : title)
                    .setContentText(body == null ? "" : body)
                    .setAutoCancel(true);
            manager.notify((int) (System.currentTimeMillis() & 0x7fffffff), builder.build());
        } catch (Throwable error) {
            Log.w(TAG, "notifyUser", error);
        }
    }

    static boolean pickAsync(final int mode, final String title, final String filters, final String defaultName) {
        final MainActivity host = activity;
        if (host == null) return false;
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                host.startPicker(mode, title, filters, defaultName);
            }
        });
        return true;
    }

    static void setSoftKeyboard(final boolean visible) {
        final MainActivity host = activity;
        if (host == null) return;
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                host.setSoftKeyboard(visible);
            }
        });
    }

    static void setBackHandler(final boolean enabled) {
        MainActivity host = activity;
        if (host != null) {
            host.runOnUiThread(new Runnable() {
                @Override public void run() {
                    host.setBackHandlerEnabled(enabled);
                }
            });
        }
    }

    static int getSystemTheme() {
        MainActivity host = activity;
        if (host == null) return 0;
        int mode = host.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES ? 2 : 1;
    }

    // ----- Native module escape hatch (reflection) ---------------------------

    /** Calls static String method(String) or String method() on the named Java class. */
    static String callNative(String module, String method, String argsJson) {
        if (module == null || module.isEmpty()) return null;
        try {
            Class<?> cls = Class.forName(module);
            String args = argsJson == null ? "{}" : argsJson;
            if (method != null && !method.isEmpty()) {
                try {
                    Method candidate = cls.getMethod(method, String.class);
                    if (Modifier.isStatic(candidate.getModifiers()) && candidate.getReturnType() == String.class) {
                        return (String) candidate.invoke(null, args);
                    }
                } catch (NoSuchMethodException ignored) { }
                try {
                    Method candidate = cls.getMethod(method);
                    if (Modifier.isStatic(candidate.getModifiers()) && candidate.getReturnType() == String.class) {
                        return (String) candidate.invoke(null);
                    }
                } catch (NoSuchMethodException ignored) { }
            }
            Log.w(TAG, "callNative: no static String method " + module + "." + method);
        } catch (Throwable error) {
            Log.w(TAG, "callNative failed", error);
        }
        return null;
    }

    // ----- HTTP (blocking request on a worker thread) ------------------------

    static String httpRequest(final String method, final String url, final String headersJson, final String body) {
        final String[] result = new String[1];
        Thread worker = new Thread(new Runnable() {
            @Override public void run() {
                result[0] = httpRequestBlocking(method, url, headersJson, body);
            }
        }, "hollow-http");
        worker.start();
        try {
            worker.join();
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            return "{\"status\":0,\"headers\":{},\"bodyBase64\":\"\",\"url\":\"\",\"error\":\"interrupted\"}";
        }
        return result[0];
    }

    private static String httpRequestBlocking(String method, String url, String headersJson, String body) {
        try {
            JSONObject out = new JSONObject();
            HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
            connection.setRequestMethod(method == null || method.isEmpty() ? "GET" : method.toUpperCase(Locale.US));
            connection.setConnectTimeout(20000);
            connection.setReadTimeout(30000);
            connection.setInstanceFollowRedirects(true);
            if (headersJson != null && !headersJson.isEmpty()) {
                JSONObject headers = new JSONObject(headersJson);
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    if (key.equalsIgnoreCase("Host") || key.equalsIgnoreCase("Content-Length")) continue;
                    connection.setRequestProperty(key, headers.optString(key, ""));
                }
            }
            if (body != null && !body.isEmpty() && !connection.getRequestMethod().equals("GET")) {
                connection.setDoOutput(true);
                byte[] payload = body.getBytes(StandardCharsets.UTF_8);
                try (OutputStream stream = connection.getOutputStream()) {
                    stream.write(payload);
                }
            }
            int status = connection.getResponseCode();
            InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            byte[] bytes = stream == null ? new byte[0] : readAll(stream);
            if (stream != null) stream.close();
            out.put("status", status);
            JSONObject responseHeaders = new JSONObject();
            for (Map.Entry<String, List<String>> entry : connection.getHeaderFields().entrySet()) {
                if (entry.getKey() == null || entry.getValue() == null) continue;
                StringBuilder joined = new StringBuilder();
                for (int i = 0; i < entry.getValue().size(); i++) {
                    if (i > 0) joined.append(", ");
                    joined.append(entry.getValue().get(i));
                }
                responseHeaders.put(entry.getKey().toLowerCase(Locale.US), joined.toString());
            }
            out.put("headers", responseHeaders);
            out.put("bodyBase64", Base64.encodeToString(bytes, Base64.NO_WRAP));
            out.put("url", connection.getURL().toString());
            out.put("error", JSONObject.NULL);
            connection.disconnect();
            return out.toString();
        } catch (Throwable error) {
            try {
                JSONObject out = new JSONObject();
                out.put("status", 0);
                out.put("headers", new JSONObject());
                out.put("bodyBase64", "");
                out.put("url", url == null ? "" : url);
                String message = error.getMessage();
                out.put("error", message != null && !message.isEmpty() ? message : error.toString());
                return out.toString();
            } catch (Throwable ignored) {
                return "{\"status\":0,\"headers\":{},\"bodyBase64\":\"\",\"url\":\"\",\"error\":\"http failed\"}";
            }
        }
    }

    private static byte[] readAll(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] chunk = new byte[16384];
        int read;
        while ((read = in.read(chunk)) != -1) buffer.write(chunk, 0, read);
        return buffer.toByteArray();
    }
}
