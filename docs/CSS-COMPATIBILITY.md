# Hollow CSS Compatibility Program

## Goal

Build a native CSS-compatible styling and layout system for Hollow. CSS is an input language and a set of layout/rendering semantics; it is not a promise to embed a browser engine. The implementation must preserve familiar CSS authoring while translating supported declarations into Hollow's native layout, paint, and input systems.

The compatibility target is documented feature-by-feature. A property is not considered supported merely because its name parses: parsing, computed values, layout/paint behavior, invalid-value handling, and regression tests must all exist.

Reference:
- MDN CSS: https://developer.mozilla.org/en-US/docs/Web/CSS
- MDN CSS reference: https://developer.mozilla.org/en-US/docs/Web/CSS/Reference
- MDN CSS guides/modules: https://developer.mozilla.org/en-US/docs/Web/CSS/Guides

## Compatibility contract

Each feature has one of four states:

- **Planned** — inventoried, no implementation.
- **Parsed** — syntax and values are accepted and normalized, but behavior may be incomplete.
- **Implemented** — runtime behavior exists and has tests.
- **Deferred** — browser/DOM/platform-specific behavior intentionally outside the native runtime; document the reason and a native equivalent where possible.

Never silently claim full support for a feature that is only parsed. Unknown or invalid declarations should be safely ignored with optional diagnostics, not crash layout or rendering.

## Architecture

Implement CSS as a pipeline, separate from JSX component implementations:

1. **Tokenizer/parser** — stylesheet rules, declarations, comments, strings, escapes, functions, nested blocks, and at-rules.
2. **Selector engine** — type, universal, class, ID, attribute, combinators, selector lists, pseudo-classes supported by Hollow's state model, specificity.
3. **Cascade** — origin/layer/importance/specificity/source order, inheritance, initial/inherit/unset/revert semantics, custom properties.
4. **Value engine** — CSS-wide keywords, numbers, lengths, percentages, colors, strings, lists, math functions, variables, and computed/used value resolution.
5. **Computed style** — normalize style declarations into typed immutable style records. Inline JSX style is one authoring source in the same cascade, not a separate layout implementation.
6. **Layout** — box model, formatting contexts, flex, grid, inline/text, positioning, intrinsic sizing, min/max constraints, fragmentation only where appropriate.
7. **Paint/compositing** — backgrounds, borders, shadows, text, images, transforms, filters, masks, opacity, stacking contexts and clipping.
8. **Interaction** — overflow scrolling, scrollbars, focus, selection, pointer behavior, transitions and animation scheduling.
9. **Diagnostics** — unsupported-property warnings, invalid declaration diagnostics, and computed-style inspection for Studio.


## Native implementation status

The first executable slice is in the native C runtime (Core/common/hollow_css.c), compiled into the Windows backend and exposed through Bun FFI. TypeScript flattens the JSX render tree and marshals tag, id, class, inline declarations, and viewport dimensions; parsing, selector matching, cascade, inheritance, custom-property substitution, and supported length conversion happen in C. The resulting computed declarations are then mapped into the existing layout input.

Current tested subset:
- Stylesheet rules, declaration blocks, whitespace, block comments, semicolon at-rules such as @charset, comma-separated selector lists, and basic viewport @media checks for min/max width/height and orientation.
- Type, universal, class, ID, attribute-presence, equality, token, language-prefix, prefix, suffix, and substring attribute selectors; descendant, child, adjacent-sibling, and general-sibling combinators.
- `:root`, `:first-child`, `:last-child`, `:only-child`, integer `:nth-child()`, basic compound `:not()`, and attribute-backed `:disabled`, `:enabled`, `:checked`, `:required`, `:optional`, `:link`, and `:any-link`.
- Specificity, source order, inline declarations, !important, inherited properties, custom properties, var() and fallback values; basic inherit/initial/unset/revert keyword resolution.
- px, %, em, rem, vw, vh, vmin, vmax, in, cm, mm, q, pt, and pc lengths; basic typed `calc()`, `min()`, `max()`, and `clamp()` arithmetic.
- One-to-four-value margin and padding shorthands, plus basic border width/color expansion.
- `display: flex`/`inline-flex` maps to Hollow row layout, `display: none` removes a node from layout, and `visibility: hidden` suppresses its paint while allowing visible descendants.
- Vertical `overflow: auto`/`scroll` uses independent nested offsets, clip intersections, wheel chaining, and per-container scrollbars; horizontal scrolling is not implemented yet.
- Width/height min/max constraints, numeric `aspect-ratio` fractions, and explicit `box-sizing: content-box`/`border-box` feed the native layout engine.
- Basic `flex` shorthand expands grow, shrink, and basis values; numeric/auto bases now participate in row and column layout, while full intrinsic basis resolution and all min-content constraints remain pending.
- Named-color subset, 3/4/6-digit hex, rgb()/rgba(), and hsl()/hsla() normalization to native hex colors.
- WindowOptions.stylesheets attaches stylesheet source to a native window; existing JSX style and direct style props enter the same native cascade.

Example:

