# Project Hollow

### Native UI Runtime for VaderJS

**Status:** Active Development  
**Codename:** Hollow  
**Primary Goal:** Build a lightweight, cross-platform native application runtime without relying on WebView or browser engines.

---

## Overview

Hollow is an experimental native UI runtime designed to power desktop applications using TypeScript, JSX, and native platform libraries.

The goal is to provide a familiar component-based development experience while keeping the underlying rendering, layout, event handling, and window management under our own control.

Applications are written once and use the appropriate native backend for their target operating system.

Hollow is not built on Electron, Chromium, or WebView.

## Architecture

Hollow separates application logic from platform-specific native functionality.

```text
             Application
              test.tsx
                 |
                 v
          TypeScript / JSX
                 |
                 v
          Hollow Runtime
                 |
       +---------+---------+
       |         |         |
    Renderer   Layout    Hooks
       |         |         |
       +---------+---------+
                 |
                 v
           Native Renderer
                 |
                 v
            Bun FFI
                 |
       +---------+---------+
       |         |         |
    Windows        Linux                       macOS
    hollow.dll     libhollow-linux-<arch>.so   libhollow-darwin-<arch>.dylib
```

The TypeScript runtime handles application logic and component execution. Native libraries handle platform-level functionality and rendering operations.

---

## Quick start (Windows and Linux)

Requirements: Bun 1.1+, plus either MinGW-w64 GCC (Windows) or gcc with the X11, Cairo and GTK 3 development headers (Linux). Optional GStreamer 1.0 development headers add native Linux audio/video playback. On Linux, `bun run build` auto-installs missing build packages and GStreamer runtime codec plugins with the system package manager (apt/dnf/pacman/zypper; pass `--no-install-deps` or set `HOLLOW_NO_INSTALL_DEPS=1` to skip). Without GTK 3 the Linux backend still builds, but native file dialogs and notifications are disabled; without GStreamer, Linux audio/video reports an error asking for the GStreamer runtime packages.

```sh
bun install
bun run build     # compiles the app into a runnable executable: dist/HollowDemo (Linux) or dist/HollowDemo.exe (Windows)
bun run demo      # opens the desktop demo window
bun run dev       # dev mode: runs the app and hot-reloads it whenever project files change
```

Dev mode (`bun run dev`, or `bun run dev --entry=src/app.tsx`) bundles the app entry into `build/dev/`, opens the native window and watches project sources. On every save the app bundle is rebuilt and its root is swapped into the open window with `window.reload(root)`: component state resets, effect cleanups run, and the window, its size and scroll positions stay. Changing `launchApp` options (size, padding, scrollbar, stylesheets) reopens the window; a build or import error is shown in the in-window error overlay and the watcher keeps running until the next good save. Runtime files (`index.ts`, `runtime/**`) stay external to the app bundle and are not hot-swapped; restart dev mode after editing the runtime itself. Dev windows also enable the debugging tools: press **F12** for the component and layout inspector and **F3** for the performance HUD (see "Inspector and developer debugging tools" below).

To start a new app in its own folder instead of working in this repository, run `bun run create-app ../my-app` (see "Create a new app" below).

`bun run build` is the only desktop build script and works on both Windows and Linux; the runtime finds the library in `Core/build/` automatically. Run `bun run examples/atelier/main.ts` for the Atelier storefront (the [examples gallery](docs/examples.html) lists the other examples). Android is built with `bun run build:android`, which generates `build/android/` from `Core/android/template/`, bundles the app for QuickJS and builds an APK when Gradle is on PATH (otherwise open `build/android` in Android Studio). Full instructions: [docs/DESKTOP.md](docs/DESKTOP.md) and [docs/ANDROID-POC.md](docs/ANDROID-POC.md).

---

## Implemented Features

### 1. Native Backend

- [x] Native C backend.
- [x] Windows DLL compilation.
- [x] Native DLL loading through Bun FFI.
- [x] Native window creation.
- [x] Window client-size retrieval.
- [x] Native event polling.
- [x] Native text measurement.
- [x] Native redraw requests.
- [x] Mouse input integration.
- [x] Native cursor integration.

### 2. Runtime Architecture

- [x] TypeScript runtime.
- [x] Custom JSX runtime.
- [x] Component tree resolution.
- [x] Fragment support.
- [x] Component instance management.
- [x] Independent component state.
- [x] Component identity using render paths and keys.
- [x] Native renderer interface.
- [x] Paint command generation.
- [x] `<Image>` nodes painted from bundled, remote, local or data-URL sources.
- [x] Persistent settings/storage API: key-value stores (`createStorage`, `getStorage`, `storage`), `useStoredState`, typed `createSettings`/`useSetting`, and `createMemoryStorageBackend` for private or test stores. The Bun host writes one versioned JSON document per namespace under the app's data folder; hosts without a storage backend (Android/QuickJS) use an in-memory store with the same API.
- [x] In-window error overlay when a render, effect or input handler throws.

### 3. Layout and Rendering

- [x] Layout calculation engine.
- [x] Width and height handling.
- [x] Padding and spacing.
- [x] Flex layout foundations.
- [x] Row and column layouts.
- [x] Alignment foundations.
- [x] Text measurement.
- [x] Background colors.
- [x] Border radius.
- [x] Paint command generation.
- [x] `<Image>` nodes painted from bundled, remote, local or data-URL sources.
- [x] In-window error overlay when a render, effect or input handler throws.
- [x] Native backbuffer rendering pipeline.

### 4. Component State and Lifecycle

- [x] `useState`
- [x] Independent state per component instance.
- [x] Functional state updates.
- [x] State-driven render scheduling.
- [x] `useEffect`
- [x] `useStoredState` persistent state and typed settings via `createSettings` / `useSetting`.
- [x] Dependency array tracking.
- [x] Effect cleanup before rerunning.
- [x] Component unmount cleanup implementation.
- [x] `memo()` component memoization with bailout (own state changes still re-render).
- [x] `ErrorBoundary` catches render errors in descendants, unmounts the failed subtree, and shows static or render-function fallback content until `reset()` is called.

**Testing:** Independent counters have successfully demonstrated state persistence, dependency changes, and effect execution.

Unmount cleanup is implemented and remains part of lifecycle validation.

Effect cleanup guarantees: a `useEffect` cleanup runs before the effect reruns when its dependencies change and once on unmount. A render pass that throws never runs its queued effects, and the previously committed effects of a failed `ErrorBoundary` subtree or a suspended `Suspense` subtree are cleaned up. When an uncaught render error paints the error overlay, unmounted components' cleanups run before the overlay is drawn. Cleanups only run for effects that actually ran, each cleanup runs once, and if a cleanup or effect throws, the remaining cleanups and effects still run before the first error is rethrown.

### 5. Input and Interaction

- [x] Mouse click handling.
- [x] Scroll handling.
- [x] Scrollbar interaction.
- [x] Mouse movement tracking.
- [x] Cursor changes.
- [x] Button click dispatch.
- [x] Native Windows key down and key up capture.
- [x] Unicode text input, including UTF-16 surrogate-pair decoding.
- [x] Keyboard modifier and key-repeat metadata.
- [x] Shared native keyboard event queue.
- [x] TypeScript keyboard event dispatch (onKeyDown, onKeyUp, onTextInput).

### 6. Keyboard Input

The Windows backend captures native keyboard messages and places them in a bounded C event queue. Bun FFI drains that queue and the TypeScript runtime dispatches the events to the first matching handler in the rendered tree.

Supported component callbacks:

- onKeyDown(event) — virtual key code, normalized key name, modifiers, and repeat state.
- onKeyUp(event) — key release and modifier state.
- onTextInput(text, event) — decoded Unicode text input.

The initial implementation is Windows-first. Nodes opt in with `focusable`, a stable `id`, and optional `tabIndex`; negative tab indices opt out of keyboard navigation. Tab and Shift+Tab move focus, clicks focus eligible nodes, and `onFocus` / `onBlur` report changes. Keyboard events route to the focused node first, retaining the original handler fallback when no target is focused. Linux/macOS keyboard backends remain future work.

The integration application is the Atelier storefront in `examples/atelier/app.tsx`, run with `bun run examples/atelier/main.ts`.

### 7. Scrolling

- [x] Viewport tracking.
- [x] Content-height tracking.
- [x] Scroll offset management.
- [x] Scrollbar styling.
- [x] Scrollbar dragging.
- [x] Scroll repainting.

### 8. Dev Mode and Hot Reload

- [x] `bun run dev` (and `bun run dev --entry=<path>`): bundles the app entry into `build/dev/`, creates the native window and watches project sources (skipping `build/`, `dist/`, `node_modules/`, `.git/` and `Core/`).
- [x] On change the app bundle is rebuilt and re-imported; the new root is hot-swapped with `window.reload(root)` (component state and host refs reset, previous effect cleanups run, window and scroll positions stay).
- [x] `@vaderjs/hollow`, `@runtime/*` and everything under `runtime/` stay external to the app bundle, so the reloaded app shares one hooks/renderer/refs instance with the running window.
- [x] Changed `launchApp` options (size, padding, scrollbar, stylesheets) reopen the window; build/import errors print to the terminal and paint the error overlay until the next good save.
- [x] `setLaunchHandler()` (launch interception), `window.reload()` and `window.reportError()` are covered by `test/dev.test.tsx`.

### 9. Default Theme and Component Library

