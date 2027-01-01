# Project Hollow — Cross-Platform Architecture Audit

**Stage:** 1 of the cross-platform refactor — architecture audit  
**Date:** 2026-12-28  
**Scope:** inspect the repository and produce a dependency map before any platform refactor.

No platform source, build script, or runtime code was changed for this audit.

> **Post-audit ABI alignment:** After this audit, `Core/hollow.h` and the Linux backend were aligned with the 61-symbol Bun FFI schema and Windows backend. Sections 3 and 4 below describe the pre-alignment audit baseline; the current export set is 61 symbols in the header, FFI schema, Windows, and Linux. The Linux clipboard and folder-picker exports are explicit unavailable placeholders, and `hollow_get_refresh_rate` returns the 60 Hz fallback.

## 1. Executive summary

1. **A shared seam already exists and should be preserved.** Of the 61 native symbols the Bun runtime asks for, 47 are implemented in `Core/common/hollow_core.c` (32) and `Core/common/hollow_css.c` (15). Both backends compile those files directly by `#include`. The command queue, keyboard queue, input state, and CSS engine are already platform-neutral.
2. **The public ABI is drifting.** `Core/hollow.h` declares 57 functions, the Bun FFI schema declares 61, Windows exports 61, and Linux exports 57. Four symbols are missing from the header; four different symbols are missing from Linux. Because the FFI schema resolves every symbol at load time, the current Linux library is not expected to load through `runtime/native.ts`.
3. **Rendering interpretation is not shared.** Each backend has its own `switch` over command types. Windows implements all seven command types; Linux implements three. Text alignment/wrap fields exist in `HollowCommand` but no public recorder sets them, so the currently duplicated interpretation cannot even remain in sync through the API.
4. **Backends are still single-window globals with implicit lifecycle.** There is no window/context handle, no surface lifecycle, no explicit presentation step, and no display/refresh contract. That is workable for the current Windows demo, but it is not a sufficient base for Android Activity/surface lifecycle, iOS scenes, or multi-window desktop apps.
5. **Frame pacing is a timer, not a presentation contract.** Windows paints on `WM_PAINT`; Linux paints synchronously inside every `hollow_poll_events()` call and ignores redraw requests. The TypeScript loop uses `setTimeout` and a static refresh-rate number, not a vsync/frame callback.
6. **The JavaScript host is desktop Bun, not a generic host.** `bun:ffi`, `Buffer`, `process.*`, `Bun.embeddedFiles`, `node:fs`/`node:os`/`node:path`, and `Bun.spawn` are used in the native bridge, image cache, and workspace tools. None of this establishes an Android or iOS host; Android needs a host-runtime spike before a backend is committed.
7. **One requirement does not match the repository.** The brief describes CSS, layout, and framework logic as shared in C. In the actual code, only CSS is in C. Layout, rendering commands, hooks, events, scrolling, and components are platform-neutral TypeScript. They are shared today; moving them to C would be a separate port, not part of platform isolation.
8. **Only Windows is currently a reference implementation.** `Core/linux/linux.c` is a partial X11/Cairo prototype, `Core/macos/macos.m` is empty, and there are no Android/iOS sources, no Linux/macOS build scripts, and no backend test suite.

## 2. Repository map

```text
Application TSX
      |
      v
runtime/renderer, hooks, layout, paint, events, scroll   (platform-neutral TypeScript)
      |
      v
runtime/native-renderer -> hollow_* command recorder
      |
      v
runtime/native.ts  -- Bun FFI dlopen + 61-symbol schema --> platform native library
                                                           |
                         +---------------------------------+---------------------------------+
                         |                                                                   |
                 Core/common/hollow_css.c                               Core/common/hollow_core.c
                 CSS parse/match/cascade (15 exports)                     command/key/input state (32 exports)
                         |                                                                   |
                         +---------------------------------+---------------------------------+
                                                           |
                                      Core/win32/windows.c  or  Core/linux/linux.c
                                      (14 / 10 backend exports; each includes both common .c files)
```

### Files and current ownership