\`\`\`tsx
createWindow(App, {
  stylesheets: [\`
    .workspace { flex-direction: column; gap: 12px; }
    .panel { padding: 16px 20px; background-color: #171b26; }
    .panel > .title { color: #f4f6fb; font-size: 1.25rem; }
  \`],
});
\`\`\`

This is an intentionally limited first slice, not a claim of broad browser CSS compatibility. At this stage there is no full pseudo-class state model (`:hover`, `:active`, and focus states are not wired to live Hollow interaction state), full media-query evaluation, or @layer precedence (simple @layer blocks are flattened), advanced CSS math and typed expressions beyond the implemented scalar length subset, full color-space parsing (including HWB, Lab/LCH, OKLab/OKLCH and `color()`), grid, positioning, or complete flexbox. Unsupported declarations are not yet surfaced through a developer-facing diagnostics panel. The native C test harness covers the implemented selector (including attribute operators), cascade, inheritance, variable, shorthand, and unit behavior; the full acceptance criteria above still apply to each feature before it is advertised as complete.

## Implementation phases

### Phase 0 — Runtime foundations
- [x] Independent vertical nested scroll containers and scroll chaining at boundaries (horizontal overflow remains deferred).
- [x] Per-container vertical scrollbar geometry, painting, wheel routing, track clicks and thumb dragging.
- [x] Nested clipping and clip intersection for all paint commands.
- [x] Scroll-aware pointer hit testing and local coordinates for click, drag, and cursor routing.
- [ ] Flex grow/shrink/basis, min/max sizes, intrinsic sizing, alignment and overflow correctness.
- [x] Explicit `content-box`/`border-box` sizing with padding and border accounting (framework default remains border-box for compatibility).
- [ ] Focus order, event propagation, keyboard routing, caret and selection behavior.
- [ ] Deterministic layout/paint test fixtures.

### Phase 1 — CSS language and cascade
- [ ] CSS tokenizer and parser.
- [ ] Rule lists, declarations, comments, escapes, strings and error recovery.
- [ ] Selector matching and specificity.
- [ ] Cascade, inheritance, shorthand expansion and source order.
- [ ] Custom properties and var().
- [ ] CSS-wide keywords.
- [x] `WindowOptions.stylesheets` loading with native stylesheet caching and viewport invalidation (scoped component styles remain pending).
- [x] Inline style objects and direct JSX style props enter the same native computed-style cascade.

### Phase 2 — Core values and box model
- [x] Supported CSS lengths: px, %, em, rem, viewport units and absolute units (see tested subset).
- [x] Basic typed `calc()`, `min()`, `max()`, and `clamp()` length arithmetic.
- [ ] Color parsing: named colors, hex, rgb(), hsl(), hwb(), lab(), lch(), oklab(), oklch(), color().
- [x] Width/height min/max constraints and numeric `aspect-ratio`.
- [ ] margin, padding, border, outline.
- [ ] box-sizing, display, visibility, opacity.
- [ ] overflow-x/y, overscroll behavior, object-fit/object-position.
- [ ] Logical properties and writing-mode-aware mapping.

### Phase 3 — Layout modules
- [ ] Normal flow and block formatting.
- [ ] Flexbox complete core model.
- [ ] CSS Grid tracks, placement, gaps and minmax().
- [ ] Inline formatting, text wrapping, line-height and vertical alignment.
- [ ] Position: static, relative, absolute, fixed, sticky (native window/scroll semantics).
- [ ] Box alignment and gaps.
- [ ] Intrinsic and min-content/max-content sizing.
- [ ] Multi-column layout (evaluate native use cases).
- [ ] Tables and list layout (evaluate native use cases).

### Phase 4 — Visual styling
- [ ] Background colors, images, gradients, sizing, position, repeat and clipping.
- [ ] Borders, radii, outlines and box shadows.
- [ ] Fonts, font fallback, weight, style, stretch, line metrics and text shaping.
- [ ] Text decoration, transform, spacing, wrapping, overflow and ellipsis.
- [ ] Images and replaced content.
- [ ] 2D transforms; 3D transforms where native backend supports them.
- [ ] Filters, blend modes and masks where feasible.
- [ ] Pseudo-elements and generated content where compatible with the component tree.

### Phase 5 — Interaction and motion
- [ ] :hover, :active, :focus, :focus-visible, :disabled, :checked and other state selectors backed by Hollow state.
- [ ] Cursor, user-select, pointer-events, caret and accent-color.
- [ ] Transitions with property interpolation.
- [ ] Keyframe animations, timing functions, delays, fill and iteration.
- [ ] Reduced-motion preference and animation cancellation.
- [ ] Scroll snapping and advanced scroll-linked effects (evaluate).

### Phase 6 — Responsive and conditional styling
- [ ] @media for viewport and supported device/environment features.
- [ ] @supports based on implemented feature support.
- [ ] @layer and @import.
- [ ] Container queries if container metrics can be resolved reliably.
- [ ] @font-face/resource loading where supported.
- [ ] Theme and environment variables.

### Phase 7 — Advanced/specification-specific features
Evaluate individually and mark **Deferred** when they depend on browser DOM, navigation, document lifecycle, browser security, or unsupported platform facilities:
- Anchor positioning and anchor-size.
- View transitions and view timelines.
- Scroll-driven animations.
- CSS Houdini APIs, custom functions and paint worklets.
- Content visibility and advanced containment.
- Counters, advanced generated content and paged media.
- Fragmentation, regions and print layout.
- SVG-specific styling, masks, filters and geometry.
- Browser-only pseudo-classes/pseudo-elements and vendor extensions.

## Acceptance criteria

A feature is complete only when:
1. Its grammar and accepted values are documented.
2. Computed style resolves the right value and inheritance.
3. Layout, paint, or interaction behavior is implemented.
4. Invalid and unsupported values fail safely.
5. Unit tests cover normal, boundary, nested, and invalid cases.
6. At least one integration fixture demonstrates it in a native window.
7. Windows CI passes; cross-platform behavior is separately validated before being advertised.

## First implementation target

Do not start by adding hundreds of isolated properties to `LayoutStyle`. First deliver the CSS pipeline and runtime foundations, then implement complete coherent modules. The first end-to-end vertical slice should cover stylesheet parsing, selectors/cascade, units/colors, box model, flex layout, overflow scrolling, clipping, and native paint. Hollow Studio is the primary integration fixture.
