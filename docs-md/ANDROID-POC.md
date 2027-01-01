# Hollow on Android — first proof of concept

This is the first mobile milestone from the
[platform architecture audit](PLATFORM-ARCHITECTURE-AUDIT.md): an Android APK
that runs a Hollow app written in the normal TSX runtime, bundled by Bun at
build time, executed by embedded QuickJS, and drawn by a native NDK backend.
No WebView, no Bun on the device, no `bun:ffi` in the APK.

> **Status:** the JavaScript side is verified end-to-end on Linux, and the
> Android C files (`android.c`, `android_jni.c`, `hollow_quickjs.c`) are
> compile- and link-checked on Linux with gcc against stub NDK headers plus a
> real OpenJDK `jni.h` (see [Verification](#verification)). Section G added the
> soft keyboard on focus, the Back button hook, non-ASCII text through the
> shared font engine, clipboard text/images, the asynchronous SAF picker, the
> QuickJS `fetch`/filesystem/native-module bridge and release signing. The APK
> itself has **not** been built here because this workspace has no Android
> SDK/NDK/JDK; treat the first `gradle assembleDebug` (or `--release`) on your
> PC as the real test of the Android layer.

## What is in the POC

| Piece | Location | Notes |
| --- | --- | --- |
| Demo app (TSX) | demo/app.tsx` | Header, gradient hero card, host-clock timer, tap panel, keyboard/IME status, library `Button` |
| Bundle script | build/android/bundle.ts` | `bun run build:android` → build/android/app/src/main/assets/hollow-app.js` (single IIFE, ~92 KB) |
| QuickJS host | `Core/quickjs/hollow_quickjs.{c,h}` | Platform-neutral embedder; installs `__hollowNative` (all 133 ABI calls) and `__hollowHost` (`platform`, `setTimeout`, `clearTimeout`, `log`, `now`, the Android asset/cache helpers `resolvePath`, `readFileBase64`, `writeCacheFile`, `deleteFile`, `clearCacheFiles`, the filesystem bridge `fsPaths`/`fsReadBase64`/`fsWriteBase64`/`fsStat`/`fsList`/`fsMkdir`/`fsRemove`/`fsRename`, the networking bridge `httpRequest` and the native-module bridge `callNative`; no storage backend, so `useStoredState`/`createSettings` stay in memory for the session) |
| Vendored QuickJS | `Core/quickjs/vendor/` | QuickJS 2025-09-13 (17 files, unmodified apart from line endings) |
| Android backend | `Core/android/android.c` | Software renderer straight into `ANativeWindow_lock` RGBA_8888 buffers: rect, gradient, roundrect (1px AA), text (5x7 bitmap fallback plus stb_truetype fonts with COLR/CPAL color and CBDT/CBLC bitmap emoji) with clip + ellipsis, PNG/JPEG/GIF/BMP/WebP image decoding through stb_image with a 12-entry path+mtime LRU cache, bilinear premultiplied-alpha sampling and clip/alpha support, affine transforms (inverse-mapped software rasterizer for rect, gradient, roundrect, text and images), rounded clipping with 1px antialiased coverage on untransformed and transformed draws, box shadows through a signed-distance software falloff (untransformed when the element is transformed); UTF-8 text measurement/rendering including non-ASCII when a font is registered; all 133 Hollow ABI symbols |
| JNI adapter | `Core/android/android_jni.c` | `Java_com_vaderjs_hollow_HollowNative_*` exports; logs under tags `HollowJNI` / `HollowJS` |
| CMake build | `Core/android/CMakeLists.txt` | Static `hollow_quickjs` + shared `hollow` (`libhollow.so`), linked against `liblog`, `libandroid` and `libm` |
| Java shell | build/android/app/src/main/java/com/vaderjs/hollow/` | `MainActivity` (asset loading, `Choreographer` pump), `HollowView` (`SurfaceView`, touch, hardware keys, IME), `HollowNative` (JNI declarations) |
| Gradle project | build/android/` | AGP 8.5.2, Gradle 8.7 properties, compile/target SDK 34, min SDK 24, Java 17, ABIs `arm64-v8a` + `x86_64`, CMake 3.22.1 |
| Headless test harness | `test/quickjs-harness.c`, `test/quickjs_stub_backend.{c,h}` | Runs the real bundle against real `Core/common` with a frame-recording stub backend |
| Host compile stubs | `test/android_stub_include/` | Minimal build/android/*.h` stand-ins for checking `Core/android/*.c` with desktop gcc |

## Build and run on your PC

Prerequisites:

- Android Studio (Koala or newer) with **SDK Platform 34**, **NDK (Side by side)**
  and **CMake 3.22.1** installed via SDK Manager
- JDK 17 (bundled with Android Studio is fine)
- Bun 1.1+ on your PC (only for bundling the JS asset)
- A device with USB debugging, or an emulator image with an `x86_64` system image

Steps:

1. Bundle the app (from the repo root):

   ```bash
   bun install
   bun run build:android
   ```

   This rewrites build/android/app/src/main/assets/hollow-app.js`. Re-run it after
   every change to demo/app.tsx` or `runtime/`. Add `--release` (or
   `bun run build:android --release`) to run `gradle assembleRelease` instead of
   `assembleDebug` and copy the result to `dist/<Name>-release.apk`; signing
   reads `build/android/keystore.properties` or `HOLLOW_KEYSTORE`,
   `HOLLOW_KEYSTORE_PASSWORD`, `HOLLOW_KEY_ALIAS` and `HOLLOW_KEY_PASSWORD`,
   and builds an unsigned release APK when none is configured.

2. Build the debug APK:

   - **Android Studio:** open the build/android/` folder, let Gradle sync, press Run.
   - **Command line** (after Android Studio has generated the Gradle wrapper
     once via sync, or with a local Gradle 8.7 installation):

     ```bash
     cd android
     gradle assembleDebug
     ```

     APK: build/android/app/build/outputs/apk/debug/app-debug.apk`

3. Install and launch:

   ```bash
   adb install -rbuild/android/app/build/outputs/apk/debug/app-debug.apk
   adb shell am start -n com.vaderjs.hollow/.MainActivity
   ```

4. Watch the logs while testing:

   ```bash
   adb logcat -s Hollow HollowJNI HollowJS
   ```

   Expected on success: `surface attached: WxH px, D density`, then
   `first frame posted: WxH surface, N commands, density D`, then
   `Hollow bundle started`. A JS error is printed with stack under `HollowJS`.

### What the demo should do

- Dark `#0B1020` screen with a "Hollow / ANDROID POC" header.
- A blue→cyan horizontal gradient card ("Native canvas / No WebView. QuickJS + NDK.").
- "Host timer running for X.X s" ticking 10 times per second (proves host timers).
- A large tap panel in the middle: each tap anywhere inside it increments the
  counter ("1 tap so far", "2 taps so far", ...).
- "KEYBOARD INPUT" card: `Last key:` updates on hardware key presses;
  `Typed:` shows text from the soft keyboard.
- A "Reset counters" button (the library `Button` component) that zeroes the
  tap count, last key and typed text.
- Long-press the screen to open the soft keyboard, then type. After tapping
  Reset, tap the panel (or anywhere outside the button) once before typing,
  because the button keeps keyboard focus while it is focused.

If the screen stays blank, check for the `Hollow` / `HollowJNI` / `HollowJS`
log lines first; a missing `hollow-app.js` is reported as
`Missing asset hollow-app.js`.

## How it fits together

```
Bun (PC, build time)                 On device (main thread only)
────────────────────                 ─────────────────────────────
demo/app.tsx                 MainActivity.onCreate
  └─ Bun.build, IIFE, aliases          ├─ reads assets/hollow-app.js
@vaderjs/hollow → runtime/quickjs-api  └─ HollowNative.nativeStart(src, "android", nowMs)
       │                                        ├─ hollow_quickjs_create()
       ▼                                        └─ hollow_quickjs_eval() → launchApp() → createWindow()
runtime/quickjs-api.ts → runtime/api.ts                 │  (inside libhollow.so)
  hooks, JSX, layout, paint, events                     ▼
       │  __hollowNative + __hollowHost       Core/quickjs/hollow_quickjs.c
       └──────────────────────────────────────►  133 ABI calls + timer table
                                                         │
                                                         ▼
                                              Core/android/android.c
                                              Software rasterizer → ANativeWindow_lock
                                              Choreographer.doFrame → nativePump(nowMs)
                                              HollowView touch/keys/IME → JNI → hollow_platform_push_*
```

`runtime/host.ts` is the seam: shared runtime code only talks to a
`HollowHost` (`host-bun.ts` on desktop, `host-quickjs.ts` in the embedded
runtime). The context bundle's `jsxImportSource` stays `@runtime`; the bundle
script rewrites the public `@vaderjs/hollow` imports to the QuickJS entry, so
no Bun-specific module can end up in `hollow-app.js`.

## Verification

Verified in this workspace (Linux):

- `bun run typecheck` — clean (includes demo/app.tsx` and build/android/bundle.ts`).
- `bun test` — 19 pass / 140 expects (desktop runtime unchanged).
- `bun run build:android` — produces a single IIFE, 0 references to
  `bun:ffi`, `Bun.`, `__require` or `process.`.
- Headless QuickJS harness — the real bundle runs through the real QuickJS
  host, the real shared command/input queues and a frame-recording stub backend:
  43/43 checks pass (first frame contains rect + gradient + 4 roundrects + 13
  text commands; timer readout advances with the host clock; two simulated taps
  change the counter; keydown + text input reach the demo; Button resets state;
  `hollow_close_window()` stops the loop; no JS errors logged).

  Reproduce with two gcc calls (needs gcc and the venv-free sources only):

  ```bash
  gcc -O0 -g -std=c11 -D_GNU_SOURCE -DCONFIG_VERSION='"2025-09-13"' \
      -I Core/quickjs/vendor -I Core \
      -Wno-unused-function -Wno-sign-compare -Wno-deprecated-declarations \
      test/quickjs-harness.c test/quickjs_stub_backend.c \
      Core/quickjs/hollow_quickjs.c Core/common/hollow_core.c Core/common/hollow_css.c \
      Core/quickjs/vendor/{quickjs,cutils,dtoa,libregexp,libunicode}.c \
      -lm -o /tmp/hollow-quickjs-harness
  /tmp/hollow-quickjs-harnessbuild/android/app/src/main/assets/hollow-app.js --dump
  ```

- Host compile/link check of the Android C layer with gcc (clang-compatible
  flags: `-std=gnu11 -fPIC -Wall -Wextra -Werror=implicit-function-declaration
  -Werror=format-security`), the stub NDK headers in `test/android_stub_include/`
  and a real OpenJDK 17 `jni.h`:
  - `Core/android/android.c`, `Core/android/android_jni.c` and
    `Core/quickjs/hollow_quickjs.c` compile with zero warnings;
  - linking `libhollow_test.so` with `-Wl,--no-undefined` succeeds; all 69
    `hollow_*` ABI symbols of that earlier build (now 133) from `Core/hollow.h` and all 10
    `Java_com_vaderjs_hollow_HollowNative_*` exports are defined, and nothing
    outside libc/libm is left undefined.
  - The NDK compile error `redefinition of 'hollow_get_scale_factor'` (and the
    same for `hollow_consume_resized`) is fixed: both come from the included
    `Core/common/hollow_core.c` and are no longer defined in `android.c`.
  - Linking without any Android system libraries leaves exactly the symbols
    that `libandroid` and `liblog` provide undefined (`ANativeWindow_acquire`,
    `ANativeWindow_release`, `ANativeWindow_fromSurface`,
    `ANativeWindow_setBuffersGeometry`, `ANativeWindow_lock`,
    `ANativeWindow_unlockAndPost`, `__android_log_print`). `CMakeLists.txt` now
    links `find_library(ANDROID_LIB android)` in addition to `log` and `m`,
    which resolved the NDK link error `undefined symbol: ANativeWindow_fromSurface`
    and friends.
- Section G C layers (Linux/WSL, gcc): `Core/common/hollow_core.c`, `Core/android/android.c`,
  `Core/android/android_jni.c`, `Core/linux/linux.c`, `Core/win32/windows.c`,
  `Core/macos/macos.m` (export list only), `Core/quickjs/hollow_quickjs.c` and
  `test/quickjs_stub_backend.c` were syntax/compile-checked; the Linux and stub
  builds define all 133 `hollow_**` symbols. `Core/macos/macos.m` has not been
  compiled (no Cocoa SDK here). `bun test` (458 tests across 31 files) covers the
  JS side of appearance events, monitors, fs, fetch, native modules, the Back
  hook, the async picker, the soft keyboard and the QuickJS host bridges
  against in-memory stubs.

Not verified here (no Android SDK/NDK/JDK in this workspace):

- Compilation with the NDK's clang for `arm64-v8a` / `x86_64` (the flags above
  mirror the NDK ones, but the real toolchains were not run).
- `gradle assembleDebug`, APK packaging, installing on a device.
- Java compilation of build/android/app/src/main/java/...` against `android.jar`.
- On-device rendering, touch, hardware keys and IME behaviour.
- Real-device behavior of the section G additions: soft keyboard on focus, the
  Back button hook, the asynchronous SAF picker, clipboard text/images, non-ASCII
  text with a registered font, the QuickJS `fetch`/filesystem/native-module
  bridges, and release signing with a real keystore (only the C layers were
  compile-checked, plus in-memory JS tests for the bridge behavior).

## Known POC limitations

- **Rendering:** software-only, single thread, full-frame repaint per redraw on
  `ANativeWindow_lock`; no EGL, Skia, animation scheduling, or partial damage.
  The frame loop runs as fast as `Choreographer` delivers callbacks while JS
  holds a timer (the demo's 100 ms clock).
- **Text:** the built-in 5×7 bitmap fallback is ASCII only (other code points
  draw as `?`); non-ASCII text needs a registered TTF/OTF font and is measured
  and rendered through the shared stb_truetype engine. No bold/italic/underline
  shaping beyond the shared font engine's weight matching.
- **Images:** decoded through the shared stb_image cache (PNG/JPEG/GIF/BMP/WebP,
  SVG/data URLs through the QuickJS host's cache).
- **Clipboard, picker, keyboard and Back:** clipboard text and RGBA images are
  implemented (images via `HollowClipboardProvider` and a FileProvider); file
  dialogs and the folder picker use the asynchronous SAF picker through
  `hollow_pick_file_async` / `hollow_poll_pick_result`; `TextInput`/`TextArea`
  focus/blur toggle the soft keyboard via `hollow_set_soft_keyboard`; the Back
  button is delivered as lifecycle event 6 (`onBackButton`/`useBackButton`,
  routed through `hollow_set_back_handler`). Native plugin modules are Java
  classes with static `String method(String)`/`String method()` invoked through
  `HollowNative.callNative`. These are implemented in the C/JNI/Java sources
  but not yet exercised on a device.
- **Gradle wrapper:** build/android/gradlew`, `gradlew.bat` and
  `gradle/wrapper/gradle-wrapper.jar` are not committed yet — let Android
  Studio generate them on first sync, or copy them from another Gradle 8.7
  project. (`gradle/wrapper/gradle-wrapper.properties` is present.)
- **Lifecycle:** one Activity, one window. Rotation/resizes are handled without
  recreating the Activity, but JS state is lost if the process is killed in the
  background (no state persistence). The QuickJS `__hollowHost` has no storage
  callbacks, so the storage API (`storage`, `useStoredState`, `createSettings`)
  runs on the in-memory fallback and saved settings do not survive a restart
  either.
- **Platforms:** this is a POC for Android only; it is not a claim of general
  Linux/mobile production support. Desktop Windows/Linux paths are untouched.
- **Desktop backends:** the ABI grew from 61 to 69 symbols (Windows file
  dialogs, notifications and system tray took it to 67; `hollow_set_transform`
  for paint-stage transforms took it to 68; `hollow_set_clip_round_rect` for
  rounded clipping took it to 69). The six platform-specific desktop symbols
  are unavailable no-op stubs on Android, while the transform setter,
  per-command matrix and rounded-clip setter/per-command clip radius live in
  shared `hollow_core.c` and are handled by the Android rasterizer. Rebuild the
  Windows or Linux library with `bun run build` (see `docs/DESKTOP.md`) to
  regression-test the desktop paths; Android does not load them. Windows
  Media Foundation playback (audio, silent video frames) and the fullscreen
  pair `hollow_set_fullscreen` / `hollow_is_fullscreen` grew it to 82, and
  `hollow_fill_shadow` for box-shadow rendering took it to 83, and
  `hollow_register_font` / `hollow_set_font_family` for custom fonts took it
  to 85. The multi-window/window-control, file-drop-enable and clipboard-image
  additions took it to 114, and the section G additions took it to 129
  (`hollow_pick_file_async`/`hollow_poll_pick_result`,
  `hollow_get_system_theme`/`hollow_poll_appearance_event`,
  `hollow_set_soft_keyboard`, `hollow_set_back_handler`, `hollow_list_monitors`,
  `hollow_native_module_load`/`_call`/`_unload`), and the right-click queue
  additions took it to 133 (`hollow_has_right_click`,
  `hollow_get_right_click_x`, `hollow_get_right_click_y`,
  `hollow_clear_right_click`, shared in `hollow_core.c`; Android has no
  right-click input source so the queue stays empty): Android tracks the single
  activity surface as one virtual window (additional `hollow_create_window_ex`
  windows share it and update metadata), maximize/minimize are no-ops, file
  drops are not delivered, and clipboard images use an in-process RGBA
  fallback; lifecycle, drop, URL, async-picker and appearance queues live in
  shared `hollow_core.c`. Media is a no-op stub on Android/QuickJS, while
  fullscreen is a no-op stub on Android and only the in-window overlay is used
  there. Box shadows are implemented on Windows, Linux, macOS and Android;
  Android draws them with a software falloff and falls back to an untransformed
  shadow when the element has a transform. The shared font engine
  (`Core/common/hollow_font.c`) and image decoding are implemented on Android;
  the QuickJS host resolves bundled APK assets (extracted to
  `files/hollow-assets`) and caches rasterized SVG/data-URL images under
  `cache/hollow-images`. The macOS backend (`Core/macos/macos.m`) defines the
  63 platform and media exports and is compiled as a separate translation unit
  with the shared core and CSS files.

## Troubleshooting first build

- `CMake Error ... 3.22.1`: install CMake 3.22.1 from SDK Manager → SDK Tools.
- `No toolchains found for NDK`: delete build/android/.gradle`, build/android/app/.cxx`
  and build/android/app/build`, then sync again after installing the NDK.
- `undefined symbol: ANativeWindow_*` at link time: the `hollow` target must
  link `libandroid` (see `find_library(ANDROID_LIB android)` in
  `Core/android/CMakeLists.txt`). If you edited an older copy of that file,
  replace it with the one from this ZIP, delete build/android/app/.cxx` and
  build/android/app/build`, then rebuild. `undefined symbol: __android_log_print`
  means `liblog` is missing from the same `target_link_libraries` call.
- `UnsatisfiedLinkError: dlopen failed ... libhollow.so`: the APK was built
  without native ABI output; confirm `abiFilters` still includes the device
  ABI (`arm64-v8a` for physical phones, `x86_64` for emulators).
- A blank but logging screen: look for `first frame posted` (`Hollow` tag). If
  it never appears, the surface was never attached or the app closed its window.