| Path | Size | Current role | Platform coupling |
|---|---:|---|---|
| `Core/hollow.h` | 161 lines | Public C ABI, `HollowCommand`, `HollowStyle`, command/cursor enums, function declarations | Export macro only; `__declspec` becomes visibility attribute off Windows |
| `Core/common/hollow_core.c` | 225 lines | Command queue, bounded key queue, pending click/move/scroll/resize state, cursor type, DPI scale, logical coordinate conversion | None directly; backends call its internal `hollow_platform_*` hooks |
| `Core/common/hollow_css.c` | 2161 lines | CSS parser, selector matching, cascade, inheritance, variable resolution, normalizers, computed/applied style output | None directly |
| `Core/common/hollow_queue.c` | 0 bytes | Empty placeholder | None |
| `Core/win32/windows.c` | 1585 lines | Complete Windows reference backend; includes both common `.c` files | Win32, GDI, dynamically loaded GDI+, shell folder picker, clipboard |
| `Core/linux/linux.c` | 601 lines | Partial X11 + Cairo backend; includes both common `.c` files | Xlib, Cairo/Xlib, X cursors |
| `Core/macos/macos.m` | 0 bytes | Empty placeholder | None |
| `runtime/native.ts` | 232 lines | Bun FFI schema, library discovery/loading, native helper exports, folder picker | `bun:ffi`, Node fs/os/path, `process`, `Bun.embeddedFiles` |
| `runtime/hollow.ts` | 425 lines | Window lifecycle, native CSS bridge, layout/paint loop, input draining, timer pacing | `bun:ffi`, `Buffer`, timers; everything else is shared TS |
| `runtime/native-renderer.ts` | 67 lines | Converts paint commands to native calls | None beyond native schema |
| `runtime/paint.ts` | ~230 lines | Paint command generation | None |
| `runtime/layout.ts` | large | Layout calculation | None |
| `runtime/keyboard.ts` | ~100 lines | Native event normalization and Windows virtual-key names | Encodes Windows virtual-key assumptions in its name table |
| `runtime/clipboard.ts` | 20 lines | Clipboard calls through FFI | `bun:ffi`, `Buffer` |
| `runtime/images.ts` | ~60 lines | HTTP image preload into temp directory | Node fs/os/path, `fetch`, writable temp storage |
| `runtime/workspace.ts` | ~220 lines | Desktop file workspace and shell commands | Node fs/path, `Bun.file`, `Bun.spawn`, `cmd.exe`/`/bin/sh` |
| `windows_compile-dll.ps1` | build script | Only native build script | MinGW GCC, hard-coded user profile path, Windows linker libraries |

The rest of `runtime/` (components, hooks, renderer, events, scroll, text editing, measure cache) has no Bun or Node imports and is platform-neutral TypeScript. Mobile portability work is concentrated at the host boundary, not in these UI modules.

## 3. Export and ABI matrix

Counts are derived from `HOLLOW_EXPORT` definitions, declarations in `Core/hollow.h`, and keys in the schema at `runtime/native.ts:8-69`.

| Surface | Count | Result |
|---|---:|---|
| Common C exports (`hollow_core.c` + `hollow_css.c`) | 47 | 32 command/input + 15 CSS; compiled into both existing backends |
| `Core/hollow.h` declarations | 57 | 47 common + 10 platform; missing four platform functions |
| `runtime/native.ts` FFI schema | 61 | 47 common + 14 platform; **no** symbol is absent from Windows |
| Windows backend total | 61 | 47 common + 14 own; complete relative to FFI |
| Linux backend total | 57 | 47 common + 10 own; missing four platform functions |
| `runtime` direct `native.symbols.*` uses | 40 | All 40 exist in the FFI schema |

### Platform-owned exports

