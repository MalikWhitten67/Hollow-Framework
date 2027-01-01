# Hollow docs site

Static documentation for Hollow. No build step or package install is needed to view it, and there are no external fonts, scripts or images. Everything is plain HTML, CSS and JavaScript and works from `file://` or any static server. The API reference (`api.html` + `assets/api-data.js`) is generated from the TypeScript exports with `bun run api:docs`. The site is published to GitHub Pages by `.github/workflows/pages.yml` on every push to `main` (or run manually with `workflow_dispatch`); it can also be opened straight from disk.

## Open it

- Double-click `docs/index.html`, or
- From the repository root run a static server such as `bunx serve docs` and open the printed URL, or
- Open `docs/index.html` with Freecode's workspace browser.

Pages:

| File | What it is |
| --- | --- |
| `index.html` | Overview: the "heroic blue ice" hero with the ice monolith, project facts (`size` / `abi` / `tests` tabs), features, category index and quick start. |
| `components.html` | Searchable component reference: 57 entries in 10 categories with props, copyable examples and static mockups. Deep-link any entry with `components.html#<id>`. |
| `api.html` | Generated TypeScript API reference: every value, type, interface and class exported from `@vaderjs/hollow` grouped by area. Deep-link an export with `api.html#<ExportName>` (for example `api.html#useState`) or a group with `api.html#group-forms`. |
| `guides.html` | Built-in guides: 16 sections from getting started to packaging, including the inline Basecamp app and backend tabs. |
| `examples.html` | Example apps gallery: the Atelier storefront first, then Notes and the Pulse dashboard, each with what it exercises, its run command and a link to its folder under `examples/`. |
| `assets/styles.css` | Shared theme and all page styles. Dark ice theme is the default; the sun/moon button toggles the light palette and stores it in `localStorage` (`hollow-docs-theme`). |
| `assets/site.js` | Theme toggle, mobile nav, copy buttons, tabs, category counts, component and API reference renderers, search, deep links, guide TOC scroll spy and the inline Basecamp app simulation. |
| `assets/components-data.js` | Hand-maintained component reference data: `window.HOLLOW_CATEGORIES` (10) and `window.HOLLOW_COMPONENTS` (57). |
| `assets/api-data.js` | Generated API data: `window.HOLLOW_API` with every export's kind, group, source module, JSDoc summary, signature, type text and members. Do not edit by hand. |

## How the pages work

- **Reference.** `components.html` ships an empty `#component-list`; `site.js` renders every card from `components-data.js`. Each entry has `{ id, name, kind, category, summary, imports, props, example, preview, notes }`. `summary` and `notes` are HTML; every other field is plain text. Search matches name, prop, import, summary and notes with AND-ed terms. Press `/` or `Ctrl/Cmd+K` to focus search, `Esc` to clear it.
- **Previews.** The small app mockups on reference cards are CSS-only approximations (`.pv-*` classes, hardcoded light-theme colours) inside a dark window frame. They are labelled as static mockups and are not native screenshots.
- **API reference.** `api.html` ships an empty `#api-list`; `site.js` renders one card per entry in `assets/api-data.js` grouped by `group`. Cards show the export kind badge, JSDoc summary, import line, signature or type alias, and a members table (name, optional marker, type, description). Search matches id, kind, module, summary, signature, type text and members with AND-ed terms, and supports the same `/`, `Ctrl/Cmd+K` and `Esc` shortcuts. Deep links reveal and scroll to the matching card or group.
- **Examples.** `examples.html` is hand-written HTML. Every folder under `examples/` gets a `.guide-section[id]` with its `bun run examples/<name>/main.ts` command and a GitHub source-folder link. `test/examples.test.ts` fails if an example folder is missing from the page, the page links a missing example, or an example no longer bundles.
- **Guides.** `guides.html` is hand-written HTML. Each `.guide-section[id]` becomes a TOC target via `data-toc-link="<id>"` in `.guide-toc`. Code blocks copy with the existing `data-copy` button.
- **Inline app.** Section `#inline-app` contains Basecamp, a packing list simulated in HTML/CSS/JS. Tabs in the right-hand panel switch between Windows, Linux and Android and change the event-path prefix in the trace line. The labels are honest about being a browser simulation; the pipeline and platform notes describe the real code in `runtime/` and `Core/`.
- **Tabs.** Any `[data-tabs]` container works: `.tab[data-tab="name"]` buttons control `[data-pane="name"]` panels, with arrow/Home/End keyboard support. The inline app demo also listens for tab changes to update its backend badge and trace.