- [x] Shadcn-style components and their token theme ship in the main `@vaderjs/hollow` entry point (`runtime/styling/theme.tsx` + `runtime/components/`); there is no separate component subpath or duplicate legacy component set (token model follows the [shadcn/ui theming docs](https://ui.shadcn.com/docs/theming)).
- [x] Theme tokens converted from OKLCH to hex (background `#ffffff`, foreground `#0a0a0a`, primary `#171717`, secondary/muted/accent `#f5f5f5`, muted foreground `#737373`, destructive `#e7000b`, border/input `#e5e5e5`, ring `#a1a1a1`), with the `overlay` scrim as translucent `rgba(0, 0, 0, 0.5)` because native paint commands carry an ARGB alpha byte; `lightTheme` (the default), `darkTheme`, `mergeTheme`, `ThemeProvider` and `useTheme` expose it.
- [x] Built-in components (`Button`, `TextInput`, `TextArea`, `Divider`, `Card`, `Alert`, `Dialog`, `Tooltip`, `Calendar`, `DateTimePicker`, ...) read `useTheme()`, so overriding tokens restyles the whole library.
- [x] Components: `Button`, `Badge`, `Card`, `Alert`, `Avatar`, `Skeleton`, `Spinner`, `Kbd`, `Separator`, `Input`, `Textarea`, `Label`, `Checkbox`, `Switch`, `RadioGroup`, `Select`, `Slider`, `Progress`, `Toggle`, `Tabs`, `Accordion`, `Dialog`, `DropdownMenu`, `Tooltip`, `Breadcrumb`, `Table`, `DataTable`/`DataGrid`, `SplitPane`, `Router`/`RouterLink`, `DatePicker`/`Calendar`, `formatPickerDate` and `DateTimePicker`.
- [x] Table and grid primitives: `TableHead`/`TableCell` size columns with a fixed `width`, a content-hugging `width="auto"` (or `flex="none"`), or a weighted `flex` column, with optional `minWidth`/`maxWidth` and `align`. Flex columns start from a zero basis so header and body cells with the same sizing split the row identically regardless of text length. `TableRow` supports `selected` (muted background plus `aria-selected`), `disabled` and `onClick` (focusable row activated by click, Enter or Space). `DataTable` builds on them with `columns`/`rows`/`rowKey`, single or multiple row selection (select-all checkbox with a mixed/indeterminate state, controlled `selectedKeys` or uncontrolled `defaultSelectedKeys`, `onSelectionChange`, disabled rows skipped), `onRowClick`, captions and an empty state; `DataGrid` is an alias. `Checkbox` accepts `indeterminate` and reports `aria-checked="mixed"`.
- [x] Split panes and resizable regions: `SplitPane` lays out a `primary` and a `secondary` pane separated by a focusable draggable handle (`role="separator"`, `aria-orientation`, `aria-valuenow`/`aria-valuemin`/`aria-valuemax`, `aria-disabled`). `direction` is `"horizontal"` (side by side, the default) or `"vertical"` (stacked). The primary size is controlled with `size` or uncontrolled with `defaultSize`, clamped between `minSize`/`maxSize` and so the secondary never drops below `minSecondarySize`; `onResize` receives each clamped change. Drag the handle with the pointer, or focus it and use the axis arrow keys (Shift steps 4x; Home/End jump to the limits). `handleSize`, `keyboardStep`, `disabled`, `primaryStyle`/`secondaryStyle`/`handleStyle` and `handleLabel` tune it, and nested `SplitPane`s give three or more regions. `onMouseDown`/`onMouseMove` handlers now also receive the absolute window coordinates after the local ones, so drags stay stable while the handle moves.
- [x] Router / stack navigator with history: `Router` registers screens in a `routes` map (`{ home: HomeScreen, details: DetailsScreen }`) and keeps an entry stack (`{ entries, index }`) whose entries each get a monotonic key. It opens `initial` (default: the first route; an unknown name warns and falls back) with `initialParams`. `useRouter()` returns the active `location`/`name`/`params`, a `history` snapshot, `canGoBack`/`canGoForward`, `hasRoute`, `navigate(name, params?, { replace })`, `replace`, `back`, `forward`, `go(delta)` and `reset(name, params?)`; `useRoute()` and `useParams()` read the active entry. Pushing after going back truncates the forward entries, `back`/`forward`/`go` clamp to the stack, and every successful transition calls `onChange(location, history)`. Unknown routes and missing screen components never change the stack and are reported as `router` diagnostics. `keepMounted` (default true) keeps visited screens mounted in `display: none` wrappers so their state survives back/forward (hidden screens are skipped by layout and focus); `keepMounted={false}` renders only the active screen and unmounts the rest. `fallback` paints when no routes are registered or the active component is missing. Screens receive `{ name, params }`, and `RouterLink` (`to`, `params`, `replace`, `disabled`, `activeStyle`) is a focusable `role="link"` that navigates on click, Enter or Space and sets `aria-current="page"` while its route is active.
- [x] `Tooltip` opens on pointer hover or keyboard focus; hover enter/leave (`onMouseEnter`/`onMouseLeave`) is tracked by the runtime for any node.
- [x] `demo/app.tsx` is the light showcase and imports everything from `@vaderjs/hollow`.
- [x] Translucent scrims: the dialog backdrop paints the `overlay` token (`rgba(0, 0, 0, 0.5)` in light and dark themes) as a translucent ARGB fill through the native renderer; custom `overlay` and `backdropStyle` scrims can be `rgba(...)` too.

---

## Performance and Build Improvements

One of Hollow's important milestones was moving away from compiling the C backend during application startup.

### Previous approach

1. Start the JavaScript runtime.
2. Discover native build tools.
3. Compile the C backend.
4. Load the resulting library.
5. Start the application.

### Current approach

1. Start Bun.
2. Load the precompiled native DLL.
3. Initialize the native backend.
4. Start the application.

This removes native compilation from the normal startup process.

Benefits:

- Reduced startup overhead.
- No runtime C compilation requirement.
- No requirement for an end-user C toolchain.
- More predictable deployment.
- Separation between application execution and native compilation.

**Future direction:** Bundle the application runtime and distribute it alongside the appropriate precompiled native backend.

---

## Framework Roadmap: What a Serious UI Framework Needs

This checklist is the bar Hollow measures itself against. It is based on what
production UI frameworks (React Native, Flutter, Electron, SwiftUI, Compose)
provide in order to earn adoption: a complete component model, layout and
motion, platform integration, developer tooling, accessibility, testing, and an
escape hatch for native code. Checked items exist in this repository and are
covered by `bun test` or the verification notes in `docs/DESKTOP.md`. Unchecked
items are still open. Android items are judged against the desktop backends.

### A. Core model

- [x] Function components and JSX (fragments, keyed lists).
- [x] Stable keyed reconciliation: keys are scoped to sibling lists, preserve component state across insertions and moves, and unmount removed items; unkeyed children reconcile by position.

Keyed list rules: give each sibling item a stable `key` from its data identity. Inserting or moving an item keeps existing instances attached to their keys; removing an item unmounts that instance and runs its effect cleanup. Duplicate keys in one sibling list are warned about, and items without keys use their positional slot.
- [x] Hooks: `useState`, `useEffect`, `useRef`, `useMemo`, `useCallback`, `useReducer`, `useId`, `useContext`.
- [x] Context providers with nested value restoration.
- [x] Component memoization with bailout: `memo()`, custom `compare`, and own-state re-renders that bypass the bailout.
- [x] Graceful runtime failure display: an in-window error overlay replaces a blank window and recovers on the next successful render.
- [x] Error boundaries: recover a failing subtree while the rest of the app keeps running (`ErrorBoundary` fallback, `onError`, and reset).
- [x] Explicit render/commit phases with state batching.
- [x] Suspense-style async loading states.
- [x] Portals and modal roots.
- [ ] Stable component keys and reconciliation rules documented for insert, move, and removal.
- [x] Ref callbacks and imperative handles for components that expose native behavior (`ref` callbacks/objects on host elements, `forwardRef`, `useImperativeHandle`, `HollowNodeHandle`, and imperative handles on built-in controls, text fields, and scroll views).
- [x] Effect cleanup guarantees for dependency changes, unmount, and failed renders.

### B. Built-in components

- [x] `Button`, `TextInput`, `TextArea`, `Checkbox`, `Switch`, `RadioGroup`, `Select`, `Card`, `Divider`, `Row`, `Column`, `Text`.
- [x] `Image`: bundled asset, local path, `file://` URL, remote URL, or data URL.
- [x] Dialogs, alerts, modals and menus (in-window, not native OS dialogs).
- [x] Virtualized list (`FlatList`-style) for large data sets.
- [x] A scroll container component with a public API (`ScrollView`-style).
- [x] Tabs and navigation chrome components.
- [x] Date/time pickers, sliders, progress indicators, tooltips.
- [x] Semantic form controls with validation, labels, required state, and submission helpers.
- [x] Table/grid primitives with column sizing and row selection.
- [x] Split panes and resizable regions for desktop layouts.

### C. Styling and layout

- [x] Flexbox subset (row/column, flex, gap, alignment), absolute positioning, overflow clipping.
- [x] CSS engine with inline styles, stylesheets, classes, and `data-hollow-hover` / `data-hollow-active` / `data-hollow-focus` state attributes.
- [x] Backgrounds, borders, border radius, linear gradients.
- [x] Full transform support (rotate, scale, translate as paint operations): `transform` and `transform-origin` work as CSS declarations (stylesheets or inline `style`) or as an inline `{ a, b, c, d, e, f }` matrix. The paint stage resolves the transform list (`translate`/`translateX`/`translateY` with px or % of the node box, `scale`/`scaleX`/`scaleY` with numbers or %, `rotate` in deg/grad/rad/turn, `skew`/`skewX`/`skewY`, `matrix(a,b,c,d,e,f)`, `none`), pivots it around the resolved origin (keywords, px, %; default centre), and composes it with ancestor transforms so children inherit and multiply like nested DOM elements. Layout geometry and hit testing stay untransformed; text, images, gradients and rounded boxes are drawn with the matrix, off-screen culling and clipping containers use the transformed bounding box, floating overlays inherit ancestor transforms, and an unparseable value is ignored with a one-time `paint` diagnostic. Native backends apply the per-command matrix (`hollow_set_transform`, 133-symbol ABI): Windows through GDI+ world transforms, Linux through Cairo, and Android through an inverse-mapped software rasterizer.
- [x] Rounded clipping of images and child content: `borderRadius` clips images (through a temporary rounded clip intersected with any surrounding clip and restored afterwards), and `borderRadius` with `overflow: hidden`, `auto` or `scroll` clips a container's children (gradients, rectangles, text and images) to its rounded corners. Nested clips intersect and keep the smaller radius, clamped to half the shorter side. The paint stage emits rounded clips through `hollow_set_clip_round_rect` (133-symbol ABI): Windows clips with a GDI rounded region, Linux with a Cairo rounded path, and Android with 1px antialiased coverage in its software rasterizer. Transformed containers clip to their transformed bounding box with a scaled radius; transformed images skip their own rounded clip because clips stay axis-aligned.
- [x] Box shadow and blur rendering: `box-shadow` (stylesheets) and `boxShadow` (inline, string or `{ offsetX, offsetY, blur, spread, inset, color }` layers) parse full shadow lists, including hex, `rgb()`/`rgba()`, `hsl()`, named colors and `currentColor`, in any token order. Outer shadows paint behind the element's background, inset shadows above the background/border and below text and children, and the first authored layer sits on top. The paint stage emits rounded `shadow` commands through `hollow_fill_shadow(x, y, w, h, radius, argb, blur, dx, dy, spread, inset)` (133-symbol ABI); Windows (GDI+ layered falloff), Linux (Cairo layered rounded paths) and Android (signed-distance software falloff) render them, with Android falling back to an untransformed shadow under a transform. Blur is a layered approximation rather than a Gaussian blur, so very large blur radii look banded.
- [x] CSS transitions (declarative `transition` property): `transition`, `transition-property`, `transition-duration`, `transition-timing-function` and `transition-delay` work in stylesheets and inline styles. Timing functions include `ease`/`linear`/`ease-in`/`ease-out`/`ease-in-out`, `cubic-bezier()`, `steps()`, `step-start`/`step-end` and `linear()` stops. Numbers (width, height, opacity, ...), colors (background, border, text color) and `transform` matrices interpolate per property; the first render never animates, interrupted transitions retarget from the currently displayed value, and removed nodes drop their state. The scheduler requests frames through the host timer and uses the host clock, and state resets on window create, hot reload and close.
- [x] Media queries and responsive breakpoints: the CSS engine re-evaluates `@media` rules whenever the viewport changes and supports min/max width and height in px, em, rem, vw and vh, range syntax (`width >= 768px`, `768px <= width <= 1024px`), `orientation`, `aspect-ratio`, media types, `not`/`only`, `and` and comma lists. `prefers-color-scheme` always evaluates false; `prefers-reduced-motion` reads the motion preference (`getReducedMotion()`, `setReducedMotion()`), and `@media` blocks mentioning it are rewritten before the stylesheet reaches the C engine so a preference change takes effect on the next paint. Runtime helpers `matchMediaQuery(query, viewport)`, `setResponsiveViewport(w, h)`, `useViewport()`, `useMediaQuery(query)`, `useBreakpoint()`, `BREAKPOINTS`, `mediaUp()` and `mediaDown()` share the same evaluator; the viewport store updates on every frame.
- [x] CSS variables and theme tokens shared across components: `--custom` properties resolve through `var(--name, fallback)` and inherit in the CSS cascade. `ThemeProvider` publishes the merged theme colors as `--<kebab-name>` variables (`--primary`, `--primary-foreground`, `--chart-1`, ...) and `--radius-sm/md/lg/xl/full` in px on a `display: contents` wrapper, so it creates no layout box and children read the variables; `themeCssVariables(theme)` exposes the same map. The default theme seeds its variables on the root inline style, with root props overriding individual tokens.
- [x] Text wrapping, truncation, and intrinsic sizing rules documented and consistent: layout handles `white-space: normal | nowrap | pre | pre-wrap | pre-line` (inherited), `word-break`-free `normal` wrapping at word boundaries (a single word wider than its box overflows rather than splitting), `pre-wrap` wrapping at spaces while preserving runs and newlines, and intrinsic width measurement for content-sized rows and columns, including `display: contents` flattening and skipping `display: none`. `text-overflow: ellipsis` shortens lines wider than the box and adds `...` to the last visible line when the box height clamps a multi-line block; text commands carry `maxWidth` so the native backends clip overflow.
- [x] RTL layout direction and logical inset properties: `direction: rtl` mirrors row main-axis order and column cross-axis alignment, `row-reverse`/`column-reverse` reverse main-axis flow and cancel out in RTL, and `text-align: start | end` resolves to physical left/right against the node's inherited direction. Logical `margin-inline/block`, `padding-inline/block`, `inset-inline/block` and `-start`/`-end` longhands resolve to physical sides in LTR/RTL for both stylesheets and inline styles; inline physical sides win over stylesheet logical rules, while inline logical declarations override everything.

### D. Motion

- [x] `useAnimatedValue` numeric tweening with `Easing`, `lerp` and `mixColor` on the host timer.
- [x] Tween cancellation on unmount or target change.
- [x] Opacity, transform and layout animation at the paint stage (UI-thread animation): `runtime/motion.ts` keeps per-node tracks keyed by render path (`opacity`, `x`, `y`, `scale`, `scaleX`, `scaleY`, `rotate`) and ticks them on a host timer that repaints without re-rendering components or re-running layout. The paint stage composes each node's motion transform over its CSS transform, multiplies opacity down the tree and skips fully transparent subtrees. Partial opacity reaches all three backends without adding an ABI symbol (133 symbols total): Windows blends translucent colors and images through GDI+ (ImageAttributes color matrix), Linux uses Cairo alpha, and Android blends in its software rasterizer. Public API: `animateMotion`, `animateMotionFrom`, `setMotionValues`, `snapMotionValues`, `cancelMotion`, `clearMotionValues`, `getMotionValues`, `tickMotion`, `resetMotion`, `registerLayoutMotion` and `applyLayoutMotion`.
- [x] Declarative enter/exit transitions and layout animations: `<Motion show enter exit animate transition layout keepMounted onExitComplete>` animates enter, exit and `animate` targets on the paint stage keyed by the node path, delaying unmount until an exit finishes and reversing an in-flight exit when `show` flips back. `layout` registers the node for FLIP layout animation, so position/size changes between commits tween from the previous rect without re-rendering. The first frame uses an inline opacity/transform fallback so enter starts on the first paint.
- [x] Gesture-driven animations (drag, pan, pinch): `useDrag`, `usePan` and `usePinch` drive paint-stage motion directly from pointer and wheel events without component re-renders; `useDrag`/`usePan` support axis constraints, inertia and snap-back, and `usePinch` offers wheel-notch zoom with min/max clamping. `spring()` and `springEasing()` build spring-based transitions for the motion engine.
- [x] Reduced-motion preference support and a system animation scale setting: `useReducedMotion()`, `useAnimationScale()`, `useMotionPreferences()`, `setReducedMotion()` and `setAnimationScale()` expose the shared preference store. Reduced motion collapses transition durations to zero, skips inertia and rewrites `prefers-reduced-motion` media rules; the animation scale (0-10, default 1) multiplies CSS transitions, `useAnimatedValue` tweens and motion-engine durations. Hosts seed the defaults: the Bun host reads `HOLLOW_REDUCED_MOTION` and `HOLLOW_ANIMATION_SCALE`, and the QuickJS bridge exposes `reducedMotion`/`animationScale` properties.

### E. Assets and resources

- [x] Bundled image assets (`import logo from "./logo.png" with { type: "file" }`) copied into a per-user cache at runtime.
- [x] Remote image fetch with on-disk cache (Bun host).
- [x] Data URL and local file image sources.
- [x] Single-file executables with an embedded native library and embedded assets.
- [x] Custom font loading on desktop and Android: `registerFont(family, path)` / `registerFonts([...])` register TTF/OTF/TTC files under CSS family names and `setDefaultFontFamily(stack, weight)` sets the app-wide default (with `getDefaultFontStack()` / `getDefaultFontWeight()`). Text selects families through inherited `fontFamily`/`font-family` and `fontWeight`/`font-weight` (CSS keywords or 100-900); layout measurement and painting share the same family/weight, and `hollow_register_font` + `hollow_set_font_family` (133-symbol ABI) are implemented on Windows (GDI+), Linux (Cairo), Android (software text) and the QuickJS bridge. The shared C engine lives in `Core/common/hollow_font.c` (stb_truetype).
- [x] SVG rendering: the QuickJS-safe TypeScript rasterizer in `runtime/svg.ts` (`rasterizeSvg`, `isSvgBytes`, `encodePng`) renders svg/viewBox, rect (incl. rx/ry), circle, ellipse, line, polyline, polygon, path (M/L/H/V/C/S/Q/T/A/Z), fill/stroke with opacity, linear gradients, transforms and nested groups into an RGBA PNG. `.svg` files, bundled SVG assets and `data:image/svg+xml` URLs are rasterized to cached PNGs on the Bun, QuickJS/Android and test hosts; text elements are ignored.
- [x] Audio and video playback: `<Audio>` and `<Video>` components over a native media backend. Windows plays audio and video through Media Foundation (no install needed; video frames are silent), Linux plays through GStreamer 1.0 (audio and video frames; uses the default audio sink, no FFmpeg CLI tools), other desktop Bun hosts fall back to `ffmpeg`/`ffprobe`/`ffplay` on PATH, and Android/QuickJS report unsupported. `<Video>` ships an editable YouTube-style overlay bar (seek, play/pause, mute, time, fullscreen), hides the bar while autoplaying until the video is hovered or focused, and fullscreen switches the native window plus an in-window viewport overlay.
- [x] Bundled resources and image decoding on Android (QuickJS host): the APK's bundled assets (everything except the JS bundle, including `with { type: "file" }` image assets) are extracted to `files/hollow-assets` and the image cache is `cache/hollow-images`; `__hollowHost` helpers (`resolvePath`, `readFileBase64`, `writeCacheFile`, `deleteFile`, `clearCacheFiles`) let `runtime/host-quickjs.ts` resolve bundled/relative and absolute paths, read data URLs, rasterize SVG to the cache and report failures. `Core/android/android.c` decodes PNG/JPEG/GIF/BMP/WebP through stb_image with a 12-entry path+mtime LRU cache, bilinear premultiplied-alpha sampling, clip/alpha support and transformed drawing; remote images are rejected on the QuickJS host.
- [x] Image sizing modes, decode failure reporting, and cache invalidation controls: `<Image>` and `objectFit` support `stretch`/`fill` (default), `contain`, `cover`, `none`, `center` and `scale-down`; paint fits the box from the intrinsic image info and adds a crop clip (composed with `borderRadius`) when the image overflows. `onLoad(info)` / `onError(message)`, `getImageState(src)`, `subscribeImages(listener)`, `invalidateImage(src)` and `clearImageCache()` expose loading/error state and cache control; decode/load failures are reported once per distinct source+reason as `warn` diagnostics from the `image` source and invalidating a source clears its recorded failure. Hosts expose `getImageInfo`, `invalidateImage` and `clearImageCache` (QuickJS deletes its generated cache files).
- [x] Font fallback stacks and emoji/color glyph rendering: comma-separated CSS `font-family` stacks walk left to right per code point, generic families (`sans-serif`, `serif`, `monospace`, `system-ui`, `emoji`) and platform default fonts are appended as fallbacks, and the engine renders COLR v0/CPAL color layers, CBDT/CBLC PNG bitmap strikes and monochrome fallbacks; bold weights use a matching registered face or synthesised heavier strokes.

### F. Navigation and app structure

- [x] Router / stack navigator with history.
- [x] Deep links and URL scheme handling: `parseDeepLink`, `isDeepLinkUrl`, `findLaunchUrl`, `getLaunchUrls`/`getInitialUrl`/`consumeInitialUrl`, `onOpenUrl`/`dispatchOpenUrl`, `pollUrlEvents` and host-backed `registerUrlScheme`/`unregisterUrlScheme` (Windows registry, Linux `.desktop` + `xdg-mime`). Launch links come from `host.launchUrls`, Windows receives running links through `WM_COPYDATA`, and `hollow_poll_url` drains the shared URL queue on every window tick.
- [x] App lifecycle events (focus/blur, background/foreground, quit): backends push `hollow_poll_lifecycle_event` codes `(window_id << 8) | type` (focus, blur, background, foreground, quit); `pollLifecycleEvents()`, `dispatchLifecycleEvent()`, `getAppState()`, `subscribeAppState()`, `useAppState()`, `useAppActive()`, `onAppLifecycle()` and `resetLifecycleState()` expose the state, and focus events update the active window.
- [x] Multiple windows: `openWindow()` and additional `createWindow()` calls use `hollow_create_window_ex` with frameless/topmost/positioned flags; each window keeps its own component tree, render loop and native command queue. `listWindows()`, `listWindowIds()`, `getWindowState()`, `selectWindow()`, `getActiveWindowId()`, `subscribeWindowState()` and `useWindowState()` manage them; closing a window moves focus to a remaining one and the last close resets shared state.
- [x] Persistent settings/storage API: `createStorage` / `getStorage` / `storage` key-value stores, `useStoredState`, typed `createSettings` / `useSetting`, and `createMemoryStorageBackend`. The Bun host saves one versioned JSON document per namespace under the app's data folder (atomic writes, `HOLLOW_STORAGE_DIR` override); hosts without a storage backend (Android/QuickJS today) fall back to the same in-memory API.
- [x] Window sizing, centering, min/max constraints, and maximize/fullscreen controls: per-window title/size/position getters and setters, `centerWindow()`, min/max client-size bounds, `maximizeWindow()` / `unmaximizeWindow()` / `minimizeWindow()` / `restoreWindow()` and `isWindowMaximized()` / `isWindowMinimized()`, plus `WindowOptions` (`title`, `x`, `y`, `center`, `minWidth`, `minHeight`, `maxWidth`, `maxHeight`, `maximized`, `frameless`, `alwaysOnTop`, `fileDrop`). Native fullscreen remains available through `setFullscreen`/`toggleFullscreen` and `<Video>`.
- [x] Drag-and-drop files and clipboard image support: `enableFileDrop()`, `onFileDrop()` and `pollFileDropEvents()` deliver dropped paths and drop coordinates from OS drops (Windows `WM_DROPFILES`, Linux XDND, shared `hollow_platform_push_drop` queue); `readClipboardImage()`, `writeClipboardImage()`, `readNativeClipboardImage()`, `clipboardImageFromRgba()` and `rgbaToPng()` read/write top-down RGBA clipboard images (PNG on Windows/Linux, in-process pixels on Android/stub) and return PNG bytes plus a `data:image/png;base64,...` URL for `<Image>`.

### G. Platform integration

- [x] Windows and Linux windowing, input, scrolling, clipboard, and folder picker.
- [x] Refresh-rate-aware tick loop.
- [x] Windows file dialogs (`IFileOpenDialog` / `IFileSaveDialog`), notifications and system tray, plus Linux GTK 3 file dialogs/folder picker and D-Bus notifications without helper binaries (see [Platform APIs](#file-dialogs-notifications-and-the-system-tray-windows-and-linux)).
- [x] Linux system tray icon: X11 `_NET_SYSTEM_TRAY_S0` selection owner with an XEmbed icon window that serves `_NET_SYSTEM_TRAY_OPCODE`/`_XEMBED` messages, receives button and tooltip clicks through `XSendEvent`, and emits `click`, `right-click`, `double-click` and `notification-click` events (`showTrayIcon`/`hideTrayIcon`/`onTrayEvent`).
- [x] macOS backend (`Core/macos/macos.m`, AppKit + CoreGraphics, built on macOS with `bun run build --platform=darwin` into `libhollow-darwin-<arch>.dylib`): windows, input, clipboard, menus/dialogs, notifications, tray status item, monitors, theme, native plugins, media fallback and every other ABI symbol.
- [x] Android: the soft keyboard opens and closes on text field focus (plus `setSoftKeyboard`), the hardware/gesture Back button is routed through the Back hook (`onBackButton`/`useBackButton` + `hollow_set_back_handler`), text and clipboard content handle non-ASCII UTF-8, the SAF document picker and folder picker are asynchronous (`hollow_pick_file_async` + `hollow_poll_pick_result`), and `bun run build:android --release` runs `assembleRelease` (signing is configured with `HOLLOW_KEYSTORE`/`HOLLOW_KEYSTORE_PASSWORD`/`HOLLOW_KEY_ALIAS`/`HOLLOW_KEY_PASSWORD` or `build/android/keystore.properties`; without a keystore it builds an unsigned release APK).
- [x] Networking API on the embedded QuickJS host (`fetch`): `fetch(url, options)` and `fetchJson()` return a `Response`-like object (`status`, `ok`, `headers`, `text()`, `json()`, `bytes()`, `arrayBuffer()`), backed by the QuickJS host's platform HTTP helper (Java `HttpURLConnection` on Android) and Bun's native `fetch` on desktop.
- [x] File system API exposed to app code on both hosts (`runtime/fs.ts`, exported from `@vaderjs/hollow`): `getPaths()` (data/cache/temp/assets dirs), `exists`, `stat`, `readFile`/`readTextFile`, `writeFile`/`writeTextFile`, `readDir`, `mkdir`, `remove`, `rename`, relative to the app data folder, over `node:fs` on Bun and POSIX calls in `hollow_quickjs.c` on Android/QuickJS.
- [x] Native module / plugin escape hatch: `loadNativeModule(path, { name })` loads a shared library exporting `hollow_plugin_invoke(method, args_json)` (optional `hollow_plugin_dispose`) on Windows/Linux/macOS, or a Java class with static `String method(...)` on Android, and exposes `call`/`callRaw`/`unload` through `hollow_native_module_load`/`hollow_native_module_call`/`hollow_native_module_unload`.
- [x] OS theme and appearance change events: `getSystemTheme()`, `getColorScheme()`, `onColorSchemeChange()`, `useColorScheme()`, `refreshColorScheme()` and the `hollow_get_system_theme`/`hollow_poll_appearance_event` ABI pair; the window tick drains appearance changes on Windows, Linux, macOS and Android.
- [x] Display scale and monitor information exposed to app code: `getDisplayScale()`, `listMonitors()`, `getPrimaryMonitor()`, and `getDisplays()` over `hollow_get_scale_factor`/`hollow_list_monitors`, returning name, bounds, work area, scale and primary flag per monitor (Windows, Linux, macOS, Android, stub fallbacks).

### H. Developer experience

- [x] `bun run build`: bundles the app, builds the native library, and produces a single executable (or an Android project).
- [x] Crash log for uncaught errors and rejected promises in a per-user state directory.
- [x] In-window error overlay with message and stack trace.
- [x] `--console` builds for console output; `--aot` / `--trim` for smaller executables.
- [x] Windows exe metadata (icon, version, description, publisher) on Windows hosts.
- [x] Hot reload / fast refresh for app code: `bun run dev` rebuilds the app bundle and swaps the root into the live window (component state resets; runtime files need a restart).
- [x] Component and layout inspector.
- [x] Project scaffolding CLI (`create-hollow-app`): `bun run create-app <folder>` (or `hollow create`) scaffolds a runnable starter app wired to the `hollow` CLI (`hollow dev`, `hollow build`).
- [x] Actionable runtime diagnostics for invalid props, unsupported styles, and layout overflow: `runtime/validate.ts` checks rendered nodes and layout results every frame and reports suggestions through `reportDiagnostic` (sources `props`, `style`, `layout`), surfaced in `getDiagnostics()`, the F3 HUD and the error overlay.
- [x] Source maps and readable stack traces in packaged builds: `bun run build` embeds an inline source map, and `runtime/stack-trace.ts` (`normalizeStack`, `normalizeStackPath`, `hideInternalFrames`, `STACK_FRAME_LIMIT`) turns Bun's embedded bundle paths into readable frames for the error overlay and crash log.
- [x] API reference generated from exported TypeScript types: `bun run api:docs` runs `scripts/api-docs.ts` over `runtime/api.ts` to write `docs/api.html` and `docs/assets/api-data.js`, covering every export with signatures, members and JSDoc summaries.

### I. Accessibility

- [x] Accessibility tree export: `buildAccessibilityTree()`, `serializeAccessibilityTree()` (json/text) and `encodeAccessibilityTree()` (the native `hollow-a11y-v1` record stream) expose roles, names, descriptions, values, states, bounds, actions and hierarchy; `syncAccessibilityTree()` pushes the tree through `hollow_a11y_set_tree`. Windows implements a live in-process UI Automation provider (`Core/win32/uia_bridge.c`: IRawElementProviderSimple/Fragment/FragmentRoot plus Invoke, Toggle, Value, RangeValue, SelectionItem and ExpandCollapse patterns, focus/structure events and an action queue polled via `hollow_a11y_poll_action`); Linux stores the latest tree for accessibility clients but has no live AT-SPI bridge yet; macOS, Android and the QuickJS/stub backends keep the tree in-process and return fallbacks.
- [x] Keyboard operability for every control: Button, RouterLink, TextInput, TextArea, Checkbox, Switch, RadioGroup, Select, Slider, Progress, Toggle, Tabs, Accordion/ActionBar, Dialog (focus scope traps Tab, Escape closes, focus restores), DropdownMenu (arrow/Home/End roving, Enter/Space, Escape), Calendar and DatePicker (arrow/Home/End/PageUp/PageDown with roving tabindex), DateTimePicker and DataTable rows respond to keyboard input, and every clickable control is reachable by Tab in a configurable order.
- [x] Screen reader announcements: `announce(message, { priority, source, label })` records and forwards polite/assertive announcements through `hollow_a11y_announce` (a custom bridge can replace the native call); `aria-live` regions are announced automatically when their text changes after the first frame; `getAnnouncements()`, `clearAnnouncements()`, `useAnnouncements()`, `useAnnounce()` and the `announcements` config toggle manage the history.
- [x] Respect OS text scaling and high-contrast settings: `hollow_get_text_scale` (Windows `TextScaleFactor` registry value, GNOME/GTK settings on Linux, `HOLLOW_TEXT_SCALE` override) scales layout font sizes and text wrapping; `hollow_get_high_contrast` (Windows `SPI_GETHIGHCONTRAST`, macOS Increase Contrast, GNOME/GTK or `HOLLOW_HIGH_CONTRAST` on Linux) switches `ThemeProvider` to the high-contrast palette; `pollAccessibilitySettings()` emits changes and `useTextScale()`, `useHighContrast()`, `useSystemAccessibility()`, `subscribeAccessibility()` let apps react. `configureAccessibility({ textScale, highContrast })` overrides the system values per app.
- [x] Accessible names, roles, values, and disabled/selected state for controls: ARIA props (`role`, `aria-label`, `aria-labelledby`, `aria-describedby`, `aria-description`, `aria-valuenow`/`aria-valuemin`/`aria-valuemax`/`aria-valuetext`, `aria-checked`, `aria-selected`, `aria-pressed`, `aria-expanded`, `aria-haspopup`, `aria-controls`, `aria-current`, `aria-level`, `aria-modal`, `aria-required`, `aria-invalid`, `aria-readonly`, `aria-hidden`, `aria-live`, `aria-disabled`) flow through layout into the accessibility tree, and the component library (including Button, Label, TextInput, Checkbox, Switch, RadioGroup, Select, Slider, Progress, Toggle, Dialog, DropdownMenu, Tabs, Breadcrumb, Calendar, DatePicker, DateTimePicker) forwards and derives them.
- [x] Focus order and focus ring behavior configurable per app: `configureAccessibility({ focus })` selects `dom`, `tree` or custom `orderIds` tab order, optional wrap, and a focus ring style (`ring`, `outline`, `underline`, `none` with color, width, offset, radius and visibility) painted around the focused node; `pushFocusScope`/`popFocusScope` confine Tab to modal containers such as dialogs.
- [x] Accessibility audit checks in component tests: `auditAccessibility(layout)` checks interactive names/roles/focusability, textbox labels, ARIA validity and references, heading order, duplicate ids, hidden focusables, small targets (24 px minimum), text contrast and positive tabIndex; `reportAccessibilityAudit()`, `formatAccessibilityAudit()` and `useAccessibilityAudit()` report through the diagnostics ring, and the per-frame audit is off by default (`configureAccessibility({ audit: true })` enables it).

### J. Testing and quality

- [x] `bun test` suite with a host stub covering render, hooks, memoization, layout, paint, images, animation, input, scrolling and the error overlay.
- [x] UI-level interaction tests driving a real native window: `bun run test:native` (after `bun run build`) opens real OS windows, injects mouse/keyboard input at the OS level and asserts state updates, window-title changes and text input on Windows and Linux (`test/native/ui-window.native.tsx`, helpers in `test/native/harness.ts`).
- [x] Golden-image / screenshot tests per backend: OS screen captures of real windows compare against committed PNGs in `test/golden/win32/` and `test/golden/linux/` with channel and mismatch-ratio tolerance (`test/native/golden.native.tsx`, `test/native/png.ts`; refresh with `HOLLOW_GOLDEN_UPDATE=1`).
- [x] Cross-platform CI matrix (Windows and Linux build + test): `.github/workflows/hollow-checks.yml` runs unit/property tests on both Windows and Linux alongside the native build, ABI check, real-window interaction tests and golden tests (Linux under Xvfb with `xdotool`).
- [x] Fuzzing of the CSS parser and layout engine: seeded random tests of the TypeScript CSS/layout helpers (`test/fuzz.test.ts`) and a native C fuzzer for `hollow_css.c` (`test/fuzz-css.c`, also run under AddressSanitizer and UndefinedBehaviorSanitizer in CI).
- [x] Property-based tests for layout invariants and event hit testing: randomized row/column flow trees checked against a reference layout model, flex-grow distribution, click hit-testing oracle including clipped overflow (`test/property.test.tsx`).
- [x] Native backend ABI conformance checks run on every supported platform: `bun run abi:check` validates header/SCHEMA/QuickJS/backend source parity plus PE, ELF and Mach-O exports (`scripts/abi-check.ts`, self-tested by `test/abi-conformance.test.ts`), and CI runs it against the built Windows DLL, Linux `.so`, macOS `.dylib` and Android NDK `.so`.

### K. Ecosystem and distribution

- [x] Public documentation site with a component reference: static HTML/CSS/JS in `docs/` (no build step, no external assets, works from `file://`) with an overview (`index.html`), a searchable component reference (`components.html`, 57 entries in 10 categories with props, copyable examples and static mockups), built-in guides (`guides.html`), the generated API reference (`api.html` + `assets/api-data.js` from `bun run api:docs`) and an examples gallery (`examples.html`); `.github/workflows/pages.yml` publishes `docs/` to GitHub Pages on every push to `main`.
- [x] Example apps gallery (the Atelier storefront is the first): runnable apps under `examples/` - Atelier storefront (`examples/atelier/`, `bun run examples/atelier/main.ts`), Notes (`examples/notes/`, a `useStoredState`-backed notes app) and Pulse dashboard (`examples/dashboard/`, `DataTable` + `ThemeProvider`). `docs/examples.html` is the gallery page; `test/examples.test.ts` checks that every example folder has `main.ts` and `app.tsx`, is listed on the page with its source link, and bundles with `Bun.build`.
- [x] Installer generation (MSI/NSIS, .deb/AppImage): `hollow package` (`bun run package`) builds the desktop executable and writes installer definitions under `build/installers/` — NSIS (`.nsi`) and WiX v4 (`.wxs`) on Windows, a Debian control tree and AppDir for AppImage on Linux — and produces final artifacts in `dist/` when `makensis`/`wix`, `dpkg-deb` or `appimagetool` are on PATH. `--target`, `--format`, `--arch`, `--skip-build`, `--no-install-tools` and `--app-root` select what to package; missing tools are installed automatically through winget/choco/scoop, apt/dnf/pacman/zypper, `dotnet tool` or a GitHub download for appimagetool (disable with `--no-install-tools` or `HOLLOW_NO_INSTALL_TOOLS=1`; `--install-tools` is still accepted and also runs `wix eula accept wix7` for the WiX v7+ EULA), and when installation fails or is disabled the definitions stay in place and the command exits non-zero with the exact finish command and manual steps. Linux packages include the media stack: the `.deb` declares the GTK 3/GStreamer runtime and codec packages, and the AppImage bundles the GStreamer runtime and codec plugin libraries when packaged on a Linux host with GStreamer installed.
- [ ] Auto-update mechanism.
- [ ] Release signing for Windows and Android.
- [ ] Package registry publishing and semver policy.
- [ ] Third-party component library conventions.
- [ ] Navigation and animation libraries built on the core primitives.
- [ ] Theming and icon packages with a documented compatibility policy.
- [ ] Starter templates for desktop utilities, dashboards, and mobile apps.
- [ ] Versioned migration guides and deprecation policy.

---

## Current Development Priorities

### Component Runtime

- [x] `useRef`, `useMemo`, `useCallback`, and `useReducer`.
- [x] Context creation and consumption (`createContext` / `useContext`).
- [x] Stable keyed component identity and unmount cleanup.
- [x] Automated typecheck and runtime unit-test pipeline.
- [x] Component memoization and bailout support (`memo()` with custom compare).
- [x] Explicit render/commit phases and robust state batching.
- [ ] Broader lifecycle and reconciliation stress coverage.

### UI Components

- [x] Buttons and interactive controls.
- [x] TextInput and TextArea with caret, keyboard editing, word navigation, selection, clipboard, undo/redo, and pointer drag selection.
- [x] Dropdowns, checkboxes, switches, and radio groups.
- [x] Dynamic keyed lists through JSX mapping.
- [x] Dialogs, modals, and menus: `Dialog` gains `role` ("dialog" / "alertdialog"), `closeOnEscape`, `initialFocus` and an `actions` alias, and `AlertDialog` builds a confirmation modal on it (role="alertdialog", no close button, Cancel/Confirm actions, initial focus on Cancel, focus restored after closing). `Popover` anchors a dismissible panel to a cloned trigger (below/above, start/end alignment, render-function close). Menus share one `MenuItem` model (normal items, separators, labels, checkbox/radio entries with `checked`/`onCheckedChange`, optional icons) across `DropdownMenu` (moved to `runtime/components/menus.tsx`, re-exported from `overlays.tsx`), `ContextMenu` and `Menubar` (arrow-key navigation between menus, Escape restores focus, outside-click backdrop). Right-clicks travel through four new shared ABI exports (`hollow_has_right_click`, `hollow_get_right_click_x`, `hollow_get_right_click_y`, `hollow_clear_right_click`, 133-symbol ABI) into any node's `onContextMenu(localX, localY, absX, absY)`; absolute-positioned auto-height boxes with `bottom` now anchor by their bottom edge. Covered by `test/overlays.test.tsx` (10 tests).
- [x] Public image component and resource pipeline (`<Image>`, bundled / remote / local / data-URL sources).

### Interaction Systems

- [x] Keyboard event handling (Windows backend).
- [x] Focus management for explicitly focusable nodes.
- [x] Tab / Shift+Tab keyboard navigation.
- [ ] Drag and drop.
- [ ] Improved event propagation and bubbling/capture semantics.
- [x] Accessibility foundations.

### Native Platform Integration

- [x] Linux backend (X11 + Cairo; clipboard through X11 selections; native GTK 3 file/folder dialogs and D-Bus notifications; audio/video through GStreamer 1.0).
- [ ] macOS backend.
- [x] Shared native API contract (133 symbols across Windows, Linux, macOS and Android).
- [x] Native open/save/folder dialogs on Windows and Linux (GTK 3 on Linux); Android stubs the symbols and returns unavailable.
- [x] Windows system clipboard integration (UTF-8).
- [x] Linux clipboard integration (UTF-8; X11 CLIPBOARD selection).
- [x] Windows notifications (tray balloon / system toast via `Shell_NotifyIconW`).
- [x] Linux notifications through the freedesktop.org notification service on the D-Bus session bus.
- [ ] Window management (programmatic move/resize/minimize/maximize).
- [x] Windows system tray icon with click, right-click, double-click and notification-click events.

### Runtime and Developer Experience

- [x] Application packaging.
- [x] Single-file application builds.
- [x] Resource bundling.
- [x] Hot reload (dev mode: `bun run dev`).
- [x] Runtime error handling (error overlay in the window, crash log for uncaught errors).
- [x] Developer debugging tools.
- [x] Native backend auto-detection.

---

## Current Technology

| Technology | Responsibility |
|---|---|
| TypeScript | Runtime and application logic |
| JSX | Component authoring |
| Bun | JavaScript execution and FFI |
| C | Native backend |
| Bun FFI | TypeScript-to-native communication |
| DLL / SO / DYLIB | Platform-specific native libraries |

---

## Development Philosophy

Hollow is being developed around several principles:

1. **No WebView dependency:** Applications should render through native functionality rather than embedding a browser.
2. **Write once, run across platforms:** Application code should remain platform-independent.
3. **Native execution:** Platform-specific functionality belongs in native libraries.
4. **Lightweight runtime:** Avoid unnecessary framework and browser overhead.
5. **Controlled architecture:** Rendering, layout, state, and component execution should belong to Hollow.
6. **Precompiled native backends:** Native compilation should happen during development or distribution builds, not normal application startup.

---

## Long-Term Vision

The goal is to turn Hollow into a complete native desktop application platform for VaderJS.

Developers should eventually be able to create:

- Desktop dashboards.
- Productivity applications.
- Settings utilities.
- Data management tools.
- File management applications.
- Business software.
- Custom desktop interfaces.

All using TypeScript and JSX, backed by Hollow's own runtime and native rendering infrastructure.

**Hollow is currently in its foundational runtime development stage.**

The native Windows backend, component rendering, layout foundations, and initial state/effect systems are working. The next major milestone is turning these foundations into a complete application development environment.


---

## Bun package experience (early)

The repository now exposes a package entrypoint, the `hollow` and `create-hollow-app` CLI bins and a shadcn/ui-style starter component library.

### Install from GitHub

Until a registry release exists, install directly from the repository:

```sh
bun add github:MalikWhitten67/Hollow-Framework#main
```

Hollow currently requires Bun because its native bridge uses `bun:ffi`.

### JSX configuration

In the consuming application's `tsconfig.json`:

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "@vaderjs/hollow"
  }
}
```

### First window

`launchApp` creates the native window and runs the event loop. Window dimensions default to 900 × 600.

```tsx
import {
  launchApp, Button, TextInput, Checkbox, Switch, Select,
  Column, Row, Text, Card, useState,
} from "@vaderjs/hollow";

function Main() {
  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [plan, setPlan] = useState("starter");

  return (
    <Column gap={16} padding={24}>
      <Text style={{ fontSize: 26 }}>Welcome to Hollow</Text>
      <Card>
        <Text>Account</Text>
        <TextInput value={name} onChange={setName} placeholder="Your name" />
        <Checkbox checked={enabled} onChange={setEnabled}>Enable notifications</Checkbox>
        <Switch checked={enabled} onChange={setEnabled}>Active</Switch>
        <Select value={plan} onChange={setPlan} options={[
          { label: "Starter", value: "starter" },
          { label: "Pro", value: "pro" },
        ]} />
        <Row gap={10}>
          <Button onClick={() => console.log({ name, enabled, plan })}>Save</Button>
          <Button variant="secondary" onClick={() => setName("")}>Reset</Button>
        </Row>
      </Card>
    </Column>
  );
}

await launchApp(() => <Main />, { width: 900, height: 600 });
```

### React-style runtime APIs

- Hooks: `useState`, `useEffect`, `useRef`, `useMemo`, `useCallback`, `useReducer`, `useId`, `createContext`, `useContext`, and `useImperativeHandle`.
- Refs: `ref` callbacks or ref objects on host elements receive a `HollowNodeHandle` (`rect`, `focus()`, `blur()`, `isFocused()`); `forwardRef()` forwards refs through function components; built-in controls, `TextInput`/`TextArea`, and `ScrollView` expose imperative handles.
- Layout: `Column`, `Row`, `Card`, `Divider`, and `Text`.
- Controls: `Button`, `TextInput`, `TextArea`, `Checkbox`, `Switch`, `RadioGroup`, and `Select`.
- JSX components, props, event callbacks, fragments, and keyed children.

The goal is familiar React authoring, not browser compatibility: Hollow renders through its own native backend and does not embed Chromium or WebView.

### Create a new app (`create-hollow-app`)

Scaffold a separate project folder that depends on `@vaderjs/hollow` and runs through its `hollow` CLI:

```sh
bun run create-app ../my-notes     # from a Hollow checkout (links this checkout)
bunx create-hollow-app my-notes    # installed CLI (bin: create-hollow-app)
bun run hollow -- create my-notes  # or through the hollow bin (hollow create)
```

The generated project contains a `package.json` (scripts `dev`, `build`, `build:android` and `typecheck`, plus the `"hollow"` section the build reads), a strict `tsconfig.json` with JSX typed through `@vaderjs/hollow`, a starter `src/app.tsx` (ASCII-only so it also runs on QuickJS) that shows the component library and a two-screen `Router` stack (`RouterLink` to a details screen, `useParams` for its `name` param, `useRouter().back()` and the history position), a `.gitignore` and a `README.md`:

```sh
cd ../my-notes
bun install
bun run build     # compiles the native backend into Core/build/ and packages dist/<Name>.exe
bun run dev       # hot-reload window (F12 inspector, F3 performance HUD)
```

Run `bun run build` once before the first `bun run dev`: dev mode does not compile the native library, it only rebuilds the app bundle on each save. The runtime, native C sources and build scripts always come from the installed `@vaderjs/hollow` package; `dist/`, `build/` and `Core/build/` are written inside the app folder.

| Option | What it does |
| --- | --- |
| `--template=<name>` | Template to use (`starter`, the default). |
| `--name=<pkg-name>` | Package name (default: derived from the folder name: `my-notes` gives package `my-notes`, executable `MyNotes` and display name "My Notes"). |
| `--hollow=<spec>` | Dependency spec written to `package.json`. Default: the checkout the CLI runs from as `file:<relative path>`, or `github:MalikWhitten67/Hollow-Framework#main` when the CLI runs from an installed package. |
| `--force`, `-f` | Scaffold into a non-empty folder (unrelated files are kept, template files are overwritten). |
| `--no-install` | Skip the `bun install` that runs after scaffolding. |
| `--help`, `-h` | Show usage. |

The `hollow` bin (in a checkout also `bun run hollow -- <command>`) runs the scripts against the app in the current directory:

| Command | What it does |
| --- | --- |
| `hollow dev [--entry=<path>]` | Dev mode with hot reload for the app in the current directory (or `--app-root=<dir>`). |
| `hollow build [--app-root=<dir>] ...` | Desktop executable into `dist/`; accepts the same options as `bun run build` (`--platform`, `--aot`, `--trim`, `--console`, `--windows-*`, ...). |
| `hollow build:android` | Same as `hollow build --platform=android`. |
| `hollow package [options]` | Build desktop installers: NSIS/WiX MSI on Windows, `.deb`/AppImage on Linux (`--target`, `--format`, `--arch`, `--skip-build`, `--install-tools`, `--app-root`); prints install steps for missing tools, or installs them automatically with `--install-tools`. |
| `hollow create [folder]` | Scaffold a new app (same options as `create-hollow-app`). |
| `hollow --version` | Print the Hollow version. |

Inside a Hollow checkout the same scripts stay available as `bun run dev`, `bun run build`, `bun run package` and `bun run create-app`. Checked end to end on Windows from a scaffolded app: `bun install`, `bun run typecheck`, `bun run build` (writes `dist/<Name>.exe` and `Core/build/hollow.dll` in the app) and `bun run dev` with a hot-reloaded edit. Running `hollow build` for Linux or Android from a scaffolded app has not been tried yet.

### Installers and packaging

`hollow package` (also `bun run package` in a checkout or scaffolded app) turns the desktop executable into installers. By default it rebuilds the executable for the current platform first; pass `--skip-build` to package an existing `dist/<Name>[.exe]`.

```sh
hollow package                         # all formats for this OS/arch (installs missing tools automatically)
hollow package --format=nsis           # Windows: NSIS setup .exe
hollow package --target=win32 --format=all --arch=x64
hollow package --target=linux --format=deb,appimage
hollow package --skip-build            # reuse dist/<Name>[.exe]
hollow package --no-install-tools      # stage definitions only; do not install missing tools
```

Options: `--target=win32|linux|all` (default: this host's target), `--format=nsis|msi|deb|appimage|all` (comma-separated, default: every format for each target), `--arch=x64|arm64` (default: host arch), `--skip-build`, `--no-install-tools` (`HOLLOW_NO_INSTALL_TOOLS=1` does the same), `--install-tools` (still accepted; also accepts the WiX EULA), `--app-root=<dir>`, `--name=<name>`, `--version=<v>` and `--help`.

| Target | Format | Generated definition under `build/installers/` | Artifact in `dist/` | External tool |
| --- | --- | --- | --- | --- |
| Windows | `nsis` | `windows/nsis/<Name>.nsi` (per-user install under `%LOCALAPPDATA%\Programs\<Name>`, Start Menu + Desktop shortcuts, uninstaller and Add/Remove Programs entries) | `<Name>-<version>-setup.exe` | `makensis` (NSIS 3) |
| Windows | `msi` | `windows/msi/<Name>.wxs` (WiX v4 per-user MSI, Start Menu shortcut, major-upgrade rule) | `<Name>-<version>-<arch>.msi` | `wix` (WiX v4+, e.g. `dotnet tool install --global wix`; WiX v7+ also needs `wix eula accept wix7` once) |
| Linux | `deb` | `linux/deb/<package>_<version>_<arch>/DEBIAN/control` (GTK 3/GStreamer `Depends`, codec `Recommends`) plus `usr/bin`, `.desktop` entry and icon | `<package>_<version>_<arch>.deb` | `dpkg-deb` |
| Linux | `appimage` | `linux/appimage/<Name>.AppDir` with `AppRun`, `usr/bin`, `.desktop`, PNG icon and (on a Linux host with GStreamer) `usr/lib/hollow-gstreamer/` | `<Name>-<version>-<arch>.AppImage` | `appimagetool` (and FUSE, or `APPIMAGE_EXTRACT_AND_RUN=1`) |

Metadata comes from `package.json` `"hollow"` (`name`, `appName`, `version`, `description`, `publisher`, `copyright`, `homepage`, `icon`) or `package.json` fallbacks; `--name` and `--version` override it. Windows uses a `.ico` icon (auto-detected at `assets/icon.ico`, `icon.ico`, `build/icon.ico`, `resources/icon.ico`, `assets/app.ico`, `app.ico`); Linux uses a `.png` (`assets/icon.png`, `icon.png`, `build/icon.png`, `resources/icon.png`, ...) and generates a 256x256 fallback PNG when none exists. Missing tools are installed automatically before packaging: NSIS through winget/choco/scoop, the .NET SDK plus `dotnet tool install --global wix`, `dpkg-dev`/`dpkg` through the Linux package manager (via `sudo -n`), and appimagetool downloaded into `~/.local/bin`; Hollow also checks the tools' usual install locations afterwards. Pass `--no-install-tools` (or set `HOLLOW_NO_INSTALL_TOOLS=1`) to skip automatic installation and only stage the definitions. If an automatic install fails or is disabled, the definition is still written, the exact finishing command and the manual install steps are printed, and the command exits non-zero so CI notices. `--install-tools` is still accepted for compatibility and additionally agrees to the WiX v7+ Open Source Maintenance Fee EULA by running `wix eula accept wix7` on your behalf — only use it if you agree to that license (without it, a WiX EULA failure prints the command for you to run once). `build/` is gitignored and can be deleted once `dist/` has the installers. The Linux backends must be built on Linux (with gcc/X11/Cairo, plus optional GTK 3 for dialogs and notifications and GStreamer 1.0 for audio/video) to produce a runnable `dist/<Name>`; the NSIS/WiX/Linux definitions and staging are generated on any host. On drives whose folder permissions are too open for `dpkg-deb` (such as WSL's `/mnt/c`), the `.deb` is built from a temporary copy with normal permissions while `build/` keeps the staged tree.

Linux installers include the media runtime. The `.deb` declares `Depends: libx11-6, libcairo2, libgtk-3-0, libgstreamer1.0-0, libgstreamer-plugins-base1.0-0, gstreamer1.0-plugins-base, gstreamer1.0-plugins-good` and `Recommends: gstreamer1.0-plugins-bad, gstreamer1.0-plugins-ugly, gstreamer1.0-libav` (apt installs Recommends by default, adding H.264/AAC decoding). When packaging runs on Linux with a GStreamer 1.0 runtime installed, the AppImage also bundles a curated plugin set, the GStreamer libraries, the plugin scanner and their non-system codec/audio/network library dependencies under `usr/lib/hollow-gstreamer/`; `AppRun` points `LD_LIBRARY_PATH`, `GST_PLUGIN_SYSTEM_PATH_1_0`, `GST_PLUGIN_SCANNER` and a per-app `GST_REGISTRY_1_0` at the bundle and otherwise falls back to the system GStreamer. Desktop libraries (glibc, X11/GL/Wayland, GTK 3, cairo/fonts, glib, D-Bus, zlib/bz2/lzma/zstd, ...) still come from the host. Missing plugins such as `libgstlibav.so` are named in a packaging note, so install the codec package and package again to include them.

### Dev mode

Keep `launchApp(() => <App />, options)` at the top level of the entry file and run:

```sh
bun run dev                        # entry from "hollow".entry in package.json
bun run dev --entry=src/app.tsx    # or an explicit entry
hollow dev                         # the same runner through the CLI (what scaffolded apps call)
```

Save any project file and the window updates in place: the app is rebuilt into `build/dev/` (gitignored, deleted when the session ends) and the new root is swapped in. Component state starts fresh on each reload. Editing files under `runtime/` needs a restart of dev mode.

### Inspector and developer debugging tools

Dev mode turns both debugging tools on for the window. Pass `inspector: false` or `devtools: false` to opt out, or pass `inspector: true` / `devtools: true` to `launchApp` / `createWindow` to enable them outside dev mode.

- **Component and layout inspector (F12)** — a modal overlay. Moving the mouse highlights the node under the cursor (components or host elements, blue); clicking pins it (amber) and opens a details panel with the component chain, host tag, window and document rects, styles, props and hook state. Clipping, hidden nodes, scroll offsets and overlays are taken into account. Esc closes it; all input is swallowed while it is open.
- **Debug HUD (F3)** — a non-modal panel in the bottom-left corner showing the last frame's render/layout/paint/total time, paint command and host node counts, average and max over the last 120 frames, component render counts and the latest diagnostics. Because it is non-modal, clicks and keys still reach the app while it is open.

Both are backed by a plain TypeScript API that also works in tests and custom hosts:

```ts
import {
  inspectTree, formatInspectorTree,          // component/host tree snapshot + text dump
  getDiagnostics, reportDiagnostic, clearDiagnostics, formatDiagnostics,
  getDevToolsStats, resetDevTools, getComponentRenderCounts, formatDevToolsReport,
} from "@vaderjs/hollow";

console.log(formatInspectorTree());   // indented component/host dump
console.log(formatDevToolsReport());  // frame stats, top components, diagnostics
reportDiagnostic("warn", "my-feature", "cache miss");
```

Diagnostics are deduplicated (repeats bump `count`) and keep at most 100 entries. The runtime automatically reports duplicate sibling keys, invalid paint text commands, caught `ErrorBoundary` errors and uncaught render errors; add your own with `reportDiagnostic(level, source, message)`. Frame and render stats are recorded even while the HUD is closed. `createDebugOverlayController()` exposes the HUD to hosts that paint their own frames.

### Default theme and components

`@vaderjs/hollow` ships the shadcn/ui-style components and their token theme (opaque hex palette plus a translucent `overlay` scrim) by default. Override tokens with `ThemeProvider` / `mergeTheme`, or start from `darkTheme`; every built-in component reads `useTheme()`:

```tsx
import {
  Button, Card, CardContent, CardHeader, CardTitle, Input, Label, launchApp,
  Select, Switch, Tabs, TabsContent, TabsList, TabsTrigger, useTheme, useState,
} from "@vaderjs/hollow";

function App() {
  const { colors } = useTheme();
  const [name, setName] = useState("");
  return (
    <column style={{ flex: 1, padding: 20, gap: 16, background: colors.background, color: colors.foreground }}>
      <Card>
        <CardHeader><CardTitle>Profile</CardTitle></CardHeader>
        <CardContent>
          <Label>Name</Label>
          <Input value={name} onChange={setName} placeholder="Your name" />
          <Button onClick={() => console.log("saved", name)}>Save</Button>
        </CardContent>
      </Card>
    </column>
  );
}

launchApp(() => <App />, { width: 520, height: 760, padding: 0 });
```

`demo/app.tsx` showcases every component; run `bun run dev` to edit it with hot reload.

### Forms and validation

`useForm()` is a headless form helper; `Form`, `FormField`, `FormLabel`, `FormDescription` and `FormMessage` add labels, required markers, descriptions, error alerts and aria wiring. Inside a `FormField`, every built-in control (`Input`, `Textarea`, `Checkbox`, `Switch`, `RadioGroup`, `Select`, `Slider`) picks up the field's id, name, required/invalid state and `aria-*` attributes automatically.

```tsx
import {
  Button, Form, FormField, FormMessage, Input, Textarea, launchApp, useForm,
} from "@vaderjs/hollow";

function Signup() {
  const form = useForm({
    initialValues: { name: "", email: "", bio: "" },
    rules: {
      name: { label: "Name", required: true, minLength: 2 },
      email: { label: "Email", required: true, pattern: /^\S+@\S+$/ },
      bio: { maxLength: 140 },
    },
    validateOn: "blur", // "blur" (default) | "change" | "submit"
    onSubmit: async (values) => { await save(values); },
  });
  return (
    <Form form={form} label="Sign up">
      <FormField name="name" label="Name" description="Shown on your profile.">
        <Input {...form.field("name")} />
      </FormField>
      <FormField name="email" label="Email">
        <Input {...form.field("email")} />
      </FormField>
      <FormField name="bio" label="Bio">
        <Textarea {...form.field("bio")} />
      </FormField>
      {form.submitError ? <FormMessage>{form.submitError}</FormMessage> : null}
      <Button disabled={form.isSubmitting} onClick={() => { void form.handleSubmit(); }}>
        {form.isSubmitting ? "Creating..." : "Create account"}
      </Button>
    </Form>
  );
}

launchApp(() => <Signup />, { width: 520, height: 720, padding: 20 });
```

Field rules are all optional: `label` (used in default messages), `required` (`true` or a custom message), `minLength` / `maxLength` (strings), `min` / `max` (numbers), `pattern` (RegExp) and `validate` (one function or an array returning an error string or nothing). Numeric and pattern rules also accept `{ value, message }`. Rules run in the order required, length, range, pattern, custom, and empty optional values skip the format rules. Empty means `null`, `undefined`, `NaN`, blank strings, empty arrays and `false`, so `0` and `true` count as filled. Default messages are "`<label>` is required", "`<label>` must be at least N characters" (or "at most"), "`<label>` must be at least N" / "at most N" for numbers and "`<label>` is not valid" for patterns. A whole-form `validate(values)` handles cross-field checks and only fills fields that have no field-rule error.

- `validateOn: "blur"` (default) validates a field when it loses focus, `"change"` on every edit and `"submit"` only on submit or an explicit `validate()` / `validateField()`. After the first submit attempt edits revalidate, and a field that already shows an error revalidates as you type.
- `handleSubmit()` validates every field, marks them touched, focuses the first invalid control (in field order) and resolves `false` when invalid. When valid it runs `onSubmit(values, helpers)` (or the handler passed to `handleSubmit`), sets `isSubmitting` while an async handler is pending (double submits are ignored) and stores a thrown handler's message in `submitError`, cleared by the next edit or submit. `helpers` carries `form`, `values`, `reset`, `setValue`, `setError` and `setSubmitError`.
- Pressing Enter in a single-line `Input` submits the form; in a `Textarea` it inserts a newline. A standalone `<Input onSubmit={...} />` calls that callback instead.
- `FormField` renders the label (with a destructive `*` when required), the control, the description and the error message; clicking the label focuses the control. The message is a `role="alert"` text node with the field's message id, and an invalid control gets `aria-invalid`, a destructive border and `aria-describedby` pointing at its description and/or error. Use `showMessage={false}` and place `<FormMessage />` (or `FormLabel` / `FormDescription`) yourself for a custom layout; each message renders at most once per field.
- `form.field("email")` / `form.getFieldProps("email")` return props (`id`, `name`, `value`, `onChange`, `onBlur`, `onSubmit`, `required`, `invalid`, `aria-*`) to spread onto a control rendered outside a `FormField`; `Label htmlFor={form.controlId("email")}` labels it.
- The rest of the API: `values`, `errors`, `touched`, `dirty`, `isValid`, `isSubmitting`, `submitCount`, `submitError`, `validateOn`, `setValue(name, value, { validate? })`, `setTouched`, `blur`, `validateField`, `validate`, `setError`, `clearErrors(name?)`, `setSubmitError`, `reset(nextValues?)` (restores the initial values, or adopts `nextValues` as the new ones), `focus(name)`, `controlId(name)`, `isRequired(name)` and `getFieldProps`.
- Controls also accept `name`, `required`, `invalid`, `aria-label`, `aria-labelledby` and `aria-describedby` directly. `isEmptyFieldValue`, `validateFieldValue` and `validateFormValues` are exported for validation outside a component.

### Persistent settings and storage

`createStorage`, `getStorage` and the `storage` facade save JSON values across restarts. Each namespace is one versioned JSON document (`{ "version": 1, "values": { ... } }`). The Bun host stores it under the app's data folder: `%APPDATA%\Hollow\<App>` on Windows, `~/Library/Application Support/Hollow/<App>` on macOS and `$XDG_CONFIG_HOME/hollow/<App>` (or `~/.config/hollow/<App>`) on Linux. A desktop build pins `<App>` to the app name; in development it comes from `HOLLOW_APP_NAME`, the executable name or `package.json`. Set `HOLLOW_STORAGE_DIR` to point the whole folder somewhere else. Hosts without a storage backend (Android/QuickJS today) run the same API on an in-memory store for the session, so check `storage.persistent` when the UI should say whether settings will be remembered.

```tsx
import {
  DatePicker, Slider, Switch,
  createSettings, storage, useSetting, useStoredState,
} from "@vaderjs/hollow";

const settings = createSettings({
  targetDate: {
    default: "2026-12-31",
    validate: (value: unknown): value is string =>
      typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value),
  },
  slaTarget: {
    default: 75,
    validate: (value: unknown): value is number =>
      typeof value === "number" && value >= 10 && value <= 100,
  },
});

function Preferences() {
  const [compact, setCompact] = useStoredState("compact", false);
  const [targetDate, setTargetDate] = useSetting(settings, "targetDate");
  const [slaTarget, setSlaTarget] = useSetting(settings, "slaTarget");
  return (
    <column>
      <Switch checked={compact} onChange={setCompact}>Compact spacing</Switch>
      <DatePicker value={targetDate} onChange={setTargetDate} />
      <Slider value={slaTarget} onChange={setSlaTarget} />
      <text>
        {storage.persistent
          ? "Settings are saved on this device."
          : "Settings last for this session only."}
      </text>
    </column>
  );
}
```

Notes:

- `storage` is the shared `"settings"` store; `getStorage(namespace?)` returns the store for another namespace and `createStorage({ namespace?, backend? })` builds one explicitly. A store exposes `get(key, fallback?)`, `set(key, value)`, `remove(key)`, `clear()`, `has(key)`, `keys()`, `all()`, `subscribe(listener)` and the read-only `namespace`, `persistent` and `location` fields.
- Values are JSON-cloned on write and on read. `set()` throws `TypeError` for values JSON cannot represent (functions, symbols, `BigInt`, circular objects) and removes the key when given `undefined`. `set`, `remove` and `clear` return `true` when the change was persisted; a failed disk write keeps the change in memory for the rest of the session, reports a `storage` warning and returns `false` (in-memory stores always return `true`). A write that does not change the stored value does not notify listeners. Listeners receive the changed key, or `null` after `clear()`.
- `useStoredState(key, defaultValue, { storage?, validate?, parse? })` is `useState` backed by a store: it reads the saved value on first render, updates on the setter or when anything else writes the same key (or clears the store), and its setter takes a value or `(previous) => next`, reads the latest stored value for functional updates and returns whether the change was persisted. Pass `storage` to bind it to another store. A saved value that fails `validate` (or throws in `parse`) falls back to `defaultValue` with a `storage` warning.
- `createSettings(schema, { storage?, namespace?, prefix? })` declares typed settings with a `default` and optional `validate` / `parse` per key, and returns `get`, `set`, `reset`, `resetAll`, `values`, `subscribe`, `storageKey`, `schema`, `storage` and `prefix`. `useSetting(settings, key)` is the bound `useStoredState` for one setting. `prefix` namespaces the keys inside a shared store, and `reset` removes the stored value so the default applies again.
- A corrupt or unexpected document (invalid JSON, wrong shape, unknown `version`) reports a `storage` warning, loads as empty and is replaced by the next successful write. Writes go through a temporary file and rename where possible, so an interrupted write does not truncate the existing file. File names are derived from the URL-encoded namespace, so any string works as a namespace.
- For tests, private stores or a custom host, `createMemoryStorageBackend(initial?)` returns an in-memory `HollowStorageBackend` with a `snapshot()` helper; pass `backend: null` to `createStorage` for a fresh, isolated memory store. A host can supply its own backend through `HollowHost.storage` (`persistent`, `location?`, `read(namespace)`, `write(namespace, contents)`, `remove(namespace)`).

### File dialogs, notifications and the system tray (Windows and Linux)

`openFileDialog`, `saveFileDialog` and `pickNativeFolder` are implemented by the Windows and Linux backends; `showNotification` is implemented on both too. Windows uses `IFileOpenDialog` / `IFileSaveDialog` and `Shell_NotifyIconW`; Linux uses native GTK 3 file chooser dialogs and the freedesktop.org notification service over D-Bus. The system tray is Windows-only. On unsupported platforms (including Android) `openFileDialog` / `saveFileDialog` / `pickNativeFolder` throw, `showNotification` and `showTrayIcon` resolve `false`, and `hideTrayIcon` is a no-op, so guard them with `getHollowHost().platform`.

```tsx
import {
  hideTrayIcon, onTrayEvent, openFileDialog, saveFileDialog,
  showNotification, showTrayIcon,
} from "@vaderjs/hollow";

// Open / save dialogs use the native Windows COM UI or the GTK 3 file chooser on Linux.
const image = await openFileDialog({
  title: "Open image",
  filters: [
    { name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] },
    { name: "All files", extensions: ["*"] },
  ],
});
if (image) console.log("picked", image);

const target = await saveFileDialog({
  title: "Save report",
  defaultName: "report.pdf",
  filters: [{ name: "PDF", extensions: ["pdf"] }],
});

// System notification. Resolves true once handed to the OS, false if declined
// (for example with notifications disabled or Focus Assist on); Linux sends it
// through the D-Bus notification service and returns false without one.
await showNotification("Build finished", "All 96 tests passed");

// Tray icon (Windows only; tooltip + optional .ico path; defaults to the application icon).
await showTrayIcon({ tooltip: "Hollow Studio", icon: "C:\\app\\icon.ico" });

// Tray events are drained by the window's event loop on each tick.
const stop = onTrayEvent((event) => {
  // "click" | "right-click" | "double-click" | "notification-click"
  if (event === "click") console.log("reopen window from tray");
});
// Later: stop(); await hideTrayIcon();
```

Notes:

- Dialogs are modal and block the calling JS frame until the user picks a file or cancels; `openFileDialog` returns `null` on cancel. On Linux, building without GTK 3 makes the dialog symbols return unavailable (`null` / 0) instead of throwing.
- Linux file dialogs and the folder picker are native GTK 3 `GtkFileChooserDialog` windows, with no `zenity` / `kdialog` helper binaries. They need an X11 or Wayland display and the GTK 3 development library at build time (`pkg-config gtk+-3.0`); filters use the same `Label|*.ext;*.ext|...` syntax as Windows, and `*.*` is shown as `*`.
- Linux notifications call `org.freedesktop.Notifications.Notify` on the D-Bus session bus, so a notification daemon must be running; without a session bus or service, `showNotification` resolves `false`.
- Notifications and tray icons need a running Hollow window. On Windows the tray icon is anchored to its window handle; on Linux it is an XEmbed icon docked with the `_NET_SYSTEM_TRAY_S<screen>` manager (without a running tray manager `showTrayIcon` resolves `false`); on macOS it is a status item. All are removed when the window closes or `hideTrayIcon` is called.
- Tray balloon notifications follow Windows notification settings: they can appear as a toast or in the Action Center, or be suppressed silently while `showNotification` still resolves `true`.
- Windows 11 places new tray icons in the hidden-icons overflow (the `^` button next to the clock) by default; pin the app under Settings > Personalization > Taskbar > Other system tray apps to keep it on the visible taskbar.

### Current package limitations

- The package entrypoint and component exports are in place, but this is not yet a published npm package. Use the GitHub install command above.
- A native library must be built from the repository for the target OS/architecture with `bun run build` (Windows `hollow.dll` or Linux `libhollow-linux-<arch>.so`, written to `Core/build/`). Prebuilt libraries are not published yet. A macOS backend is implemented (`Core/macos/macos.m`, built on macOS with `bun run build --platform=darwin` into `Core/build/libhollow-darwin-<arch>.dylib`) but has not been compiled or run on a Mac in this environment.
- The Linux backend is usable for development (X11 + Cairo). Clipboard (X11 selection), file dialogs, folder picker and notifications are supported when built against GTK 3 and a running D-Bus notification service; audio and video are supported when built against GStreamer 1.0 and need the GStreamer runtime plugins for the codec in use (a missing decoder is reported by name with the package install hint; the Linux installers ship those plugins); the XEmbed system tray needs a running tray manager. Android uses the asynchronous SAF document/folder picker and exports the notification/tray symbols as stubs that report unavailable. See [docs/DESKTOP.md](docs/DESKTOP.md) for the feature table and verification status.
- Text controls are an early implementation. Selection, clipboard integration, IME composition, visual caret/selection rendering and multiline wrapping are still pending. Accessibility semantics (UIA tree, accessible names/roles/values/states, announcements, configurable focus order/ring and audit checks) are exposed through the runtime APIs and the 133-symbol ABI, with a live UIA provider on Windows; Linux stores the accessibility tree and announcements in-process without a live AT-SPI bridge, and macOS/Android/stub hosts return text-scale and high-contrast fallbacks.
- The current Select is an inline dropdown prototype, not yet a fully featured native popup.
- Persistent storage is file-backed on Bun desktop builds only. Android/QuickJS have no storage callbacks yet, so `storage`, `useStoredState` and `createSettings` keep values in memory for the session there (`storage.persistent === false`).
- The component library is intentionally small and evolving. Do not treat the current API as stable until the package reaches a tagged release.


---

## Performance & Memory Metrics

Recent runtime and native C backend optimizations yielded substantial latency, CPU, and memory improvements (measured on Windows x64 with Bun v1.5.0 running the **Atelier** storefront in `examples/atelier/main.ts`):

| Metric | Before | After | Improvement |
|---|---|---|---|
| **E2E 3-view render + layout + paint** (`AtelierApp`) | `577.72 ms` | `48.35 ms` | **~11.9× faster** ($O(2^d) \rightarrow O(N)$ column layout) |
| **Full test suite** (`bun test`, 19 tests) | `635 ms` | `108–124 ms` | **~5.5× faster** |
| **Idle CPU usage** | `~10%` | `0%` | Event-dirty cursor checks + adaptive idle polling |
| **Working set memory** | `121.9 MB` | `77.6 MB` | **~36% lower** (dynamic `CssNode` & `HollowCommand` buffers) |
| **Active frame pacing** | `60 Hz` (`16 ms`) | `120 Hz+` (`4–8 ms`) | Native `EnumDisplaySettingsW` refresh detection + immediate `WM_PAINT` flush |

Key drivers:
- **Linear $O(N)$ column translation** in `runtime/layout.ts` (eliminated redundant second-pass `calculateNode` recursion).
- **Zero-allocation CSS FFI buffer reuse** and **dirty-gated cursor hit-testing** in `runtime/hollow.ts`.
- **Dynamic C buffers** in `Core/common/hollow_css.c` and `Core/common/hollow_core.c` (replaced fixed `2048`-node and `16384`-command static BSS arrays).

---

## Atelier Storefront & Framework QA Suite

The interactive integration application lives in `examples/atelier/app.tsx` (`examples/atelier/main.ts`), and the automated test suite lives in `test/framework.test.tsx`.

Run on Windows or Linux after building the native library:

```sh
bun run build
bun run examples/atelier/main.ts
```

The storefront exercises multi-view navigation, category/price/stock filtering, live search with blinking caret, `useReducer` cart & promo calculations, nested scrollbars, `TextInput`, `TextArea`, `RadioGroup`, `Checkbox`, `Switch`, `Select`, and an interactive **QA Lab** tab for CSS cascade, clipboard, focus/Tab routing, and keyboard probes.

### Automated checks

```powershell
bun test
```

`test/framework.test.tsx` covers JSX/context/hooks lifecycle, keyed reconciliation, keyboard normalization & Unicode, word boundaries, pointer/focus/Tab routing, layout & CSS box-model rules, paint commands, nested scroll & drag, window scroll content height and scroll painting (canvas background plus overflowing children of a window-height root that scrolled out of view), workspace filesystem safety, and an E2E `AtelierApp` render/layout/paint smoke test. `test/framework-extras.test.tsx` covers `memo()` bailout, `ErrorBoundary` recovery/reset/cleanup, host refs and imperative handles (`forwardRef`, `useImperativeHandle`, text fields, scroll views, built-in controls), the DateTimePicker (calendar, time steppers, min/max range, popup flip/clamp in the viewport), the error overlay, the Dialog backdrop scrim, image sources, and the animation hook. `test/effects.test.tsx` covers `useEffect` cleanup guarantees: dependency changes, unmount, failed `ErrorBoundary` and `Suspense` renders, uncaught render failures, and throwing cleanups/effects. `test/data-table.test.tsx` covers table column sizing (fixed, content-sized, weighted flex, `minWidth`, header/body alignment), `TableRow` selection styling and click/Enter/Space activation, `DataTable` multiple and single selection (uncontrolled and controlled, select-all and mixed state, row clicks, disabled rows, captions, empty state) and the `Checkbox` indeterminate state. `test/split-pane.test.tsx` covers `SplitPane` horizontal and vertical layout, handle sizing and separator ARIA, pointer drag resizing with min/max/container clamping, controlled size, keyboard resizing (arrows, Shift, Home/End, cross-axis keys ignored), nested splits, hover and focus highlighting, the disabled state and generated ids. `test/router.test.tsx` covers `Router` initial routes and hooks, push/replace/reset/back/forward/go history semantics (forward truncation, clamping, same-tick ordering, `onChange`), unknown-route diagnostics, fallback rendering, `keepMounted` state preservation versus unmounting, hidden-screen layout/focus exclusion, and `RouterLink` click/keyboard navigation with active and disabled states. `test/transform.test.tsx` covers affine matrix math, CSS `transform`/`transform-origin` parsing (units, percentages, lists, invalid values), paint-stage pivoting and composition with origins and scroll offsets, nested and overlay inheritance, transformed clipping/culling, invalid-transform diagnostics, and the native renderer's `hollow_set_transform` set/reset bracketing; `test/css-native.c` checks that the C CSS engine accepts, cascades and does not inherit `transform`/`transform-origin` (inline override and `@supports` included). `test/rounded-clip.test.tsx` covers rounded image radius clamping with temporary clip/restore, rounded overflow containers clipping gradients/rectangles/text/images, nested clip intersection and radius clamping, transformed containers and images, `<Image>` `borderRadius` integration, and native renderer dispatch between `hollow_set_clip_round_rect` and `hollow_set_clip`.


### Current text-control behavior

Both text controls now support mouse click-to-position and drag selection, keyboard selection, Home/End, Ctrl+Home/End, Ctrl+Left/Right word navigation, Ctrl+Backspace/Delete word deletion, clipboard shortcuts, and a bounded 100-step undo/redo history. TextArea additionally supports multiline selection and vertical navigation while preserving the preferred column. The implementation was Windows-first; the Linux backend now supplies the same key and text events.

The automated runtime suite also verifies pointer event coordinate dispatch. Run `bun run test:all` for typechecking and unit tests, then `bun run examples/atelier/main.ts` for the interactive integration application.