| Symbol | Windows | Linux | In `hollow.h` | In FFI schema | Note |
|---|:---:|:---:|:---:|:---:|---|
| `hollow_create_window` | yes | yes | yes | yes | Single implicit window on both |
| `hollow_poll_events` | yes | yes | yes | yes | Windows pumps messages; Linux also renders every poll |
| `hollow_close_window` | yes | yes | yes | yes | |
| `hollow_clipboard_set_text` | yes | **no** | yes | yes | UTF-8 in, Windows `CF_UNICODETEXT` |
| `hollow_clipboard_get_text` | yes | **no** | yes | yes | Returns required size including NUL |
| `hollow_get_client_width` | yes | yes | **no** | yes | FFI and runtime use it, header does not declare it |
| `hollow_get_client_height` | yes | yes | **no** | yes | FFI and runtime use it; schema line lost its indentation formatting |
| `hollow_get_client_size` | yes | yes | yes | yes | FFI declares it; runtime currently uses the two width/height calls |
| `hollow_get_refresh_rate` | yes | **no** | **no** | yes | Windows enumerates current display mode |
| `hollow_measure_text` | yes | yes | yes | yes | Signature carries only text and font size |
| `hollow_request_redraw` | yes | yes | yes | yes | No-op on Linux; next poll paints |
| `hollow_request_redraw_rect` | yes | yes | yes | yes | No-op on Linux |
| `hollow_set_cursor` | yes | yes | yes | yes | Seven cursor codes |
| `hollow_pick_folder` | yes | **no** | **no** | yes | FFI helper throws before calling it on non-Windows |

**What the drift means in practice**

- The header is not an authoritative ABI contract. Add the four missing declarations before any FFI schema work.
- Linux exports exactly the ten platform functions declared in the header, so it misses the four functions that were never added to the header.
- The Bun schema requests all 61 symbols in one `dlopen`. A missing symbol is therefore a load-time failure for the whole library, not a feature that can degrade at call time.
- `runtime/native.ts` uses a desktop-platform switch: `win32`, `linux`, and `darwin` only. Android and iOS are rejected before loading.
- The Windows link line still passes `-lgdiplus` even though the backend resolves GDI+ entry points dynamically with `LoadLibraryW`/`GetProcAddress` (`Core/win32/windows.c:335-423`). That is harmless but worth cleaning up only after build validation.

## 4. Platform dependency map by contract area

This table maps the responsibilities named in the cross-platform brief to what exists today.

| Contract area | Shared code today | Windows reference | Linux prototype | Gap that the contract must close |
|---|---|---|---|---|
| Lifecycle and windows | Running/resize flags in `hollow_core.c` | `RegisterClassW`, `CreateWindowExW`, message pump, `WM_CLOSE`/`WM_DESTROY`, global `HWND` | `XOpenDisplay`, `XCreateSimpleWindow`, `ClientMessage`/`DestroyNotify`, global `Display *`/`Window` | No context/window handle, no create/destroy result detail, no suspend/resume or surface-loss events |
| Surfaces and frame presentation | Command list only; no present operation | `WM_PAINT` -> backbuffer -> `BitBlt` of dirty region; `InvalidateRect` requests | Cairo image surface -> `XPutImage` of whole buffer on every poll | No surface attach/resize/destroy, no explicit `present`, no frame timing, inconsistent redraw semantics |
| Mouse/pointer events | Pending primary click, last mouse position, mouse-down flag, accumulated wheel delta (not a queue) | `WM_LBUTTONDOWN/UP`, `WM_MOUSEMOVE`, `WM_MOUSEWHEEL`, mouse capture | Button 1 press/release, Button 4/5 wheel, `MotionNotify` | No pointer IDs, touch, pen, cancel, extra buttons, horizontal wheel, enter/leave, or per-event queue |
| Keyboard and text input | Bounded ring buffer (256) with type, key code, modifiers, repeat, codepoint; modifiers shift/ctrl/alt/meta | `WM_KEYDOWN/SYSKEYDOWN`, `WM_KEYUP/SYSKEYUP`, `WM_CHAR`, `WM_UNICHAR`, `GetKeyState`, surrogate-pair handling | Not implemented; `KeyPressMask` is not selected and there is no key branch | No IME/composition, dead keys, touch keyboard text flow, or platform-neutral key identity; TS names Windows VKeys |
| Clipboard | None; state-free native call | `OpenClipboard`/`CF_UNICODETEXT`, requires live `HWND` | Missing | Needs a backend operation contract and documented size/ownership/error semantics; Windows calls currently fail without a window |
| Text measurement and fonts | TS measurement cache; C function declaration | `CreateFontW("Segoe UI", FW_NORMAL)` cached by pixel size (max 64); `GetTextExtentPoint32W` | Cairo toy API `"sans"` normal; `cairo_text_extents` | Signature lacks family/weight/style/line-height; Linux ignores max-width/wrapping; different fonts change layout because layout consumes native measurements |
| DPI and scale | One global `dpi_scale`; input coordinates divided by it; pointer/scroll getters convert to logical units | Per-monitor v2 awareness, `GetDpiForWindow`, `WM_DPICHANGED`, scale = DPI/96; backbuffer freed on DPI change | Scale is never set and stays 1.0; no DPI query or scale event | No explicit scale-change event or per-surface scale; logical vs physical units are implicit in backend code; Android density and iOS points need a defined mapping |
| Cursors | Global cursor code 0-6; TS computes desired cursor | `LoadCursorW`, `SetCursor`, `WM_SETCURSOR`, cursor-position nudge on change | `XCreateFontCursor` and `XDefineCursor` | Contract should define cursor capability and capture; touch platforms will not have hover cursors |
| Folder and file pickers | None | Blocking `SHBrowseForFolderW` folder-only picker, caller buffer | Missing | Only folder picker exists, only synchronously, only on Windows; no file picker, async result, or cancellation model; mobile pickers are asynchronous and privacy-scoped |
| Display info and refresh rate | None | `EnumDisplaySettingsW(NULL, ENUM_CURRENT_SETTINGS)` returns one primary display's integer Hz, fallback 60 | Missing; TS falls back to 60 | No display bounds, per-window display association, refresh range, or vsync/frame callback |
| Images and platform resources | `hollow_draw_image_file(x,y,w,h,path)`; command stores a 1024-byte path | GDI+ loaded dynamically; file decode via `GdipLoadImageFromFile`; 128-entry path cache; `MAX_PATH`; raw DIB branch exists but no API sets its dimensions | Not implemented | Path-only API is unsuitable for app bundles, Android assets, and sandboxed/mobile storage; runtime downloads to a temp file. Needs resource handles/bytes and explicit decoder ownership |
| Rendering command interpretation | Command recorder and clip state in C; semantic switch is **not** shared | Renders all 7 types; GDI+ anti-aliased roundrect with GDI fallback; text align/wrap support; clipping via `SaveDC`/`IntersectClipRect` | Renders rect, roundrect, text only; ignores image/gradient/line/circle | The command switch, defaults, coordinate scaling policy, and text layout semantics must move to shared C calling backend draw operations |

