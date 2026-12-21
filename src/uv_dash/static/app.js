(() => {
  "use strict";

  const FEATURED_FRAMEWORKS = [
    "SwiftUI", "UIKit", "Foundation", "AppKit",
    "Combine", "SwiftData", "Core Graphics", "Metal",
    "AVFoundation", "MapKit", "Core Data", "StoreKit",
    "WebKit", "CloudKit", "Core Location", "Swift",
  ];

  const SWIFT_KEYWORDS = new Set([
    "import", "struct", "class", "enum", "protocol", "extension", "func",
    "var", "let", "if", "else", "guard", "switch", "case", "default",
    "for", "in", "while", "repeat", "return", "throw", "throws", "rethrows",
    "try", "catch", "defer", "do", "as", "is", "nil", "true", "false",
    "self", "Self", "super", "init", "deinit", "some", "any", "where",
    "public", "private", "fileprivate", "internal", "open", "static",
    "final", "override", "mutating", "nonmutating", "async", "await",
    "actor", "nonisolated", "isolated", "inout", "typealias", "associatedtype",
    "weak", "unowned", "lazy", "convenience", "required", "optional",
    "break", "continue", "fallthrough", "get", "set", "willSet", "didSet",
  ]);

  // ------------------------------------------------------------------ state
  const state = {
    info: null,
    language: "swift",
    frameworks: [],
    allTypes: [],
    browsingFramework: null,
    fwSymbols: [],
    fwSymbolTypes: [],
    fwSymbolsOffset: 0,
    fwSymbolsHasMore: false,
    searchResults: [],
    searchSelectedIdx: -1,
    searchTimer: null,
    currentDoc: null, // payload from /api/doc
    tabs: [], // { path, language, title, kind }
    history: [], // { path, language, title, kind }
    bookmarks: [], // { path, language, title, kind }
    navStack: [], // { path, language }
    navIndex: -1,
    theme: "auto", // auto | light | dark
    suppressHashChange: false,
  };

  // ------------------------------------------------------------------ helpers
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(url) {
    if (!url) return "";
    const trimmed = String(url).trim();
    if (trimmed.startsWith("/") || trimmed.startsWith("#")) return trimmed;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return trimmed;
      }
    } catch {
      return "";
    }
    return "";
  }

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* ignore quota */
    }
  }

  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => el.classList.add("hidden"), 1800);
  }

  function kindBadgeInfo(rawKind) {
    const k = String(rawKind || "").toLowerCase();
    if (k.includes("framework") || k === "module" || k === "collection") return ["F", "kind-framework"];
    if (k.includes("struct")) return ["S", "kind-struct"];
    if (k.includes("class")) return ["C", "kind-class"];
    if (k.includes("protocol") || k.includes("interface")) return ["P", "kind-protocol"];
    if (k.includes("enum") || k === "case") return ["E", "kind-enum"];
    if (k.includes("constructor") || k.includes("init")) return ["I", "kind-init"];
    if (k.includes("method") || k === "instm" || k === "clm") return ["M", "kind-method"];
    if (k.includes("func")) return ["f", "kind-func"];
    if (k.includes("prop") || k === "var" || k === "instp" || k === "clconst") return ["v", "kind-prop"];
    if (k.includes("const")) return ["K", "kind-const"];
    if (k.includes("type")) return ["T", "kind-type"];
    if (k.includes("guide") || k === "article" || k === "overview") return ["G", "kind-guide"];
    if (k.includes("op")) return ["O", "kind-op"];
    if (k.includes("macro")) return ["#", "kind-macro"];
    return [(rawKind || "•").slice(0, 1).toUpperCase(), ""];
  }

  function renderBadge(kind) {
    const [letter, cls] = kindBadgeInfo(kind);
    return `<span class="kind-badge ${cls}" title="${escapeHtml(kind || "")}">${escapeHtml(letter)}</span>`;
  }

  function highlightMatch(text, query) {
    const q = (query || "").trim();
    if (!q) return escapeHtml(text);
    const low = text.toLowerCase();
    const ql = q.toLowerCase();
    const idx = low.indexOf(ql);
    if (idx === -1) return escapeHtml(text);
    return (
      escapeHtml(text.slice(0, idx)) +
      "<mark>" +
      escapeHtml(text.slice(idx, idx + q.length)) +
      "</mark>" +
      escapeHtml(text.slice(idx + q.length))
    );
  }

  function highlightCode(code) {
    // Lightweight single-pass tokenizer for Swift/ObjC snippets
    const re =
      /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|@\w+|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g;
    let out = "";
    let last = 0;
    let m;
    while ((m = re.exec(code)) !== null) {
      out += escapeHtml(code.slice(last, m.index));
      const tok = m[0];
      if (tok.startsWith("//") || tok.startsWith("/*")) {
        out += `<span class="tok-cmt">${escapeHtml(tok)}</span>`;
      } else if (tok.startsWith('"')) {
        out += `<span class="tok-str">${escapeHtml(tok)}</span>`;
      } else if (tok.startsWith("@")) {
        out += `<span class="tok-attribute">${escapeHtml(tok)}</span>`;
      } else if (/^\d/.test(tok)) {
        out += `<span class="tok-num">${escapeHtml(tok)}</span>`;
      } else if (SWIFT_KEYWORDS.has(tok)) {
        out += `<span class="tok-keyword">${escapeHtml(tok)}</span>`;
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
        out += `<span class="tok-typeIdentifier">${escapeHtml(tok)}</span>`;
      } else {
        out += escapeHtml(tok);
      }
      last = re.lastIndex;
    }
    out += escapeHtml(code.slice(last));
    return out;
  }

  async function apiGet(url) {
    const res = await fetch(url);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function slugifyHeading(text) {
    return (
      "sec-" +
      String(text || "section")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
    );
  }

  // ------------------------------------------------------------------ theme
  function applyTheme(mode) {
    state.theme = mode;
    saveJson("uv_dash_theme", mode);
    const root = document.documentElement;
    if (mode === "auto") {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", mode);
    }
    $("theme-btn").title = `Theme: ${mode[0].toUpperCase() + mode.slice(1)} (click to switch)`;
  }

  // ------------------------------------------------------------------ sidebar tabs
  function switchSideTab(name) {
    document.querySelectorAll(".sidebar-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.sideTab === name);
    });
    document.querySelectorAll(".side-pane").forEach((pane) => {
      pane.classList.toggle("active", pane.id === `pane-${name}`);
    });
  }

  // ------------------------------------------------------------------ docset metadata & browse
  async function loadInitialData() {
    try {
      const [info, fwData] = await Promise.all([
        apiGet("/api/info"),
        apiGet(`/api/frameworks?language=${encodeURIComponent(state.language)}`),
      ]);
      state.info = info;
      state.allTypes = info.types || [];
      state.frameworks = fwData.frameworks || [];
      populateFilterSelects();
      renderFrameworkList();
      renderSaved();

      const fromHash = parseHash();
      if (fromHash) {
        if (fromHash.language !== state.language) {
          setLanguageUI(fromHash.language);
          await reloadFrameworks();
        }
        await openDoc(fromHash.path, { language: fromHash.language, pushHistory: true, openTab: true });
      } else {
        renderHome();
      }
    } catch (err) {
      $("doc-content").innerHTML = `<div class="error-box"><strong>Failed to load docset:</strong> ${escapeHtml(err.message)}</div>`;
    }
  }

  function populateFilterSelects() {
    const fwSel = $("filter-framework");
    const prevFw = fwSel.value;
    fwSel.innerHTML =
      '<option value="">All Frameworks</option>' +
      state.frameworks
        .map((fw) => `<option value="${escapeHtml(fw.slug)}">${escapeHtml(fw.name)}</option>`)
        .join("");
    fwSel.value = prevFw;

    const typeSel = $("filter-type");
    const prevType = typeSel.value;
    typeSel.innerHTML =
      '<option value="">All Types</option>' +
      state.allTypes
        .slice(0, 40)
        .map(
          (t) =>
            `<option value="${escapeHtml(t.type)}">${escapeHtml(t.type)} (${t.count.toLocaleString()})</option>`
        )
        .join("");
    typeSel.value = prevType;
  }

  async function reloadFrameworks() {
    const fwData = await apiGet(`/api/frameworks?language=${encodeURIComponent(state.language)}`);
    state.frameworks = fwData.frameworks || [];
    populateFilterSelects();
    renderFrameworkList();
  }

  function renderFrameworkList() {
    const q = $("fw-filter-input").value.trim().toLowerCase();
    const list = q
      ? state.frameworks.filter(
          (fw) => fw.name.toLowerCase().includes(q) || fw.slug.toLowerCase().includes(q)
        )
      : state.frameworks;
    const container = $("fw-list");
    if (!list.length) {
      container.innerHTML = '<div class="empty-msg">No matching frameworks.</div>';
      return;
    }
    container.innerHTML = list
      .map((fw) => {
        const active =
          state.currentDoc && state.currentDoc.canonical_path === fw.canonical_path
            ? "active"
            : "";
        return `
          <div class="list-item ${active}" data-fw-slug="${escapeHtml(fw.slug)}" data-fw-name="${escapeHtml(fw.name)}" data-doc-path="${escapeHtml(fw.canonical_path)}">
            ${renderBadge("Framework")}
            <div class="list-item-main">
              <div class="list-item-title">${highlightMatch(fw.name, q)}</div>
            </div>
            <span class="fw-chevron" data-browse-fw="${escapeHtml(fw.slug)}" title="Browse symbols">›</span>
          </div>`;
      })
      .join("");
  }

  async function openFrameworkBrowser(slug, name, { reset = true } = {}) {
    state.browsingFramework = { slug, name: name || slug };
    $("fw-list-view").classList.add("hidden");
    $("fw-symbols-view").classList.remove("hidden");
    $("fw-current-name").textContent = state.browsingFramework.name;
    if (reset) {
      $("sym-filter-input").value = "";
      $("sym-type-select").value = "";
      state.fwSymbols = [];
      state.fwSymbolsOffset = 0;
    }
    await fetchFrameworkSymbols({ append: false });
  }

  async function fetchFrameworkSymbols({ append = false } = {}) {
    if (!state.browsingFramework) return;
    const listEl = $("fw-symbols-list");
    if (!append) listEl.innerHTML = '<div class="empty-msg">Loading symbols…</div>';
    const q = $("sym-filter-input").value.trim();
    const typ = $("sym-type-select").value;
    const offset = append ? state.fwSymbolsOffset : 0;
    const params = new URLSearchParams({
      framework: state.browsingFramework.slug,
      language: state.language,
      limit: "80",
      offset: String(offset),
    });
    if (q) params.set("q", q);
    if (typ) params.set("type", typ);

    try {
      const data = await apiGet(`/api/framework-symbols?${params}`);
      state.fwSymbolTypes = data.types || [];
      const typeSel = $("sym-type-select");
      if (typeSel.options.length <= 1 || !append) {
        const cur = typeSel.value;
        typeSel.innerHTML =
          '<option value="">All</option>' +
          state.fwSymbolTypes
            .map((t) => `<option value="${escapeHtml(t.type)}">${escapeHtml(t.type)} (${t.count})</option>`)
            .join("");
        typeSel.value = cur;
      }

      const incoming = data.items || [];
      state.fwSymbols = append ? state.fwSymbols.concat(incoming) : incoming;
      state.fwSymbolsOffset = offset + incoming.length;
      state.fwSymbolsHasMore = Boolean(data.has_more);
      renderFrameworkSymbols(q);
    } catch (err) {
      listEl.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
    }
  }

  function renderFrameworkSymbols(q = "") {
    const listEl = $("fw-symbols-list");
    if (!state.fwSymbols.length) {
      listEl.innerHTML = '<div class="empty-msg">No symbols found.</div>';
      return;
    }
    const html = state.fwSymbols
      .map((item) => {
        const active =
          state.currentDoc && state.currentDoc.canonical_path === item.canonical_path
            ? "active"
            : "";
        return `
          <a class="list-item ${active}" href="${hashFor(item.canonical_path, item.language)}" data-doc-link="${escapeHtml(item.canonical_path)}" data-doc-lang="${escapeHtml(item.language)}">
            ${renderBadge(item.type)}
            <div class="list-item-main">
              <div class="list-item-title">${highlightMatch(item.name, q)}</div>
              <div class="list-item-sub">${escapeHtml(item.type)}</div>
            </div>
          </a>`;
      })
      .join("");
    listEl.innerHTML =
      html +
      (state.fwSymbolsHasMore
        ? '<button id="sym-load-more" class="load-more-btn">Load more symbols…</button>'
        : "");
    const more = $("sym-load-more");
    if (more) {
      more.addEventListener("click", () => fetchFrameworkSymbols({ append: true }));
    }
  }

  // ------------------------------------------------------------------ search
  function parseSearchInput(raw) {
    let text = raw.trim();
    let framework = $("filter-framework").value || "";
    const type = $("filter-type").value || "";
    // Dash-style prefix: "swiftui:List"
    const colonIdx = text.indexOf(":");
    if (colonIdx > 0 && !text.includes(" ") && !text.includes("(")) {
      const maybeFw = text.slice(0, colonIdx).toLowerCase();
      const matched = state.frameworks.find(
        (fw) => fw.slug.toLowerCase() === maybeFw || fw.name.toLowerCase() === maybeFw
      );
      if (matched) {
        framework = matched.slug;
        text = text.slice(colonIdx + 1).trim();
      }
    }
    return { q: text, framework, type };
  }

  function scheduleSearch() {
    clearTimeout(state.searchTimer);
    const raw = $("search-input").value;
    const hasText = raw.trim().length > 0;
    $("search-clear").classList.toggle("hidden", !hasText);
    $("search-kbd").classList.toggle("hidden", hasText);

    if (!hasText) {
      state.searchResults = [];
      state.searchSelectedIdx = -1;
      $("search-count").classList.add("hidden");
      $("search-status").textContent = "Type in the search bar to find symbols.";
      $("search-results").innerHTML = "";
      return;
    }

    switchSideTab("search");
    $("search-status").textContent = "Searching…";
    state.searchTimer = setTimeout(runSearch, 110);
  }

  async function runSearch() {
    const { q, framework, type } = parseSearchInput($("search-input").value);
    if (!q) {
      $("search-status").textContent = framework
        ? `Filter active for ${framework}. Keep typing a symbol name…`
        : "Type in the search bar to find symbols.";
      return;
    }
    const params = new URLSearchParams({
      q,
      language: state.language,
      limit: "75",
    });
    if (framework) params.set("framework", framework);
    if (type) params.set("type", type);

    try {
      const data = await apiGet(`/api/search?${params}`);
      state.searchResults = data.results || [];
      state.searchSelectedIdx = state.searchResults.length ? 0 : -1;
      const badge = $("search-count");
      badge.textContent = String(state.searchResults.length);
      badge.classList.remove("hidden");
      const scope = [framework, type].filter(Boolean).join(" · ");
      $("search-status").textContent =
        `${state.searchResults.length} result(s) for “${q}”` + (scope ? ` (${scope})` : "");
      renderSearchResults(q);
    } catch (err) {
      $("search-status").textContent = `Search failed: ${err.message}`;
    }
  }

  function renderSearchResults(q) {
    const container = $("search-results");
    if (!state.searchResults.length) {
      container.innerHTML = '<div class="empty-msg">No matching symbols.</div>';
      return;
    }
    container.innerHTML = state.searchResults
      .map((hit, idx) => {
        const cls = idx === state.searchSelectedIdx ? "selected" : "";
        const sub = [hit.framework, hit.type].filter(Boolean).join(" · ");
        return `
          <a class="list-item ${cls}" data-idx="${idx}" href="${hashFor(hit.canonical_path, hit.language)}" data-doc-link="${escapeHtml(hit.canonical_path)}" data-doc-lang="${escapeHtml(hit.language)}">
            ${renderBadge(hit.type)}
            <div class="list-item-main">
              <div class="list-item-title">${highlightMatch(hit.name, q)}</div>
              <div class="list-item-sub">${escapeHtml(sub)}</div>
            </div>
          </a>`;
      })
      .join("");
  }

  function moveSearchSelection(delta) {
    if (!state.searchResults.length) return;
    state.searchSelectedIdx =
      (state.searchSelectedIdx + delta + state.searchResults.length) % state.searchResults.length;
    const nodes = $("search-results").querySelectorAll(".list-item");
    nodes.forEach((n, i) => n.classList.toggle("selected", i === state.searchSelectedIdx));
    const active = nodes[state.searchSelectedIdx];
    if (active) active.scrollIntoView({ block: "nearest" });
  }

  // ------------------------------------------------------------------ tabs / history / bookmarks
  function hashFor(path, language) {
    return `#${language || state.language}${path.startsWith("/") ? path : "/" + path}`;
  }

  function parseHash() {
    const h = location.hash.replace(/^#/, "");
    if (!h) return null;
    const m = h.match(/^(swift|objc)(\/documentation\/.*)$/i);
    if (m) return { language: m[1].toLowerCase(), path: m[2] };
    if (h.startsWith("/documentation/")) return { language: state.language, path: h };
    return null;
  }

  function setLanguageUI(lang) {
    state.language = lang;
    document.querySelectorAll(".lang-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.lang === lang);
    });
  }

  function upsertTab(entry, { replaceActive = false } = {}) {
    const key = `${entry.language}:${entry.path}`;
    const existing = state.tabs.find((t) => `${t.language}:${t.path}` === key);
    if (existing) {
      existing.title = entry.title;
      existing.kind = entry.kind;
    } else if (replaceActive && state.currentDoc && state.tabs.length > 0) {
      const curKey = `${state.currentDoc.language}:${state.currentDoc.canonical_path}`;
      const curIdx = state.tabs.findIndex((t) => `${t.language}:${t.path}` === curKey);
      if (curIdx !== -1) {
        state.tabs[curIdx] = entry;
      } else {
        state.tabs.push(entry);
      }
    } else {
      state.tabs.push(entry);
      if (state.tabs.length > 14) state.tabs.shift();
    }
    renderTabs();
  }

  function closeTab(idx) {
    const removed = state.tabs[idx];
    state.tabs.splice(idx, 1);
    renderTabs();
    if (
      removed &&
      state.currentDoc &&
      state.currentDoc.canonical_path === removed.path &&
      state.currentDoc.language === removed.language
    ) {
      if (state.tabs.length) {
        const next = state.tabs[Math.min(idx, state.tabs.length - 1)];
        openDoc(next.path, { language: next.language, pushHistory: true, openTab: false });
      } else {
        renderHome();
      }
    }
  }

  function renderTabs() {
    const bar = $("tab-bar");
    if (!state.tabs.length) {
      bar.classList.add("hidden");
      bar.innerHTML = "";
      return;
    }
    bar.classList.remove("hidden");
    bar.innerHTML = state.tabs
      .map((t, idx) => {
        const active =
          state.currentDoc &&
          state.currentDoc.canonical_path === t.path &&
          state.currentDoc.language === t.language
            ? "active"
            : "";
        return `
          <div class="doc-tab ${active}" data-tab-idx="${idx}" title="${escapeHtml(t.path)} (${t.language})">
            ${renderBadge(t.kind)}
            <span class="doc-tab-title">${escapeHtml(t.title)}</span>
            <button class="doc-tab-close" data-close-idx="${idx}" title="Close tab">×</button>
          </div>`;
      })
      .join("");
  }

  function recordHistory(entry) {
    const key = `${entry.language}:${entry.path}`;
    state.history = [entry, ...state.history.filter((h) => `${h.language}:${h.path}` !== key)].slice(
      0,
      40
    );
    saveJson("uv_dash_history", state.history);
    renderSaved();
  }

  function isBookmarked(path, language) {
    return state.bookmarks.some((b) => b.path === path && b.language === language);
  }

  function toggleBookmark() {
    if (!state.currentDoc) return;
    const path = state.currentDoc.canonical_path;
    const language = state.currentDoc.language;
    const md = state.currentDoc.doc.metadata || {};
    const title = md.title || path.split("/").pop();
    const kind = md.roleHeading || md.symbolKind || md.role || "";

    if (isBookmarked(path, language)) {
      state.bookmarks = state.bookmarks.filter(
        (b) => !(b.path === path && b.language === language)
      );
      toast("Removed bookmark");
    } else {
      state.bookmarks.unshift({ path, language, title, kind });
      toast("Bookmarked");
    }
    saveJson("uv_dash_bookmarks", state.bookmarks);
    updateToolbarButtons();
    renderSaved();
  }

  function renderSaved() {
    $("bookmarks-count").textContent = String(state.bookmarks.length);
    const bmEl = $("bookmarks-list");
    bmEl.innerHTML = state.bookmarks.length
      ? state.bookmarks
          .map(
            (b, i) => `
          <a class="list-item" href="${hashFor(b.path, b.language)}" data-doc-link="${escapeHtml(b.path)}" data-doc-lang="${escapeHtml(b.language)}">
            ${renderBadge(b.kind)}
            <div class="list-item-main">
              <div class="list-item-title">${escapeHtml(b.title)}</div>
              <div class="list-item-sub">${escapeHtml(b.language)} · ${escapeHtml(b.path)}</div>
            </div>
            <button class="item-action-del" data-del-bm="${i}" title="Remove">×</button>
          </a>`
          )
          .join("")
      : '<div class="empty-msg">No bookmarks yet.</div>';

    const histEl = $("history-list");
    histEl.innerHTML = state.history.length
      ? state.history
          .map(
            (h) => `
          <a class="list-item" href="${hashFor(h.path, h.language)}" data-doc-link="${escapeHtml(h.path)}" data-doc-lang="${escapeHtml(h.language)}">
            ${renderBadge(h.kind)}
            <div class="list-item-main">
              <div class="list-item-title">${escapeHtml(h.title)}</div>
              <div class="list-item-sub">${escapeHtml(h.language)} · ${escapeHtml(h.kind || h.path)}</div>
            </div>
          </a>`
          )
          .join("")
      : '<div class="empty-msg">No history yet.</div>';
  }

  function updateToolbarButtons() {
    $("back-btn").disabled = state.navIndex <= 0;
    $("fwd-btn").disabled = state.navIndex >= state.navStack.length - 1;
    const bmBtn = $("bookmark-btn");
    if (state.currentDoc) {
      bmBtn.disabled = false;
      bmBtn.classList.toggle(
        "bookmarked",
        isBookmarked(state.currentDoc.canonical_path, state.currentDoc.language)
      );
    } else {
      bmBtn.disabled = true;
      bmBtn.classList.remove("bookmarked");
    }
  }

  // ------------------------------------------------------------------ navigation
  async function openDoc(
    path,
    { language = null, pushHistory = true, openTab = true, newTab = false } = {}
  ) {
    const lang = language || state.language;
    const prevDoc = state.currentDoc;
    const contentEl = $("doc-content");
    contentEl.innerHTML = '<div class="loading-placeholder">Loading documentation…</div>';

    try {
      const params = new URLSearchParams({ path, language: lang });
      const payload = await apiGet(`/api/doc?${params}`);

      if (pushHistory) {
        state.navStack = state.navStack.slice(0, state.navIndex + 1);
        state.navStack.push({ path: payload.canonical_path, language: payload.language });
        state.navIndex = state.navStack.length - 1;
      }

      state.suppressHashChange = true;
      location.hash = hashFor(payload.canonical_path, payload.language);
      setTimeout(() => (state.suppressHashChange = false), 0);

      const md = payload.doc.metadata || {};
      const title = md.title || payload.canonical_path.split("/").pop();
      const kind = md.roleHeading || md.symbolKind || md.role || "";
      document.title = `${title} — uv-dash`;

      const entry = {
        path: payload.canonical_path,
        language: payload.language,
        title,
        kind,
      };
      state.currentDoc = prevDoc;
      if (openTab) upsertTab(entry, { replaceActive: !newTab });
      state.currentDoc = payload;
      renderTabs();
      recordHistory(entry);
      renderDocPage(payload);
      updateToolbarButtons();
      renderFrameworkList();
      $("doc-scroll").scrollTop = 0;
    } catch (err) {
      state.currentDoc = prevDoc;
      $("toc-pane").classList.add("hidden");
      contentEl.innerHTML = `<div class="error-box"><strong>Could not open ${escapeHtml(path)}</strong><br/>${escapeHtml(err.message)}</div>`;
    }
  }

  function goBack() {
    if (state.navIndex <= 0) return;
    state.navIndex -= 1;
    const entry = state.navStack[state.navIndex];
    openDoc(entry.path, { language: entry.language, pushHistory: false, openTab: true });
  }

  function goForward() {
    if (state.navIndex >= state.navStack.length - 1) return;
    state.navIndex += 1;
    const entry = state.navStack[state.navIndex];
    openDoc(entry.path, { language: entry.language, pushHistory: false, openTab: true });
  }

  // ------------------------------------------------------------------ Home screen
  function renderHome() {
    state.currentDoc = null;
    document.title = "uv-dash — Apple API Reference";
    $("toc-pane").classList.add("hidden");
    updateToolbarButtons();
    renderTabs();

    const info = state.info || { total_symbols: 0, framework_count: 0, path: "" };
    const featured = FEATURED_FRAMEWORKS.map((name) =>
      state.frameworks.find((fw) => fw.name === name)
    ).filter(Boolean);

    $("doc-content").innerHTML = `
      <div class="home-hero">
        <h1>Apple API Reference</h1>
        <p>Offline Dash-style documentation viewer powered directly by your local <code>Apple_API_Reference.docset</code>.</p>
        <div class="stat-row">
          <div class="stat-card">
            <div class="stat-val">${Number(info.framework_count).toLocaleString()}</div>
            <div class="stat-lbl">Frameworks</div>
          </div>
          <div class="stat-card">
            <div class="stat-val">${Number(info.total_symbols).toLocaleString()}</div>
            <div class="stat-lbl">Indexed Entries</div>
          </div>
          <div class="stat-card">
            <div class="stat-val">${state.language === "swift" ? "Swift" : "ObjC"}</div>
            <div class="stat-lbl">Active Language</div>
          </div>
        </div>
      </div>

      <h2>Popular Frameworks</h2>
      <div class="fw-grid">
        ${featured
          .map(
            (fw) => `
          <a class="fw-card" href="${hashFor(fw.canonical_path, fw.language)}" data-doc-link="${escapeHtml(fw.canonical_path)}" data-doc-lang="${escapeHtml(fw.language)}">
            ${renderBadge("Framework")}
            <span>${escapeHtml(fw.name)}</span>
          </a>`
          )
          .join("")}
      </div>

      <div class="shortcut-grid">
        <span><kbd>⌘K</kbd> or <kbd>/</kbd> Search</span>
        <span><kbd>↑</kbd><kbd>↓</kbd><kbd>Enter</kbd> Open result</span>
        <span><kbd>⌘[</kbd><kbd>⌘]</kbd> Back / Forward</span>
        <span><kbd>⌘B</kbd> Toggle sidebar</span>
        <span><kbd>⌘Click</kbd> Open in tab</span>
        <span>Tip: Search <code>swiftui:List</code> to scope by framework</span>
      </div>
      <p style="margin-top:16px;font-size:11.5px;color:var(--text-muted);word-break:break-all;">
        Docset: ${escapeHtml(info.path)}
      </p>
    `;
  }

  // ------------------------------------------------------------------ DocC JSON -> HTML
  function renderDocPage(payload) {
    const doc = payload.doc;
    const refs = doc.references || {};
    const md = doc.metadata || {};
    const language = payload.language;
    const tocItems = [];

    function addToc(title, level = 2) {
      const id = slugifyHeading(title) + "-" + tocItems.length;
      tocItems.push({ id, title, level });
      return id;
    }

    const parts = [];

    // Breadcrumbs
    if (payload.breadcrumbs && payload.breadcrumbs.length) {
      const crumbs = payload.breadcrumbs
        .map((c, idx) => {
          if (idx === payload.breadcrumbs.length - 1) {
            return `<span>${escapeHtml(c.label)}</span>`;
          }
          return `<a href="${hashFor(c.path, language)}" data-doc-link="${escapeHtml(c.path)}" data-doc-lang="${escapeHtml(language)}">${escapeHtml(c.label)}</a>`;
        })
        .join('<span class="crumb-sep">›</span>');
      parts.push(`<nav class="breadcrumbs" aria-label="Breadcrumb">${crumbs}</nav>`);
    }

    // Fallback notice
    if (payload.fallback_from) {
      const fromName = payload.fallback_from === "objc" ? "Objective-C" : "Swift";
      const toName = language === "objc" ? "Objective-C" : "Swift";
      parts.push(
        `<div class="fallback-banner">This page is not available for ${fromName}; showing the ${toName} version instead.</div>`
      );
    }

    // Header
    const title = md.title || "(unknown)";
    const eyebrow = md.roleHeading || md.role || md.symbolKind || "";
    const abstractHtml = doc.abstract && doc.abstract.length ? renderInline(doc.abstract, refs, language) : "";
    const chips = [];
    for (const m of md.modules || []) {
      if (m.name) chips.push(`<span class="meta-chip module">${escapeHtml(m.name)}</span>`);
    }
    for (const p of md.platforms || []) {
      if (!p.name) continue;
      let label = p.name;
      if (p.introducedAt) label += ` ${p.introducedAt}+`;
      if (p.deprecatedAt) label += ` (deprecated ${p.deprecatedAt})`;
      if (p.beta) label += " β";
      const cls = p.deprecatedAt ? "deprecated" : p.beta ? "beta" : "";
      chips.push(`<span class="meta-chip ${cls}">${escapeHtml(label)}</span>`);
    }

    parts.push(`
      <header class="doc-header">
        <div class="doc-eyebrow-row">
          <div class="doc-eyebrow">${escapeHtml(eyebrow)}</div>
          <div class="doc-actions">
            <button class="mini-btn" id="copy-path-btn" title="Copy canonical path">Copy Path</button>
          </div>
        </div>
        <h1 class="doc-title">${escapeHtml(title)}</h1>
        ${abstractHtml ? `<p class="doc-abstract">${abstractHtml}</p>` : ""}
        ${chips.length ? `<div class="meta-strip">${chips.join("")}</div>` : ""}
      </header>
    `);

    // Deprecation summary
    if (doc.deprecationSummary && doc.deprecationSummary.length) {
      parts.push(
        `<div class="aside aside-deprecated"><div class="aside-label">Deprecated</div>${renderBlocks(doc.deprecationSummary, refs, language)}</div>`
      );
    }

    // Primary content sections
    for (const section of doc.primaryContentSections || []) {
      const html = renderPrimarySection(section, refs, language, addToc);
      if (html) parts.push(`<section class="doc-section">${html}</section>`);
    }

    // Relationships (Conforms To, Inherits From, etc.)
    if (doc.relationshipsSections && doc.relationshipsSections.length) {
      const secId = addToc("Relationships", 2);
      const relParts = [`<h2 id="${secId}">Relationships</h2>`];
      for (const rel of doc.relationshipsSections) {
        if (rel.title) relParts.push(`<h3>${escapeHtml(rel.title)}</h3>`);
        const chipsHtml = (rel.identifiers || [])
          .map((ident) => {
            const ref = refs[ident] || {};
            const label = ref.title || ident.split("/").pop();
            const url = ref.url || "";
            if (url && url.startsWith("/documentation/")) {
              return `<a class="rel-chip" href="${hashFor(url, language)}" data-doc-link="${escapeHtml(url)}" data-doc-lang="${escapeHtml(language)}">${escapeHtml(label)}</a>`;
            }
            return `<span class="rel-chip">${escapeHtml(label)}</span>`;
          })
          .join("");
        relParts.push(`<div class="rel-chips">${chipsHtml}</div>`);
      }
      parts.push(`<section class="doc-section">${relParts.join("")}</section>`);
    }

    // Topics
    if (doc.topicSections && doc.topicSections.length) {
      const secId = addToc("Topics", 2);
      const topicGroups = doc.topicSections
        .map((ts) => {
          const heading = ts.title || "";
          const hId = heading ? addToc(heading, 3) : "";
          const rows = (ts.identifiers || [])
            .map((ident) => renderTopicRow(ident, refs, language))
            .join("");
          return `
            <div class="topic-group" data-topic-group>
              ${heading ? `<h3 id="${hId}">${escapeHtml(heading)}</h3>` : ""}
              <div class="topic-grid">${rows}</div>
            </div>`;
        })
        .join("");

      parts.push(`
        <section class="doc-section" id="topics-section">
          <div class="topics-toolbar">
            <h2 id="${secId}">Topics</h2>
            <input id="topic-filter-input" class="topic-filter" type="text" placeholder="Filter topics…" autocomplete="off" spellcheck="false" />
          </div>
          ${topicGroups}
        </section>
      `);
    }

    // Default Implementations
    if (doc.defaultImplementationsSections && doc.defaultImplementationsSections.length) {
      const secId = addToc("Default Implementations", 2);
      const groups = doc.defaultImplementationsSections
        .map((s) => {
          const heading = s.title || "";
          const rows = (s.identifiers || [])
            .map((ident) => renderTopicRow(ident, refs, language))
            .join("");
          return `<div class="topic-group">${heading ? `<h3>${escapeHtml(heading)}</h3>` : ""}<div class="topic-grid">${rows}</div></div>`;
        })
        .join("");
      parts.push(`<section class="doc-section"><h2 id="${secId}">Default Implementations</h2>${groups}</section>`);
    }

    // See Also
    if (doc.seeAlsoSections && doc.seeAlsoSections.length) {
      const secId = addToc("See Also", 2);
      const groups = doc.seeAlsoSections
        .map((sa) => {
          const heading = sa.title || "";
          const rows = (sa.identifiers || [])
            .map((ident) => renderTopicRow(ident, refs, language))
            .join("");
          return `<div class="topic-group">${heading ? `<h3>${escapeHtml(heading)}</h3>` : ""}<div class="topic-grid">${rows}</div></div>`;
        })
        .join("");
      parts.push(`<section class="doc-section"><h2 id="${secId}">See Also</h2>${groups}</section>`);
    }

    $("doc-content").innerHTML = parts.join("\n");
    renderToc(tocItems);

    const copyPathBtn = $("copy-path-btn");
    if (copyPathBtn) {
      copyPathBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(payload.canonical_path);
          toast(`Copied ${payload.canonical_path}`);
        } catch {
          toast("Clipboard unavailable");
        }
      });
    }

    const topicFilter = $("topic-filter-input");
    if (topicFilter) {
      topicFilter.addEventListener("input", () => {
        const q = topicFilter.value.trim().toLowerCase();
        document.querySelectorAll("[data-topic-group]").forEach((group) => {
          let visible = 0;
          group.querySelectorAll(".topic-row").forEach((row) => {
            const match = !q || row.textContent.toLowerCase().includes(q);
            row.classList.toggle("hidden", !match);
            if (match) visible += 1;
          });
          group.classList.toggle("hidden", visible === 0);
        });
      });
    }
  }

  function renderPrimarySection(section, refs, language, addToc) {
    const kind = section.kind;
    if (kind === "declarations") {
      return renderDeclarations(section, refs, language, addToc);
    }
    if (kind === "parameters") {
      const items = section.parameters || [];
      if (!items.length) return "";
      const secId = addToc("Parameters", 2);
      const list = items
        .map(
          (p) => `
          <div class="param-item">
            <div class="param-name">${escapeHtml(p.name || "")}</div>
            <div class="param-body">${renderBlocks(p.content || [], refs, language)}</div>
          </div>`
        )
        .join("");
      return `<h2 id="${secId}">Parameters</h2><div class="param-list">${list}</div>`;
    }
    if (kind === "attributes") {
      const items = section.attributes || [];
      if (!items.length) return "";
      const secId = addToc("Attributes", 2);
      const list = items
        .map(
          (a) => `
          <div class="param-item">
            <div class="param-name">${escapeHtml(a.title || a.kind || "Attribute")}</div>
            <div class="param-body">${renderBlocks(a.content || [], refs, language)}</div>
          </div>`
        )
        .join("");
      return `<h2 id="${secId}">Attributes</h2><div class="param-list">${list}</div>`;
    }
    if (kind === "possibleValues") {
      const items = section.values || [];
      if (!items.length) return "";
      const secId = addToc("Possible Values", 2);
      const list = items
        .map(
          (v) => `
          <div class="param-item">
            <div class="param-name">${escapeHtml(v.name || "")}</div>
            <div class="param-body">${renderBlocks(v.content || [], refs, language)}</div>
          </div>`
        )
        .join("");
      return `<h2 id="${secId}">Possible Values</h2><div class="param-list">${list}</div>`;
    }
    if (kind === "mentions") {
      return "";
    }
    if (section.content && section.content.length) {
      return renderBlocks(section.content, refs, language, addToc);
    }
    return "";
  }

  function renderDeclarations(section, refs, language, addToc) {
    const blocks = [];
    for (const decl of section.declarations || []) {
      const langs = decl.languages || [];
      if (langs.length && !langs.includes(language)) {
        if (!(language === "objc" && langs.includes("occ"))) continue;
      }
      const tokens = decl.tokens || [];
      if (!tokens.length) continue;
      const html = tokens
        .map((t) => {
          const text = t.text || "";
          const kind = t.kind || "text";
          const ref = t.identifier ? refs[t.identifier] : null;
          if (ref && ref.url && ref.url.startsWith("/documentation/")) {
            return `<span class="tok-${escapeHtml(kind)}"><a href="${hashFor(ref.url, language)}" data-doc-link="${escapeHtml(ref.url)}" data-doc-lang="${escapeHtml(language)}">${escapeHtml(text)}</a></span>`;
          }
          if (kind === "text") return escapeHtml(text);
          return `<span class="tok-${escapeHtml(kind)}">${escapeHtml(text)}</span>`;
        })
        .join("");
      const plain = tokens.map((t) => t.text || "").join("");
      const label = language === "objc" ? "Objective-C" : "Swift";
      blocks.push(`
        <div class="code-wrap declaration-wrap">
          <div class="code-header">
            <span>${label} Declaration</span>
            <button class="copy-btn" data-copy="${escapeHtml(plain)}">Copy</button>
          </div>
          <pre><code>${html}</code></pre>
        </div>
      `);
    }
    if (!blocks.length) return "";
    const secId = addToc("Declaration", 2);
    return `<h2 id="${secId}">Declaration</h2>${blocks.join("")}`;
  }

  function renderBlocks(blocks, refs, language, addToc = null) {
    return (blocks || [])
      .map((b) => renderBlock(b, refs, language, addToc))
      .filter(Boolean)
      .join("\n");
  }

  function renderBlock(b, refs, language, addToc) {
    const t = b.type;
    if (t === "paragraph") {
      return `<p>${renderInline(b.inlineContent || [], refs, language)}</p>`;
    }
    if (t === "heading") {
      const level = Math.max(2, Math.min(4, b.level || 2));
      const text = b.text || "";
      const id = addToc ? addToc(text, level) : slugifyHeading(text);
      return `<h${level} id="${id}">${escapeHtml(text)}</h${level}>`;
    }
    if (t === "codeListing") {
      const syntax = b.syntax || language;
      const code = (b.code || []).join("\n");
      return `
        <div class="code-wrap">
          <div class="code-header">
            <span>${escapeHtml(syntax)}</span>
            <button class="copy-btn" data-copy="${escapeHtml(code)}">Copy</button>
          </div>
          <pre><code>${highlightCode(code)}</code></pre>
        </div>`;
    }
    if (t === "unorderedList" || t === "orderedList") {
      const tag = t === "orderedList" ? "ol" : "ul";
      const items = (b.items || [])
        .map((it) => `<li>${renderBlocks(it.content || [], refs, language)}</li>`)
        .join("");
      return `<${tag}>${items}</${tag}>`;
    }
    if (t === "aside") {
      const style = String(b.style || "note").toLowerCase();
      const body = renderBlocks(b.content || [], refs, language);
      return `<div class="aside aside-${escapeHtml(style)}"><div class="aside-label">${escapeHtml(style)}</div>${body}</div>`;
    }
    if (t === "termList") {
      const items = (b.items || [])
        .map((it) => {
          const term = renderInline((it.term && it.term.inlineContent) || [], refs, language);
          const def = renderBlocks((it.definition && it.definition.content) || [], refs, language);
          return `<li><strong>${term}</strong>${def ? " — " + def : ""}</li>`;
        })
        .join("");
      return `<ul>${items}</ul>`;
    }
    if (t === "table") {
      const rows = b.rows || [];
      if (!rows.length) return "";
      const hasHeader = (b.header || "row") === "row";
      const renderRow = (r, cellTag) =>
        "<tr>" +
        r
          .map((cell) => `<${cellTag}>${renderInline(cell || [], refs, language)}</${cellTag}>`)
          .join("") +
        "</tr>";
      const head = hasHeader ? `<thead>${renderRow(rows[0], "th")}</thead>` : "";
      const bodyRows = hasHeader ? rows.slice(1) : rows;
      const body = `<tbody>${bodyRows.map((r) => renderRow(r, "td")).join("")}</tbody>`;
      return `<div class="table-wrap"><table>${head}${body}</table></div>`;
    }
    if (b.inlineContent) {
      return `<p>${renderInline(b.inlineContent, refs, language)}</p>`;
    }
    if (b.content) {
      return renderBlocks(b.content, refs, language);
    }
    return "";
  }

  function renderInline(items, refs, language) {
    return (items || []).map((it) => renderInlineOne(it, refs, language)).join("");
  }

  function renderInlineOne(item, refs, language) {
    const t = item.type;
    if (t === "text") return escapeHtml(item.text || "");
    if (t === "codeVoice") return `<code>${escapeHtml(item.code || "")}</code>`;
    if (t === "emphasis") return `<em>${renderInline(item.inlineContent || [], refs, language)}</em>`;
    if (t === "strong" || t === "newTerm" || t === "inlineHead") {
      return `<strong>${renderInline(item.inlineContent || [], refs, language)}</strong>`;
    }
    if (t === "reference") {
      const ref = refs[item.identifier] || {};
      const title = ref.title || item.title || item.identifier || "";
      const url = ref.url || "";
      if (url && url.startsWith("/documentation/")) {
        return `<a href="${hashFor(url, language)}" data-doc-link="${escapeHtml(url)}" data-doc-lang="${escapeHtml(language)}">${escapeHtml(title)}</a>`;
      }
      const external = safeUrl(url);
      if (external) {
        return `<a href="${escapeHtml(external)}" target="_blank" rel="noopener noreferrer">${escapeHtml(title)}</a>`;
      }
      return `<code>${escapeHtml(title)}</code>`;
    }
    if (t === "link") {
      const dest = safeUrl(item.destination || "");
      const label = item.title || dest;
      if (dest && dest.startsWith("/documentation/")) {
        return `<a href="${hashFor(dest, language)}" data-doc-link="${escapeHtml(dest)}" data-doc-lang="${escapeHtml(language)}">${escapeHtml(label)}</a>`;
      }
      if (dest) {
        return `<a href="${escapeHtml(dest)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
      }
      return escapeHtml(label);
    }
    if (t === "image") return "";
    if (item.inlineContent) return renderInline(item.inlineContent, refs, language);
    if (item.text) return escapeHtml(item.text);
    return "";
  }

  function renderTopicRow(identifier, refs, language) {
    const ref = refs[identifier] || {};
    const title = ref.title || identifier.split("/").pop();
    const url = ref.url || "";
    const kind = ref.roleHeading || ref.kind || ref.role || "";
    const abs = ref.abstract && ref.abstract.length ? renderInline(ref.abstract, refs, language) : "";

    if (url && url.startsWith("/documentation/")) {
      return `
        <a class="topic-row" href="${hashFor(url, language)}" data-doc-link="${escapeHtml(url)}" data-doc-lang="${escapeHtml(language)}">
          ${renderBadge(kind)}
          <div class="topic-row-body">
            <div class="topic-row-title">${escapeHtml(title)}</div>
            ${abs ? `<div class="topic-row-abstract">${abs}</div>` : ""}
          </div>
        </a>`;
    }
    return `
      <div class="topic-row">
        ${renderBadge(kind)}
        <div class="topic-row-body">
          <div class="topic-row-title plain">${escapeHtml(title)}</div>
          ${abs ? `<div class="topic-row-abstract">${abs}</div>` : ""}
        </div>
      </div>`;
  }

  // ------------------------------------------------------------------ Right TOC
  function renderToc(items) {
    const pane = $("toc-pane");
    const nav = $("toc-nav");
    if (!items.length) {
      pane.classList.add("hidden");
      nav.innerHTML = "";
      return;
    }
    pane.classList.remove("hidden");
    nav.innerHTML = items
      .map(
        (it) =>
          `<a class="toc-link level-${it.level}" href="#${escapeHtml(it.id)}" data-toc-target="${escapeHtml(it.id)}">${escapeHtml(it.title)}</a>`
      )
      .join("");
  }

  function updateActiveToc() {
    const scroller = $("doc-scroll");
    const links = $("toc-nav").querySelectorAll(".toc-link");
    if (!links.length) return;
    let activeId = null;
    const top = scroller.scrollTop + 90;
    for (const link of links) {
      const target = document.getElementById(link.dataset.tocTarget);
      if (target && target.offsetTop <= top) {
        activeId = link.dataset.tocTarget;
      }
    }
    if (!activeId && links.length) activeId = links[0].dataset.tocTarget;
    links.forEach((l) => l.classList.toggle("active", l.dataset.tocTarget === activeId));
  }

  // ------------------------------------------------------------------ events
  function bindEvents() {
    $("home-btn").addEventListener("click", () => {
      state.suppressHashChange = true;
      history.pushState(null, "", location.pathname);
      setTimeout(() => (state.suppressHashChange = false), 0);
      renderHome();
    });

    $("sidebar-toggle").addEventListener("click", () => {
      $("sidebar").classList.toggle("collapsed");
    });

    $("back-btn").addEventListener("click", goBack);
    $("fwd-btn").addEventListener("click", goForward);
    $("bookmark-btn").addEventListener("click", toggleBookmark);

    $("theme-btn").addEventListener("click", () => {
      const order = ["auto", "light", "dark"];
      const next = order[(order.indexOf(state.theme) + 1) % order.length];
      applyTheme(next);
      toast(`Theme: ${next}`);
    });

    document.querySelectorAll(".lang-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const nextLang = btn.dataset.lang;
        if (nextLang === state.language) return;
        setLanguageUI(nextLang);
        await reloadFrameworks();
        if (state.browsingFramework) {
          fetchFrameworkSymbols({ append: false });
        }
        if ($("search-input").value.trim()) runSearch();
        if (state.currentDoc) {
          openDoc(state.currentDoc.canonical_path, {
            language: nextLang,
            pushHistory: true,
            openTab: true,
          });
        }
      });
    });

    // Search controls
    const searchInput = $("search-input");
    searchInput.addEventListener("input", scheduleSearch);
    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        moveSearchSelection(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        moveSearchSelection(-1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const hit = state.searchResults[state.searchSelectedIdx];
        if (hit) {
          openDoc(hit.canonical_path, { language: hit.language, pushHistory: true, openTab: true });
        }
      } else if (e.key === "Escape") {
        searchInput.value = "";
        scheduleSearch();
        searchInput.blur();
      }
    });

    $("search-clear").addEventListener("click", () => {
      searchInput.value = "";
      scheduleSearch();
      searchInput.focus();
    });

    $("filter-framework").addEventListener("change", () => {
      if (searchInput.value.trim()) runSearch();
    });
    $("filter-type").addEventListener("change", () => {
      if (searchInput.value.trim()) runSearch();
    });

    // Sidebar tab switch
    document.querySelectorAll(".sidebar-tab").forEach((tab) => {
      tab.addEventListener("click", () => switchSideTab(tab.dataset.sideTab));
    });

    // Framework browse
    $("fw-filter-input").addEventListener("input", renderFrameworkList);
    $("fw-back-btn").addEventListener("click", () => {
      state.browsingFramework = null;
      $("fw-symbols-view").classList.add("hidden");
      $("fw-list-view").classList.remove("hidden");
    });

    let symTimer = null;
    $("sym-filter-input").addEventListener("input", () => {
      clearTimeout(symTimer);
      symTimer = setTimeout(() => fetchFrameworkSymbols({ append: false }), 140);
    });
    $("sym-type-select").addEventListener("change", () => fetchFrameworkSymbols({ append: false }));

    $("fw-list").addEventListener("click", (e) => {
      const chevron = e.target.closest("[data-browse-fw]");
      const row = e.target.closest("[data-fw-slug]");
      if (chevron && row) {
        e.stopPropagation();
        openFrameworkBrowser(row.dataset.fwSlug, row.dataset.fwName);
        return;
      }
      if (row) {
        openDoc(row.dataset.docPath, {
          language: state.language,
          pushHistory: true,
          openTab: true,
          newTab: e.metaKey || e.ctrlKey,
        });
      }
    });

    $("clear-history-btn").addEventListener("click", () => {
      state.history = [];
      saveJson("uv_dash_history", []);
      renderSaved();
    });

    // Delegated clicks for doc links, copy buttons, tabs, bookmark delete
    document.addEventListener("click", async (e) => {
      const delBm = e.target.closest("[data-del-bm]");
      if (delBm) {
        e.preventDefault();
        e.stopPropagation();
        const idx = Number(delBm.dataset.delBm);
        state.bookmarks.splice(idx, 1);
        saveJson("uv_dash_bookmarks", state.bookmarks);
        updateToolbarButtons();
        renderSaved();
        return;
      }

      const closeBtn = e.target.closest("[data-close-idx]");
      if (closeBtn) {
        e.stopPropagation();
        closeTab(Number(closeBtn.dataset.closeIdx));
        return;
      }

      const tabEl = e.target.closest("[data-tab-idx]");
      if (tabEl) {
        const t = state.tabs[Number(tabEl.dataset.tabIdx)];
        if (t) openDoc(t.path, { language: t.language, pushHistory: true, openTab: false });
        return;
      }

      const copyBtn = e.target.closest("[data-copy]");
      if (copyBtn) {
        try {
          await navigator.clipboard.writeText(copyBtn.dataset.copy);
          const prev = copyBtn.textContent;
          copyBtn.textContent = "Copied!";
          setTimeout(() => (copyBtn.textContent = prev), 1200);
        } catch {
          toast("Clipboard unavailable");
        }
        return;
      }

      const tocLink = e.target.closest("[data-toc-target]");
      if (tocLink) {
        e.preventDefault();
        const target = document.getElementById(tocLink.dataset.tocTarget);
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }

      const docLink = e.target.closest("[data-doc-link]");
      if (docLink && e.button === 0) {
        e.preventDefault();
        const path = docLink.dataset.docLink;
        const lang = docLink.dataset.docLang || state.language;
        openDoc(path, {
          language: lang,
          pushHistory: true,
          openTab: true,
          newTab: e.metaKey || e.ctrlKey,
        });
      }
    });

    $("doc-scroll").addEventListener("scroll", updateActiveToc);

    // Sidebar resizing
    const resizer = $("sidebar-resizer");
    const sidebar = $("sidebar");
    let dragging = false;
    resizer.addEventListener("mousedown", (e) => {
      e.preventDefault();
      dragging = true;
      resizer.classList.add("dragging");
    });
    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const w = Math.max(200, Math.min(480, e.clientX));
      sidebar.style.width = `${w}px`;
    });
    window.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove("dragging");
      saveJson("uv_dash_sidebar_w", parseInt(sidebar.style.width, 10));
    });

    // Global shortcuts
    window.addEventListener("keydown", (e) => {
      const mod = e.metaKey || e.ctrlKey;
      const inInput =
        document.activeElement &&
        ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName);

      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      } else if (!inInput && e.key === "/") {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      } else if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        sidebar.classList.toggle("collapsed");
      } else if (mod && e.key === "[") {
        e.preventDefault();
        goBack();
      } else if (mod && e.key === "]") {
        e.preventDefault();
        goForward();
      }
    });

    window.addEventListener("hashchange", () => {
      if (state.suppressHashChange) return;
      const parsed = parseHash();
      if (parsed) {
        openDoc(parsed.path, { language: parsed.language, pushHistory: false, openTab: true });
      }
    });
  }

  // ------------------------------------------------------------------ boot
  function boot() {
    state.bookmarks = loadJson("uv_dash_bookmarks", []);
    state.history = loadJson("uv_dash_history", []);
    const savedTheme = loadJson("uv_dash_theme", "auto");
    applyTheme(savedTheme);
    const savedW = loadJson("uv_dash_sidebar_w", 285);
    if (savedW >= 200 && savedW <= 480) {
      $("sidebar").style.width = `${savedW}px`;
    }
    bindEvents();
    loadInitialData();
  }

  boot();
})();