## Editing the reference

Add or change entries in `assets/components-data.js`:

```js
{
  id: "my-widget",            // unique; used as the card id and deep link
  name: "MyWidget",
  kind: "component",          // component | hook | function | module (display label)
  category: "primitives",     // must match a HOLLOW_CATEGORIES id
  summary: "HTML allowed here.",
  imports: ["MyWidget"],
  props: [
    { name: "label", type: "string", default: "-", description: "Plain text." },
  ],
  example: `import { MyWidget } from "@vaderjs/hollow";\n\n<MyWidget label="Hi" />`,
  preview: `<div class="pv-card">...</div>`,
  notes: ["HTML allowed here too."],
}
```

Counts on `index.html` (`data-total-components`, `data-total-categories`, `data-cat-count="<id>"`) are filled by `site.js` from the data file, so the overview cards follow automatically. The literal fallback numbers in the HTML must still be updated when the counts change.

The API reference is not hand-edited. `scripts/api-docs.ts` loads `runtime/api.ts` with the TypeScript compiler API, resolves every export and writes `api.html` and `assets/api-data.js`. After changing any exported value or type, run:

```sh
bun run api:docs
```

The output is deterministic; `test/api-docs.test.ts` fails if the committed files drift from the generated result or if an export is missing from the page. Exports are grouped by source module in `GROUP_BY_MODULE` inside the generator; a new module falls into the `core` group until it is mapped.

## Refresh checklist for major changes

Update the site in the same change as the code:

1. **ABI symbols / backends**: update the ABI facts in `index.html` (`#native` tab panel, hero meta, footer), the guide sections `#architecture`, `#inline-app`, `#native` and `#limitations`.
2. **Tests**: update the `tests` tab values, ratios and note in `index.html`; update the test counts in guides and footers.
3. **Components / exports**: update `assets/components-data.js` (add, remove or edit entries) and the category copy in `index.html` if categories changed. Keep ids unique and categories valid. Run `bun run api:docs` whenever `runtime/api.ts` exports change.
4. **Scripts, CLI, scaffold or examples**: update the guide sections `#new-app`, `#scripts`, `#project-structure` and `#packaging`, and add or edit the matching section in `examples.html`.
5. **Theming, motion, storage, media, devtools**: update the matching guide sections.
6. **Limitations**: when a limitation is fixed or a new one appears, edit `#limitations` and any stale inline-app backend facts.
7. **Sanity check**: open all five pages (desktop and narrow width), confirm no console errors, test the component and API search and one deep link each, switch the inline app's backend tabs, and run `bun -e` to validate `components-data.js` if you touched it:

   ```sh
   bun -e 'globalThis.window = {}; await import("./docs/assets/components-data.js"); const c = window.HOLLOW_CATEGORIES, d = window.HOLLOW_COMPONENTS; const ids = new Set(c.map(x => x.id)); if (d.some(x => !ids.has(x.category))) throw new Error("bad category"); if (new Set(d.map(x => x.id)).size !== d.length) throw new Error("duplicate id"); console.log(c.length, "categories,", d.length, "entries");'
   ```

## Conventions

- LF line endings for everything under `docs/`.
- No external requests: no CDN scripts, web fonts or remote images. Icons are inline SVG; the favicon is a data URL.
- Keep motion respectful: the stylesheet disables transitions and animations under `prefers-reduced-motion: reduce`, and the hero float is decorative only.
- `docs/` is plain static files; `bun run typecheck` and `bun test` do not cover it, so check changes in a browser.