### Notable backend-specific details

**Windows (`Core/win32/windows.c`)**

- Includes the shared implementation at lines 12-13; splitting files must not break the single-translation-unit build until the build scripts are deliberately changed.
- DPI setup and per-monitor handling: lines 56-128.
- GDI resource caches: 64 fonts and 128 brushes; freed on `WM_DESTROY`.
- Backbuffer is lazily created and freed on DPI change and destroy; `WM_PAINT` clips drawing to `ps.rcPaint`.
- GDI+ is dynamically loaded; if it is unavailable, rounded rectangles fall back to GDI `RoundRect` and file images silently do not draw.
- Image cache is fixed at 128 entries and holds decoded images for the process lifetime; entries are never evicted.
- Command rendering: lines 623-904. Window procedure and all input handling: lines 910-1195. Platform exports: lines 1203-1585.
- Refresh rate is a single integer; a 60 Hz fallback hides enumeration failure.

**Linux (`Core/linux/linux.c`)**

- Includes the shared implementation at lines 19-20.
- Only selects `ExposureMask`, `ButtonPressMask`, `ButtonReleaseMask`, `PointerMotionMask`, and `StructureNotifyMask` (lines 430-438). No keyboard mask.
- `hollow_poll_events()` drains X events and then always calls `render_frame()` (lines 460-474). Redraw requests are documented no-ops (lines 575-583).
- Cairo surface is ARGB32; `XPutImage` sends the full buffer using `XCreateImage` each frame, so dirty rectangles are not propagated.
- Text uses Cairo's toy text API and a hard-coded baseline offset; it does not honor `max_width`, wrapping, alignment, font weight, or font family.
- `hollow_get_client_width`/`height` exist here but not in the public header.

**macOS**

- `Core/macos/macos.m` is empty. `runtime/native.ts` advertises dylib names and candidate paths, and its error text points to `Core/build/build-macos.sh`, but that directory and script do not exist. The same is true for the Linux error hint `Core/build/build-linux.sh`.

