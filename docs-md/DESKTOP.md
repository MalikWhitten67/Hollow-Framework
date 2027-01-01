# Windows, Linux + macOS desktop build and run

Hollow's desktop runtime is the same TypeScript runtime the Android POC uses,
loaded through Bun FFI from one native library per OS:

| OS | Backend | Output of `bun run build` | Graphics |
| --- | --- | --- | --- |
| Windows | `Core/win32/windows.c` | `dist/HollowDemo.exe` (embeds `Core/build/hollow.dll`) | Win32 GDI / GDI+ |
| Linux | `Core/linux/linux.c` (+ `linux_media.c`) | `dist/HollowDemo` (embeds `Core/build/libhollow-linux-<arch>.so`) | X11 + Cairo (optional GTK 3 + GIO, GStreamer 1.0) |
| macOS | `Core/macos/macos.m` | `dist/HollowDemo` (embeds `Core/build/libhollow-darwin-<arch>.dylib`) | AppKit + CoreGraphics |

The Windows, Linux and Android backends `#include` the shared
`Core/common/hollow_core.c` (commands, input queues, DPI, box-shadow command,
font engine) and `Core/common/hollow_css.c` (CSS). The macOS backend is a
separate translation unit (`Core/macos/macos.m`, MRC, `-fno-objc-arc`) compiled
and linked with those two files; it defines only the platform and media
exports. All four backends export the same 133 `hollow_**` functions declared
in `Core/hollow.h` and requested by `runtime/native-bun.ts` (the newest group
adds the shared right-click queue `hollow_has_right_click` /
`hollow_get_right_click_x` / `hollow_get_right_click_y` /
`hollow_clear_right_click`; earlier groups cover accessibility, async pickers,
appearance events, soft keyboards, the Android Back button, monitors and native
plugin modules; older additions include fonts, window controls, lifecycle
events, drag-and-drop, deep links and clipboard images). They pull in the shared C font engine in `Core/common/hollow_font.c`
(stb_truetype) through `hollow_core.c`.

## 1. Prerequisites

Common: [Bun](https://bun.sh) 1.1 or newer (verified with 1.5.0).

**Windows** — MinGW-w64 GCC, in any one of these forms:

- MSYS2: `pacman -S mingw-w64-x86_64-gcc` (then add `C:\msys64\mingw64\bin` to PATH), or
- WinLibs, or an existing MinGW-w64 install at `%USERPROFILE%\mingw64\bin\gcc.exe`.

`bun run build` looks for the compiler in this order: the `CC` environment
variable, `gcc` on PATH, then
`%USERPROFILE%\mingw64\bin\gcc.exe`, `C:\msys64\mingw64\bin\gcc.exe`,
`C:\msys64\ucrt64\bin\gcc.exe`, `C:\mingw64\bin\gcc.exe`,
`C:\TDM-GCC-64\bin\gcc.exe`.

**macOS** — the Xcode command line tools (`xcode-select --install`), which provide
clang and the Cocoa, CoreGraphics and Foundation frameworks, plus Bun 1.1 or
newer. Build on the Mac with `bun run build` (or `bun run build --platform=darwin`);
the result is `Core/build/libhollow-darwin-<arch>.dylib` and `dist/HollowDemo`.

**Linux** — a C compiler plus the X11, Cairo, GTK 3 and GStreamer 1.0 development headers:

```sh
# Debian / Ubuntu
sudo apt install build-essential libx11-dev libcairo2-dev libgtk-3-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev pkg-config
# Fedora
sudo dnf install gcc libX11-devel cairo-devel gtk3-devel gstreamer1-devel gstreamer1-plugins-base-devel pkgconf-pkg-config
# Arch
sudo pacman -S gcc libx11 cairo gtk3 gstreamer gst-plugins-base pkgconf
```

`bun run build` checks the pkg-config modules `x11`, `cairo`, `gtk+-3.0`,
`gstreamer-1.0` and `gstreamer-app-1.0`. When any are missing on Linux it
auto-installs the packages above with the system package manager (`apt-get`,
`dnf`, `pacman` or `zypper`), prompting for the sudo password in a terminal
or using passwordless sudo when available. It then checks the GStreamer plugin
directory for `libgstisomp4.so`, `libgstsoup.so` and `libgstlibav.so` and
installs the runtime codec packages when they are missing
(`gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly
gstreamer1.0-libav` on Debian/Ubuntu; `gstreamer1-plugins-good
gstreamer1-plugins-bad-free` on Fedora, where `gstreamer1-libav` comes from
RPM Fusion). That runtime step is best-effort: if a package is unavailable the
build still succeeds and prints the install command. Pass `--no-install-deps`
or set `HOLLOW_NO_INSTALL_DEPS=1` to print the install commands instead of
running them. GTK 3 + GIO enable native dialogs and notifications; GStreamer
1.0 enables audio/video playback. Without GTK 3 those parts compile as stubs
that report unavailable; without GStreamer the media functions compile to an
error player that asks for the GStreamer runtime packages.

At run time GStreamer playback needs the GStreamer runtime libraries and the
plugins for the codecs in use; on Debian/Ubuntu install
`libgstreamer1.0-0 gstreamer1.0-plugins-base gstreamer1.0-plugins-good`
(plus `gstreamer1.0-plugins-bad` for adaptive streaming and
`gstreamer1.0-libav` for H.264/AAC and similar formats). When a decoder or
element is missing, `<Audio>`/`<Video>` name the missing plug-in (for example
`Missing GStreamer plug-in: H.264 (High Profile) decoder, MPEG-4 AAC decoder`)
followed by the package install hint. No FFmpeg CLI tools are needed.

## 2. Build and run

From the repository root:

```sh
bun install
bun run build
bun run demo
```

- `bun run build` detects the app from `package.json` (`"hollow": { "entry",
  "name", "appName" }`; here `demo/app.tsx` → `HollowDemo`), compiles the
  backend with gcc or clang into `Core/build/`, and compiles a single-file
  executable into `dist/`: `dist/HollowDemo.exe` on Windows, `dist/HollowDemo`
  on Linux and macOS. `--platform=darwin` builds the macOS dylib and
  executable; `--platform=android` (see `ANDROID-POC.md`) builds the QuickJS
  bundle and APK.
  The native library is embedded in the executable (Bun renames it to a hashed
  asset), so **`dist/HollowDemo(.exe)` is the only file you need to ship** — copy
  it anywhere and run it. On first launch it extracts the library into the
  user's cache directory (`%LOCALAPPDATA%\Hollow\native` on Windows,
  `~/.cache/hollow/native` on Linux), keyed by the library's content hash, so
  a new build never reuses a stale extraction.
