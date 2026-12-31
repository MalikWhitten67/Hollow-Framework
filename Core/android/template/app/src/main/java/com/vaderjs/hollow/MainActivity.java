package com.vaderjs.hollow;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Log;
import android.view.Choreographer;
import android.webkit.MimeTypeMap;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Single-activity host for a Hollow app.
 *
 * 1. Reads assets/hollow-app.js (the Bun-built bundle) and evaluates it with
 *    the embedded QuickJS runtime inside libhollow.so.
 * 2. HollowView owns the SurfaceView whose ANativeWindow the NDK backend draws
 *    into; surface creation/destruction is forwarded to native.
 * 3. A Choreographer frame callback pumps QuickJS timers and promise jobs; the
 *    JS tick reschedules itself with setTimeout, so frame callbacks stop when
 *    the app closes its Hollow window.
 * 4. The activity also services the JNI callbacks in HollowNative: async
 *    document/folder pickers, the soft keyboard, the Back button hook, system
 *    theme changes and notification permission.
 */
public final class MainActivity extends Activity implements Choreographer.FrameCallback {
    private static final String TAG = "Hollow";
    private static final String BUNDLE_ASSET = "hollow-app.js";
    private static final int REQUEST_PICK = 71;
    private static final int REQUEST_NOTIFICATIONS = 72;

    private HollowView view;
    private boolean appTicking = false;
    private boolean resumed = false;
    private boolean frameScheduled = false;
    private boolean backHandlerEnabled = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        HollowNative.setActivity(this);