## 5. JavaScript runtime and host assumptions

### Native bridge

`runtime/native.ts` is the complete host boundary today:

- `bun:ffi` `dlopen` with a 61-symbol schema (`lines 1-69`).
- Library selection by `process.platform`/`process.arch`: `hollow.dll`, `libhollow-linux-{x86_64,aarch64}.so`, `libhollow-darwin-{x64,arm64}.dylib` (`lines 72-91`).
- Explicit overrides `HOLLOW_LIB`/`HOLLOW_DLL`, then fixed candidate paths using `process.cwd()`, `import.meta.dir`, and `existsSync` (`lines 93-138`).
- Single-file extraction through `Bun.embeddedFiles` and `Bun.write` to `os.tmpdir()` with no cleanup or versioning (`lines 119-133`).
- Folder picker explicitly throws unless `process.platform === "win32"` (`lines 184-191`).

Consequences:

- A platform library must export every schema symbol even if the runtime never calls it.
- The loader is for a desktop process that can load a dynamic library from disk. That is the right model for the current Windows/Linux/macOS desktop story, but it does not describe an Android APK or an iOS app bundle.
- Adding an embedded JS engine later would still need this same flat C ABI internally; the wrapper should not be tied to Bun's loader.

### Window loop and pacing

`runtime/hollow.ts` creates one native window per call, calls native CSS, lays out and paints in TS, then calls `hollow_poll_events()` inside both render and input tick paths.

- Active ticks are scheduled with `setTimeout` at `max(4, floor(1000 / max(120, refreshHz)))` ms; idle ticks use 33 ms (`lines 287-288`, `406-408`).
- The refresh rate is a single number fetched once at window creation.
- Linux repaints come from polling; Windows repaints come from invalidation and `WM_PAINT`. Those are different meanings for the same `hollow_request_redraw` call.
- The TypeScript tick drains native key events and latches mouse/click/scroll/resize state. There is no timestamp or vsync information in any event, so a future smooth-scroll or animation path cannot currently be synchronized to presentation.

This matters for the original 60 Hz/120 Hz goal as well as mobile: a frame callback or presentation timestamp belongs in the platform contract. A timer rate computed from a nominal refresh number is only an approximation.

### Non-portable host modules

- `runtime/images.ts` imports `node:fs/promises`, `node:os`, and `node:path`, downloads remote images with `fetch`, and writes them into `tmpdir()/hollow-image-cache` under a `.image` extension. The native layer then decodes by path.
- `runtime/workspace.ts` uses Node filesystem/path APIs plus `Bun.file` and `Bun.spawn` with `cmd.exe` or `/bin/sh`. It is desktop tooling, not a mobile-safe subsystem.
- `runtime/clipboard.ts` uses `bun:ffi` `ptr` and `Buffer`; those are bridge details, not platform logic, but they too require a Bun-compatible host or a reimplementation of the bridge.
- `examples/atelier/main.ts` assumes Bun can load the native library and run the TypeScript app in a desktop process.

### Android and iOS host reality

**Android**

- The deliverable is an app process with an `Activity` and native libraries packaged under `jniLibs`, not a Bun script loading `hollow.dll`.
- A JVM/Kotlin layer must own window, input, lifecycle, clipboard, display, and picker integration; the NDK backend must render into an `ANativeWindow` or offscreen surface.
- The JS host is an explicit open decision. The two paths to evaluate in a spike are:
  1. a pinned Bun build on Android **if** an official supported target exists at that version and can integrate with the JNI/Activity lifecycle; or
  2. an embeddable JS engine inside the app, with the flat Hollow C ABI exposed through a thin binding. This removes dependency on Bun/Node APIs and therefore requires host shims for the runtime modules above.
- Do not port the current desktop loader by renaming library paths. The host must be proven against a real device and a real APK first.
- Candidate rendering path called out in the brief: NDK/OpenGL ES (EGL + GLES). Text shaping/font fallback and image decoding must also be chosen and justified (platform codecs/bundled libraries), because Linux's Cairo toy text API and Windows GDI+ are not shared solutions.
- Touch/keyboard input must include IME/text-input events, back navigation, focus changes, and app background/foreground transitions. The current single-mouse state model is insufficient.

**iOS**

