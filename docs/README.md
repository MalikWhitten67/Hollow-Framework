# Hollow docs site

Static documentation for Hollow. No build step, no package install, no external fonts, scripts or images. Everything is plain HTML, CSS and JavaScript and works from `file://` or any static server.

## Open it

- Double-click `docs-site/index.html`, or
- From the repository root run a static server such as `bunx serve docs-site` and open the printed URL, or
- Open `docs-site/index.html` with Freecode's workspace browser.

Pages:

| File | What it is |
| --- | --- |
| `index.html` | Overview: the "heroic blue ice" hero with the ice monolith, project facts (`size` / `abi` / `tests` tabs), features, category index and quick start. |
| `components.html` | Searchable component reference: 53 entries in 10 categories with props, copyable examples and static mockups. Deep-link any entry with `components.html#<id>`. |
| `guides.html` | Built-in guides: 15 sections from getting started to packaging, including the inline Basecamp app and backend tabs. |
| `assets/styles.css` | Shared theme and all page styles. Dark ice theme is the default; the sun/moon button toggles the light palette and stores it in `localStorage` (`hollow-docs-theme`). |
| `assets/site.js` | Theme toggle, mobile nav, copy buttons, tabs, category counts, reference renderer, search, deep links, guide TOC scroll spy and the inline Basecamp app simulation. |
| `assets/components-data.js` | Reference data: `window.HOLLOW_CATEGORIES` (10) and `window.HOLLOW_COMPONENTS` (53). |

## How the pages work

- **Reference.** `components.html` ships an empty `#component-list`; `site.js` renders every card from `components-data.js`. Each entry has `{ id, name, kind, category, summary, imports, props, example, preview, notes }`. `summary` and `notes` are HTML; every other field is plain text. Search matches name, prop, import, summary and notes with AND-ed terms. Press `/` or `Ctrl/Cmd+K` to focus search, `Esc` to clear it.
- **Previews.** The small app mockups on reference cards are CSS-only approximations (`.pv-*` classes, hardcoded light-theme colours) inside a dark window frame. They are labelled as static mockups and are not native screenshots.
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

## Refresh checklist for major changes

Update the site in the same change as the code:

1. **ABI symbols / backends**: update the ABI facts in `index.html` (`#native` tab panel, hero meta, footer), the guide sections `#architecture`, `#inline-app`, `#native` and `#limitations`.
2. **Tests**: update the `tests` tab values, ratios and note in `index.html`; update the test counts in guides and footers.
3. **Components / exports**: update `assets/components-data.js` (add, remove or edit entries) and the category copy in `index.html` if categories changed. Keep ids unique and categories valid.
4. **Scripts, CLI or scaffold**: update the guide sections `#new-app`, `#scripts`, `#project-structure` and `#packaging`.
5. **Theming, motion, storage, media, devtools**: update the matching guide sections.
6. **Limitations**: when a limitation is fixed or a new one appears, edit `#limitations` and any stale inline-app backend facts.
7. **Sanity check**: open all three pages (desktop and narrow width), confirm no console errors, test the reference search and one deep link, switch the inline app's backend tabs, and run `bun -e` to validate `components-data.js` if you touched it:

   ```sh
   bun -e 'globalThis.window = {}; await import("./docs-site/assets/components-data.js"); const c = window.HOLLOW_CATEGORIES, d = window.HOLLOW_COMPONENTS; const ids = new Set(c.map(x => x.id)); if (d.some(x => !ids.has(x.category))) throw new Error("bad category"); if (new Set(d.map(x => x.id)).size !== d.length) throw new Error("duplicate id"); console.log(c.length, "categories,", d.length, "entries");'
   ```

## Conventions

- LF line endings for everything under `docs-site/`.
- No external requests: no CDN scripts, web fonts or remote images. Icons are inline SVG; the favicon is a data URL.
- Keep motion respectful: the stylesheet disables transitions and animations under `prefers-reduced-motion: reduce`, and the hero float is decorative only.
- `docs-site/` is plain static files; `bun run typecheck` and `bun test` do not cover it, so check changes in a browser.