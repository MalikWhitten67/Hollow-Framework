/* Hollow docs site — shared behavior (no dependencies, works from file://) */
(function () {
  "use strict";

  var doc = document;
  var root = doc.documentElement;
  var THEME_KEY = "hollow-docs-theme";

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function plain(html) {
    var box = doc.createElement("div");
    box.innerHTML = html || "";
    return box.textContent || "";
  }

  /* ---------- Theme (dark "ice" by default, light optional) ---------- */

  function readTheme() {
    try { return localStorage.getItem(THEME_KEY); } catch (e) { return null; }
  }
  function saveTheme(theme) {
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* storage unavailable */ }
  }
  function applyTheme(theme) {
    if (theme === "light") root.setAttribute("data-theme", "light");
    else root.removeAttribute("data-theme");
    var buttons = doc.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < buttons.length; i++) {
      var next = theme === "light" ? "dark" : "light";
      buttons[i].setAttribute("aria-label", "Switch to " + next + " theme");
      buttons[i].setAttribute("title", "Switch to " + next + " theme");
      buttons[i].setAttribute("aria-pressed", theme === "light" ? "true" : "false");
    }
  }
  if (readTheme() === "light") applyTheme("light");
  else applyTheme("dark");

  doc.addEventListener("click", function (event) {
    var toggle = event.target.closest ? event.target.closest("[data-theme-toggle]") : null;
    if (!toggle) return;
    var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
    applyTheme(next);
    saveTheme(next);
  });

  /* ---------- Mobile navigation ---------- */

  doc.addEventListener("click", function (event) {
    var menuBtn = event.target.closest ? event.target.closest("[data-menu-toggle]") : null;
    if (menuBtn) {
      var nav = doc.getElementById("site-nav");
      if (!nav) return;
      var open = nav.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
      return;
    }
    if (event.target.closest && event.target.closest("#site-nav a")) {
      var navEl = doc.getElementById("site-nav");
      var btn = doc.querySelector("[data-menu-toggle]");
      if (navEl) navEl.classList.remove("open");
      if (btn) btn.setAttribute("aria-expanded", "false");
    }
  });

  doc.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    var navEl = doc.getElementById("site-nav");
    if (navEl && navEl.classList.contains("open")) {
      navEl.classList.remove("open");
      var btn = doc.querySelector("[data-menu-toggle]");
      if (btn) { btn.setAttribute("aria-expanded", "false"); btn.focus(); }
    }
  });

  /* ---------- Copy to clipboard ---------- */

  function writeClipboard(text, done) {
    function fallback() {
      var ta = doc.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.opacity = "0";
      doc.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = doc.execCommand("copy"); } catch (e) { ok = false; }
      doc.body.removeChild(ta);
      done(ok);
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, fallback);
    } else {
      fallback();
    }
  }

  function copySource(btn) {
    var explicit = btn.getAttribute("data-copy");
    if (explicit) return explicit;
    var term = btn.closest(".term");
    if (term) {
      var attr = term.getAttribute("data-copy-text");
      if (attr) return attr;
      var code = term.querySelector("code");
      return code ? code.textContent : "";
    }
    var block = btn.closest(".code-block");
    if (block) {
      var pre = block.querySelector("pre code") || block.querySelector("pre");
      return pre ? pre.textContent : "";
    }
    return "";
  }

  doc.addEventListener("click", function (event) {
    var btn = event.target.closest ? event.target.closest("[data-copy]") : null;
    if (!btn) return;
    var text = copySource(btn);
    if (!text) return;
    if (!btn.hasAttribute("data-label")) btn.setAttribute("data-label", btn.textContent);
    var label = btn.getAttribute("data-label");
    writeClipboard(text, function (ok) {
      if (!ok) return;
      btn.textContent = "copied";
      btn.classList.add("copied");
      if (btn._copyTimer) clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(function () {
        btn.textContent = label;
        btn.classList.remove("copied");
        btn._copyTimer = null;
      }, 1600);
    });
  });

  /* ---------- Tabs (command switcher, stat panel) ---------- */

  function activateTab(container, name) {
    var tabs = container.querySelectorAll(".tab[data-tab]");
    var panes = container.querySelectorAll("[data-pane]");
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute("data-tab") === name;
      tabs[i].classList.toggle("active", on);
      tabs[i].setAttribute("aria-selected", on ? "true" : "false");
      tabs[i].setAttribute("tabindex", on ? "0" : "-1");
    }
    for (var j = 0; j < panes.length; j++) {
      panes[j].hidden = panes[j].getAttribute("data-pane") !== name;
    }
    syncBackendDemo(container);
  }

  doc.addEventListener("click", function (event) {
    var tab = event.target.closest ? event.target.closest(".tab[data-tab]") : null;
    if (!tab) return;
    var container = tab.closest("[data-tabs]");
    if (container) activateTab(container, tab.getAttribute("data-tab"));
  });

  doc.addEventListener("keydown", function (event) {
    var tab = event.target.closest ? event.target.closest(".tab[data-tab]") : null;
    if (!tab) return;
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft" && event.key !== "Home" && event.key !== "End") return;
    var container = tab.closest("[data-tabs]");
    if (!container) return;
    var tabs = Array.prototype.slice.call(container.querySelectorAll(".tab[data-tab]"));
    var index = tabs.indexOf(tab);
    if (index < 0) return;
    event.preventDefault();
    if (event.key === "ArrowRight") index = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") index = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") index = 0;
    else index = tabs.length - 1;
    tabs[index].focus();
    activateTab(container, tabs[index].getAttribute("data-tab"));
  });

  /* ---------- Landing category counts ---------- */

  var DATA = Array.isArray(window.HOLLOW_COMPONENTS) ? window.HOLLOW_COMPONENTS : [];
  var CATS = Array.isArray(window.HOLLOW_CATEGORIES) ? window.HOLLOW_CATEGORIES : [];

  function countFor(catId) {
    var n = 0;
    for (var i = 0; i < DATA.length; i++) if (DATA[i].category === catId) n++;
    return n;
  }

  var countEls = doc.querySelectorAll("[data-cat-count]");
  for (var c = 0; c < countEls.length; c++) {
    countEls[c].textContent = String(countFor(countEls[c].getAttribute("data-cat-count")));
  }
  var totalEls = doc.querySelectorAll("[data-total-components]");
  for (var t = 0; t < totalEls.length; t++) totalEls[t].textContent = String(DATA.length);
  var catTotalEls = doc.querySelectorAll("[data-total-categories]");
  for (var k = 0; k < catTotalEls.length; k++) catTotalEls[k].textContent = String(CATS.length);

  /* ---------- Component reference renderer ---------- */

  var listEl = doc.getElementById("component-list");
  var searchInput = doc.getElementById("component-search");
  var searchMeta = doc.getElementById("search-meta");
  var sidebarEl = doc.getElementById("ref-sidebar");
  var emptyEl = doc.getElementById("no-results");
  var cards = [];
  var sections = [];

  function importLine(entry) {
    var list = Array.isArray(entry.imports) ? entry.imports : [];
    if (!list.length) return "Built in — no import needed";
    var names = list.map(function (n) { return esc(n); }).join(", ");
    return '<span class="kw">import</span> { ' + names + ' } <span class="kw">from</span> <span class="str">"@vaderjs/hollow"</span>;';
  }

  function propsTable(entry) {
    var props = Array.isArray(entry.props) ? entry.props : [];
    if (!props.length) return '<p class="muted" style="font-size:.8rem">No props — see notes below.</p>';
    var rows = props.map(function (p) {
      return '<tr>' +
        '<td class="pl-name"><code>' + esc(p.name) + '</code></td>' +
        '<td class="pl-type"><code>' + esc(p.type || "-") + '</code></td>' +
        '<td class="pl-default"><code>' + esc(p.default || "-") + '</code></td>' +
        '<td class="pl-desc">' + esc(p.description || "") + '</td>' +
      '</tr>';
    }).join("");
    return '<div class="table-wrap"><table class="props">' +
      '<thead><tr><th>Name</th><th>Type</th><th>Default</th><th>Description</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }

  function renderCard(entry) {
    var searchParts = [
      entry.id, entry.name, entry.kind, entry.category,
      plain(entry.summary),
      (entry.imports || []).join(" "),
      (entry.props || []).map(function (p) { return [p.name, p.type, p.default, p.description].join(" "); }).join(" "),
      plain((entry.notes || []).join(" ")),
      entry.example || ""
    ];
    var notes = Array.isArray(entry.notes) && entry.notes.length
      ? '<ul class="comp-notes">' + entry.notes.map(function (n) { return '<li>' + n + '</li>'; }).join("") + '</ul>'
      : "";
    var example = entry.example
      ? '<div class="comp-block-label">Example</div>' +
        '<div class="code-block"><div class="code-label"><span>app.tsx</span><button class="copy-btn" type="button" data-copy>copy</button></div>' +
        '<pre><code>' + esc(entry.example) + '</code></pre></div>'
      : "";
    var preview = entry.preview
      ? '<div class="comp-block-label">Preview</div>' +
        '<div class="preview"><div class="pv-label">Static mockup — approximate rendering, not native output</div>' +
        '<div class="pv-stage">' + entry.preview + '</div></div>'
      : "";
    var kind = esc(entry.kind || "component");
    return '<article class="component-card" id="' + esc(entry.id) + '" data-cat="' + esc(entry.category) + '" data-search="' + esc(searchParts.join(" ").toLowerCase()) + '">' +
      '<div class="comp-head">' +
        '<h3>' + esc(entry.name) + ' <span class="kind-badge ' + kind + '">' + kind + '</span></h3>' +
        '<a class="anchor-btn" href="#' + esc(entry.id) + '" aria-label="Link to ' + esc(entry.name) + '" title="Copyable link to this entry">#</a>' +
      '</div>' +
      '<p class="comp-summary">' + (entry.summary || "") + '</p>' +
      '<div class="import-line">' + importLine(entry) + '</div>' +
      '<div class="comp-block-label">Props &amp; API</div>' + propsTable(entry) +
      example + preview + notes +
    '</article>';
  }

  function renderReference() {
    if (!listEl) return;
    var html = "";
    var sideHtml = '<div class="side-group"><div class="side-title">Categories</div>';
    CATS.forEach(function (cat) {
      var entries = DATA.filter(function (e) { return e.category === cat.id; });
      html += '<section class="cat-section" data-cat-section="' + esc(cat.id) + '">' +
        '<div class="cat-heading" id="cat-' + esc(cat.id) + '">' +
          '<h2>' + esc(cat.name) + '</h2>' +
          '<span class="cat-count">' + entries.length + '</span>' +
          '<p>' + (cat.blurb || "") + '</p>' +
        '</div>' +
        entries.map(renderCard).join("") +
      '</section>';
      sideHtml += '<a class="side-link" href="#cat-' + esc(cat.id) + '" data-cat-link="' + esc(cat.id) + '">' +
        '<span>' + esc(cat.name) + '</span><span class="side-count">' + entries.length + '</span></a>';
    });
    sideHtml += '</div>';
    sideHtml += '<div class="side-group"><div class="side-title">More</div>' +
      '<a class="side-link" href="guides.html"><span>Guides</span></a>' +
      '<a class="side-link" href="index.html"><span>Overview</span></a></div>';
    listEl.innerHTML = html;
    if (sidebarEl) sidebarEl.innerHTML = sideHtml;
    cards = Array.prototype.slice.call(listEl.querySelectorAll(".component-card"));
    sections = Array.prototype.slice.call(listEl.querySelectorAll(".cat-section"));
    if (searchMeta) {
      searchMeta.innerHTML = '<b>' + DATA.length + '</b> entries · <b>' + CATS.length + '</b> categories — search by name, prop, import or description';
    }
    spy.sections = sections;
    spy.links = Array.prototype.slice.call(doc.querySelectorAll("[data-cat-link]"));
    spy.sectionId = function (section) { return section.getAttribute("data-cat-section"); };
    spy.linkId = function (link) { return link.getAttribute("data-cat-link"); };
    spy.observe(listEl.querySelectorAll(".cat-heading"));
  }

  /* ---------- Search ---------- */

  function applyFilter() {
    if (!searchInput) return;
    var query = searchInput.value.trim().toLowerCase();
    var terms = query.split(/\s+/).filter(Boolean);
    var shown = 0;
    for (var i = 0; i < cards.length; i++) {
      var hay = cards[i].getAttribute("data-search") || "";
      var ok = true;
      for (var j = 0; j < terms.length; j++) {
        if (hay.indexOf(terms[j]) === -1) { ok = false; break; }
      }
      cards[i].classList.toggle("hidden", !ok);
      if (ok) shown++;
    }
    for (var s = 0; s < sections.length; s++) {
      var visible = sections[s].querySelector(".component-card:not(.hidden)");
      sections[s].classList.toggle("hidden", !visible);
    }
    if (emptyEl) {
      emptyEl.classList.toggle("show", Boolean(query) && shown === 0);
      var q = emptyEl.querySelector("[data-empty-query]");
      if (q) q.textContent = query;
    }
    if (searchMeta) {
      if (query) {
        searchMeta.innerHTML = 'Showing <b>' + shown + '</b> of <b>' + cards.length + '</b> entries for “' + esc(query) + '”';
      } else {
        searchMeta.innerHTML = '<b>' + cards.length + '</b> entries · <b>' + sections.length + '</b> categories — search by name, prop, import or description';
      }
    }
    if (!query) revealHashTarget(true);
  }

  function clearSearch() {
    if (!searchInput || !searchInput.value) return;
    searchInput.value = "";
    applyFilter();
  }

  if (searchInput) {
    searchInput.addEventListener("input", applyFilter);
    searchInput.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && searchInput.value) {
        event.preventDefault();
        clearSearch();
      }
    });
  }

  doc.addEventListener("keydown", function (event) {
    if (!searchInput) return;
    var target = event.target;
    var typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
    if (event.key === "/" && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
    } else if ((event.ctrlKey || event.metaKey) && (event.key === "k" || event.key === "K")) {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  });

  /* ---------- Deep links (components.html#id) ---------- */

  function revealHashTarget(force) {
    if (!listEl || !cards.length) return;
    var hash = window.location.hash ? window.location.hash.slice(1) : "";
    if (!hash) return;
    var id;
    try { id = decodeURIComponent(hash); } catch (e) { id = hash; }
    var el = doc.getElementById(id);
    if (!el || !el.classList.contains("component-card")) return;
    if (el.classList.contains("hidden")) clearSearch();
    if (force === true) return;
    window.requestAnimationFrame(function () {
      // Deep links should land immediately even though the page uses smooth scrolling for in-page anchors.
      try { el.scrollIntoView({ block: "start", behavior: "instant" }); }
      catch (e) { el.scrollIntoView(true); }
    });
  }

  window.addEventListener("hashchange", function () { revealHashTarget(false); revealApiHash(false); });

  /* ---------- API reference renderer (api.html) ---------- */

  var API = window.HOLLOW_API && Array.isArray(window.HOLLOW_API.entries) ? window.HOLLOW_API : null;
  var apiListEl = doc.getElementById("api-list");
  var apiSearchInput = doc.getElementById("api-search");
  var apiSearchMeta = doc.getElementById("api-search-meta");
  var apiSidebarEl = doc.getElementById("api-sidebar");
  var apiEmptyEl = doc.getElementById("api-no-results");
  var apiCards = [];
  var apiSections = [];

  function inlineCode(text) {
    return esc(text).replace(/`([^`]+)`/g, "<code>$1</code>");
  }

  function apiCodeBlock(label, code, source) {
    return '<div class="comp-block-label">' + esc(label) + '</div>' +
      '<div class="code-block api-code"><div class="code-label"><span>' + esc(source || "typescript") + '</span><button class="copy-btn" type="button" data-copy>copy</button></div>' +
      '<pre><code>' + esc(code) + '</code></pre></div>';
  }

  function apiMembersTable(entry) {
    var members = Array.isArray(entry.members) ? entry.members : [];
    if (!members.length) return "";
    var rows = members.map(function (m) {
      return '<tr>' +
        '<td class="pl-name"><code>' + esc(m.name) + (m.optional ? "?" : "") + '</code></td>' +
        '<td class="pl-type"><code>' + esc(m.type || "unknown") + '</code></td>' +
        '<td class="pl-desc">' + (m.description ? inlineCode(m.description) : "") + '</td>' +
      '</tr>';
    }).join("");
    return '<div class="comp-block-label">Members</div>' +
      '<div class="table-wrap"><table class="props">' +
        '<thead><tr><th>Name</th><th>Type</th><th>Description</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table></div>';
  }

  function apiSearchText(entry) {
    var parts = [
      entry.id, entry.name, entry.kind, entry.group, entry.module, entry.aliasOf || "",
      entry.summary || "", entry.signature || "", entry.typeText || ""
    ];
    var members = Array.isArray(entry.members) ? entry.members : [];
    for (var i = 0; i < members.length; i++) {
      parts.push(members[i].name, members[i].type, members[i].description || "");
    }
    return parts.join(" ").toLowerCase();
  }

  function renderApiCard(entry) {
    var kind = esc(entry.kind || "variable");
    var typeOnly = entry.kind === "interface" || entry.kind === "type";
    var decls = "";
    if (entry.signature) decls += apiCodeBlock("Signature", entry.signature, entry.module);
    if (entry.typeText && entry.typeText !== entry.signature) decls += apiCodeBlock("Type", entry.typeText, entry.module);
    if (!decls && !(Array.isArray(entry.members) && entry.members.length)) {
      decls += apiCodeBlock("Declaration", "export declare const " + entry.name + ": unknown;", entry.module);
    }
    var notes = "";
    if (entry.aliasOf) {
      notes += '<p class="api-note">Alias of <a href="#' + esc(entry.aliasOf) + '"><code>' + esc(entry.aliasOf) + '</code></a>.</p>';
    }
    if (entry.deprecated) notes += '<p class="api-note api-deprecated">Deprecated — avoid it in new code.</p>';
    var summary = entry.summary
      ? inlineCode(entry.summary)
      : '<span class="muted">No description in the source declarations yet — see the signature below.</span>';
    return '<article class="component-card api-card" id="' + esc(entry.id) + '" data-api-entry="' + esc(entry.id) + '" data-search="' + esc(apiSearchText(entry)) + '">' +
      '<div class="comp-head">' +
        '<h3>' + esc(entry.name) + ' <span class="kind-badge ' + kind + '">' + kind + '</span></h3>' +
        '<a class="anchor-btn" href="#' + esc(entry.id) + '" aria-label="Link to ' + esc(entry.name) + '" title="Copyable link to this export">#</a>' +
      '</div>' +
      '<p class="comp-summary">' + summary + '</p>' +
      '<div class="import-line"><span class="kw">import</span> ' + (typeOnly ? '<span class="kw">type</span> ' : '') + '{ ' + esc(entry.name) + ' } <span class="kw">from</span> <span class="str">"@vaderjs/hollow"</span>;</div>' +
      notes + decls + apiMembersTable(entry) +
    '</article>';
  }

  function renderApi() {
    if (!API || !apiListEl) return;
    var groups = Array.isArray(API.groups) ? API.groups : [];
    var entries = Array.isArray(API.entries) ? API.entries : [];
    var html = "";
    var sideHtml = '<div class="side-group"><div class="side-title">Groups</div>';
    groups.forEach(function (group) {
      var inGroup = entries.filter(function (e) { return e.group === group.id; });
      html += '<section class="cat-section api-section" id="group-' + esc(group.id) + '" data-api-section="' + esc(group.id) + '">' +
        '<div class="cat-heading">' +
          '<h2>' + group.name + '</h2>' +
          '<span class="cat-count">' + inGroup.length + '</span>' +
          '<p>' + (group.blurb || "") + '</p>' +
        '</div>' +
        inGroup.map(renderApiCard).join("") +
      '</section>';
      sideHtml += '<a class="side-link" href="#group-' + esc(group.id) + '" data-api-link="' + esc(group.id) + '">' +
        '<span>' + group.name + '</span><span class="side-count">' + inGroup.length + '</span></a>';
    });
    sideHtml += '</div>';
    sideHtml += '<div class="side-group"><div class="side-title">More</div>' +
      '<a class="side-link" href="components.html"><span>Component reference</span></a>' +
      '<a class="side-link" href="guides.html"><span>Guides</span></a>' +
      '<a class="side-link" href="index.html"><span>Overview</span></a></div>';
    apiListEl.innerHTML = html;
    if (apiSidebarEl) apiSidebarEl.innerHTML = sideHtml;
    apiCards = Array.prototype.slice.call(apiListEl.querySelectorAll(".api-card"));
    apiSections = Array.prototype.slice.call(apiListEl.querySelectorAll(".api-section"));
    var totalEls = doc.querySelectorAll("[data-api-total]");
    for (var t = 0; t < totalEls.length; t++) totalEls[t].textContent = String(apiCards.length);
    var groupEls = doc.querySelectorAll("[data-api-groups]");
    for (var g = 0; g < groupEls.length; g++) groupEls[g].textContent = String(apiSections.length);
    if (apiSearchMeta) {
      apiSearchMeta.innerHTML = '<b>' + apiCards.length + '</b> exports · <b>' + apiSections.length + '</b> groups — search by name, kind, signature, member or description';
    }
    if (apiSidebarEl) {
      spy.sectionPrefix = "group-";
      spy.links = Array.prototype.slice.call(doc.querySelectorAll("[data-api-link]"));
      spy.sectionId = function (section) { return section.id; };
      spy.linkId = function (link) { return link.getAttribute("data-api-link"); };
      spy.observe(apiSections);
    }
  }

  function applyApiFilter() {
    if (!apiSearchInput || !API) return;
    var query = apiSearchInput.value.trim().toLowerCase();
    var terms = query.split(/\s+/).filter(Boolean);
    var shown = 0;
    for (var i = 0; i < apiCards.length; i++) {
      var hay = apiCards[i].getAttribute("data-search") || "";
      var ok = true;
      for (var j = 0; j < terms.length; j++) {
        if (hay.indexOf(terms[j]) === -1) { ok = false; break; }
      }
      apiCards[i].classList.toggle("hidden", !ok);
      if (ok) shown++;
    }
    for (var s = 0; s < apiSections.length; s++) {
      var visible = apiSections[s].querySelector(".api-card:not(.hidden)");
      apiSections[s].classList.toggle("hidden", !visible);
    }
    if (apiEmptyEl) {
      apiEmptyEl.classList.toggle("show", Boolean(query) && shown === 0);
      var q = apiEmptyEl.querySelector("[data-empty-query]");
      if (q) q.textContent = query;
    }
    if (apiSearchMeta) {
      if (query) {
        apiSearchMeta.innerHTML = 'Showing <b>' + shown + '</b> of <b>' + apiCards.length + '</b> exports for “' + esc(query) + '”';
      } else {
        apiSearchMeta.innerHTML = '<b>' + apiCards.length + '</b> exports · <b>' + apiSections.length + '</b> groups — search by name, kind, signature, member or description';
      }
    }
    if (!query) revealApiHash(true);
  }

  function clearApiSearch() {
    if (!apiSearchInput || !apiSearchInput.value) return;
    apiSearchInput.value = "";
    applyApiFilter();
  }

  if (apiSearchInput) {
    apiSearchInput.addEventListener("input", applyApiFilter);
    apiSearchInput.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && apiSearchInput.value) {
        event.preventDefault();
        clearApiSearch();
      }
    });
  }

  doc.addEventListener("keydown", function (event) {
    if (!apiSearchInput) return;
    var target = event.target;
    var typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
    if (event.key === "/" && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      apiSearchInput.focus();
      apiSearchInput.select();
    } else if ((event.ctrlKey || event.metaKey) && (event.key === "k" || event.key === "K")) {
      event.preventDefault();
      apiSearchInput.focus();
      apiSearchInput.select();
    }
  });

  function revealApiHash(force) {
    if (!apiListEl || !apiCards.length) return;
    var hash = window.location.hash ? window.location.hash.slice(1) : "";
    if (!hash) return;
    var id;
    try { id = decodeURIComponent(hash); } catch (e) { id = hash; }
    var el = doc.getElementById(id);
    if (!el) return;
    if (!el.classList.contains("api-card") && !el.classList.contains("api-section")) return;
    if (el.classList.contains("hidden")) {
      if (apiSearchInput && apiSearchInput.value) {
        apiSearchInput.value = "";
        applyApiFilter();
      }
    }
    if (force === true) return;
    window.requestAnimationFrame(function () {
      try { el.scrollIntoView({ block: "start", behavior: "instant" }); }
      catch (e) { el.scrollIntoView(true); }
    });
  }

  /* ---------- Inline app walkthrough (guides.html) ---------- */

  var APP_SEED = [
    { id: "ice-axe", name: "Ice axe", packed: true },
    { id: "thermos", name: "Thermos", packed: false },
    { id: "headlamp", name: "Headlamp", packed: false }
  ];
  var appDemo = null;
  var appItems = [];
  var appUid = 0;
  var appLastEvent = "";

  function activeBackendPane() {
    if (!appDemo) return null;
    return appDemo.querySelector("[data-tabs] [data-pane]:not([hidden])");
  }

  function renderAppTrace() {
    if (!appDemo) return;
    var el = appDemo.querySelector("[data-app-event]");
    if (!el) return;
    if (!appLastEvent) {
      el.textContent = "ready. toggle an item or add gear to trace a click.";
      return;
    }
    var pane = activeBackendPane();
    var path = pane ? pane.getAttribute("data-event-path") || "" : "";
    el.textContent = (path ? path + " -> " : "") + appLastEvent;
  }

  function syncBackendDemo(container) {
    if (!container || !container.closest) return;
    var demo = container.closest("[data-app-demo]");
    if (!demo) return;
    var pane = container.querySelector("[data-pane]:not([hidden])");
    if (!pane) return;
    var badge = demo.querySelector("[data-backend-badge]");
    if (badge) badge.textContent = pane.getAttribute("data-backend-label") || "";
    renderAppTrace();
  }

  function seedAppItems() {
    appItems = [];
    for (var i = 0; i < APP_SEED.length; i++) {
      appItems.push({ id: APP_SEED[i].id, name: APP_SEED[i].name, packed: APP_SEED[i].packed });
    }
  }

  function renderApp() {
    if (!appDemo) return;
    var list = appDemo.querySelector("[data-app-list]");
    if (!list) return;
    if (!appItems.length) {
      list.innerHTML = '<li class="app-empty">nothing packed yet. add some gear above.</li>';
    } else {
      var html = "";
      for (var i = 0; i < appItems.length; i++) {
        var it = appItems[i];
        html += '<li class="app-item' + (it.packed ? " packed" : "") + '" data-app-row="' + esc(it.id) + '">' +
          '<button class="app-check" type="button" role="checkbox" aria-checked="' + (it.packed ? "true" : "false") + '" aria-label="Toggle ' + esc(it.name) + '" data-app-toggle="' + esc(it.id) + '"></button>' +
          '<span class="app-item-name">' + esc(it.name) + '</span>' +
          '<button class="app-x" type="button" aria-label="Remove ' + esc(it.name) + '" title="Remove" data-app-remove="' + esc(it.id) + '">x</button>' +
          '</li>';
      }
      list.innerHTML = html;
    }
    var packed = 0;
    for (var j = 0; j < appItems.length; j++) if (appItems[j].packed) packed++;
    var doneEl = appDemo.querySelector("[data-app-done]");
    var totalEl = appDemo.querySelector("[data-app-total]");
    var statusEl = appDemo.querySelector("[data-app-status]");
    if (doneEl) doneEl.textContent = String(packed);
    if (totalEl) totalEl.textContent = String(appItems.length);
    if (statusEl) {
      statusEl.textContent = !appItems.length
        ? "empty list"
        : packed === appItems.length
          ? "all packed. ready to climb."
          : packed + " of " + appItems.length + " packed";
    }
  }

  function appLog(action) {
    appLastEvent = action;
    renderAppTrace();
  }

  function initAppDemo() {
    appDemo = doc.querySelector("[data-app-demo]");
    if (!appDemo) return;
    seedAppItems();
    renderApp();
    renderAppTrace();
  }

  doc.addEventListener("click", function (event) {
    if (!appDemo || !event.target.closest) return;
    var add = event.target.closest("[data-app-add]");
    if (add) {
      var input = appDemo.querySelector("[data-app-input]");
      if (!input) return;
      var name = input.value.replace(/\s+/g, " ").trim().slice(0, 28);
      if (!name) { input.focus(); return; }
      appUid++;
      appItems.push({ id: "item-" + appUid, name: name, packed: false });
      input.value = "";
      renderApp();
      appLog("click add -> setState -> requestRender -> renderFrame");
      input.focus();
      return;
    }
    var toggle = event.target.closest("[data-app-toggle]");
    if (toggle) {
      var id = toggle.getAttribute("data-app-toggle");
      for (var i = 0; i < appItems.length; i++) if (appItems[i].id === id) appItems[i].packed = !appItems[i].packed;
      renderApp();
      appLog("click toggle -> setState -> requestRender -> renderFrame");
      var again = appDemo.querySelector('[data-app-toggle="' + id + '"]');
      if (again) again.focus();
      return;
    }
    var remove = event.target.closest("[data-app-remove]");
    if (remove) {
      var rid = remove.getAttribute("data-app-remove");
      appItems = appItems.filter(function (it) { return it.id !== rid; });
      renderApp();
      appLog("click remove -> setState -> requestRender -> renderFrame");
      return;
    }
    var reset = event.target.closest("[data-app-reset]");
    if (reset) {
      seedAppItems();
      renderApp();
      appLog("click reset -> setState -> requestRender -> renderFrame");
    }
  });

  doc.addEventListener("keydown", function (event) {
    if (event.key !== "Enter" || !event.target.closest) return;
    var input = event.target.closest("[data-app-input]");
    if (!input || !appDemo) return;
    var add = appDemo.querySelector("[data-app-add]");
    if (add) { event.preventDefault(); add.click(); }
  });

  /* ---------- Scroll spy (category sidebar + guide TOC) ---------- */

  var spy = {
    sections: [],
    links: [],
    sectionId: function () { return ""; },
    linkId: function () { return ""; },
    observer: null,
    setActive: function (id) {
      for (var i = 0; i < this.links.length; i++) {
        this.links[i].classList.toggle("active", this.linkId(this.links[i]) === id);
      }
    },
    observe: function (targets) {
      if (!("IntersectionObserver" in window) || !targets || !targets.length) return;
      if (this.observer) this.observer.disconnect();
      var self = this;
      var firstLink = this.links[0];
      if (firstLink) firstLink.classList.add("active");
      this.observer = new IntersectionObserver(function (entries) {
        var best = null;
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting) {
            if (!best || entries[i].boundingClientRect.top < best.boundingClientRect.top) best = entries[i];
          }
        }
        if (!best) return;
        var id = best.target.id || "";
        if (self.sectionPrefix && id.indexOf(self.sectionPrefix) === 0) id = id.slice(self.sectionPrefix.length);
        self.setActive(id);
      }, { rootMargin: "-110px 0px -62% 0px", threshold: 0 });
      for (var j = 0; j < targets.length; j++) this.observer.observe(targets[j]);
    }
  };

  var guideSections = doc.querySelectorAll(".guide-section[id]");
  if (guideSections.length) {
    spy.links = Array.prototype.slice.call(doc.querySelectorAll(".guide-toc [data-toc-link]"));
    spy.sectionId = function (section) { return section.id; };
    spy.linkId = function (link) { return link.getAttribute("data-toc-link"); };
    spy.observe(guideSections);
  }

  /* ---------- Boot ---------- */

  renderReference();
  applyFilter();
  renderApi();
  applyApiFilter();
  initAppDemo();
  revealHashTarget(false);
  revealApiHash(false);
})();