- The app is an Xcode-built bundle with an embedded framework or static library. The current Bun `dlopen` model is not an iOS embedding strategy.
- A host spike must choose an embeddable JS engine (JavaScriptCore is the system option) or another supported embedding path, and re-evaluate every Node/Bun API the runtime imports.
- UIKit owns lifecycle and surfaces (or a CADisplayLink/Metal render loop); the C backend must tolerate surface loss, backgrounding, scale changes, and safe-area/display updates.
- Platform integration belongs behind an Objective-C/Swift bridge: pasteboard, document picker, touch/text input, fonts, image decoding, display link. Filesystem downloads and temp-file image caching are not a portable resource strategy.
- iOS is a later stage than Android because it has the highest host-integration and toolchain constraints; no claim of support should be made before an Xcode build and device test exist.

## 6. Target architecture and contract boundaries

### Boundary rule

**Public ABI stays flat and stable.** `Core/hollow.h` remains the C ABI imported by Bun FFI or by any future JNI/Swift binding. Existing 61 exports keep their signatures and behavior. Internally, backends implement a versioned C vtable declared in `Core/platform/hollow_platform.h`; vtable layout is private to the native build and never crosses FFI.

**Shared code stays shared.** Platform backends must not reimplement CSS, layout, event interpretation, paint command ordering, or scroll logic.

| Layer | Ownership | Target |
|---|---|---|
| CSS engine | `Core/common/hollow_css.c` | Unchanged; compiled into every backend |
| Command and input recording | `Core/common/hollow_core.c` | Keep; add a context object internally later if lifecycle/multi-window requires it |
| Command interpretation / paint walk | New shared render module | One walk over commands and clipping; calls backend draw operations |
| Layout, hooks, events, paint generation, components | Existing TypeScript modules | Keep shared; do not duplicate per platform and do not port to C as part of this refactor |
| Platform contract | `Core/platform/hollow_platform.h` | Lifecycle, window/surface, presentation, events, clipboard, text, scale, cursor, pickers, display, resources |
| Backends | `Core/win32`, `Core/linux`, `Core/android`, `Core/ios` | OS integration and drawing APIs only |

**Clarification on “shared in C”:** CSS parsing, selector matching, cascade, and computed-style output are in C today and remain there. Layout and framework logic are shared TypeScript in this repository. Moving them to C is not required to isolate platform code and would add risk without helping Windows, Linux, or mobile backend separation. It should be treated as a separate project decision. If the intent is that mobile must ship without a JS engine for layout, that is a different architecture and should be decided explicitly before Stage 2.

### Contract capabilities

The future `hollow_platform.h` should cover the following groups, with capability flags or explicit error results for optional features:

1. **Lifecycle and context** — create/destroy platform state; surface created/changed/destroyed; suspend/resume or focus events where the OS has them; shutdown.
2. **Window and surface** — create/destroy window; client size in logical units; scale factor; surface description (pixel format, size, pixel density); optional title; invalidation/dirty region.
3. **Presentation** — begin/end frame; present dirty rect or full frame; surface scale/rotation; optional frame callback/timestamp. Backends choose the mechanism (BitBlt/`WM_PAINT`, X11 blit, EGL swap, Metal drawable, Choreographer/display link callbacks).
4. **Events** — ordered event sink into shared input state or a queue: pointer down/up/move/enter/leave/cancel with pointer id and type (mouse, touch, pen), wheel with x/y delta and unit, buttons, modifiers; resize/scale/focus/close.
5. **Keyboard and text** — key down/up with a platform-neutral key identity plus text input codepoints, repeat, modifiers; IME composition/commit events as a later additive extension. Keep the existing key queue ABI, but normalize backend key codes before they reach it.
6. **Clipboard** — UTF-8 set/get or a buffer+free contract; return explicit unavailable/failure codes. Do not require a window handle unless the platform genuinely requires one.
7. **Text measurement and fonts** — measure text with at least family, size, weight, style, and max width; font resource loading/fallback; line height. Decide whether wrapping is shared (using backend measurements) or a backend text-layout operation; either way both backends must implement the same semantics.
8. **Scale and coordinates** — one documented unit system. Recommendation: logical pixels everywhere in shared code and backend calls; the platform contract exposes `scale` as physical pixels per logical pixel and converts at the drawing/presentation boundary only. Windows currently approximates this with `spx()`; Android density and iOS points must be mapped deliberately.
9. **Cursors and pointer capture** — cursor kind set/reset, capability flag for hover platforms, capture/release for drags.
10. **Folder and file pickers** — asynchronous request handed to the platform bridge, result delivered as an event/callback with cancellation and ownership rules. Keep the existing synchronous `hollow_pick_folder` wrapper on Windows for compatibility; new code uses the async contract.
11. **Display information** — per-window display bounds, scale, refresh rate or range, and presentation timing; no hard-coded primary-display assumption.
12. **Image and font resources** — resource handles or (pointer,length) bytes; decode by platform codec or a documented bundled decoder; lifetime/release rules. A path remains only as a desktop/legacy convenience on the compatibility surface.
13. **Diagnostics** — init/draw failure status and a backend log hook so `create_window`/resource failures do not fail silently.