- `bun run dev` starts dev mode for the app entry: the window opens and app
  code hot-reloads whenever a project file is saved (see "Dev mode and hot
  reload" below). `bun run dev --entry=src/app.tsx` picks another entry.
- `bun run demo` opens the same demo window (`demo/app.tsx`) directly with Bun
  and the library in `Core/build/` — the quickest way to see `console.log`
  output while developing.

### Standalone apps: `create-hollow-app` and the `hollow` CLI

To build an app outside this repository, scaffold one and run it through the `hollow` bin shipped in `@vaderjs/hollow`:

```sh
bun run create-app ../my-notes     # from this checkout; links this checkout as "file:<relative path>"
cd ../my-notes
bun install
bun run build                      # -> hollow build: compiles Core/build/hollow.dll and dist/MyNotes.exe here
bun run dev                        # -> hollow dev: hot-reload window (F12 inspector, F3 performance HUD)
```

The scaffold writes `package.json` (scripts `dev`, `build`, `build:android`, `typecheck` and the `"hollow"` section), a strict `tsconfig.json` with JSX from `@vaderjs/hollow`, a `src/app.tsx` starter (component library demo plus a two-screen `Router` stack using `RouterLink`, `useParams`, `useRouter().back()` and the history entry counter), `.gitignore` and `README.md`. Options: `--template=starter`, `--name=<pkg-name>` (default from the folder name), `--hollow=<spec>` (default: this checkout as a relative `file:` path, or the GitHub branch when run from an installed package), `--force` for non-empty folders, `--no-install` and `--help`. `hollow create <folder>` (or `bunx create-hollow-app <folder>`) is the installed-CLI form.

`hollow` runs the same `scripts/dev.ts`, `scripts/build.ts` and `scripts/installers.ts` against the app in the current directory (or `--app-root=<dir>`): the C sources, runtime and scripts come from the package, while `dist/`, `build/` and `Core/build/` are written in the app folder. `hollow build:android`, `hollow package`, `hollow create` and `hollow --version` are also available; inside the repository `bun run dev`, `bun run build`, `bun run package` and `bun run create-app` keep working as before.

Run `bun run build` once in a new app before the first `bun run dev`: dev mode does not compile the native library. Verified on Windows from a scaffolded app: `bun install`, `bun run typecheck` (strict), `bun run build` producing `dist/<Name>.exe` and `Core/build/hollow.dll` in the app, and `bun run dev` through `node_modules/.bin/hollow.exe` with a hot-reloaded edit. A scaffolded Linux or Android build has not been run yet.

### Installers and packaging: `hollow package`

`hollow package` (`bun run package` in a checkout or scaffolded app) turns the desktop executable into installers. By default it first rebuilds the executable for the current platform; pass `--skip-build` to package an existing `dist/<Name>[.exe]`.

```sh
hollow package                                              # all formats for this OS/arch
hollow package --format=nsis                                # Windows: NSIS setup .exe
hollow package --target=win32 --format=all --arch=x64
hollow package --target=linux --format=deb,appimage
hollow package --skip-build                                 # reuse dist/<Name>[.exe]
hollow package --no-install-tools                           # stage definitions only; skip tool installation
```

Options: `--target=win32|linux|all` (default: this host's target), `--format=nsis|msi|deb|appimage|all` (comma-separated, default: every format for each target), `--arch=x64|arm64` (default: host arch), `--skip-build`, `--no-install-tools` (`HOLLOW_NO_INSTALL_TOOLS=1` does the same), `--install-tools` (still accepted; also accepts the WiX EULA), `--app-root=<dir>`, `--name=<name>`, `--version=<v>` and `--help`.

| Target | Format | Definition under `build/installers/` | Artifact in `dist/` | External tool |
| --- | --- | --- | --- | --- |
| Windows | `nsis` | `windows/nsis/<Name>.nsi` — per-user install in `%LOCALAPPDATA%\Programs\<Name>`, Start Menu and Desktop shortcuts, uninstaller and Add/Remove Programs entries | `<Name>-<version>-setup.exe` | `makensis` (NSIS 3) |
| Windows | `msi` | `windows/msi/<Name>.wxs` — WiX v4 per-user MSI with deterministic UpgradeCode/component GUIDs and a Start Menu shortcut | `<Name>-<version>-<arch>.msi` | `wix` (WiX v4+, e.g. `dotnet tool install --global wix`) |
| Linux | `deb` | `linux/deb/<package>_<version>_<arch>/` with `DEBIAN/control` (GTK 3/GStreamer `Depends`, codec `Recommends`), `usr/bin/<Name>`, `.desktop` entry and `usr/share/pixmaps/<package>.png` | `<package>_<version>_<arch>.deb` | `dpkg-deb` (`--root-owner-group`) |
| Linux | `appimage` | `linux/appimage/<Name>.AppDir` with `AppRun`, `usr/bin/<Name>`, `.desktop` entry, root PNG icon and, on a Linux host with GStreamer, `usr/lib/hollow-gstreamer/` | `<Name>-<version>-<arch>.AppImage` | `appimagetool` (FUSE, or `APPIMAGE_EXTRACT_AND_RUN=1`) |

Metadata comes from `package.json` `"hollow"` (`name`, `appName`, `version`, `description`, `publisher`, `copyright`, `homepage`, `icon`) with `package.json` fallbacks; `--name` and `--version` override it. Windows uses a `.ico` icon (auto-detected at `assets/icon.ico`, `icon.ico`, `build/icon.ico`, `resources/icon.ico`, `assets/app.ico`, `app.ico`); Linux uses a `.png` (`assets/icon.png`, `icon.png`, `build/icon.png`, `resources/icon.png`, ...) and generates a 256x256 fallback PNG when none is found. Missing tools are installed automatically before packaging: NSIS through winget/choco/scoop, the .NET SDK and `wix` through `dotnet tool install --global wix`, `dpkg-deb` through the system package manager (using `sudo -n`, so run as root or have passwordless sudo), and appimagetool downloaded from the AppImage GitHub release into `~/.local/bin`. Pass `--no-install-tools` (or set `HOLLOW_NO_INSTALL_TOOLS=1`) to skip automatic installation. If an automatic install does not succeed or is disabled, the definition/staging tree is still written, the exact finishing command and manual install steps are printed, and the command exits non-zero; per-format failures warn and continue with the remaining formats. The manual steps are `winget install NSIS.NSIS`, `choco install nsis`/`scoop install nsis`, the .NET SDK plus `dotnet tool install --global wix`, `apt-get install dpkg-dev`/`dnf install dpkg`/`pacman -S dpkg`, or the appimagetool download to `~/.local/bin`. `--install-tools` is still accepted and additionally runs `wix eula accept wix7` for WiX v7+, which accepts the Open Source Maintenance Fee EULA on your behalf (only use the flag if you agree to it); without it, a WiX EULA failure prints that command for you to run once yourself. `build/` is gitignored and can be deleted once `dist/` holds the installers. The executable must be built on its target platform (the Linux backend needs gcc/X11/Cairo on Linux), while the installer definitions and staging trees are generated on any host. On drives whose folder permissions are too open for `dpkg-deb` (such as WSL's `/mnt/c`, where DrvFs reports 0777), `buildDeb` copies the staged tree to a temporary folder, normalises directory/file permissions (0755/0644/0755 for `usr/bin`) and builds the `.deb` there before copying it to `dist/`; `build/` keeps the staged tree and the temporary folder is removed.

Linux installers carry the media stack so an installed app plays audio and video without extra manual steps. The `.deb` writes `Depends: libx11-6, libcairo2, libgtk-3-0, libgstreamer1.0-0, libgstreamer-plugins-base1.0-0, gstreamer1.0-plugins-base, gstreamer1.0-plugins-good` and `Recommends: gstreamer1.0-plugins-bad, gstreamer1.0-plugins-ugly, gstreamer1.0-libav` in `DEBIAN/control`; apt installs Recommends by default, so a normal install adds H.264/AAC decoding without making the package fail on repositories that lack those codec packages. When packaging runs on Linux with a GStreamer 1.0 runtime installed, the AppDir also gets `usr/lib/hollow-gstreamer/`: a curated plugin set (core elements, playback, app, auto-detect, audio/video conversion and scaling, parsers, MP4/Matroska/OGG/MP3/WAV/Vorbis/Theora/Opus/VPX/FLAC, Soup HTTP, libav, PulseAudio/ALSA/OSS), `libgstreamer-1.0`/`libgstapp-1.0`, the `gst-plugin-scanner`, and the plugins' non-system codec/audio/network library dependencies (found with `ldd`) flattened into `usr/lib/hollow-gstreamer/lib/`. Desktop libraries (glibc/compiler runtime, X11/GL/Wayland, GTK 3, cairo/fonts, glib, D-Bus, zlib/bz2/lzma/zstd and similar) still come from the host. `AppRun` exports `LD_LIBRARY_PATH`, `GST_PLUGIN_SYSTEM_PATH_1_0`, `GST_PLUGIN_SCANNER` and a per-app `GST_REGISTRY_1_0` under `${XDG_CACHE_HOME:-$HOME/.cache}` only when the bundle directory exists, so an AppImage staged without GStreamer falls back to the system runtime. Plugins missing on the packaging host (for example `libgstlibav.so` without `gstreamer1.0-libav`) are listed in a packaging note, and plugins with unresolved `ldd` dependencies are skipped with a warning.

### Dev mode and hot reload

```sh
bun run dev                        # entry from "hollow".entry in package.json
bun run dev --entry=src/app.tsx    # or an explicit entry
hollow dev                         # same runner through the CLI (scaffolded apps call this via "bun run dev")
```

What happens:

1. `scripts/dev.ts` registers the Bun host, then bundles the app entry with
   `Bun.build` into `build/dev/app-<n>.mjs` (gitignored). `@vaderjs/hollow`,
   `@runtime/*` and every module under `runtime/` stay external, so the
   bundle imports the same hooks, renderer and refs modules the runner uses.
2. The bundle is imported. Its top-level `launchApp(root, options)` call is
   intercepted (it does not open a second window); the runner creates the
   window itself from the captured root and options and starts the event loop.
3. Every project directory (except `build/`, `dist/`, `node_modules/`,
   `.git/`, `Core/`, cache folders) is watched with `fs.watch`. Saving a
   source file (or creating one; new directories are picked up) debounces for
   60 ms, rebuilds the bundle, imports it under a new name and calls
   `window.reload(root)`:
   - the new root is rendered immediately into the same native window;
   - component state starts fresh, host refs are re-attached, and the previous
     tree's `useEffect` cleanups run on commit;
   - the window, its size, the window scroll position and inner scroll
     container positions are kept.
4. If the new `launchApp` options differ (width, height, padding, scrollbar,
   stylesheets, inspector, devtools), the old window is closed and a new one
   opens with the new options. Option changes take effect on the reload that
   introduces them.
5. If the build or import fails, the error is printed to the terminal and
   painted in the window's error overlay; the watcher keeps running and the
   next successful save replaces the overlay with the new UI.

Dev windows also turn on the debugging tools (pass `inspector: false` or
`devtools: false` in `launchApp` options to opt out):

- **F12 — component and layout inspector.** Hover highlights the component or
  host node under the mouse; click pins it and opens a details panel in the
  top-right corner with the component chain, tag, rects, styles, props and
  hook state. Esc closes it. Input is swallowed while it is open.
- **F3 — debug HUD.** A non-modal bottom-left panel with frame timings
  (render/layout/paint/total, average and max over the last 120 frames),
  paint command and host node counts, component render counts and the latest
  diagnostics (duplicate keys, invalid paint text, caught boundary errors and
  uncaught render errors). Clicks and keys still reach the app.

Stats and diagnostics are also available to code and tests through
`@vaderjs/hollow`: `inspectTree()`, `formatInspectorTree()`,
`getDevToolsStats()`, `getComponentRenderCounts()`, `getDiagnostics()`,
`reportDiagnostic()`, `formatDevToolsReport()` and `resetDevTools()`.
Runtime files (`runtime/**`) are not hot-swapped, so restart dev mode after
changing them.

Closing the window or pressing Ctrl+C ends the session and deletes
`build/dev/`.

Limits: only app code is hot-swapped. Files under `runtime/` are external to
the bundle, so edits there need a restart of `bun run dev`; the C backend is
never rebuilt by dev mode (run `bun run build` for that). Dev mode is
Bun-only and not part of Android/QuickJS builds.

### Windows: no console window in production

`dist/HollowDemo.exe` is built as a Windows GUI executable, so double-clicking
it opens only the Hollow window — no black Command Prompt behind it. This uses
Bun's `--windows-hide-console` flag; the build script also checks the PE
header after compiling and sets the subsystem to GUI (`2`) itself if an older
Bun ignored the flag (the same thing `editbin /SUBSYSTEM:WINDOWS` does).

The catch: a GUI-subsystem app has no attached console, so `console.log` and
`console.error` output is discarded. When debugging, build with a console:

```sh
bun run build --console      # dist\HollowDemo.exe keeps its console window + output
```

and use `bun run build` (no flag) for the production build.

#### Crash log: when the window never appears

Because there is no console, a startup failure used to be invisible. The
generated build entry now imports `runtime/crash-log.ts` before your app, so
uncaught exceptions (including ones thrown while the app's modules are still
loading) and unhandled promise rejections are written to a log file and then
the app exits with code 1:

| Platform | Log file |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Hollow\logs\<App>.log` |
| macOS | `~/Library/Logs/Hollow/<App>.log` |
| Linux | `$XDG_STATE_HOME/hollow/logs/<App>.log` (default `~/.local/state/...`) |

`<App>` is the executable name without `.exe`, e.g. `HollowDemo.log`. Set
`HOLLOW_LOG_FILE` to write somewhere else. A log over 256 KB is rotated to
`<file>.1` on the next crash, and a healthy run writes nothing.

So if `HollowDemo.exe` closes immediately or never shows a window, open
`%LOCALAPPDATA%\Hollow\logs\HollowDemo.log` — it contains the time, the
platform, the error and its stack. The same message also goes to stderr, which
is visible when you start the exe from a terminal or build with `--console`.
Apps can call `installCrashLog({ appName, version, logFile })` from
`runtime/crash-log.ts` themselves to override the defaults or pass
`exitOnError: false` to log without exiting.

#### Windows exe icon, version and details

On Windows, `bun run build` fills in the exe's Properties dialog (product name,
file description, version, company, copyright) and its Explorer/taskbar icon:

- **Product name** — `hollow.appName`.
- **Version** — `hollow.version`, else `package.json` `version`, padded to four
  numbers: `1.2.3` → `1.2.3.0`, `1.2.3-beta.1` → `1.2.3.0`.
- **Description** — `hollow.description`, else `package.json` `description`.
- **Company** — `hollow.publisher`, else `package.json` `author` (email/url
  stripped).
- **Copyright** — `hollow.copyright`.
- **Icon** — `hollow.icon`, else the first of `assets/icon.ico`, `icon.ico`,
  `build/icon.ico`, `resources/icon.ico`, `assets/app.ico`, `app.ico`. It must
  be a real `.ico`; convert a PNG with
  `magick icon.png -define icon:auto-resize=256,128,64,48,32,16 icon.ico`.

Everything can also be overridden per build: `--windows-icon=<file.ico>`,
`--windows-title=<text>`, `--windows-description=<text>`,
`--windows-version=<a.b.c.d>`, `--windows-publisher=<text>`,
`--windows-copyright=<text>`.

These flags come from Bun, and **Bun 1.5 only accepts them when compiling on
Windows itself**. A cross-build from Linux (`bun run build --platform=win32`)
still works but keeps Bun's default icon and metadata and prints a note saying
so; run `bun run build` on Windows to get your icon and version info embedded.
A missing icon file or a non-`.ico` icon stops a Windows build with a message
showing how to fix it.

### Smaller executables: `--aot` and `--trim`

By default the executable embeds the Bun runtime with its JIT and JavaScript
interpreter, which is why it is about 154 MB even though the Hollow app is a
few hundred lines. Bun's experimental AOT compiler (`bun compile`, i.e.
`bun build --compile --aot`) compiles the TypeScript to machine code at build
time instead, so no JIT is shipped:

```sh
bun run build --aot           # about 76 MB on Linux x64; no JIT, faster start
bun run build --aot --trim    # about 50 MB: also drops Bun/Node APIs the app never calls
```

Measured here with Bun 1.5.0 on Linux x64:

| Build | Size | Notes |
| --- | --- | --- |
| `bun run build` | 154 MB | JIT, cross-compiles, builds in ~2 s |
| `bun run build --aot` | 76 MB | AOT, type-checks the app first, builds in ~3 s |
| `bun run build --aot --trim` | 50–52 MB | AOT + trim; trim keeps the APIs FFI/embedded-file loading needs |

Both AOT variants were run from an unrelated directory with a fresh home
directory: the embedded library was extracted and the window loop ran for the
full smoke test, same as the JIT build.

Limits worth knowing before choosing AOT:

- **It cannot cross-compile.** `--platform=win32 --aot` on Linux is refused;
  `bun run build --aot` builds for the machine it runs on. Run it on Windows to
  get an AOT `HollowDemo.exe`.
- It is marked experimental by Bun. Untyped hot code can run slower than
  under the JIT; Hollow's hot path is mostly native C through FFI, so the
  difference should be small. `bun run scripts/build.ts --aot` prints nothing
  extra, but `bun build --compile --aot --explain` lists the slowest spots
  (currently `runtime/cursor.ts` and `runtime/events.ts` arithmetic).
- Type errors stop an AOT build, whereas the JIT build strips types without
  checking them.
- `--aot` also disables `bunfig.toml`/`.env` autoloading, which is what a GUI
  app wants anyway.

`--aot` is opt-in so the default build stays on the stable, cross-compilable
path; switch the default in `scripts/build.ts` if you prefer AOT.

Other things to run:

- `bun run examples/atelier/main.ts` — the full Atelier storefront (1260×800); `examples/notes/main.ts` and `examples/dashboard/main.ts` open the two smaller gallery examples.
- `bun run test:all` — typecheck plus the 19 unit tests. These use a stub
  backend and do not need the native library.
- `HOLLOW_LIB=/path/to/library bun run demo` — load a specific library file.

### What the build runs

Windows:

```sh
gcc -shared -O2 -std=gnu11 -static-libgcc Core/win32/windows.c \
  -o Core/build/hollow.dll \
  -lgdiplus -lgdi32 -luser32 -lmsimg32 -lshell32 -lole32 -lm
```

`-static-libgcc` keeps the DLL free of a `libgcc_s_*.dll` dependency. The
resulting DLL imports only `GDI32`, `KERNEL32`, `MSIMG32`, `SHELL32`, `USER32`
and `msvcrt` (GDI+ is loaded dynamically by `windows.c`).

Linux:

```sh
gcc -shared -fPIC -O2 -std=gnu11 -Wall -Wextra \
  -DHOLLOW_HAVE_GTK3 -DHOLLOW_HAVE_GSTREAMER \
  $(pkg-config --cflags x11 cairo gtk+-3.0 gstreamer-1.0 gstreamer-app-1.0) \
  Core/linux/linux.c -o Core/build/libhollow-linux-x86_64.so \
  $(pkg-config --libs x11 cairo gtk+-3.0 gstreamer-1.0 gstreamer-app-1.0) -lm
```

The X11/Cairo flags come from `pkg-config --cflags x11 cairo` and
`pkg-config --libs x11 cairo`; if pkg-config is not installed the script falls
back to `-lX11 -lcairo`. When `pkg-config --cflags gtk+-3.0` and
`--libs gtk+-3.0` succeed, the build adds `-DHOLLOW_HAVE_GTK3` and the GTK 3
flags (which also pull in GIO/GLib); otherwise those parts compile as stubs and
`bun run build` prints a note about installing `libgtk-3-dev` / `gtk3-devel`.
Likewise `pkg-config gstreamer-1.0 gstreamer-app-1.0` adds
`-DHOLLOW_HAVE_GSTREAMER` and the GStreamer flags; without them Linux media
playback compiles to an error player and the build prints a note about
installing `libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev` /
`gstreamer1-devel gstreamer1-plugins-base-devel`. Missing dev packages and
missing GStreamer runtime codec plugins are auto-installed before the compile
is attempted unless `--no-install-deps` or `HOLLOW_NO_INSTALL_DEPS=1` is set.
On arm64 Linux the output name is `libhollow-linux-aarch64.so`.

## 3. What each backend supports

| Feature | Windows | Linux |
| --- | --- | --- |
| Window, DPI scale | Yes, DPI detected | Yes, scale fixed at 1.0 |
| Shapes, gradients, rounded rects, images, text | Yes | Yes |
| Mouse click, wheel scroll, drag, hover | Yes | Yes |
| Keyboard: keydown/keyup, modifiers, auto-repeat | Yes (Win32 virtual-key codes) | Yes — X11 keys are translated to the same virtual-key codes |
| Text input: letters, digits, punctuation, Unicode | Yes | Yes — XIM + `Xutf8LookupString`, falling back to `XLookupString` without an input method |
| Clipboard | System clipboard | X11 `CLIPBOARD` selection (UTF-8); the app serves its copied text while its event loop runs |
| Folder picker | Native Windows `IFileOpenDialog` (folder mode) | Native GTK 3 `GtkFileChooserDialog` in folder mode (`gtk_file_chooser_select_folder`); returns 0 when GTK 3 is unavailable, there is no display, or the dialog is cancelled |
| Open / save file dialogs | `IFileOpenDialog` / `IFileSaveDialog` with title, default name and typed filters | Native GTK 3 `GtkFileChooserDialog` with title, default name (save), overwrite confirmation and typed filters; returns 0 / `null` when GTK 3 is unavailable, there is no display, or the dialog is cancelled |
| Notifications | `Shell_NotifyIconW` balloon / system toast | `org.freedesktop.Notifications.Notify` on the D-Bus session bus; returns 0 without a session bus or notification service |
| Audio and video | Media Foundation (`Core/win32/windows_media.c`); audio through the OS mixer, video frames drawn natively (silent) | GStreamer 1.0 (`Core/linux/linux_media.c`, built with `-DHOLLOW_HAVE_GSTREAMER`): `playbin` + `appsink` video frames drawn with Cairo, audio through the default sink (videos keep their audio track); without GStreamer dev headers the player reports an install hint |
| System tray | `Shell_NotifyIconW` icon with click, right-click, double-click and notification-click events | XEmbed icon docked with the `_NET_SYSTEM_TRAY_S<screen>` manager (returns 0 without a running tray manager); click, double-click and right-click events |
| Refresh rate | Detected per display | 60 Hz fallback |
| Drawing | GDI / GDI+, dirty-rect invalidation | Cairo double buffer, one `XPutImage` blit per poll tick |

Text controls (`TextInput`, `TextArea`) work on both desktops, including
selection, undo/redo, word navigation and the clipboard shortcuts
(`Ctrl+C` / `Ctrl+V` / `Ctrl+X`).

Notes on the Linux clipboard, dialogs and notifications:

- X11 has no clipboard storage: the app that copied keeps the text and answers
  requests from other apps. Hollow keeps copied text in memory and answers
  `TARGETS`, `UTF8_STRING`, `TEXT`, `text/plain`, `text/plain;charset=utf-8` and
  `STRING` from a hidden 1x1 window while `hollow_poll_events` runs. Copying
  from Hollow to another app therefore needs the app's event loop to be
  running (it always is between frames); the text is gone when the app exits,
  which is normal X11 behaviour.
- Pasting into Hollow asks the current owner for `UTF8_STRING` (falling back to
  `STRING`, converted from Latin-1) and waits up to one second for the reply;
  input events that arrive meanwhile are put back in the queue.
- Open, save and folder dialogs are native GTK 3 windows
  (`gtk_file_chooser_dialog_new` + `gtk_dialog_run`), with no `zenity`,
  `kdialog`, `yad`, `matedialog` or `qarma` helper binaries. GTK is initialised
  lazily once with `gtk_init_check`; if there is no display the functions return
  0 (and clear the path buffer) immediately. The dialog is modal, blocks the
  calling JS frame until a choice or cancel, and is attached as an X11 transient
  for the Hollow window when both are X11 windows.
- Dialog filters use the same `"Label|*.ext;*.ext|Label2|*.*"` ABI string as
  Windows. Each pair becomes a `GtkFileFilter`; `*.*` is mapped to `*`, empty
  or invalid filters fall back to an `All files` filter, and save dialogs set
  the default file name with `gtk_file_chooser_set_current_name` plus overwrite
  confirmation.
- Notifications call `org.freedesktop.Notifications.Notify` on the D-Bus session
  bus through GIO (`g_bus_get_sync` + `g_dbus_connection_call_sync`, app name
  `Hollow`, replaces id 0, no icon/actions/hints, default timeout). A
  notification daemon must be running: a missing session bus or service, or any
  D-Bus error, makes `hollow_notify` return 0. The five-second D-Bus timeout
  bounds the wait.
- Audio and video are played in-process with GStreamer 1.0 (`linux_media.c`),
  with no `ffmpeg`, `ffprobe` or `ffplay` binaries. Each player is a
  `playbin` pipeline: audio goes to the default `autoaudiosink`; video goes
  to a `videoconvert` → `appsink` bin that delivers tightly packed BGRA (or
  RGBA on big-endian) frames, which Cairo draws in `render_frame()`. Video
  players keep their audio track, so `<Video>` is not silent on Linux (unlike
  Windows).
- The pipeline is driven from the JS thread: `hollow_media_play`/`pause`/
  `stop`/`seek` change state and request a flush seek when needed, and
  `hollow_poll_events` polls the GStreamer bus non-blockingly on every tick
  before rendering. The status JSON matches the Windows engine
  (`state`, `position`, `duration`, `volume`, `muted`, `loop`,
  `videoWidth`, `videoHeight`, `frame`, optional `error`).
- If the Linux library was compiled without GStreamer, or `playbin`/the
  video plugins cannot be created, `hollow_media_create` still returns a
  player id whose status is `state: "error"` with an install hint
  (Debian/Ubuntu: `libgstreamer1.0-0 gstreamer1.0-plugins-base
  gstreamer1.0-plugins-good`; Fedora: `gstreamer1 gstreamer1-plugins-base
  gstreamer1-plugins-good`), and invalid sources report the GStreamer error
  message.
- The system tray is an XEmbed client (`hollow_tray_show`): it finds the
  `_NET_SYSTEM_TRAY_S<screen>` selection owner, sends a dock request and an
  embedded window that forwards button releases into the tray event queue. A
  missing tray manager (for example a bare Xvfb session) makes `showTrayIcon`
  resolve `false`. The tooltip becomes the window name; custom icon files are
  not loaded yet. `hideTrayIcon` destroys the icon window.
- The refresh rate is still a fixed 60 Hz and the DPI scale a fixed 1.0 on
  Linux.

Notes on the Windows file dialogs, notifications and tray:

- `hollow_open_file_dialog`, `hollow_save_file_dialog` and `hollow_pick_folder`
  share one `IFileDialog` path: COM is initialised per call with
  `CoInitializeEx(COINIT_APARTMENTTHREADED)`, the dialog is created with
  `CoCreateInstance`, shown modal to the Hollow window, and the chosen path is
  read from `IShellItem::GetDisplayName(SIGDN_FILESYSPATH)`. The dialog runs
  its own modal message loop, so the window keeps painting while it is open;
  the JS call itself blocks until the user picks a file or cancels.
- Filters use the ABI string `"Label|*.ext;*.ext|Label2|*.*"` (the JS helper
  serialises `{ name, extensions }` entries). An empty filter list lets the
  dialog show all files.
- The tray icon is registered with `Shell_NotifyIconW` against the Hollow
  window handle (`uID = 1`). Custom `.ico` files are loaded with
  `LoadImageW`; a missing or unreadable file falls back to the stock
  application icon. Left click, right click, double click (the trailing
  button-up after a double click is suppressed) and notification clicks are
  queued in a 32-entry ring buffer and drained by `hollow_tray_get_event`.
- Notifications attach a balloon/toast to the tray icon when it is visible, or
  to a hidden temporary icon (`NIS_HIDDEN`, `uID = 2`) that is deleted after
  about 20 seconds or when the window is destroyed. Whether the toast is
  actually displayed follows Windows notification settings and Focus Assist;
  `hollow_notify` returns non-zero once Windows accepted it.
- Tray and notification icons are removed in `WM_DESTROY`, so closing the
  window cleans them up. The Windows build links `-lole32` and `-luuid` for
  the COM dialog GUIDs/interfaces.
- Android exports the dialog, folder-picker, notification and tray symbols as
  stubs that return 0/none; Linux exports them as stubs too when built without
  GTK 3. Cross-platform apps should check the host platform first.

Notes on the macOS backend (`Core/macos/macos.m`):

- Windows are AppKit `NSWindow`s with a flipped `HollowView` that replays the
  C core's saved paint-command snapshot through CoreGraphics on each redraw.
  `hollow_poll_events` pumps the AppKit run loop, snapshots commands, saves
  window state and redraws the active record. Multiple windows, window
  controls (title, size, position, center, min/max size, maximize, minimize,
  restore), fullscreen and file drop use the same ABI as the other backends.
- Input: mouse clicks, drag, move, wheel scroll and hover are converted to the
  same device-pixel coordinates and encoded events as Windows; Apple hardware
  keycodes map to Windows virtual-key codes and `flagsChanged:` emits
  per-changed-bit keydown/keyup for Shift, Control, Option (Alt) and Command
  (Meta). Text arrives as Unicode code points. The clipboard is the general
  pasteboard (text and RGBA images); the theme comes from
  `AppleInterfaceStyle` and changes are pushed through
  `hollow_platform_push_appearance`; monitors come from `NSScreen`.
- Native panels (`NSOpenPanel` / `NSSavePanel`) back open/save/folder dialogs
  and the async picker queue; notifications use `NSUserNotification`; the tray
  icon is an `NSStatusItem` in the system status bar with click, double-click
  and right-click events; native plugin modules load with `dlopen` and call
  `hollow_plugin_invoke`. Media reports unsupported (no AVFoundation engine).
- This backend was written and inspected but not compiled or run on a Mac in
  this environment. CI's `native-macos-build` job compiles the dylib on
  `macos-latest` and checks all 133 exports; real windowing, rendering, input
  and native dialogs still need a run on macOS.

### Runtime features on desktop (shared runtime, not backend-specific)

- **`memo(Component, compare?)`** — skips re-rendering a component when its
  props are shallow-equal (`Object.is` per key, or `compare(previous, next)`
  returns true). A memoized component still re-renders when its own
  `useState`/`useReducer` state changes. If a memoized render throws, the
  component is marked dirty so the next pass retries instead of reusing output
  from before the failure.
- **`<ErrorBoundary fallback onError onReset />`** — catches errors thrown while
  rendering descendants and paints fallback content (a child tree, or a
  `(error, reset) => ...` render function) instead, so siblings and the rest of
  the app keep running. The failed subtree's instances are unmounted (effects
  cleaned up, state discarded), `onError(error)` is called once per failure
  episode, and `reset()` clears the error so the children mount fresh on the
  next render. A boundary does not catch errors from its own fallback, nor
  effect or input-handler errors (those still reach the window overlay).
  Nested boundaries catch innermost first.
- **Effect cleanup guarantees** — a `useEffect` cleanup runs before the
  effect reruns when its dependencies change and once on unmount. A render pass
  that throws never runs its queued effects, and the previously committed
  effects of a failed ErrorBoundary subtree or a suspended Suspense subtree are
  cleaned up; an uncaught render failure runs unmounted components' cleanups
  before painting the error overlay. Cleanups only run for effects that
  actually ran, each cleanup runs once, and if a cleanup or effect throws the
  remaining cleanups and effects still run before the first error is rethrown.
- **Split panes** — `SplitPane` renders a `primary` and a `secondary` pane with a
  draggable handle between them (`id="<id>-primary"`, `"<id>-handle"`,
  `"<id>-secondary"`; a generated `hollow-...` prefix when no `id` is given).
  `direction` is `"horizontal"` (default, panes side by side) or `"vertical"`
  (stacked). The primary pane's size is controlled with `size` or uncontrolled
  with `defaultSize` (default 240) and always stays within `minSize` (default
  80), an optional `maxSize`, and the container size minus the handle and
  `minSecondarySize` (default 80); `onResize(size)` fires with each clamped
  change. Drag the handle with the mouse or focus it and press the axis arrow
  keys (`keyboardStep`, default 16; Shift steps 4x; Home/End jump to the
  limits). `handleSize` (default 6), `disabled`, `primaryStyle`,
  `secondaryStyle`, `handleStyle`, `style` and `handleLabel` customize it. The
  handle is a focusable `role="separator"` with `aria-orientation`,
  `aria-valuenow`/`aria-valuemin`/`aria-valuemax` and `aria-disabled`, shows
  the border token at rest, the muted foreground on hover and the primary token
  while focused or dragging. Nest `SplitPane`s for three or more resizable
  regions. `onMouseDown`/`onMouseMove` handlers receive the pointer's absolute
  window coordinates as their third and fourth arguments after the local `x`/`y`.
- **Router** — `Router` takes a `routes` map of screen components (each receiving
  `{ name, params }`), an optional `initial`/`initialParams` entry (default: the
  first route; unknown names warn and fall back) and `onChange(location, history)`.
  Each push gets its own keyed screen instance. Inside it, `useRouter()` returns
  the active `location`/`name`/`params`, a `history` snapshot, `canGoBack`/
  `canGoForward`, `hasRoute()`, `navigate(name, params?, { replace })`,
  `replace()`, `back()`, `forward()`, `go(delta)` and `reset()`; `useRoute()` and
  `useParams()` read the active entry. Pushing after going back drops the forward
  entries, `go` clamps to the stack, and every successful transition fires
  `onChange`. Unknown routes and missing components leave the stack alone and
  report a `router` diagnostic; `fallback` paints when no routes are registered
  or the active component is missing. Visited screens stay mounted but hidden
  (`display: none`, skipped by layout and focus) so their state survives
  navigation unless `keepMounted={false}`. `RouterLink` (`to`, `params`,
  `replace`, `disabled`, `activeStyle`) is a focusable `role="link"` that
  navigates on click, Enter or Space and sets `aria-current="page"` while its
  route is active. Define route components outside render so their identity, and
  with it their state, stays stable.
- **Transforms** — `transform` and `transform-origin` are paint-stage operations:
  pass them in inline `style` (for example
  `style={{ transform: "rotate(12deg) scale(1.1)", transformOrigin: "center" }}`)
  or in a CSS class. `transform` accepts `translate`/`translateX`/`translateY`
  (px or % of the node box), `scale`/`scaleX`/`scaleY`, `rotate`
  (deg/grad/rad/turn), `skew`/`skewX`/`skewY`, `matrix(a,b,c,d,e,f)` and `none`,
  or an `{ a, b, c, d, e, f }` matrix; `transform-origin` accepts keywords, px
  and % (default centre). Transforms compose with ancestors so children move
  with their parent, and floating overlays inherit ancestor transforms. Layout
  and hit testing ignore transforms (a click still targets the untransformed
  box). Windows draws transformed rects, rounded rects, gradients, text and
  plain images through GDI+ world transforms; Linux applies a Cairo matrix per
  command; Android uses an inverse-mapped software rasterizer (images are not
  transformed there, and Windows skips raw-DIB images under a transform). A
  rotated clipping container clips children to the transformed bounding box,
  and an unparseable value is ignored with one `paint` diagnostic per distinct
  value.
- **Rounded clipping** — an `img` node's `borderRadius` clips the image (for
  example `<Image src={logo} style={{ borderRadius: 16 }} />`): it paints
  through a temporary rounded clip that is intersected with any surrounding
  clip and restored afterwards. A container with `overflow: "hidden"`,
  `"auto"` or `"scroll"` also clips its children (rectangles, gradients, text
  and images) to its rounded corners. Nested rounded clips intersect and keep
  the smaller radius, clamped to half the shorter side. Windows clips with a
  GDI rounded region, Linux with a Cairo rounded path, and Android with 1px
  antialiased coverage in the software rasterizer. Transformed containers clip
  children to the transformed bounding box with a radius scaled by the
  transform (an approximation for rotations); transformed images skip their
  own rounded clip because clip regions remain axis-aligned.
- **Table and grid primitives** — `TableHead` and `TableCell` accept a fixed
  `width` in pixels, `width="auto"` (also `flex="none"`) to hug their content,
  or a numeric `flex` weight, plus `minWidth`, `maxWidth` and `align`. Flexible
  columns start from a zero basis so header and body cells with the same sizing
  split the row identically even when their text differs; content-sized columns
  measure their own text and padding. `TableRow` accepts `selected` (muted
  background and `aria-selected`), `disabled` and `onClick`, and an interactive
  row is focusable and activates on click, Enter or Space. `DataTable` renders
  aligned header and body cells from `columns`, `rows` and `rowKey` (a column
  without `cell` renders `row[column.key]`), with optional caption and empty
  state. Selection modes are `"none"`, `"single"` and `"multiple"` (the default
  when any selection prop is passed): `multiple` adds per-row checkboxes and a
  select-all checkbox that shows a mixed state for partial selection; selection
  is controlled with `selectedKeys` plus `onSelectionChange(keys)` or
  uncontrolled with `defaultSelectedKeys`, and `isRowDisabled` rows cannot be
  selected, clicked or included in select-all. Row clicks toggle selection and
  then call `onRowClick`. `DataGrid` is an alias for `DataTable`, and `Checkbox`
  accepts `indeterminate` (`aria-checked="mixed"`, toggling reports `true`).
- **Refs and imperative handles** — host elements accept `ref` as a callback
  `(handle | null) => void` or a `{ current }` object and receive a
  `HollowNodeHandle` (`type`, `id`, `path`, live `rect`, `focus()`, `blur()`,
  `isFocused()`). Refs attach after layout in the commit phase and detach with
  `null` (or clear `.current`) when the element unmounts or its ref changes;
  handles are reused while the element stays at the same render path.
  `forwardRef()` passes a ref to a function component as its second render
  argument, and `useImperativeHandle(ref, create, deps?)` exposes a custom
  handle that is created after layout before effects, recreated when its deps or
  ref change, and detached on unmount. Built-in `Button`, `Checkbox`,
  `Switch`, `Select` and `Slider` forward host handles;
  `TextInput`/`TextArea` add `selectAll()`, `setSelection(start, end?)`,
  `getSelection()` and `clear()`; `ScrollView` and `VirtualizedList` accept
  `ref` (the same handle as `scrollRef`) with `scrollTo`, `scrollBy` and
  `getScrollOffset`.
- **Error overlay** — when rendering, an effect or an input handler throws, the
  window paints a red error screen (`Hollow runtime error`, the message, then
  the stack) instead of going blank, and the error is logged once per distinct
  failure. The next successful render clears the overlay. It uses only rect and
  text paint commands, so it works on the Android software renderer too.
- **`<Image src width height alt style />`** — draws a picture stretched into a
  box (default 160x120). Sources on Windows and Linux:
  - bundled asset: `import logo from "./logo.png" with { type: "file" }`. Inside
    a compiled exe the path is `/$bunfs/...`; the Bun host copies the bytes to
    `<tmpdir>/hollow-image-cache/<hash>-<len>.<ext>` once per process.
  - local file: absolute path, `file://` URL, or a path relative to the working
    directory; passed straight to the native renderer.
  - remote URL (`http(s)://`): fetched by the Bun host (20 s timeout, must be
    an `image/*` response, max 20 MB), cached on disk, then the window
    re-renders.
  - data URL: `data:image/png;base64,...` decoded into the same cache.
  Missing files and invalid data URLs draw nothing (invalid ones log one
  warning). Images use stretch only (no other scaling mode); `borderRadius`
  clips them to rounded corners. Android has no image decoder yet, so `<img>`
  nodes draw nothing there.
- **Dev mode and hot reload** — `bun run dev [--entry=<path>]` watches the
  project, rebuilds the app bundle into `build/dev/` and swaps the new root
  into the open window through `HollowWindow.reload(root)` (state reset,
  effect cleanups, window kept). `HollowWindow.reportError(error)` paints the
  error overlay for errors raised outside render, such as a failed rebuild.
  `launchApp()` calls are intercepted with `setLaunchHandler()` while a dev
  session runs. See "Dev mode and hot reload" under section 2.
- **Animation** — `useAnimatedValue(target, { duration, easing, frameMs })`
  tweens a number towards `target` on the host timer and re-renders each frame;
  `Easing` (`linear`, `easeIn`, `easeOut`, `easeInOut`), `lerp` and
  `mixColor(from, to, t)` help drive sizes, positions and colors. There is no
  opacity paint stage, so animations are limited to values that feed layout,
  text, colors or a `transform` string (for example `rotate(${deg}deg)`), which
  is applied at paint time. A component mounted already at its target does
  not animate; unmounting or changing the target cancels pending frames.
- **Persistent settings and storage** — `createStorage` / `getStorage` /
  `storage`, `useStoredState`, `createSettings` / `useSetting` and
  `createMemoryStorageBackend` are exported from `@vaderjs/hollow`. On the Bun
  desktop host each namespace is saved as one versioned JSON document under
  `%APPDATA%\Hollow\<App>` (Windows), `~/Library/Application Support/Hollow/<App>`
  (macOS) or `$XDG_CONFIG_HOME/hollow/<App>` (Linux; `~/.config/hollow/<App>`
  fallback); `HOLLOW_STORAGE_DIR` overrides the folder and `HOLLOW_APP_NAME`
  overrides the app name in development. Desktop builds generate
  `build/desktop/hollow-app-info.ts` so the folder is pinned to the build's app
  name. Writes go through a temp file and rename (with an in-place fallback),
  and a failed write keeps the in-memory change, returns `false` and reports a
  `storage` warning. Android and QuickJS have no storage backend yet and use the
  in-memory fallback for the session (`storage.persistent === false`).

## 4. Troubleshooting

- `Hollow: no C compiler found...` — install MinGW-w64 (Windows) or gcc
  (Linux), or set `CC` to the full path of the compiler.
- `X11/Xlib.h: No such file or directory`, `cairo/cairo.h: No such file or
  directory`, `gtk/gtk.h: No such file or directory` or `gst/gst.h: No such
  file or directory` — install the development packages listed above.
  `bun run build` tries to install them automatically with apt/dnf/pacman/zypper
  first; if that is skipped or fails, run the printed command (or pass
  `--no-install-deps` to only print it). A build note saying `gtk+-3.0 not
  found` means the X11/Cairo backend still works, but Linux dialogs and
  notifications are stubs until `libgtk-3-dev` (Debian/Ubuntu) or `gtk3-devel`
  (Fedora) is installed. A note saying `gstreamer-1.0 + gstreamer-app-1.0 not
  found` means Linux audio/video is disabled until
  `libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev` (Debian/Ubuntu) or
  `gstreamer1-devel gstreamer1-plugins-base-devel` (Fedora) is installed.
- Linux media shows `Linux media playback requires GStreamer 1.0...` — the
  backend was built without GStreamer headers, or GStreamer failed to start.
  Install the dev packages, rebuild, and make sure the GStreamer runtime
  packages are installed.
- Linux media shows `Missing GStreamer plug-in: ...` — the GStreamer runtime is
  present but a decoder or element for that format is missing. The message
  names the missing plug-in(s) (for example `H.264 (High Profile) decoder` and
  `MPEG-4 AAC decoder` for MP4) and includes the install hint. On Debian/Ubuntu
  run `sudo apt install gstreamer1.0-plugins-good gstreamer1.0-plugins-bad
  gstreamer1.0-plugins-ugly gstreamer1.0-libav`; `bun run build` installs
  these automatically when it detects the missing plugins. Other playback
  failures report GStreamer's own error message.
- `Could not locate Hollow native library ...` — run `bun run build` from the
  repository root, or point `HOLLOW_LIB` at the built library.
- `Hollow: cannot open X display` — the Linux backend needs an X11 display
  (Xorg, XWayland, or `xvfb-run`). A pure Wayland session with XWayland disabled
  is not supported.
- Linux dialogs or notifications do nothing — check that the backend was built
  with GTK 3 (`pkg-config --exists gtk+-3.0`), that an X11 or Wayland display is
  available, and for notifications that a notification daemon owns
  `org.freedesktop.Notifications` on the D-Bus session bus
  (`busctl --user status org.freedesktop.Notifications`). Dialogs require the
  GTK 3 runtime library at run time. Tray icons on Linux need a running
  XEmbed system tray manager (`_NET_SYSTEM_TRAY_S<screen>`); without one
  `showTrayIcon` resolves `false`.
- `showTrayIcon` resolves `false` on Android and the test/QuickJS hosts, and
  dialogs/folder pickers throw on unknown hosts. On Android, file dialogs use
  the asynchronous SAF picker (see `ANDROID-POC.md`), which needs an activity
  result callback. A tray icon or Windows notification can also
  be silently suppressed by Windows Focus Assist or notification settings.
- Windows build errors mentioning assembler or formats — make sure `gcc` is a
  native MinGW-w64 GCC (not a Cygwin or MSVC wrapper).
- The window turns red with `Hollow runtime error` — a component, effect or
  input handler threw. The message and stack are on the screen; the first
  occurrence is also logged to stderr/the crash log. Fix the cause and the next
  successful render replaces the overlay.
- An `<Image>` shows nothing — confirm the source kind: bundled assets need
  `with { type: "file" }`, data URLs must be base64, remote URLs only load on
  the Bun host (not Android), and missing local files draw nothing until they
  exist. Cached copies live in `<tmpdir>/hollow-image-cache/`.

## 5. Verification status

Verified in the Linux workspace:

- `bun run build` → `dist/HollowDemo` (154 MB, Bun runtime embedded) with
  `Core/build/libhollow-linux-x86_64.so` (106 KB) inside it, built with gcc
  12.2 and 0 warnings under `-Wall -Wextra`; all 69 ABI symbols of that build were exported (the ABI is now 133 symbols, with the right-click queue additions newest; rebuild before re-checking).
- The compiled `dist/HollowDemo` was copied alone to `/tmp` and run from an
  unrelated working directory (no `Core/build/` nearby) under `xvfb-run`: it
  extracted the library to `~/.cache/hollow/native/<hash>/` and stayed in its
  event loop for the whole 6-second smoke test with no errors. This is a
  launch smoke test only: no screenshot of the window could be captured in
  this environment and no synthetic input was injected.
- The Windows backend cross-compiled from Linux with `x86_64-w64-mingw32-gcc`
  through `bun run build --platform=win32` → `dist/HollowDemo.exe` (156 MB):
  the embedded `Core/build/hollow.dll` exported all 69 ABI symbols of that build (now 133, with the right-click queue additions newest) and imports
  only `GDI32`, `KERNEL32`, `MSIMG32`, `OLE32`, `SHELL32`, `USER32` and
  `msvcrt`. The executable's PE subsystem is `2` (Windows GUI, no console
  window); with `--console` it is `3` (console).
- `bun run build:android` generates `build/android/` and bundles the app for
  QuickJS (92 KB, no `bun:ffi` references); the APK step needs Gradle.
- Linux clipboard, dialogs and notifications in WSL (Ubuntu 24.04, GTK 3.24,
  X11 1.8, Cairo 1.18): `Core/linux/linux.c` compiles clean with
  `-Wall -Wextra` both with GTK 3 (`-DHOLLOW_HAVE_GTK3`) and without it, and
  both builds export all 133 ABI symbols (plus internal `hollow_*` helpers). Clipboard: copying `Hello, 世界 ✓ clip` in-process returns the
  required size 23 from the `(NULL, 0)` probe, fills the buffer on the second
  call, reports 23 for a 4-byte buffer without writing to it, and is served
  intact to `xclip -o -selection clipboard` while `hollow_poll_events` runs;
  text set by `xclip` (including `✓`) is read back as UTF-8.
- Linux notifications, exercised through a `dlopen` harness: against a mock
  `org.freedesktop.Notifications` service on a private session bus, three
  notifications (plain ASCII, empty body, `Unicode ✓ café`) arrived with app
  name `Hollow`, replaces id 0, timeout -1 and the expected summary/body, and
  `hollow_notify` returned 1 each time; with no service on the bus, no session
  bus, or the non-GTK build it returned 0. Empty title/body is delivered.
- Linux GTK dialogs, exercised through the same harness under WSLg with
  `GDK_BACKEND=x11` and a small XTest key-injection helper: open, save and
  folder dialogs each closed on Escape with return 0 and a cleared path buffer;
  the save dialog accepted its default name on Return and returned
  `/mnt/c/.../hollow-dialog-test.txt`; the open dialog navigated to
  `/home/malik/hollow-test/sample.txt` (Ctrl+L + path + Return) and returned
  that path. Without a display (`DISPLAY=:999`, no Wayland socket, no
  `XDG_RUNTIME_DIR`) all three return 0 promptly. The non-GTK build returns 0
  for open/save/folder and clears the buffer, including a 2-byte buffer. Not yet
  exercised on a bare-metal GNOME/KDE Wayland desktop or with a real desktop
  notification daemon; Windows tray/notification behavior is unchanged.
- Linux media, exercised through a `dlopen` harness under WSLg (Ubuntu 24.04,
  GStreamer 1.24.2 runtime, no FFmpeg CLI tools, no `gst-*` CLI tools): the
  no-GStreamer build compiles clean and its player reports `state: error` with
  the GStreamer install hint. The `-DHOLLOW_HAVE_GSTREAMER` build (compiled
  `-Wall -Wextra` against GStreamer 1.28.2 headers, linked to the 1.24.2
  runtime libraries) passed a 10-part harness: VP8 WebM video frames drawn into
  an X11 window (960x540, XGetImage confirmed the frame replaced the background),
  pause with stable position, paused seek, resume, volume/mute/loop reflection,
  stop/play from stopped, end-of-stream and replay from ended, loop wrap,
  `start_time` paused preview at 1.25 s with a frame, destroy while playing, a
  3 s WAV audio-only play/seek/end, a video+audio WebM trailer (640x272, audio
  sink active, position advancing), an invalid source reporting
  `state: error` with the GStreamer message, and an H.264/AAC MP4 without libav
  installed whose error named `H.264 (High Profile) decoder` and
  `MPEG-4 AAC decoder` and included the `gstreamer1.0-libav` install hint.
  The 11 media exports and all 133 `hollow_**` exports are present in both
  builds. The build-script runtime-plugin auto-install path was not exercised
  there (no bun or sudo in the WSL image). Not yet exercised on a bare-metal
  desktop or with a hardware-accelerated video sink.
- Linux installers, exercised in WSL:
  - Ubuntu 24.04 (Bun 1.5.0): `bun scripts/installers.ts --target=linux
    --format=deb,appimage --skip-build --arch=x64 --install-tools` downloaded
    `appimagetool` into `~/.local/bin`, built `dist/hollow_0.1.0_amd64.deb`
    (`dpkg-deb --info` confirmed the `Depends`/`Recommends` lines and
    `--contents` the payload) and `dist/HollowDemo-0.1.0-x64.AppImage`. On
    that host the AppImage bundled 31 plugins, 29 libraries and the scanner
    (16.8 MB, AppDir 18 MB); the media harness passed all 10 parts when run
    through `APPIMAGE_EXTRACT_AND_RUN=1` with all `GST_*` variables unset, and
    `LD_DEBUG=libs` showed `libgstreamer-1.0`, `libgstapp-1.0`,
    `libpulsecommon` and `libvpx` plus every plugin loading from the extracted
    `usr/lib/hollow-gstreamer/` folder with no `libgst*` loaded from outside
    the bundle; the registry was created in `~/.cache`. That host had no
    `gstreamer1.0-libav`, so the packaging note listed `libgstlibav.so`.
  - Ubuntu 20.04 on the DrvFs `/mnt/c` drive, without `--install-tools`, from
    a throwaway app folder on `/mnt/c` with a stub executable: `bun
    scripts/installers.ts --target=linux --format=deb,appimage --skip-build
    --arch=x64` automatically downloaded `appimagetool` into the Ubuntu 20.04
    `~/.local/bin`, detected the 0777 control folder and built the `.deb` from
    a temp copy (control showed the `Depends`/`Recommends` lines; the temp
    folder was removed afterwards), bundled GStreamer (33 plugins, 105 libraries,
    122.0 MB; this host has `gstreamer1.0-libav`) and built a 52.9 MB AppImage,
    exit 0. The stub executable was not run, so media playback from that
    AppImage was not re-exercised here (see Ubuntu 24.04 above). A real Windows
    NSIS/MSI build with the tools installed has not been run yet.
- Crash log: three throwaway apps (error thrown while modules load, error
  thrown in a timer, rejected promise) built with `bun run build` each exited 1
  and wrote `$XDG_STATE_HOME/hollow/logs/<App>.log` with timestamp, platform,
  error and stack; `HOLLOW_LOG_FILE` redirects the log; the healthy demo writes
  no log; an `--aot --trim` build behaves the same (with original source
  positions).
- Windows metadata: Bun 1.5 rejects `--windows-title`, `--windows-icon` and the
  other `--windows-*` flags when cross-compiling from Linux ("only available
  when compiling on Windows"). The build script therefore passes them only when
  the build itself runs on Windows and prints a note otherwise; the
  cross-compiled exe still builds (155.6 MB, PE subsystem 2). The embedding
  itself has not been run here.
- Framework features: `bun run typecheck` clean; `bun test` 56 pass / 0 fail
  (24 in `test/framework.test.tsx` + 32 in `test/framework-extras.test.tsx`
  covering `memo()` bailout, `ErrorBoundary` recovery/reset/unmount cleanup,
  host refs and imperative handles (`forwardRef`, `useImperativeHandle`,
  `TextInput`/`TextArea`, `ScrollView`, built-in controls), the error overlay,
  image-source helpers, `<Image>` paint output, window scroll content extent
  and scroll painting (canvas background, overflowing children of the pinned
  root), DateTimePicker popup viewport flipping/clamping, the Dialog scrim and
  the animation hook with fake timers).
- Bundled image pipeline: a throwaway app importing `logo.png` with
  `{ type: "file" }`, compiled with `bun build --compile`, reported the
  embedded `/$bunfs/root/logo-….png` path; the Bun host copied its 70 bytes to
  `<tmpdir>/hollow-image-cache/…-46.png` with the PNG signature intact. The same
  host returned a local path unchanged and decoded a 70-byte data URL into the
  cache; a missing path and a malformed data URL returned `undefined` (the
  latter logged a warning). Remote URL download was not exercised here.
- After the memo/overlay/image/animation changes, `bun run build` produced
  `dist/HollowDemo` (153.9 MB with the 112 KB library embedded); `bun run demo`
  under `xvfb-run` and the copied `dist/HollowDemo` run from `/tmp` both stayed
  in the event loop for the full 8-second timeout (exit 124); the win32
  cross-build still succeeds (155.6 MB, PE subsystem 2).

Not verified here (needs your machines):

- A native Windows compile and an actual run of `dist\HollowDemo.exe` on
  Windows (including confirming that no console window opens).
- On-screen rendering, mouse/keyboard interaction and HiDPI behaviour on a real
  Linux desktop.
- Compiling or running the macOS backend: `Core/macos/macos.m` and the
  `--platform=darwin` build path were inspected but not compiled locally (no
  Cocoa SDK). CI's `native-macos-build` job builds the dylib on `macos-latest`
  and checks its 133 exports; real windowing, input, menus, dialogs, tray and
  graphics still need a run on a Mac.
- Linux tray clicks, real tray managers, Android release signing with a real
  keystore, and real-device Android behavior for the soft keyboard, Back hook,
  async picker, clipboard images and non-ASCII text.
- Compiling on arm64 Linux (`libhollow-linux-aarch64.so`).

The Linux keyboard and text-input path was added together with this guide — it
previously did not exist (`XSelectInput` never asked for key events). It is
therefore the newest and least exercised part of the desktop code: the compile
checks pass, but no key has been pressed on a real Linux window yet. If typing
misbehaves, send the keys and layout you pressed and what appeared.
