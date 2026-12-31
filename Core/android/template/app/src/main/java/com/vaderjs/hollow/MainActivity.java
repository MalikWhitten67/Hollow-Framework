package com.vaderjs.hollow;

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.view.Choreographer;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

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
 */
public final class MainActivity extends Activity implements Choreographer.FrameCallback {
    private static final String TAG = "Hollow";
    private static final String BUNDLE_ASSET = "hollow-app.js";

    private HollowView view;
    private boolean appTicking = false;
    private boolean resumed = false;
    private boolean frameScheduled = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        view = new HollowView(this);
        setContentView(view);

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
        super.onDestroy();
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