### Rendering contract shape

The shared renderer should own the loop equivalent to today's `render_commands` switch:

- resolve current clip and issue backend clip push/pop;
- dispatch rectangles, gradients, rounded rectangles, lines, circles, text, and images to backend draw calls;
- apply shared logical-to-device policy and defaults (for example, background clear color and default line width);
- let the backend implement only primitive drawing and canvas state.

This keeps the 581 lines of backend-specific command interpretation from multiplying across platforms. It also creates a testable seam: a C test can install a recording fake render backend and assert command order, clipping, scaling, and dropped-command behavior without any OS window.

## 7. Recommended staged plan

The stages below are proposed only. Stage 2 should not begin until this audit is accepted.

### Stage 2 — Contract and Windows adapter (no visual rewrite)

1. Add the four missing declarations to `Core/hollow.h`: `hollow_get_client_width`, `hollow_get_client_height`, `hollow_get_refresh_rate`, `hollow_pick_folder`. Freeze the existing 61 exports as an explicit ABI list.
2. Add `Core/platform/hollow_platform.h` with the internal vtable, event/surface/display/resource descriptors, and capability flags. Keep it independent of Win32/X11/Android/iOS headers.
3. Implement a Windows platform object behind the vtable and make existing `hollow_*` exports thin wrappers. Keep the single-translation-unit build and `windows_compile-dll.ps1` flags until the adapter is proven on Windows.
4. Add a shared render walker in `Core/common` with a Windows drawing-ops implementation. Compare output against the current Windows backend for every command type, clipping, DPI, and text case.
5. Add contract tests with a fake platform and recording renderer; add a symbol-manifest check that compares header declarations, backend exports, and FFI schema.

**Exit gate:** Windows DLL builds with the existing toolchain; all 61 symbols remain exported; a Windows smoke run covers create/close, paint, pointer, keyboard, clipboard, folder picker, DPI change, and refresh rate; no pixel/behavior regression in the reference app.

### Stage 3 — Linux parity through the same seam

1. Port `Core/linux/linux.c` to the contract without rewriting its working X11/Cairo pieces blindly.
2. Complete all 61 exports, keyboard/input queue, clipboard, folder picker, refresh/display info, and all seven render commands.
3. Replace paint-on-every-poll with explicit invalidation/presentation.
4. Add a Linux build script and headless smoke/contract test path. Decide clipboard/picker dependencies explicitly (native X11 selection code versus a toolkit/portal library); do not silently add GTK or similar.
5. Add build/run docs and update the compatibility matrix only after the build and tests actually pass.

**Exit gate:** documented Linux build from a clean environment, full symbol parity, and a smoke run covering create/paint/input/close.

### Stage 4 — Android host spike, then backend

1. **Spike first:** run a minimal TS or JS app on a pinned host runtime inside an Android app, call the flat C ABI, create an Activity surface, and draw one frame. The spike must settle the JS host question and the text/font/image rendering approach before building the full backend.
2. Add `Core/android` with JNI bridge and NDK rendering backend (EGL/OpenGL ES candidate), resource loading from APK assets, touch/text input, clipboard, async picker, display/frame timing, and lifecycle events.
3. Add Gradle/NDK build scripts and a device/emulator smoke test. Keep the C ABI unchanged; JNI functions are a thin adapter.