        view = new HollowView(this);
        setContentView(view);

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQUEST_NOTIFICATIONS);
        }

        String source = readAsset(BUNDLE_ASSET);
        if (source == null || source.isEmpty()) {
            Log.e(TAG, "Missing asset " + BUNDLE_ASSET + ". Run `bun run build:android` and rebuild the app.");
            return;
        }

        // Bundled image/font assets are packaged under assets/; extract them to
        // the app's files directory so native code and the JS image host can
        // open them as regular files.
        String assetDir = extractAssets();
        File cacheDirectory = new File(getCacheDir(), "hollow-images");
        if (!cacheDirectory.exists()) cacheDirectory.mkdirs();

        long nowMs = System.nanoTime() / 1_000_000L;
        appTicking = HollowNative.nativeStart(source, "android", nowMs, assetDir, cacheDirectory.getAbsolutePath());
        if (!appTicking) {
            Log.e(TAG, "Hollow bundle failed to start; check logcat tags HollowJS and HollowJNI.");
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (appTicking) scheduleFrame();
    }

    @Override
    protected void onPause() {
        resumed = false;
        if (frameScheduled) {
            Choreographer.getInstance().removeFrameCallback(this);
            frameScheduled = false;
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        resumed = false;
        frameScheduled = false;
        // Releases the ANativeWindow and the QuickJS runtime. JS state is not
        // persisted across Activity destruction in this POC.
        HollowNative.nativeDestroy();
        HollowNative.setActivity(null);
        super.onDestroy();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // uiMode changes arrive here because the manifest handles uiMode.
        HollowNative.nativeThemeChanged();
    }

    @Override
    public void onBackPressed() {
        // When JS registered a Back handler, native queues a BACK lifecycle
        // event and claims the press; otherwise the activity closes normally.
        if (HollowNative.nativeBackPressed()) return;
        super.onBackPressed();
    }

    private void scheduleFrame() {
        if (!resumed || !appTicking || frameScheduled) return;
        frameScheduled = true;
        Choreographer.getInstance().postFrameCallback(this);
    }

    @Override
    public void doFrame(long frameTimeNanos) {
        frameScheduled = false;
        if (!resumed || !appTicking) return;

        long nowMs = System.nanoTime() / 1_000_000L;
        appTicking = HollowNative.nativePump(nowMs) != 0;
        if (appTicking) scheduleFrame();
    }

    // ----- Helpers called from HollowNative (JNI callbacks) ------------------

    void setBackHandlerEnabled(boolean enabled) {
        backHandlerEnabled = enabled;
    }

    boolean isBackHandlerEnabled() {
        return backHandlerEnabled;
    }

    void setSoftKeyboard(boolean visible) {
        if (view == null) return;
        if (visible) view.showKeyboard();
        else view.hideKeyboard();
    }

    void startPicker(int mode, String title, String filters, String defaultName) {
        if (view == null) {
            HollowNative.nativePickResult(false, null);
            return;
        }
        Intent intent;
        if (mode == 2) {
            intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        } else if (mode == 1) {
            intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            String name = defaultName != null && !defaultName.isEmpty() ? defaultName : "untitled";
            intent.putExtra(Intent.EXTRA_TITLE, name);
            String[] types = parseFilters(filters);
            intent.setType(types.length > 0 ? types[0] : mimeFromName(name));
            if (types.length > 0) intent.putExtra(Intent.EXTRA_MIME_TYPES, types);
        } else {
            intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            String[] types = parseFilters(filters);
            if (types.length > 0) intent.putExtra(Intent.EXTRA_MIME_TYPES, types);
        }
        try {
            startActivityForResult(intent, REQUEST_PICK);
        } catch (ActivityNotFoundException error) {
            Log.w(TAG, "No document picker available", error);
            HollowNative.nativePickResult(false, null);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_PICK) return;
        Uri uri = (resultCode == RESULT_OK && data != null) ? data.getData() : null;
        if (uri == null) {
            HollowNative.nativePickResult(false, null);
            return;
        }
        if (DocumentsContract.isTreeUri(uri)) {
            // Folder pickers return a document-tree URI rather than a path.
            HollowNative.nativePickResult(true, uri.toString());
            return;
        }
        String path = copyPickedUri(uri);
        if (path != null) HollowNative.nativePickResult(true, path);
        else HollowNative.nativePickResult(false, null);
    }

    /** Copies a picked document into cache/hollow-picks and returns its path. */
    private String copyPickedUri(Uri uri) {
        try {
            String name = displayName(uri);
            if (name == null || name.isEmpty()) name = "picked";
            name = name.replace('/', '_').replace('\\', '_');
            File directory = new File(getCacheDir(), "hollow-picks");
            if (!directory.exists() && !directory.mkdirs() && !directory.isDirectory()) return null;
            File target = new File(directory, System.currentTimeMillis() + "-" + name);
            try (InputStream in = getContentResolver().openInputStream(uri);
                 OutputStream out = new FileOutputStream(target)) {
                if (in == null) return null;
                byte[] buffer = new byte[16384];
                int read;
                while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
            }
            return target.getAbsolutePath();
        } catch (Throwable error) {
            Log.w(TAG, "Unable to copy picked document", error);
            return null;
        }
    }

    private String displayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(
                uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) return cursor.getString(index);
            }
        } catch (Throwable ignored) { }
        String last = uri.getLastPathSegment();
        return last != null ? last : "picked";
    }

    /** Parses Hollow's filter string ("Label|*.png;*.jpg|...") to MIME types. */
    private static String[] parseFilters(String filters) {
        if (filters == null || filters.isEmpty()) return new String[0];
        Set<String> types = new LinkedHashSet<>();
        MimeTypeMap map = MimeTypeMap.getSingleton();
        for (String segment : filters.split("\\|")) {
            for (String raw : segment.split(";")) {
                String pattern = raw.trim().toLowerCase(Locale.US);
                if (!pattern.startsWith("*.")) continue;
                String extension = pattern.substring(2);
                if (extension.isEmpty() || extension.equals("*")) continue;
                String mime = map.getMimeTypeFromExtension(extension);
                if (mime != null && !mime.isEmpty()) types.add(mime);
            }
        }
        return new ArrayList<>(types).toArray(new String[0]);
    }

    private static String mimeFromName(String name) {
        int dot = name.lastIndexOf('.');
        if (dot >= 0 && dot + 1 < name.length()) {
            String extension = name.substring(dot + 1).toLowerCase(Locale.US);
            String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
            if (mime != null && !mime.isEmpty()) return mime;
        }
        return "application/octet-stream";
    }

    // ----- Asset extraction ---------------------------------------------------

    /** Copies every APK asset except the JS bundle into files/hollow-assets. */
    private String extractAssets() {
        File target = new File(getFilesDir(), "hollow-assets");
        try {
            copyAssetDir("", target);
        } catch (IOException error) {
            Log.e(TAG, "Unable to extract bundled assets", error);
        }
        return target.getAbsolutePath();
    }

    private void copyAssetDir(String path, File target) throws IOException {
        String[] names = getAssets().list(path);
        if (names == null || names.length == 0) return;
        if (!target.exists() && !target.mkdirs() && !target.isDirectory()) {
            throw new IOException("Unable to create " + target);
        }
        for (String name : names) {
            String childPath = path.isEmpty() ? name : path + "/" + name;
            if (childPath.equals(BUNDLE_ASSET)) continue;
            String[] children = getAssets().list(childPath);
            File destination = new File(target, name);
            if (children != null && children.length > 0) {
                copyAssetDir(childPath, destination);
            } else {
                try {
                    copyAssetFile(childPath, destination);
                } catch (IOException error) {
                    Log.w(TAG, "Unable to extract asset " + childPath, error);
                }
            }
        }
    }

    private void copyAssetFile(String assetPath, File destination) throws IOException {
        File parent = destination.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        try (InputStream in = getAssets().open(assetPath);
             FileOutputStream out = new FileOutputStream(destination)) {
            byte[] buffer = new byte[16384];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
        }
    }

    private String readAsset(String name) {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[16384];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException error) {
            Log.e(TAG, "Unable to read asset " + name, error);
            return null;
        }
    }
}