**Exit gate:** installable APK on a real device/emulator, full required contract passes, background/resume and surface recreation are tested, and the limitations are documented.

### Stage 5 — iOS

1. Reuse the stable contract and shared renderer; add an Xcode project/framework target and Objective-C/Swift bridge.
2. Embed the chosen JS engine and re-implement host services without Bun/Node dependencies.
3. Implement Metal-backed drawing/presentation, touch/text input, pasteboard, document picker, display link, and resource loading.
4. Validate on simulator and device. Only then list iOS as supported.

### Deliverables mapped to stages

| Deliverable | Target stage |
|---|---|
| Architecture audit / dependency map | Stage 1 (this document) |
| `Core/platform/hollow_platform.h` and compatibility facade | Stage 2 |
| Shared command interpreter + fake-backend contract tests | Stage 2 |
| Refactored Windows backend | Stage 2 |
| Completed Linux backend and build script | Stage 3 |
| Android JNI/NDK backend and build scripts | Stage 4 |
| iOS bridge and Xcode build | Stage 5 |
| Compilation docs, compatibility matrix, remaining limitations | maintained with each stage; never claim a target before its exit gate passes |

## 8. Validation baseline for this audit

Run on 2026-12-28 in the cloud workspace:

- `bun --version`: `1.5.0`
- `bun test`: **19 pass, 0 fail, 140 `expect()` calls**
- Native CSS suite compiled from `test/css-native.c` with `gcc -std=c11 -Wall -Wextra -Werror -ICore`: **71 assertions passed**

The C tests exercise the shared CSS engine only. There is no automated test for the platform contract, Windows window/input behavior, Linux backend, clipboard, pickers, image decoding, or mobile hosts. The workspace has no Windows toolchain, Android NDK, Xcode toolchain, or display server, so this audit did not verify a native backend build or run.

## 9. Deferred decisions and risks

These should be settled before or during the named stage, not assumed silently:

1. **JS host on Android** — Bun target versus embedded engine; determines packaging, available Node/Bun APIs, and the bridge implementation (Stage 4 spike).
2. **JS host on iOS** — embeddable engine and language bridge; determines whether common TS modules can run unchanged (Stage 5 spike).
3. **Single-window global ABI versus handles** — keep legacy single-context exports, but decide whether the internal context must support multiple windows/surfaces for Android lifecycle recreation and future desktop multi-window. This affects how far `hollow_core.c` must be refactored.
4. **Threading/ownership** — which thread may call platform ops, pump events, and present; current global state has no synchronization. Android and iOS have strict main-thread/UI-thread rules.
5. **Text semantics** — family/weight/style, fallback fonts, wrapping, alignment, baseline, and line height. Native backends shape differently; layout already depends on native text measurement, so inconsistent metrics alter layout and hit testing.
6. **Image/font decoders** — platform codecs versus bundled libraries; APK assets and app bundles cannot rely on arbitrary filesystem paths.
7. **Linux clipboard/picker dependencies** — native X11 implementation versus a toolkit/portal dependency; this is a new dependency decision, not an implementation detail to hide.
8. **Frame pacing API** — whether `hollow_get_refresh_rate` remains a hint and how frame callbacks/vsync are exposed so 60 Hz devices and high-refresh devices both get consistent pacing, including future smooth scrolling.
9. **Display scale mapping** — logical pixels versus physical pixels on Android density buckets and iOS points; document one rule before adding mobile drawing backends.
10. **Diagnostics and partial failure** — current create/image/picker paths often return a bare `0`; the contract needs a status/log path while legacy wrappers keep their existing return values.

## 10. Limits of this audit

- The cloud workspace cannot access the user's Windows machine, so the existing `hollow.dll` and the Windows-specific behavior were inspected from source, not rebuilt or run here.
- X11/Cairo headers and a display server were not available in the base workspace, so Linux behavior was assessed from source. The Linux implementation is visibly incomplete; compiling it is a Stage 3 task.
- `Core/macos/macos.m` is empty, and no Android/iOS host exists. Any architecture described for those platforms is a plan, not implemented support.
- The attached brief asks for shared layout/framework logic in C; the repository has that logic in TypeScript. This audit treats that as a scope discrepancy to resolve, not as a completed property.
