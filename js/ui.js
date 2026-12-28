/* GenGIS - UI: top bar, toolbar, side panels, keyboard shortcuts */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = MB.escapeHtml;

  const toolHints = {
    select: '',
    move: 'Click an object (or a grouped layer) and drag it to move it; its box shows what moves. Use Select to edit vertices.',
    scale: 'Click an object, then drag a handle to resize it (Shift keeps its proportions, Alt resizes from its center) or drag the round handle to rotate (Shift: 15° steps). Esc puts it back.',
    marker: 'Click the map to place a marker.',
    text: 'Click the map to place a text label, type your text, then click elsewhere.',
    line: 'Click to add points. Double-click (or click the last point) to finish. Click the first point to close it into a polygon.',
    polygon: 'Click to add vertices. Click the first vertex or double-click to finish.',
    rectangle: 'Click one corner, then click the opposite corner.',
    // (the rectangle's mode is chosen on its toolbar button's menu, shapes.js)
    shape: 'Drag a box to draw the shape (Shift keeps its proportions), or click for a default size.',
    circle: 'Click the center, then click to set the radius.',
    svg: 'Click the map to place the image. Choose a different one in the Images panel.',
    icon: 'Click the map to place the icon as a marker. Press I to choose another.',
    'measure-distance': 'Click points to measure. Double-click or Enter to finish (saved to the active layer), Esc to cancel.',
    'measure-area': 'Click at least 3 points. Double-click or Enter to finish (saved to the active layer), Esc to cancel.'
  };
  // The rectangle tool, by the mode chosen on its toolbar button (js/shapes.js).
  const rectHints = {
    corner: toolHints.rectangle,
    center: 'Click the center, then a corner.',
    three: 'Click two points for one side, then a third for the depth.'
  };

  MB.ui = {};

  // Map tiles appear the moment they are ready (the default) or fade in (Settings > Interface).
  const TILE_FADE_MS = 200;
  MB.applyTileFade = function () {
    if (!MB.map) return;
    const on = !!(MB.settings && MB.settings.tileFade === true) && L.Browser.any3d;
    MB.map.setTileFade(on ? TILE_FADE_MS : 0);
  };

  /* ---------- sliders: a number box with - and + beside each ----------
   * Every slider (input[type=range]) in the page gets one, as it appears (an observer on the page). The box shows the
   * value as its readout did (a 0-1 slider in %, others with their unit) and sets the slider like a drag would
   * (its input and change events): the code behind each slider is unchanged. Its old readout is hidden. */
  function stepper(range) {
    if (range.dataset.stepper) return;
    range.dataset.stepper = '1';
    const readout = range.nextElementSibling && range.nextElementSibling.classList.contains('val') ? range.nextElementSibling : null;
    const min = () => +range.min || 0, max = range.max === '' ? 100 : +range.max; // (the low end read each time: a slider's own end can move, as a map-scaled label's size does on a zoom)
    const pct = max <= 1 && (!readout || /%\s*$/.test(readout.textContent));
    const unit = pct ? '%' : readout ? (readout.textContent.match(/[^\d.\s-]+\s*$/) || [''])[0].trim() : '';
    if (pct && (+range.step || 1) > 0.01) range.step = '0.01'; // a typed percent is kept as typed
    const scale = pct ? 100 : 1, step = pct ? 1 : (+range.step || 1);
    const decimals = (String(step).split('.')[1] || '').length;
    const box = document.createElement('span');
    box.className = 'stepper';
    const label = (range.closest('.row') && range.closest('.row').querySelector('label')) || null;
    const name = esc((label ? label.textContent.trim() : range.title || 'Value') + (unit ? ' (' + unit + ')' : ''));
    // up over down, left of the value: compact, so the slider keeps the row
    const chev = d => `<svg viewBox="0 0 10 6" width="9" height="5" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    box.innerHTML = `<span class="stepper-arrows"><button type="button" tabindex="-1" data-d="1" aria-label="Increase ${name}">${chev('M1 5l4-4 4 4')}</button><button type="button" tabindex="-1" data-d="-1" aria-label="Decrease ${name}">${chev('M1 1l4 4 4-4')}</button></span><input type="number" inputmode="decimal" aria-label="${name}">${unit ? `<span class="stepper-unit">${esc(unit)}</span>` : ''}`;
    range.after(box);
    if (readout) readout.hidden = true;
    const num = box.querySelector('input');
    num.max = +((+range.dataset.softMax || max) * scale).toFixed(4); num.step = 'any';
    const show = () => { num.min = +(min() * scale).toFixed(4); num.value = +(+range.value * scale).toFixed(decimals); };
    range._mbShow = show; // for MB.ui.showSlider: a slider set from code, whose box has no input event to follow
    const soft = +range.dataset.softMax || 0; // a slider whose end is only where dragging stops (a text's size): typed values go past it
    const set = v => {
      if (!isFinite(v)) { show(); return; }
      v = Math.min((soft || +range.max) * scale, Math.max(min() * scale, v));
      if (v / scale > +range.max) range.max = String(v / scale);
      range.value = String(v / scale);
      show();
      range.dispatchEvent(new Event('input', { bubbles: true }));
      range.dispatchEvent(new Event('change', { bubbles: true }));
    };
    range.addEventListener('input', show);
    num.addEventListener('change', () => set(parseFloat(num.value)));
    num.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); set(parseFloat(num.value)); num.select(); }
      else if (e.key === 'Escape') { e.preventDefault(); show(); num.blur(); } // back as it was, out of the box
      e.stopPropagation(); // the app's single-key shortcuts stay out of a typed value
    });
    num.addEventListener('focus', () => num.select());
    // a button steps once; held down, it repeats
    let timer = null;
    const stop = () => { clearTimeout(timer); clearInterval(timer); timer = null; };
    box.querySelectorAll('button').forEach(b => {
      const nudge = () => set(+(+range.value * scale + (+b.dataset.d) * step).toFixed(Math.max(decimals, 2)));
      b.addEventListener('pointerdown', e => {
        if (e.button !== 0 || range.disabled) return;
        e.preventDefault(); nudge();
        timer = setTimeout(() => { timer = setInterval(nudge, 70); }, 400);
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => b.addEventListener(ev, stop));
      b.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); nudge(); } });
    });
    // disabled with its slider (a locked object's properties)
    const sync = () => { const off = range.disabled; num.disabled = off; box.querySelectorAll('button').forEach(b => { b.disabled = off; }); box.classList.toggle('disabled', off); };
    new MutationObserver(sync).observe(range, { attributes: true, attributeFilter: ['disabled'] });
    sync(); show();
  }
  MB.ui.stepper = stepper;
  // A slider set from code (the Scale tool resized the object): its number box shows the new value and the end the
  // slider has now, without an input event — so nothing behind the slider re-applies or saves anything. A slider
  // with no box yet (one just built): nothing to show.
  MB.ui.showSlider = range => { if (range && range._mbShow) range._mbShow(); };
  function enhanceSliders(root) { (root.matches && root.matches('input[type="range"]') ? [root] : root.querySelectorAll ? root.querySelectorAll('input[type="range"]') : []).forEach(stepper); }
  new MutationObserver(list => list.forEach(r => r.addedNodes.forEach(n => {
    if (n.nodeType === 1 && !(n.closest && n.closest('.mb-pane'))) enhanceSliders(n);
  }))).observe(document.body, { childList: true, subtree: true });
  enhanceSliders(document.body);

  /* ================= top bar ================= */

  // In the desktop app the top bar is also the window's title bar (css: html[data-titlebar]).
  if (window.gengisDesktop && window.gengisDesktop.titleBar) document.documentElement.dataset.titlebar = window.gengisDesktop.titleBar;

  // The name in the top bar becomes the project's: on leaving the box or pressing Enter, and whenever something
  // else needs the name as typed before the box is left (the cloud sync dialog opening). An empty name is
  // "Untitled map"; a name that did not change is not committed, so it is no undo step and no save.
  // The box untouched is nothing to commit, whatever the project's name looks like: a name loaded with spaces
  // around it, or one that is only spaces, must not be tidied (and turned into a draft) behind the user's back.
  MB.ui.commitName = function () {
    const nameInput = $('#projectName');
    if (!nameInput) return;
    if (nameInput.value === String(MB.state.projectName)) return;
    const name = nameInput.value.trim() || 'Untitled map';
    nameInput.value = name;
    if (name === MB.state.projectName) return;
    MB.state.projectName = name;
    document.title = name + ' - GenGIS';
    MB.commit('rename project');
  };

  function initTopbar() {
    const nameInput = $('#projectName');
    nameInput.addEventListener('change', () => MB.ui.commitName());
    const showName = () => { nameInput.value = MB.state.projectName; document.title = MB.state.projectName + ' - GenGIS'; };
    MB.on('project', showName);
    showName(); // the autosaved project was loaded before this bar was set up: its 'project' event came too early

    MB.on('units', u => {
      $$('[data-units]').forEach(b => b.classList.toggle('active', b.dataset.units === u));
      MB.ui.setupScale();
      MB.refreshAllTooltips();
      MB.ui.renderProps();
      if (MB.ui.renderSettings) MB.ui.renderSettings();
      if (MB.measure && MB.measure.active && MB.measure.pts.length) MB.measure._redraw(MB.measure.pts[MB.measure.pts.length - 1]);
    });

    const bm = $('#basemapSelect');
    const fillBasemaps = () => {
      bm.innerHTML = '';
      const g1 = document.createElement('optgroup'); g1.label = 'Built-in';
      Object.keys(MB.basemaps).sort((a, b) => MB.basemaps[a].name.localeCompare(MB.basemaps[b].name)).forEach(k => { // A-Z
        const d = MB.basemaps[k];
        const o = document.createElement('option'); o.value = k;
        o.textContent = d.name + (d.keyGroup && !MB.builtinKey(d.keyGroup) ? ' (needs key)' : '');
        g1.appendChild(o);
      });
      bm.appendChild(g1);
      const custom = (MB.settings && MB.settings.providers) || [];
      // configured providers first, then imported map sources grouped by the folder they came in (Google, ESRI…)
      const groups = new Map();
      custom.forEach(p => { const g = p.group ? 'Imported: ' + p.group : 'Configured providers'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(p); });
      Array.from(groups.keys()).sort((a, b) => (a === 'Configured providers' ? -1 : b === 'Configured providers' ? 1 : a.localeCompare(b))).forEach(label => {
        const g2 = document.createElement('optgroup'); g2.label = label;
        groups.get(label).sort((a, b) => String(a.name).localeCompare(String(b.name))).forEach(p => { const o = document.createElement('option'); o.value = 'custom:' + p.id; o.textContent = p.name + (String(p.url).includes('{key}') && !p.key ? ' (needs key)' : ''); g2.appendChild(o); });
        bm.appendChild(g2);
      });
      bm.value = MB.state.basemap;
    };
    fillBasemaps();
    MB.on('providers', fillBasemaps);
    bm.addEventListener('change', () => MB.setBasemap(bm.value));
    MB.on('basemap', k => { bm.value = k; });

    $('#undoBtn').addEventListener('click', () => MB.undo());
    $('#redoBtn').addEventListener('click', () => MB.redo());
    MB.on('history', () => { $('#undoBtn').disabled = !MB.canUndo(); $('#redoBtn').disabled = !MB.canRedo(); });

    const menu = $('#menu');
    $('#menuBtn').addEventListener('click', e => { e.stopPropagation(); menu.classList.toggle('hidden'); });
    document.addEventListener('click', e => {
      if (!e.target.closest('.menu-wrap')) menu.classList.add('hidden');
      if (!e.target.closest('.search-wrap')) $('#searchResults').classList.add('hidden');
    });
    menu.addEventListener('click', e => {
      const act = e.target.closest('button') && e.target.closest('button').dataset.act;
      if (!act) return;
      menu.classList.add('hidden');
      MB.ui.menuAction(act);
    });

    // The base map and the project menu (presenter mode included) are in a panel that slides in from the
    // left, under the menu button at the bar's left end, so the bar keeps the search and a few buttons: one row that
    // never scrolls (and, in the desktop app, room to grab the window). Esc or a click elsewhere closes it.
    const more = $('#moreMenu'), moreBtn = $('#moreBtn');
    const closeMore = () => { more.classList.add('hidden'); moreBtn.setAttribute('aria-expanded', 'false'); };
    window.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || more.classList.contains('hidden')) return;
      e.stopPropagation();
      if (e.target === $('#searchInput')) { $('#searchResults').classList.add('hidden'); e.target.blur(); } // the search, in the panel
      closeMore();
    }, true);
    MB.on('presenter', closeMore); // the bar it hangs from is hidden
    const placeMore = () => { more.style.top = $('#topbar').getBoundingClientRect().bottom + 'px'; }; // under the bar
    window.addEventListener('resize', () => { if (!more.classList.contains('hidden')) placeMore(); });
    MB.ui.closeMore = closeMore;
    // Below 800 px wide the bar has no room for the search: it moves to the top of the panel (its listeners go with it).
    const search = $('.search-wrap'), searchSlot = $('[data-slot="search"]', more), narrow = matchMedia('(max-width: 799.98px)');
    const placeSearch = () => {
      if (narrow.matches) { if (search.parentNode !== searchSlot) searchSlot.appendChild(search); }
      else if (search.parentNode !== $('#topbar')) $('#topbar').insertBefore(search, $('.topbar-right'));
      more.classList.toggle('with-search', narrow.matches);
    };
    narrow.addEventListener('change', placeSearch);
    window.addEventListener('resize', placeSearch); // also where a width change sends no media-query event
    placeSearch();
    // "/" and Ctrl+F: the search, with the panel opened first when it holds it
    MB.ui.focusSearch = () => {
      if (more.contains(search) && more.classList.contains('hidden')) moreBtn.click();
      $('#searchInput').focus(); $('#searchInput').select();
    };
    moreBtn.addEventListener('click', e => {
      e.stopPropagation();
      if (!more.classList.contains('hidden')) { closeMore(); return; }
      // the project menu's items as they are now (Install shows only once the browser offers it)
      const items = $('.more-items', more);
      items.innerHTML = '';
      Array.from(menu.children).forEach(c => items.appendChild(c.cloneNode(true)));
      placeMore();
      more.classList.remove('hidden');
      moreBtn.setAttribute('aria-expanded', 'true');
    });
    more.addEventListener('click', e => {
      const b = e.target.closest('.more-items button');
      if (b && b.dataset.act) { closeMore(); MB.ui.menuAction(b.dataset.act); }
    });
    document.addEventListener('click', e => { if (!e.target.closest('#moreMenu, #moreBtn')) closeMore(); });

    $('#fileOpen').addEventListener('change', e => {
      const f = e.target.files[0];
      if (f) MB.openFile(f);
      e.target.value = '';
    });

    $('#sheetClose').addEventListener('click', () => { $('#sidebar').classList.add('collapsed'); setTimeout(() => MB.map.invalidateSize(), 50); });
    $('#sidebarToggle').addEventListener('click', () => {
      $('#sidebar').classList.toggle('collapsed');
      setTimeout(() => MB.map.invalidateSize(), 50);
    });
    initSidebarResize();

    // the About dialog: closed by its ✕, Esc or a click on the backdrop; Tab stays inside it
    const av = $('#aboutVersion'); if (av) av.textContent = MB.APP.version;
    const cu = $('#checkUpdate'); if (cu) cu.addEventListener('click', () => checkForUpdate(cu, $('#updateResult')));
    const sv = $('#splash .ver'); if (sv) sv.textContent = 'Version ' + MB.APP.version;
    MB.ui.wireDialog($('#aboutDialog'));
  }

  // A dialog: closed by its ✕, Esc or a click on the backdrop (unless opts.canClose() says not now); Tab stays inside
  // it, and no key reaches the app's shortcuts behind it (R, N, F, Ctrl+Z…).
  MB.ui.wireDialog = function (dlg, opts) {
    const canClose = (opts && opts.canClose) || (() => true);
    dlg.addEventListener('click', e => { if ((e.target === dlg || e.target.closest('[data-act="close"]')) && canClose()) closeDialog(dlg); });
    dlg.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); if (canClose()) closeDialog(dlg); return; }
      if (e.key !== 'Tab') return;
      const f = $$('button, a[href], input, select, textarea, [tabindex]', dlg).filter(x => !x.disabled && x.tabIndex >= 0 && x.getClientRects().length); // (a radio group's or grid's other options: arrow keys)
      if (!f.length) { e.preventDefault(); return; } // nothing to reach now (an export running): the keyboard stays
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey ? i <= 0 : (i === -1 || i === f.length - 1)) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
    });
  };

  // A dialog takes the keyboard while open (focus on its ✕) and gives it back where it was when it closes (the menu
  // that opened it is gone by then: the menu button instead).
  function openDialog(dlg) {
    dlg._back = document.activeElement;
    dlg.classList.remove('hidden');
    const x = dlg.querySelector('.modal-x');
    if (x) x.focus();
  }
  function closeDialog(dlg) {
    dlg.classList.add('hidden');
    const shown = el => el && el !== document.body && el.isConnected && el.getClientRects().length;
    const back = [dlg._back, $('#menuBtn'), $('#moreBtn')].find(shown);
    dlg._back = null;
    if (back) back.focus();
  }
  MB.ui.openDialog = openDialog;
  MB.ui.closeDialog = closeDialog;

  // About → Check for updates: the latest release on GitHub against this version. The desktop app links to its
  // installers; on the web the service worker fetches the new version, then a reload runs it.
  const RELEASES_API = 'https://api.github.com/repos/lcintron/gengis/releases/latest';
  const RELEASES_PAGE = 'https://github.com/lcintron/gengis/releases/latest';
  // Is version a newer than b? ("0.8.10" > "0.8.9"; a release is newer than its own pre-release, "0.9.0" > "0.9.0-Beta")
  function newerVersion(a, b) {
    const split = v => { const [main, pre] = String(v).replace(/^v/i, '').split('-'); return { n: main.split('.').map(x => +x || 0), pre: pre || '' }; };
    const x = split(a), y = split(b);
    for (let i = 0; i < 3; i++) if ((x.n[i] || 0) !== (y.n[i] || 0)) return (x.n[i] || 0) > (y.n[i] || 0);
    return !x.pre && !!y.pre;
  }
  // The version the site serves now (its js/util.js, past every cache).
  async function servedVersion() {
    const res = await fetch('js/util.js?check=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const m = /MB\.APP\s*=\s*\{[^}]*version:\s*'([^']+)'/.exec(await res.text());
    if (!m) throw new Error('no version found');
    return m[1];
  }
  // The web app's new version: its service worker installs it and takes this page over (sw.js: skipWaiting, then
  // clients.claim, so 'controllerchange'). Resolves 'ready' only once it has (without a worker: once the site serves
  // it), else why not: 'failed' (the download failed), 'not-served' (the site does not serve the new version yet),
  // 'timeout' (still installing).
  async function fetchNewVersion(latest) {
    const sw = navigator.serviceWorker, reg = sw && await sw.getRegistration();
    if (!reg) { // no worker: a reload fetches the files the site serves now, the new version only once it is deployed
      try { return newerVersion(latest, await servedVersion()) ? 'not-served' : 'ready'; } catch (e) { return 'failed'; }
    }
    const taken = new Promise(done => sw.addEventListener('controllerchange', () => done('ready'), { once: true }));
    try { await reg.update(); } catch (e) { return 'failed'; }
    const next = reg.installing || reg.waiting;
    if (!next) return MB.swUpdated ? 'ready' : 'not-served'; // nothing newer to install: it took over already, or is not out yet
    const failed = new Promise(done => next.addEventListener('statechange', () => { if (next.state === 'redundant') done('failed'); }));
    return Promise.race([taken, failed, new Promise(done => setTimeout(() => done('timeout'), 30000))]);
  }
  async function checkForUpdate(btn, out) {
    btn.disabled = true;
    out.textContent = 'Checking…';
    try {
      const res = await fetch(RELEASES_API, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const rel = await res.json(), latest = String(rel.tag_name || '').replace(/^v/i, '');
      if (!latest) throw new Error('no release found');
      if (!newerVersion(latest, MB.APP.version)) { out.textContent = `You have the latest version (${MB.APP.version}).`; return; }
      if (window.gengisDesktop) {
        const url = /^https:\/\/github\.com\//.test(rel.html_url || '') ? rel.html_url : RELEASES_PAGE;
        out.innerHTML = `Version ${esc(latest)} is available. <a href="${esc(url)}" target="_blank" rel="noopener">Download it</a>`;
        return;
      }
      if (MB.native && MB.native.app) { // the Android app updates through Google Play, not by reloading
        out.innerHTML = `Version ${esc(latest)} is available. <a href="https://play.google.com/store/apps/details?id=com.luiscintron.gengis" target="_blank" rel="noopener">Update on Google Play</a>`;
        return;
      }
      out.textContent = `Version ${latest} is available. Downloading…`;
      const got = await fetchNewVersion(latest);
      if (got === 'ready') {
        out.innerHTML = `Version ${esc(latest)} is ready. <button type="button" class="btn small primary with-icon" data-act="reload-update">${MB.ICON.update}Reload to update</button>`;
        out.querySelector('[data-act="reload-update"]').addEventListener('click', () => { MB.projects.flush().finally(() => location.reload()); }); // saved first
      } else out.textContent = {
        failed: `Version ${latest} is available, but downloading it failed. Check again later.`,
        'not-served': `Version ${latest} is out; this site will have it within a few minutes. Check again later.`,
        timeout: `Version ${latest} is still downloading. Check again in a moment.`
      }[got];
    } catch (e) {
      out.textContent = navigator.onLine === false ? "You're offline: updates can't be checked." : `Couldn't check for updates (${e.message}).`;
    } finally {
      btn.disabled = false;
    }
  }

  MB.ui.menuAction = function (act) {
    switch (act) {
      case 'new': // nothing is lost: the open project stays in Recent projects (asked first when it could not be saved there)
        MB.projects.newMap();
        break;
      case 'open':
        if (MB.desktopFiles.available) MB.desktopFiles.open();
        else if (MB.browserFiles.available) MB.browserFiles.open();
        else $('#fileOpen').click();
        break;
      case 'saveas': if (MB.desktopFiles.available) MB.desktopFiles.saveAs(); else MB.browserFiles.saveAs(); break;
      case 'recent': MB.projects.openDialog(); break;
      case 'cloud': MB.cloudUI.open(); break;
      case 'save': MB.saveToFile(); break;
      case 'geojson': MB.exportGeoJSON(); break;
      case 'export': MB.exportMap.open(); break;
      case 'install': if (MB.installPrompt) { MB.installPrompt.prompt(); MB.installPrompt = null; $('#installBtn').classList.add('hidden'); } break;
      case 'about': openDialog($('#aboutDialog')); break;
      case 'north': MB.compass.faceNorth(); break;
      case 'present': MB.presenter.enter(); break;
      case 'cast': MB.cast.open(); break;
      case 'apis': MB.settingsDialog.open(); break;
      case 'importmaps': MB.mapSources.pick(); break;
    }
  };

  /* ================= search ================= */

  function initSearch() {
    const input = $('#searchInput'), results = $('#searchResults');
    let items = [], activeIdx = -1;

    function render() {
      results.innerHTML = '';
      if (!items.length) {
        results.innerHTML = '<div class="result-item empty">No results</div>';
      }
      items.forEach((r, i) => {
        const d = document.createElement('div');
        d.className = 'result-item' + (i === activeIdx ? ' active' : '');
        d.innerHTML = `<div>${esc(r.label)}</div>${r.type ? `<div class="type">${esc(r.type)}</div>` : ''}`;
        d.addEventListener('click', () => choose(r));
        results.appendChild(d);
      });
      results.classList.remove('hidden');
    }
    function choose(r) {
      results.classList.add('hidden');
      if (results.closest('#moreMenu') && MB.ui.closeMore) MB.ui.closeMore(); // the map is what to look at now
      MB.search.goTo(r);
    }
    async function run() {
      const q = input.value.trim();
      if (!q) return;
      results.innerHTML = '<div class="result-item empty">Searching…</div>';
      results.classList.remove('hidden');
      try {
        items = await MB.busy.track('search', 'search results', MB.search.resolve(q));
        activeIdx = -1;
        if (items.length === 1 && items[0].type === 'coordinates') { choose(items[0]); return; }
        render();
      } catch (e) {
        items = [];
        results.innerHTML = `<div class="result-item empty">Search failed: ${esc(e.message)}</div>`;
      }
    }
    // the clear button: shown while there is text; it empties the box and its results, and keeps the keyboard there
    const clear = $('#searchClear'), showClear = () => { clear.hidden = !input.value; };
    input.addEventListener('input', showClear);
    clear.addEventListener('click', () => { input.value = ''; items = []; activeIdx = -1; results.classList.add('hidden'); showClear(); input.focus(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        if (activeIdx >= 0 && items[activeIdx] && !results.classList.contains('hidden')) choose(items[activeIdx]);
        else run();
        e.preventDefault();
      } else if (e.key === 'Escape') { results.classList.add('hidden'); input.blur(); }
      else if (e.key === 'ArrowDown' && items.length) { activeIdx = (activeIdx + 1) % items.length; render(); e.preventDefault(); }
      else if (e.key === 'ArrowUp' && items.length) { activeIdx = (activeIdx - 1 + items.length) % items.length; render(); e.preventDefault(); }
    });
    input.addEventListener('focus', () => { if (items.length) results.classList.remove('hidden'); });
  }

  /* ================= toolbar ================= */

  // A short map area (a tablet held sideways, a small window): the toolbar shrinks to fit above the coordinates in
  // the bottom corner; shorter still, it snaps to the map's left edge as a full-height strip that scrolls (the bottom
  // corner's readouts move beside it), its buttons kept big enough to tap.
  const TOOLBAR_MIN_SCALE = 0.75, CORNER_ROOM = 64; // px under the toolbar: the coordinates and attribution
  function fitToolbar() {
    const tb = $('#toolbar'), wrap = $('#mapwrap');
    if (!tb || !wrap || !wrap.clientHeight) return;
    const scrolled = tb.scrollTop; // a docked strip keeps its place through a re-fit
    tb.classList.remove('docked'); wrap.classList.remove('tb-docked'); tb.style.transform = '';
    // the bottom corner on the toolbar's own side holds the readouts (the coordinates, the clock, a legend, the
    // scale bar): room for whatever is there
    const corner = $('.mb-bottom.mb-' + (wrap.classList.contains('tb-right') ? 'right' : 'left'), wrap);
    const below = Math.max(CORNER_ROOM, corner ? corner.offsetHeight + 12 : 0);
    const room = wrap.clientHeight - tb.offsetTop - below, need = tb.offsetHeight;
    if (need <= room) return;
    const s = room / need;
    if (s >= TOOLBAR_MIN_SCALE) { tb.style.transform = `scale(${s.toFixed(3)})`; return; }
    tb.classList.add('docked'); wrap.classList.add('tb-docked');
    wrap.style.setProperty('--tb-w', tb.offsetWidth + 'px'); // its scroll bar included
    tb.scrollTop = scrolled;
  }
  MB.ui.fitToolbar = fitToolbar;

  // The readouts in the map's bottom corners (css: each corner is a column). A narrow map gets #mapwrap.narrow: the
  // altitude legend and the zoom hint dock in the left column (adsb.js), where there is width for them, and the scale
  // bar shortens so it fits beside the coordinates and the credits. The track-log bar is then lifted clear of the
  // taller of the two corners it crosses (--dock-h, read by its CSS).
  const NARROW_MAP = 560; // px of map width: below it the right column has room for the scale bar only
  const BOTTOM_CORNERS = ['.mb-bottom.mb-left', '.mb-bottom.mb-right'];

  // How much the time bar must clear: the corners under it, as they are now (a legend or the loading line showing, a
  // docked toolbar having moved one of them aside). Measured last in a fit pass, after the toolbar has taken its place.
  function dockHeight() {
    const wrap = $('#mapwrap');
    if (!wrap) return;
    const bar = $('.trk-bar', wrap), br = bar && !bar.hidden ? bar.getBoundingClientRect() : null;
    if (!br || !br.width) return; // no bar: nothing to lift (its CSS keeps a sensible floor until there is)
    let h = 0;
    for (const sel of BOTTOM_CORNERS) {
      const c = $(sel, wrap), r = c && c.offsetParent ? c.getBoundingClientRect() : null;
      if (r && r.height && r.right > br.left && r.left < br.right) h = Math.max(h, r.height); // only a corner the bar crosses
    }
    const px = Math.round(h) + 'px';
    if (wrap.style.getPropertyValue('--dock-h') !== px) wrap.style.setProperty('--dock-h', px); // (only on a change: no observer loop)
  }

  function fitDock() {
    const wrap = $('#mapwrap');
    if (!wrap || !wrap.clientWidth) return;
    const narrow = wrap.clientWidth < NARROW_MAP;
    if (narrow !== wrap.classList.contains('narrow')) { // only on a change: moving a control re-adds its element
      wrap.classList.toggle('narrow', narrow);
      if (MB.adsb && MB.adsb.dock) MB.adsb.dock(narrow);
    }
    // the scale bar is shorter on a narrow map, where it shares its row with the coordinates and the credits (set
    // whenever it differs: the bar may not have been built when the width last changed)
    const maxWidth = narrow ? 120 : 200;
    if (MB.scaleControl && MB.scaleControl.options.maxWidth !== maxWidth) { MB.scaleControl.options.maxWidth = maxWidth; MB.scaleControl.update(); }
    dockHeight();
  }
  MB.ui.fitDock = fitDock;
  // one pass: where the overlays go, then the toolbar's room above them, then the time bar's clearance over both (the
  // toolbar docking moves a corner sideways without resizing it, so the clearance is read again after it)
  function fitAll() { fitDock(); fitToolbar(); dockHeight(); }

  // Settings → Interface → Toolbar: the tools down the map's left edge (the default) or its right one, where the
  // map's own buttons (zoom, location) then move to the left. A preference of this device.
  MB.ui.toolbarSide = () => (MB.settings && MB.settings.toolbarSide === 'right' ? 'right' : 'left');
  MB.ui.applyToolbarSide = function () {
    const wrap = $('#mapwrap');
    if (!wrap) return;
    wrap.classList.toggle('tb-right', MB.ui.toolbarSide() === 'right');
    document.documentElement.classList.toggle('tb-right', MB.ui.toolbarSide() === 'right'); // for presenter mode's logo (app.css)
    fitAll(); // the corners move with it: the overlays, the toolbar's room and the time bar's clearance all again
  };
  MB.ui.setToolbarSide = function (side) {
    MB.settings.toolbarSide = side === 'right' ? 'right' : 'left';
    MB.saveSettings();
    MB.ui.applyToolbarSide();
    MB.ui.renderSettings();
  };

  // The side panel's size, dragged from its grip: its width beside the map, its height as a phone's bottom sheet (a
  // share of the screen, so it suits the phone turned either way). Never smaller than its default size (app.css), only
  // larger. Kept on this device; a double-click (or Home) gives the default back; arrow keys move it too.
  function initSidebarResize() {
    const bar = $('#sidebar'), grip = $('#sidebarGrip');
    if (!bar || !grip) return;
    const sheet = () => matchMedia('(max-width: 640px)').matches;
    const W = { min: () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) || 330, max: () => Math.max(W.min(), Math.min(720, Math.round(innerWidth * 0.6))) };
    // % of the screen's height: the default 56% of the area under the top bar, the most 88% of it (app.css), so the
    // grip and the tabs never slide under the top bar
    const under = f => document.getElementById('main').clientHeight * f / innerHeight * 100;
    const H = { min: () => under(0.56), max: () => under(0.88) };
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    let frame = 0;
    const refit = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => MB.map && MB.map.invalidateSize()); };
    function apply() {
      const w = MB.settings.sidebarW, h = MB.settings.sheetH;
      if (w) bar.style.setProperty('--sidebar-user', Math.min(w, W.max()) + 'px'); else bar.style.removeProperty('--sidebar-user');
      // (dvh: the screen as shown; a phone's vh is taller while its address bar shows)
      if (h) bar.style.setProperty('--sheet-user', Math.min(h, H.max()) + 'dvh'); else bar.style.removeProperty('--sheet-user');
      const now = sheet() ? Math.round(bar.getBoundingClientRect().height / innerHeight * 100) : Math.round(bar.getBoundingClientRect().width);
      grip.setAttribute('aria-orientation', sheet() ? 'horizontal' : 'vertical');
      grip.setAttribute('aria-valuenow', String(now));
      grip.setAttribute('aria-valuemin', String(Math.round(sheet() ? H.min() : W.min())));
      grip.setAttribute('aria-valuemax', String(Math.round(sheet() ? H.max() : W.max())));
      grip.setAttribute('aria-valuetext', sheet() ? now + '% of the screen' : now + ' px wide');
    }
    function set(px) { // a pointer's position or a keyboard step, in this layout's terms
      const key = sheet() ? 'sheetH' : 'sidebarW', lim = sheet() ? H : W;
      if (px <= lim.min()) delete MB.settings[key]; // at the least: the default itself
      else MB.settings[key] = clamp(Math.round(px), 0, lim.max());
      apply(); refit();
    }
    grip.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      document.body.classList.add('panel-resizing', sheet() ? 'rows' : 'cols');
      const rect = bar.getBoundingClientRect();
      const move = ev => set(sheet() ? (rect.bottom - ev.clientY) / innerHeight * 100 : rect.right - ev.clientX);
      const up = () => {
        grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); grip.removeEventListener('lostpointercapture', up);
        document.body.classList.remove('panel-resizing', 'rows', 'cols');
        MB.saveSettings(); refit();
      };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
      grip.addEventListener('lostpointercapture', up); // (the panel closed mid-drag: the map must not stay unclickable)
    });
    const reset = () => { if (sheet()) delete MB.settings.sheetH; else delete MB.settings.sidebarW; apply(); MB.saveSettings(); refit(); };
    grip.addEventListener('dblclick', reset);
    grip.addEventListener('keydown', e => {
      const r = bar.getBoundingClientRect(), now = sheet() ? r.height / innerHeight * 100 : r.width, step = sheet() ? 5 : 24;
      const grow = sheet() ? { ArrowUp: 1, ArrowDown: -1 } : { ArrowLeft: 1, ArrowRight: -1 };
      if (e.key in grow) { e.preventDefault(); set(now + grow[e.key] * step); MB.saveSettings(); }
      else if (e.key === 'Home') { e.preventDefault(); reset(); }
    });
    addEventListener('resize', apply);
    apply();
  }

  function initToolbar() {
    if (window.ResizeObserver) {
      // the map's size, and the bottom corners' own (a legend, the clock or the loading line appearing changes what
      // they cover): the toolbar fits above them, the time bar above them, and the overlays dock where there is room.
      // One pass per frame, so what a fit resizes itself cannot set the observer off again in the middle of it.
      let pending = 0;
      const fitSoon = () => { if (pending) return; pending = requestAnimationFrame(() => { pending = 0; fitAll(); }); };
      const ro = new ResizeObserver(fitSoon);
      ro.observe($('#mapwrap'));
      BOTTOM_CORNERS.forEach(sel => { const c = $(sel, $('#mapwrap')); if (c) ro.observe(c); });
    } else addEventListener('resize', fitAll); // older browsers: the window's size at least
    MB.ui.applyToolbarSide(); // fits it too
    $$('#toolbar button[data-tool]:not(#shapeBtn):not(#rectBtn)').forEach(b => b.addEventListener('click', () => MB.tools.set(b.dataset.tool))); // Polygon and Rectangle open their menus (shapes.js)
    MB.on('tool', name => {
      $$('#toolbar button[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === name));
      $('#iconBtn').classList.toggle('active', name === 'icon'); // (it opens the picker, so it has no data-tool of its own)
      renderToolHint();
      if (name === 'svg') MB.ui.showTab('svg');
      MB.ui.renderSvgPanel();
    });
    MB.on('layers', renderToolHint); // the active layer, or whether it is shown, changed
    $('#toolHint').addEventListener('click', e => {
      if (!e.target.closest('[data-act="show-layer"]')) return;
      MB.setLayerVisible(MB.activeLayer().id, true);
      MB.commit('layer visibility');
    });
  }

  // The tools that add something to the active layer.
  const ADDING_TOOLS = ['marker', 'text', 'line', 'polygon', 'rectangle', 'shape', 'circle', 'svg', 'icon', 'measure-distance', 'measure-area'];

  // The hint under the toolbar: how to use the tool, and a warning when what it adds goes to a hidden layer.
  function renderToolHint() {
    const hint = $('#toolHint'), name = MB.tools.current;
    hint.classList.toggle('ink', name === 'annotate');
    if (name === 'annotate') { // the annotation tool: its options where the instructions go (drawn once; ink.js redraws it)
      if (hint.dataset.mode !== 'ink') { hint.dataset.mode = 'ink'; MB.ink.renderBar(hint); }
      hint.classList.remove('hidden');
      return;
    }
    delete hint.dataset.mode;
    let text = toolHints[name] || '';
    if (name === 'svg' && MB.svgPlace.svgId && MB.state.svgLibrary[MB.svgPlace.svgId]) {
      text = 'Click the map to place "' + MB.state.svgLibrary[MB.svgPlace.svgId].name + '". Choose a different one in the Images panel.';
    }
    if (name === 'icon' && MB.iconPlace.icon) {
      text = 'Click the map to place "' + MB.iconPlace.icon.name + '" as a marker. Press I to choose another.'; // (the name lands in textContent below)
    }
    if (name === 'rectangle') text = rectHints[MB.rectDraw.mode] || text;
    if (name === 'circle' && MB.circleRadius.locked) text = `Radius ${MB.formatDistance(MB.circleRadius.locked)}: click the map to place the circle.`;
    const layer = MB.activeLayer();
    const hidden = ADDING_TOOLS.includes(name) && layer && !layer.visible;
    // What the last tool left here goes (the annotation bar). The instructions and the warning are their own
    // children and are changed in place, so neither is taken off the page while it is read out.
    Array.from(hint.children).forEach(el => { if (!el.classList.contains('hint-text') && !el.classList.contains('hint-warn')) el.remove(); });
    let txt = $('.hint-text', hint);
    if (text) {
      if (!txt) { txt = document.createElement('div'); txt.className = 'hint-text'; hint.insertBefore(txt, hint.firstChild); }
      txt.textContent = text;
    } else if (txt) txt.remove();
    let warn = $('.hint-warn', hint);
    if (hidden) {
      if (!warn) {
        warn = document.createElement('div');
        warn.className = 'hint-warn';
        warn.setAttribute('role', 'alert');
        hint.appendChild(warn);
      }
      warn.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 3l10 18H2z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 10v5M12 18v.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          <span>Layer “${esc(layer.name)}” is hidden: what you add won't show.</span><button type="button" class="btn small with-icon" data-act="show-layer">${MB.ICON.eye}Show layer</button>`;
    } else if (warn) warn.remove();
    hint.classList.toggle('hidden', !text && !hidden);
    if (MB.circleRadius) MB.circleRadius.redock(); // the radius box docks under the hint: its height just changed
  }
  MB.ui.renderToolHint = renderToolHint;

  // Point at a hidden layer: its row in the Layers panel, and the warning under the toolbar, pulse.
  function flashHidden(layer) {
    setTimeout(() => {
      MB.ui.flushLayers();
      [$(`#layerScroll .layer-node[data-id="${CSS.escape(layer.id)}"]`), $('#toolHint .hint-warn')].forEach(el => {
        if (!el) return;
        el.classList.remove('flash-hidden'); void el.offsetWidth; el.classList.add('flash-hidden');
      });
      const row = $(`#layerScroll .layer-node[data-id="${CSS.escape(layer.id)}"]`);
      if (row) row.scrollIntoView({ block: 'nearest' });
    }, 0);
  }
  // Something the user just added (count: how many, for several at once): if its layer is hidden, say so (it
  // vanished as it was made) and point at the layer. Whether it did.
  MB.noteAdded = function (f, count) {
    const layer = f && f.mb && MB.getLayer(f.mb.layerId);
    if (!layer || layer.visible) return false;
    MB.toast(`Added ${count > 1 ? count + ' objects ' : ''}to layer “${layer.name}”, which is hidden. Show the layer to see ${count > 1 ? 'them' : 'it'}.`, 4500);
    flashHidden(layer);
    return true;
  };
  // A click to place text while the active layer is hidden: nothing is made (it could not be typed in).
  MB.noteHiddenText = function () {
    const layer = MB.activeLayer();
    MB.toast(`Layer “${layer.name}” is hidden. Show it to add text there.`, 4500);
    flashHidden(layer);
  };

  /* ================= tabs ================= */

  // Properties is a section of the Layers tab now: showing it opens that tab with the section expanded.
  MB.ui.showTab = function (name) {
    if (name === 'props') { MB.ui.setPropsOpen(true); name = 'layers'; }
    $$('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
    if (name === 'data' && MB.data) MB.data.renderPanel();
    if ($('#sidebar').classList.contains('collapsed')) { $('#sidebar').classList.remove('collapsed'); setTimeout(() => MB.map.invalidateSize(), 50); }
  };
  function initTabs() {
    // the tabs only: the phone sheet's close button shares the row, and showing a tab reopens the panel
    $$('.tabs button[data-tab]').forEach(b => b.addEventListener('click', () => MB.ui.showTab(b.dataset.tab)));
    // the Layers tab's two sections, as left on this device
    split = Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, +stored('gengis.layersSplit') || .5));
    MB.ui.setLayersOpen(stored('gengis.layersOpen') !== '0', true);
    MB.ui.setPropsOpen(stored('gengis.propsOpen') !== '0', true);
    $('#layersToggle').addEventListener('click', () => MB.ui.setLayersOpen($('#layersSection').classList.contains('closed')));
    $('#propsToggle').addEventListener('click', () => MB.ui.setPropsOpen($('#propsSection').classList.contains('closed')));
    $('#addLayerBtn').addEventListener('click', () => { MB.createLayer(); MB.commit('add layer'); MB.ui.setLayersOpen(true); });
    initDivider();
    initLayerList();
    // A button pressed while a name is being edited in the list: the field keeps focus until the click (its blur
    // redraws the list, which would take the button away first), then the name is saved and the button does its job.
    const editing = () => $('#layerScroll .fname input, #layerScroll .layer-name input');
    $('#layerScroll').addEventListener('mousedown', e => { if (e.target.closest('button') && editing()) e.preventDefault(); });
    $('#layerScroll').addEventListener('click', e => { const ed = editing(); if (ed && e.target.closest('button')) ed.blur(); }, true);
  }

  // The Layers tab's sections, Layers and Properties: each expands or collapses; both open, they share the height
  // at the divider (split: the Layers share). All remembered on this device.
  const MIN_SPLIT = .15, MAX_SPLIT = .85;
  let split = .5;
  const stored = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const store = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } };
  function layoutSections() {
    const ls = $('#layersSection'), ps = $('#propsSection'), div = $('#paneDivider');
    const both = !ls.classList.contains('closed') && !ps.classList.contains('closed');
    ls.style.flexGrow = both ? split : '';
    ps.style.flexGrow = both ? 1 - split : '';
    div.classList.toggle('hidden', !both);
    div.setAttribute('aria-valuenow', Math.round(split * 100));
  }
  function setSectionOpen(name, open, quiet) {
    const sec = $('#' + name + 'Section');
    if (!sec) return;
    sec.classList.toggle('closed', !open);
    $('#' + name + 'Toggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    layoutSections();
    if (!quiet) store('gengis.' + name + 'Open', open ? '1' : '0');
  }
  MB.ui.setLayersOpen = (open, quiet) => setSectionOpen('layers', open, quiet);
  MB.ui.setPropsOpen = (open, quiet) => setSectionOpen('props', open, quiet);
  // Drag the divider (or focus it and use the arrow keys) to share the height differently; double-click: half each.
  function initDivider() {
    const div = $('#paneDivider'), ls = $('#layersSection'), ps = $('#propsSection');
    const setSplit = (r, save) => {
      const total = ls.offsetHeight + ps.offsetHeight, min = total ? Math.min(.5, 72 / total) : 0; // a header and a little more
      split = Math.min(MAX_SPLIT, 1 - min, Math.max(MIN_SPLIT, min, r));
      layoutSections();
      if (save) store('gengis.layersSplit', String(split));
    };
    div.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      div.setPointerCapture(e.pointerId);
      div.classList.add('dragging');
      const top = ls.getBoundingClientRect().top, total = ls.offsetHeight + ps.offsetHeight;
      const move = ev => setSplit((ev.clientY - top) / total);
      const end = () => {
        div.classList.remove('dragging');
        div.removeEventListener('pointermove', move); div.removeEventListener('pointerup', end); div.removeEventListener('pointercancel', end);
        store('gengis.layersSplit', String(split));
      };
      div.addEventListener('pointermove', move); div.addEventListener('pointerup', end); div.addEventListener('pointercancel', end);
    });
    div.addEventListener('dblclick', () => setSplit(.5, true));
    div.addEventListener('keydown', e => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      setSplit(split + (e.key === 'ArrowUp' ? -.05 : .05), true);
    });
  }

  // Select an object from a click in the layer list and show its properties. The list stays where it is (the selection
  // handler's reveal would scroll it to the first selected row); only the clicked row is kept in view.
  let quietSelect = false;
  function selectFromList(f, multi) {
    quietSelect = true;
    try { if (multi) MB.toggleMulti(f); else MB.selectFeature(f); } finally { quietSelect = false; }
    MB.ui.setPropsOpen(true);
    revealRow(f);
  }

  // Scroll the layer list to an object's row (or the first selected one), if it is out of view.
  function revealRow(f) {
    MB.ui.flushLayers();
    const row = f && f.mb ? $(`#layerScroll .obj-item[data-fid="${CSS.escape(f.mb.id)}"]`) : $('#layerScroll .obj-item.selected');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }
  // An object picked on the map: its properties and its row, opening its layer if collapsed. Also when the selection
  // did not change (it was already selected) or when the pick was a shift-click into a multiple selection.
  MB.ui.revealFeature = function (f) {
    if (!f || !f.mb) return;
    if (MB.ui.collapsed.delete(f.mb.layerId)) MB.ui.renderLayers();
    MB.ui.setLayersOpen(true);
    MB.ui.showTab('props');
    revealRow(f);
  };

  /* ================= layers panel ================= */

  const icons = {
    eye: MB.ICON.eye,
    eyeOff: MB.ICON.eyeOff,
    lock: MB.ICON.lock,
    unlock: MB.ICON.unlock,
    up: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 14l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    down: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 10l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    trash: MB.ICON.trash,
    edit: MB.ICON.edit,
    more: '<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="5" cy="12" r="1.9" fill="currentColor"/><circle cx="12" cy="12" r="1.9" fill="currentColor"/><circle cx="19" cy="12" r="1.9" fill="currentColor"/></svg>',
    group: '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="3.5" y="3.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="9.5" y="9.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>'
  };

  // The list's icons are css masks (one rule each, made here from the drawings above), not inline drawings: hundreds of
  // rows with five buttons each would otherwise carry, parse and lay out thousands of svg elements on every redraw.
  (function iconMasks() {
    const css = Object.keys(icons).map(k => {
      const svg = icons[k].replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ').replace(/currentColor/g, '#000');
      const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
      return `.mbi-${k} { -webkit-mask-image: ${url}; mask-image: ${url}; }`;
    }).join('\n');
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    Object.keys(icons).forEach(k => { icons[k] = `<i class="mbi mbi-${k}" aria-hidden="true"></i>`; });
  })();

  MB.ui.collapsed = MB.ui.collapsed || new Set();

  function objectLabel(f) {
    const m = f.mb;
    return m.name || (m.type === 'text' ? MB.features.textOf(f) : '') || MB.typeLabels[m.type];
  }

  function objectRow(f, i, n, layerHidden, layerLocked) {
    const m = f.mb;
    const hidden = m.visible === false, locked = !!m.locked;
    const sw = m.type === 'svg' ? 'transparent' : (m.type === 'text' ? m.style.textColor : m.style.color);
    // a zoom display rule: its badge, and dimmed while the zoom hides the object
    const zr = m.zoom && m.zoom.on ? m.zoom : null, zoomHidden = zr && !MB.zoomAllows(f);
    const zbadge = zr ? `<span class="zoom-badge" title="Shown only when the zoom is ${zr.op === '<' ? 'less' : 'greater'} than ${esc(String(zr.level))}${zoomHidden ? ' (hidden at this zoom)' : ''}">z${zr.op === '<' ? '&lt;' : '&gt;'}${esc(String(zr.level))}</span>` : '';
    return `<div class="obj-item${MB.selected === f || (MB.multi && MB.multi.has(f)) ? ' selected' : ''}${hidden || layerHidden ? ' obj-hidden' : ''}${zoomHidden ? ' obj-zoomhidden' : ''}" data-fid="${m.id}" title="${esc(MB.typeLabels[m.type])} · click: select and show properties · double-click name: rename">
      <span class="swatch" style="background:${sw}"></span>
      <span class="fname" data-act="rename">${esc(objectLabel(f))}</span>${zbadge}
      <button class="icon-btn mini${hidden ? '' : ' on'}" data-act="vis" title="${hidden ? 'Show' : 'Hide'} object">${hidden ? icons.eyeOff : icons.eye}</button>
      <button class="icon-btn mini${locked || layerLocked ? ' on' : ''}" data-act="lock" title="${locked ? 'Unlock' : 'Lock'} object${layerLocked ? ' (layer is locked)' : ''}">${locked || layerLocked ? icons.lock : icons.unlock}</button>
      <button class="icon-btn mini" data-act="up" title="Bring forward" ${i === 0 ? 'disabled' : ''}>${icons.up}</button>
      <button class="icon-btn mini" data-act="down" title="Send backward" ${i === n - 1 ? 'disabled' : ''}>${icons.down}</button>
      <button class="icon-btn mini danger" data-act="del" title="Delete object" ${locked ? 'disabled' : ''}>${icons.trash}</button>
    </div>`;
  }

  // Redraws asked for by events (objects, layers, history, zoom display) are merged into one per frame: a burst of
  // them (an edit and its history entry, a selection change) costs one redraw. A direct redraw drops the pending one.
  let listFrame = 0;
  MB.ui.renderLayersSoon = function () {
    if (!listFrame) listFrame = requestAnimationFrame(() => { listFrame = 0; MB.ui.renderLayers(); });
  };
  // The list as it is now (a pending redraw done), before its rows are looked up.
  MB.ui.flushLayers = function () { if (listFrame) MB.ui.renderLayers(); };

  // The selection's rows marked, without a redraw.
  function markSelectedRows() {
    const panel = $('#layerScroll');
    panel.querySelectorAll('.obj-item.selected').forEach(r => r.classList.remove('selected'));
    const sel = new Set(MB.multi || []);
    if (MB.selected) sel.add(MB.selected);
    sel.forEach(f => { const r = f.mb && panel.querySelector(`.obj-item[data-fid="${CSS.escape(f.mb.id)}"]`); if (r) r.classList.add('selected'); });
  }

  MB.ui.renderLayers = function () {
    if (listFrame) { cancelAnimationFrame(listFrame); listFrame = 0; }
    const panel = $('#layerScroll');
    const scrollTop = panel.scrollTop;
    const layers = MB.state.layers.slice().reverse(); // top first
    const active = MB.activeLayer();
    let html = '<div class="layer-tree">';
    layers.forEach((l, idx) => {
      const isActive = active && active.id === l.id;
      const feats = MB.layerFeatures(l.id).reverse(); // top-most first
      const collapsed = MB.ui.collapsed.has(l.id);
      html += `<div class="layer-node${isActive ? ' active' : ''}${l.visible ? '' : ' hidden-layer'}" data-id="${l.id}">
        <div class="layer-item" title="Click: draw here · double-click name: rename · buttons apply to all objects">
          <button class="chev${collapsed ? ' closed' : ''}" data-act="toggle" title="${collapsed ? 'Expand' : 'Collapse'}">&#9662;</button>
          <span class="active-dot"></span>
          <span class="layer-name" data-act="rename">${esc(l.name)}</span>
          ${l.grouped ? `<button class="icon-btn mini on" data-act="ungroup" title="Grouped: its objects are selected, moved and resized together. Click to ungroup">${icons.group}</button>` : ''}
          ${(l.fields && l.fields.length) || feats.some(f => f.mb.attrs) ? MB.iconBtn('table', 'Attribute table: its objects and their fields', 'data-act="attr-table"', '', 'Attribute table of ' + l.name) : ''}
          <button class="icon-btn mini" data-act="layer-menu" title="Layer options: rename, duplicate, group…" aria-haspopup="menu">${icons.more}</button>
          <span class="count">${feats.length}</span>
          <button class="icon-btn mini${l.visible ? ' on' : ''}" data-act="vis" title="${l.visible ? 'Hide' : 'Show'} layer (all objects)">${l.visible ? icons.eye : icons.eyeOff}</button>
          <button class="icon-btn mini${l.locked ? ' on' : ''}" data-act="lock" title="${l.locked ? 'Unlock' : 'Lock'} layer (all objects)">${l.locked ? icons.lock : icons.unlock}</button>
          <button class="icon-btn mini" data-act="up" title="Move layer up" ${idx === 0 ? 'disabled' : ''}>${icons.up}</button>
          <button class="icon-btn mini" data-act="down" title="Move layer down" ${idx === layers.length - 1 ? 'disabled' : ''}>${icons.down}</button>
          <button class="icon-btn mini danger" data-act="del" title="Delete layer and its objects">${icons.trash}</button>
        </div>
        ${collapsed ? '' : `<div class="obj-list">${feats.length ? feats.map((f, i) => objectRow(f, i, feats.length, !l.visible, l.locked)).join('') : '<div class="obj-empty">No objects yet</div>'}</div>`}
      </div>`;
    });
    html += '</div>';
    panel.innerHTML = html;
    panel.scrollTop = scrollTop;
  };

  // A layer's options.
  function layerMenu(id, x, y) {
    const l = MB.getLayer(id);
    if (!l) return;
    const n = MB.layerFeatureCount(id), g = MB.groups[id];
    MB.contextMenu.show(x, y, [
      { label: 'Rename', action: () => startRename($(`#layerScroll .layer-node[data-id="${CSS.escape(id)}"] .layer-item`), id) },
      { label: 'Duplicate layer', hint: n + ' object' + (n === 1 ? '' : 's'), action: () => MB.duplicateLayer(id) },
      { label: l.grouped ? 'Ungroup objects' : 'Group objects', disabled: !l.grouped && n < 2,
        action: () => { const on = !l.grouped; MB.setLayerGrouped(id, on); MB.commit(on ? 'group' : 'ungroup'); } },
      { label: 'Attribute table', hint: n + ' object' + (n === 1 ? '' : 's'), action: () => MB.attrTable.open(MB.attrs.tableFor(id)) },
      { label: 'Zoom to layer', disabled: !n || !g || !g.getBounds().isValid(), action: () => MB.map.fitBounds(g.getBounds().pad(0.15), { maxZoom: 18 }) },
      { sep: true },
      { label: l.locked ? 'Unlock layer' : 'Lock layer', action: () => { MB.setLayerLocked(id, !l.locked); MB.commit('layer lock'); } },
      { label: 'Delete layer', danger: true, action: () => deleteLayerAsked(id) }
    ]);
  }

  // Delete a layer, asking first when it is not empty (the layer is looked up again: the question takes a moment, in
  // which a sync or an autosave may have replaced the project).
  async function deleteLayerAsked(id) {
    const l = MB.getLayer(id);
    if (!l) return;
    const n = MB.layerFeatureCount(id);
    if (n && !(await MB.ask(`Delete layer "${l.name}" and its ${n} object(s)?`, 'Delete layer', 'Cancel', { danger: true }))) return;
    if (!MB.getLayer(id)) return;
    MB.removeLayer(id);
    MB.commit('delete layer');
  }

  // The list's clicks: one listener for all its rows, set up once.
  function initLayerList() {
    const panel = $('#layerScroll');
    panel.addEventListener('contextmenu', e => {
      const item = e.target.closest('.layer-item');
      if (!item || e.target.closest('input')) return;
      e.preventDefault();
      layerMenu(item.closest('.layer-node').dataset.id, e.clientX, e.clientY);
    });
    panel.addEventListener('click', e => {
      const obj = e.target.closest('.obj-item');
      if (obj) { objectClick(e, obj); return; }
      const item = e.target.closest('.layer-item');
      if (item) layerClick(e, item);
    });
    panel.addEventListener('dblclick', e => {
      const fname = e.target.closest('.obj-item .fname');
      if (fname) { e.stopPropagation(); const item = fname.closest('.obj-item'); startObjectRename(item, item.dataset.fid); return; }
      const lname = e.target.closest('.layer-item .layer-name');
      if (lname) { e.stopPropagation(); const item = lname.closest('.layer-item'); startRename(item, item.closest('.layer-node').dataset.id); }
    });
  }

  function layerClick(e, item) {
    const id = item.closest('.layer-node').dataset.id;
    const actEl = e.target.closest('[data-act]');
    const act = actEl && actEl.dataset.act;
    if (act === 'toggle') { if (MB.ui.collapsed.has(id)) MB.ui.collapsed.delete(id); else MB.ui.collapsed.add(id); MB.ui.renderLayers(); return; }
    if (act === 'layer-menu') { const r = actEl.getBoundingClientRect(); layerMenu(id, r.left, r.bottom + 2); return; }
    if (act === 'ungroup') { MB.setLayerGrouped(id, false); MB.commit('ungroup'); return; }
    if (act === 'attr-table') { MB.attrTable.open(MB.attrs.tableFor(id)); return; }
    if (act === 'vis') { MB.setLayerVisible(id, !MB.getLayer(id).visible); MB.commit('layer visibility'); }
    else if (act === 'lock') { MB.setLayerLocked(id, !MB.getLayer(id).locked); MB.commit('layer lock'); }
    else if (act === 'up') { MB.moveLayer(id, +1); MB.commit('reorder layers'); }
    else if (act === 'down') { MB.moveLayer(id, -1); MB.commit('reorder layers'); }
    else if (act === 'del') deleteLayerAsked(id);
    else {
      MB.setActiveLayer(id); MB.tools.refreshDraw();
      const l = MB.getLayer(id);
      if (l && l.grouped && (MB.tools.current === 'move' || MB.tools.current === 'scale') && MB.layerFeatureCount(id) > 1) MB.selectGroup(id); // the group to move or resize
    }
  }

  // Whether a place is on the screen now. North-up and flat that is the box the view covers; a turned or tilted view
  // does not fill the box around it, whose corners are off the screen.
  function onScreen(latlng) {
    const map = MB.map;
    if (!map.getBearing() && !map.getPitch()) return map.getBounds().contains(latlng);
    const p = map.toScreen(latlng), size = map.getSize();
    return p.x >= 0 && p.y >= 0 && p.x <= size.x && p.y <= size.y;
  }

  function objectClick(e, item) {
    const fid = item.dataset.fid, f = MB.featureLayers[fid];
    if (!f) return;
    const actEl = e.target.closest('[data-act]');
    const act = actEl && actEl.tagName === 'BUTTON' && actEl.dataset.act;
    if (act === 'vis') MB.setFeatureVisible(fid, f.mb.visible === false);
    else if (act === 'lock') MB.setFeatureLocked(fid, !f.mb.locked);
    else if (act === 'up') MB.moveFeature(fid, +1);
    else if (act === 'down') MB.moveFeature(fid, -1);
    else if (act === 'del') MB.removeFeature(fid);
    else {
      if (!MB.tools.picks(MB.tools.current)) MB.tools.set('select');
      if (e.shiftKey) { selectFromList(f, true); return; }
      selectFromList(f);
      const c = MB.featureCenter(f);
      if (c && !onScreen(c)) MB.zoomToFeature(f);
    }
  }

  function startObjectRename(item, fid) {
    const f = MB.featureLayers[fid];
    if (!f) return;
    if (MB.isFeatureLocked(f)) { MB.toast('Object is locked: unlock it to rename'); return; }
    MB.ui.flushLayers(); // a redraw still to come would take the field away: the row as drawn now
    item = $(`#layerScroll .obj-item[data-fid="${CSS.escape(fid)}"]`) || item;
    const span = $('.fname', item);
    const cur = f.mb.name || '';
    span.innerHTML = `<input type="text" value="${esc(cur)}" placeholder="${esc(objectLabel(f))}">`;
    const inp = span.querySelector('input');
    inp.focus(); inp.select();
    let done = false;
    const finish = () => {
      if (done) return; done = true;
      const v = inp.value.trim();
      if (v !== cur) { f.mb.name = v; MB.ui.bindNameTip(f); MB.commit('rename'); if (MB.selected === f) MB.emit('selection', f); }
      MB.ui.renderLayers();
    };
    inp.addEventListener('blur', finish);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = cur; inp.blur(); } e.stopPropagation(); });
    inp.addEventListener('click', e => e.stopPropagation());
    inp.addEventListener('dblclick', e => e.stopPropagation()); // selecting a word in it must not start the rename over
  }

  function startRename(item, id) {
    MB.ui.flushLayers(); // a redraw still to come would take the field away: the row as drawn now
    item = $(`#layerScroll .layer-node[data-id="${CSS.escape(id)}"] .layer-item`) || item;
    const span = $('.layer-name', item);
    const cur = MB.getLayer(id).name;
    span.innerHTML = `<input type="text" value="${esc(cur)}">`;
    const inp = span.querySelector('input');
    inp.focus(); inp.select();
    const done = () => { const v = inp.value.trim(); if (v && v !== cur) { MB.renameLayer(id, v); MB.commit('rename layer'); } else MB.ui.renderLayers(); };
    inp.addEventListener('blur', done);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = cur; inp.blur(); } e.stopPropagation(); });
    inp.addEventListener('click', e => e.stopPropagation());
    inp.addEventListener('dblclick', e => e.stopPropagation()); // selecting a word in it must not start the rename over
  }


  // Alignment and object action icons (inline: a few per panel).
  const svgIcon = d => `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const ALIGN = {
    left: svgIcon('M4 6h16M4 10h10M4 14h16M4 18h10'),
    center: svgIcon('M4 6h16M7 10h10M4 14h16M7 18h10'),
    right: svgIcon('M4 6h16M10 10h10M4 14h16M10 18h10'),
    top: svgIcon('M5 4h14M12 20V8M8 12l4-4 4 4'),
    middle: svgIcon('M5 12h14M12 3v6M9 6l3 3 3-3M12 21v-6M9 18l3-3 3 3'),
    bottom: svgIcon('M5 20h14M12 4v12M8 12l4 4 4-4')
  };
  const ACT = {
    zoom: svgIcon('M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M12 11v2M11 12h2'),
    dup: svgIcon('M8 8h11v11H8zM5 16V5h11'),
    convert: svgIcon('M4 8h14l-3-3M20 16H6l3 3'),
    front: `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="3" y="9" width="12" height="12" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/><rect x="9" y="3" width="12" height="12" rx="1.5" fill="currentColor" stroke="currentColor" stroke-width="2"/></svg>`,
    back: `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="9" y="3" width="12" height="12" rx="1.5" fill="currentColor" stroke="currentColor" stroke-width="2" opacity=".45"/><rect x="3" y="9" width="12" height="12" rx="1.5" fill="var(--bg-2)" stroke="currentColor" stroke-width="2"/></svg>`,
    del: MB.ICON.trash,
    copyStyle: svgIcon('M15 4.5l4.5 4.5M13.5 6l4.5 4.5M17 2.5a2.1 2.1 0 0 1 3 3L17.5 8 16 6.5zM12.5 7.5l-8 8V20h4.5l8-8'), // an eyedropper
    pasteStyle: svgIcon('M5 4h11v4H5zM16 6h3v5h-8v3M10 14h2v7h-2z') // a paint roller
  };

  // An icon of the set, drawn small in the current text color (the marker shape button, the Icon row): a generic
  // glyph while the set is not loaded yet, or when the name is unknown. Only the name ever comes from a file.
  function iconGlyph(name, px) {
    const inner = MB.iconInner(name);
    if (inner) return MB.iconMarkerSvg(inner, 'currentColor', px, false, 0);
    return `<svg viewBox="0 0 24 24" width="${px}" height="${px}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.2l2.5 6.3 6.3 2.5-6.3 2.5-2.5 6.3-2.5-6.3L3.2 12l6.3-2.5z"/></svg>`; // a sparkle
  }

  // The Paste style button's tip: what is on the clipboard, and whether it fits this object.
  function pasteTip(f) {
    const cb = MB.styleClipboard;
    if (!cb) return 'Paste style (copy a style first)';
    if (MB.styleKind(f.mb.type) !== cb.kind) return cb.kind === 'text' ? 'Paste style: the copied text style goes on texts' : 'Paste style: the copied style goes on shapes, lines and markers';
    return 'Paste style';
  }

  /* ================= style form ================= */

  const PX_KEYS = ['weight', 'textSize', 'textShadowBlur', 'textShadowOffset', 'markerSize']; // slider readouts in px (the rest: %)

  function styleForm(sections, getStyle, onChange) {
    const st = Object.assign({}, MB.defaultStyle, getStyle()); // defaults fill in fields older objects lack
    let html = '';
    if (sections.includes('stroke')) {
      html += `<div class="section"><h3>${sections.includes('markerOnly') ? 'Marker' : 'Border / line'}</h3>
        <div class="row"><label>Color</label><input type="color" data-k="color" value="${esc(st.color)}"><span class="grow"></span></div>`;
      if (sections.includes('markerOnly')) { // its shape: the pin, a smaller symbol centered on the point, or an icon
        // The Size slider's ends take in the size the marker is now, so the browser clamps nothing: the Scale tool's
        // handles go down to 6 px, and a shape switched to one with a smaller limit keeps the size it had.
        const shape = MB.markerShape(st), size = MB.markerSize(st);
        const name = typeof st.markerIcon === 'string' ? st.markerIcon : '';
        const glyph = k => k === 'pin' ? MB.pinIconSvg('currentColor').replace('width="26" height="40"', 'width="11" height="17"')
          : k === 'icon' ? iconGlyph(name, 14) : MB.shapeSvg(k, 'currentColor', 14);
        html += `<div class="row"><label>Shape</label><div class="seg small marker-shapes shape-row" data-set="markerShape" role="group" aria-label="Marker shape">${Object.keys(MB.markerShapes).map(k =>
          `<button type="button" data-v="${k}"${shape === k ? ' class="active"' : ''} title="${MB.markerShapes[k]}" aria-label="${MB.markerShapes[k]}" aria-pressed="${shape === k}">${glyph(k)}</button>`).join('')}</div></div>
        <div class="row" data-row="markerSize"${shape === 'pin' ? ' hidden' : ''}><label>Size</label><input type="range" data-k="markerSize" min="${Math.min(8, size)}" max="${Math.max(shape === 'icon' ? 96 : 40, size)}" step="1" value="${size}" aria-label="Marker size"><span class="val" data-val="markerSize">${size}px</span></div>`;
        if (shape === 'icon') { // which icon, and its outline (its angle: the Rotation row below the form)
          html += `<div class="row"><label>Icon</label><button type="button" class="btn small with-icon marker-icon-btn" data-act="pick-icon" title="Choose another icon" aria-label="Icon: ${esc(name)}. Choose another">${iconGlyph(name, 16)}<span class="icon-name">${esc(name)}</span></button><span class="grow"></span></div>
        <label class="check" title="A contrasting outline behind the icon, so it reads on any map"><input type="checkbox" data-k="markerHalo"${st.markerHalo !== false ? ' checked' : ''}> Outline</label>`;
        }
      }
      if (!sections.includes('markerOnly')) {
        html += `<div class="row"><label>Width</label><input type="range" data-k="weight" min="0.5" max="${sections.includes('wide') ? 40 : 16}" step="0.5" value="${st.weight}"><span class="val" data-val="weight">${st.weight}px</span></div>
        <div class="row"><label>Opacity</label><input type="range" data-k="opacity" min="0" max="1" step="0.05" value="${st.opacity}"><span class="val" data-val="opacity">${Math.round(st.opacity * 100)}%</span></div>
        <div class="row"><label>Line style</label><select data-k="dash">${Object.keys(MB.dashStyles).map(k => `<option value="${k}"${st.dash === k ? ' selected' : ''}>${MB.dashStyles[k]}</option>`).join('')}</select></div>`;
      }
      html += '</div>';
    }
    if (sections.includes('fill')) {
      html += `<div class="section"><h3>Fill</h3>
        <label class="check"><input type="checkbox" data-k="fill"${st.fill ? ' checked' : ''}> Fill shape</label>
        <div class="row"><label>Color</label><input type="color" data-k="fillColor" value="${st.fillColor}"><span class="grow"></span></div>
        <div class="row"><label>Opacity</label><input type="range" data-k="fillOpacity" min="0" max="1" step="0.05" value="${st.fillOpacity}"><span class="val" data-val="fillOpacity">${Math.round(st.fillOpacity * 100)}%</span></div>
        <div class="row"><label>Pattern</label><select data-k="fillPattern" aria-label="Fill pattern">${Object.keys(MB.fillPatterns).map(k => `<option value="${k}"${(st.fillPattern || 'solid') === k ? ' selected' : ''}>${MB.fillPatterns[k]}</option>`).join('')}</select></div>
      </div>`;
    }
    if (sections.includes('text')) {
      const tog = (k, label, title) => `<button type="button" class="tog${st[k] ? ' on' : ''}" data-toggle="${k}" title="${title}">${label}</button>`;
      const seg = (k, opts) => `<div class="seg small" data-set="${k}">${opts.map(o => `<button type="button" data-v="${o[0]}"${(st[k] || '') === o[0] ? ' class="active"' : ''} title="${o[2] || o[1]}">${o[1]}</button>`).join('')}</div>`;
      html += `<div class="section"><h3>Text</h3>
        <div class="row"><label>Color</label><input type="color" data-k="textColor" value="${st.textColor}"><span class="grow"></span></div>
        <div class="row" title="The size it shows at now (a text that scales with the map can be any size)"><label>Size</label><input type="range" data-k="textSize" data-soft-max="400" min="${Math.max(1, Math.min(8, MB.textShownSize(st)))}" max="${Math.max(64, MB.textShownSize(st))}" step="1" value="${MB.textShownSize(st)}"><span class="val" data-val="textSize">${MB.textShownSize(st)}px</span></div>
        <div class="row" title="Fixed pixels: the same size at every zoom. Scale with map: grows and shrinks with the map, like a label printed on it"><label>Sizing</label>${seg('textScale', [['screen', 'Fixed pixels'], ['map', 'Scale with map']])}</div>
        <div class="row"><label>Font</label><select data-k="textFont">${Object.keys(MB.textFonts).map(k => `<option value="${k}" style="font-family:${esc(MB.textFonts[k][1])}"${st.textFont === k ? ' selected' : ''}>${MB.textFonts[k][0]}</option>`).join('')}</select></div>
        <div class="row"><label>Format</label><div class="tog-group">${tog('textBold', '<b>B</b>', 'Bold')}${tog('textItalic', '<i>I</i>', 'Italic')}${tog('textUnderline', '<u>U</u>', 'Underline')}${tog('textStrike', '<s>S</s>', 'Strikethrough')}</div></div>
        <div class="row"><label>Align</label>${seg('textAlign', [['left', ALIGN.left, 'Align left'], ['center', ALIGN.center, 'Center'], ['right', ALIGN.right, 'Align right']])}</div>
        <div class="row align-row"><label title="Which side of the text sits on its map point">Anchor</label>${seg('textHAnchor', [['left', ALIGN.left, 'Anchor left: the text starts at its point'], ['center', ALIGN.center, 'Anchor center'], ['right', ALIGN.right, 'Anchor right: the text ends at its point']])}${seg('textVAnchor', [['top', ALIGN.top, 'Anchor top: the text hangs below its point'], ['middle', ALIGN.middle, 'Anchor middle'], ['bottom', ALIGN.bottom, 'Anchor bottom: the text sits above its point']])}</div>
        <div class="row"><label>Background</label><input type="checkbox" data-k="textBgOn"${st.textBgOn ? ' checked' : ''} title="Show background"><input type="color" data-k="textBg" value="${st.textBg}" title="Background color"><span class="grow"></span></div>
        <div class="row sub" title="Background opacity"><label>Opacity</label><input type="range" data-k="textBgOpacity" min="0" max="1" step="0.05" value="${st.textBgOpacity}"><span class="val" data-val="textBgOpacity">${Math.round(st.textBgOpacity * 100)}%</span></div>
        <div class="row"><label>Shadow</label><input type="checkbox" data-k="textShadowOn"${st.textShadowOn ? ' checked' : ''} title="Show shadow"><input type="color" data-k="textShadowColor" value="${st.textShadowColor}" title="Shadow color"><span class="grow"></span></div>
        <div class="row sub" title="Shadow opacity"><label>Opacity</label><input type="range" data-k="textShadowOpacity" min="0" max="1" step="0.05" value="${st.textShadowOpacity}"><span class="val" data-val="textShadowOpacity">${Math.round(st.textShadowOpacity * 100)}%</span></div>
        <div class="row sub" title="How soft the shadow is"><label>Blur</label><input type="range" data-k="textShadowBlur" min="0" max="16" step="1" value="${st.textShadowBlur}"><span class="val" data-val="textShadowBlur">${st.textShadowBlur}px</span></div>
        <div class="row sub" title="How far the shadow falls below and right of the text"><label>Offset</label><input type="range" data-k="textShadowOffset" min="0" max="10" step="1" value="${st.textShadowOffset}"><span class="val" data-val="textShadowOffset">${st.textShadowOffset}px</span></div>
      </div>`;
    }
    const wrap = document.createElement('div');
    wrap.innerHTML = html;
    $$('[data-k]', wrap).forEach(inp => {
      const k = inp.dataset.k;
      const handler = () => {
        let v;
        if (inp.type === 'checkbox') v = inp.checked;
        else if (inp.type === 'range' || inp.type === 'number') v = +inp.value;
        else v = inp.value;
        const valEl = $(`[data-val="${k}"]`, wrap);
        if (valEl) valEl.textContent = PX_KEYS.includes(k) ? v + 'px' : Math.round(v * 100) + '%';
        const patch = {}; patch[k] = v;
        onChange(patch);
      };
      inp.addEventListener('input', handler);
      if (inp.type === 'checkbox' || inp.tagName === 'SELECT') inp.addEventListener('change', handler);
    });
    $$('[data-toggle]', wrap).forEach(btn => btn.addEventListener('click', () => {
      const k = btn.dataset.toggle, v = !getStyle()[k];
      btn.classList.toggle('on', v);
      const patch = {}; patch[k] = v; onChange(patch);
    }));
    $$('[data-set]', wrap).forEach(group => group.addEventListener('click', e => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      $$('button', group).forEach(x => { x.classList.toggle('active', x === b); if (x.hasAttribute('aria-pressed')) x.setAttribute('aria-pressed', x === b); });
      if (group.dataset.set === 'markerShape') { const row = $('[data-row="markerSize"]', wrap); if (row) row.hidden = b.dataset.v === 'pin'; } // (a pin has one size)
      const patch = {}; patch[group.dataset.set] = b.dataset.v; onChange(patch);
    }));
    return wrap;
  }

  /* ================= properties panel ================= */

  function renderMulti(panel) {
    const list = Array.from(MB.multi);
    const lines = list.filter(l => l.mb.type === 'line' || l.mb.type === 'measure-line');
    const union = MB.shapeUnion(list); // shown when two or more shapes are selected: joinable when they overlap
    const gid = MB.selectedGroup(), grp = gid && MB.getLayer(gid);
    panel.innerHTML = `<div class="panel-head"><h3>${grp ? `Group · ${list.length} objects` : `${list.length} objects selected`}</h3>${MB.iconBtn('close', 'Clear selection', 'data-act="clear"')}</div>
      ${grp ? `<div class="group-note"><span>${icons.group}</span><span class="grow">Layer “${esc(grp.name)}” is grouped: Move drags it, Scale resizes it, as one.</span></div>
      <div class="btn-row"><button class="btn small with-icon" data-act="ungroup">${MB.ICON.ungroup}Ungroup</button>${MB.iconBtn('copy', 'Duplicate layer', 'data-act="dup-layer"')}</div>` : ''}
      <div class="feature-list" style="max-height:180px">${list.map(l => `<div class="feature-item"><span class="swatch" style="background:${l.mb.type === 'svg' ? 'transparent' : l.mb.style.color}"></span><span class="fname">${esc(l.mb.name || MB.typeLabels[l.mb.type])}</span><span class="ftype">${MB.typeLabels[l.mb.type]}</span></div>`).join('')}</div>
      <div class="section" style="margin-top:12px"><h3>Lines (${lines.length})</h3>
        <div class="btn-row"><button class="btn small primary with-icon" data-act="join"${lines.length < 1 ? ' disabled' : ''}>${MB.ICON.joinLines}Join lines</button><button class="btn small with-icon wrap" data-act="poly"${lines.length < 1 ? ' disabled' : ''}>${MB.ICON.polyFromLines}Polygon from lines (keep lines)</button></div>
        <p class="note">Ends must touch. A closed chain becomes a polygon.</p>
      </div>
      ${union.shapes.length >= 2 ? `<div class="section"><h3>Shapes (${union.shapes.length})</h3>
        <div class="btn-row"><button class="btn small primary with-icon" data-act="join-shapes"${union.polygon ? '' : ' disabled'}>${MB.ICON.joinShapes}Join shapes</button></div>
        <p class="note">${union.polygon ? 'Overlapping shapes become one polygon (its style from the first one picked).' : esc(union.error)}</p>
      </div>` : ''}
      <div class="section"><h3>All selected</h3>
        <div class="row"><label>Move to layer</label><select id="multiLayer"><option value="">— choose —</option>${MB.state.layers.slice().reverse().map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></div>
        <div class="btn-row">${MB.styleClipboard ? `<button class="btn small with-icon" data-act="paste-style"${list.some(MB.canPasteStyle) ? '' : ' disabled'} title="The copied style on the selected objects it fits">${ACT.pasteStyle}Paste style (${list.filter(MB.canPasteStyle).length})</button>` : ''}${MB.iconBtn('trash', 'Delete ' + list.length + ' objects', 'data-act="delete"', 'danger')}</div>
      </div>`;
    $$('[data-act]', panel).forEach(btn => btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      if (act === 'clear') MB.deselect();
      else if (act === 'join') MB.joinLines(MB.multi);
      else if (act === 'poly') MB.joinLines(MB.multi, { keepLines: true });
      else if (act === 'join-shapes') MB.joinShapes(MB.multi);
      else if (act === 'ungroup') { MB.setLayerGrouped(gid, false); MB.commit('ungroup'); }
      else if (act === 'paste-style') MB.pasteStyle(MB.multi);
      else if (act === 'dup-layer') { const c = MB.duplicateLayer(gid); if (c) MB.selectGroup(c.id); }
      else if (act === 'delete') MB.deleteMulti();
    }));
    $('#multiLayer', panel).addEventListener('change', e => { if (e.target.value) MB.moveMultiToLayer(e.target.value); });
  }

  let rotSync = null; // the Rotation row of the object shown in Properties (null while none is), so the knob can refresh it
  let sizeSync = null; // and a marker's Size row, so the Scale tool's handles can
  let textSizeSync = null; // and a text's Size row, so the Scale tool's handles can

  // A "Rotation" row: how far the object is turned, in degrees (the Scale tool's knob does the same by hand). The
  // slider stops at 359: 360° is 0° again, and the thumb would sit at the far end showing the same angle as the
  // near one. `get` reads the angle the object is at, `set` is called with the angle on the slider: it does the
  // turning and saves it. rotSync keeps the row with the object while the knob turns it.
  function rotationRow(get, title, set) {
    const wrap = document.createElement('div');
    const round = () => Math.round(MB.normAngle(get())) % 360;
    const v = round();
    wrap.innerHTML = `<div class="row"${title ? ` title="${esc(title)}"` : ''}><label>Rotation</label>` +
      `<input type="range" id="propRot" min="0" max="359" step="1" value="${v}"><span class="val" data-val="rot">${v}°</span></div>`;
    const inp = $('#propRot', wrap), out = $('[data-val="rot"]', wrap);
    let syncing = false;
    inp.addEventListener('input', () => {
      if (syncing) return; // the row showing the angle the knob left it at: nothing to turn and nothing to save
      const deg = MB.normAngle(inp.value);
      out.textContent = Math.round(deg) + '°';
      set(deg);
    });
    // the angle as it is now, on the slider and in its number box (which follows the input event, as a name
    // label's size row does); the panel is not drawn anew, so the keyboard stays where it is
    rotSync = () => {
      const deg = round();
      if (+inp.value === deg) return;
      syncing = true;
      inp.value = String(deg);
      out.textContent = deg + '°';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      syncing = false;
    };
    return wrap;
  }

  // The keyboard back on the marker shape it is on, after Properties has been drawn anew (what was focused, the
  // shape button or the Icon button, went with it).
  function focusShape() {
    const b = $('#propsBody .marker-shapes button.active');
    if (b) b.focus();
  }
  // The Scale tool's box around the marker whose shape just changed: an icon marker can be resized and turned, a
  // plain one cannot. A plain marker picked under the Scale tool is never attached at all (attach() says markers
  // have a fixed size and leaves the box off), so what the box should be is read from the selection, not from what
  // the scaler happens to hold — otherwise Dot → Icon could never give it one. A group's box (several targets) and
  // the Move tool's frame are left alone.
  function rescaleBox(f) {
    if (!MB.scaler || MB.tools.current !== 'scale' || MB.selected !== f || MB.scaler.frame) return;
    const held = MB.scaler.targets || [];
    if (held.length && !(held.length === 1 && held[0] === f)) return;
    if (MB.canScale(f)) MB.scaler.attach(f); else MB.scaler.detach();
  }
  // The icon picker for a marker, seeded with its own color and outline. What comes back goes on the marker — its
  // color only when one was really picked there, so a marker whose own color the picker cannot show ('red',
  // 'rgb(…)', #rgb, #rrggbbaa from a file) keeps it. Closed without an icon, nothing changes; either way Properties
  // is drawn anew, so the shape segment goes back to the shape the marker is on.
  function pickMarkerIcon(f) {
    if (!MB.icons) return;
    const m = f.mb;
    MB.icons.pick({ color: m.style.color, halo: m.style.markerHalo !== false }).then(res => {
      // the marker may have been deselected, deleted or locked while the picker was up
      if (res && res.name && MB.selected === f && MB.featureLayers[m.id] === f && !MB.isFeatureLocked(f)) {
        const patch = { markerShape: 'icon', markerIcon: res.name, markerHalo: res.halo !== false };
        if (res.colorChosen) patch.color = res.color;
        MB.applyStyle(f, patch);
        rescaleBox(f); // an icon now: under the Scale tool it gets the box and the knob
        MB.emit('features'); // its swatch in the layer list
      }
      if (MB.selected === f) { MB.ui.renderProps(); focusShape(); }
    });
  }

  MB.ui.renderProps = function () {
    const panel = $('#propsBody');
    const f = MB.selected;
    panel.innerHTML = '';
    labelSizeSync = null; // (the label form sets it again, if there is one)
    rotSync = null;       // (and so does the rotation row)
    sizeSync = null;      // (and the marker form its size row)
    textSizeSync = null;  // (and the text form its size row)
    panel.classList.remove('props-locked');
    $('#propsSub').textContent = MB.multi && MB.multi.size > 1 ? MB.multi.size + ' objects' : (f ? (f.mb.name || MB.typeLabels[f.mb.type]) : 'new shapes');
    if (MB.multi && MB.multi.size > 1) { renderMulti(panel); return; }
    if (!f && MB.data.picked) { // a data feature picked on the map (datalayers.js)
      $('#propsSub').textContent = 'data feature';
      panel.innerHTML = MB.data.picked.html;
      $('[data-act="close-data"]', panel).addEventListener('click', () => MB.data.pick(null));
      if (MB.data.picked.ds.imp && MB.imports) MB.imports.bindPicked(panel, MB.data.picked); // an imported feature: its values editable
      return;
    }
    if (!f) {
      panel.innerHTML = `<div class="panel-head"><h3>New shapes</h3><span class="badge" title="Select an object to edit its own style">defaults</span></div>
        <label class="check" title="Each new line, shape, marker and measurement takes the next color of the palette; pick a color below to use that one instead"><input type="checkbox" id="setAutoColor"${MB.state.autoColor !== false ? ' checked' : ''}> A different color for each new object</label>`;
      const previews = () => { MB.tools.refreshDraw(); if (MB.measure.active) MB.measure.restyleTemp(); }; // what the next object will look like
      $('#setAutoColor', panel).addEventListener('change', e => { MB.state.autoColor = e.target.checked; previews(); MB.autosave(); });
      // A chosen color is a pinned color: variation goes off, for shapes and measurements alike.
      const pin = patch => {
        if (('color' in patch || 'fillColor' in patch) && MB.state.autoColor !== false) {
          MB.state.autoColor = false;
          $('#setAutoColor', panel).checked = false;
          MB.toast('New objects now use this color; tick "A different color for each new object" to vary them again', 3500);
        }
      };
      panel.appendChild(styleForm(['stroke', 'fill', 'text'], () => MB.currentStyle, patch => {
        Object.assign(MB.currentStyle, patch);
        pin(patch);
        previews();
        MB.autosave(); // the defaults are saved with the project
      }));
      const mh = document.createElement('div');
      mh.innerHTML = '<hr><div class="panel-head" style="margin-top:12px"><h3>New measurements</h3><span class="badge">defaults</span></div>';
      panel.appendChild(mh);
      panel.appendChild(styleForm(['stroke', 'fill'], () => MB.measureStyle, patch => {
        Object.assign(MB.measureStyle, patch);
        pin(patch);
        previews();
        MB.autosave();
      }));
      const reset = document.createElement('div');
      reset.className = 'btn-row';
      reset.innerHTML = `<button class="btn small ghost with-icon" type="button">${MB.ICON.reset}Reset to defaults</button>`;
      reset.querySelector('button').addEventListener('click', () => { MB.currentStyle = MB.deepClone(MB.defaultStyle); MB.measureStyle = MB.deepClone(MB.defaultMeasureStyle); MB.state.autoColor = true; previews(); MB.ui.renderProps(); MB.autosave(); });
      panel.appendChild(reset);
      return;
    }

    const m = f.mb;
    const head = document.createElement('div');
    const tool = (act, icon, tip, cls) => `<button type="button" class="icon-btn${cls ? ' ' + cls : ''}" data-act="${act}" title="${esc(tip)}" aria-label="${esc(tip)}">${icon}</button>`;
    head.innerHTML = `<div class="panel-head"><h3>${MB.typeLabels[m.type]}</h3><span class="badge">${esc((MB.getLayer(m.layerId) || {}).name || '')}</span></div>
      <div class="obj-tools" role="toolbar" aria-label="Object actions">${tool('zoom', ACT.zoom, 'Zoom to')}${tool('dup', ACT.dup, 'Duplicate (Ctrl+D)')}${MB.canConvert(f) ? tool('convert', ACT.convert, MB.convertLabel(f)) : ''}${tool('front', ACT.front, 'Bring to front')}${tool('back', ACT.back, 'Send to back')}${MB.styleKind(m.type) ? `<span class="tool-sep"></span>${tool('copy-style', ACT.copyStyle, 'Copy style')}${tool('paste-style', ACT.pasteStyle, pasteTip(f))}` : ''}<span class="grow"></span>${tool('del', ACT.del, 'Delete (Del)', 'danger')}</div>
      <div class="row"><label>Name</label><input type="text" id="propName" value="${esc(m.name)}" placeholder="Optional name"></div>
      <div class="row"><label>Layer</label><select id="propLayer">${MB.state.layers.slice().reverse().map(l => `<option value="${l.id}"${l.id === m.layerId ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
      <div class="measure-box" id="propMeasure"></div>`;
    panel.appendChild(head);
    panel.appendChild(zoomForm(f));
    $('#propName', panel).addEventListener('change', e => {
      m.name = e.target.value.trim();
      bindNameTip(f);
      MB.commit('rename'); MB.ui.renderLayers();
      $('#propsSub').textContent = m.name || MB.typeLabels[m.type];
    });
    $('#propLayer', panel).addEventListener('change', e => MB.moveFeatureToLayer(m.id, e.target.value));
    MB.ui.renderMeasureBox();
    if (MB.labelTypes.includes(m.type)) panel.appendChild(labelForm(f));

    if (m.type === 'text') {
      const t = document.createElement('div');
      t.innerHTML = `<div class="row"><label>Text</label><textarea id="propText">${esc(MB.features.textOf(f))}</textarea></div>`;
      panel.appendChild(t);
      $('#propText', panel).addEventListener('input', e => { MB.features.setText(f, e.target.value); MB.commitDebounced('text'); });
      panel.appendChild(rotationRow(() => MB.getRotation(f), 'How far the text is turned, clockwise', deg => {
        if (MB.getRotation(f) === deg) return; // the same angle: nothing to turn and nothing to save
        MB.setRotation(f, deg);
        MB.scaler.follow(f);
        MB.commitDebounced('rotate');
      }));
      const form = styleForm(['text'], () => m.style, patch => MB.applyStyle(f, patch));
      panel.appendChild(form);
      // The size it shows at now, after the Scale tool's handles resized the text: the slider, its readout and its
      // number box are set outright, with nothing applied and nothing saved (as rotSync does for the angle). The
      // panel is not drawn anew, so the keyboard stays where it is.
      const sizeInp = $('[data-k="textSize"]', form), sizeOut = $('[data-val="textSize"]', form);
      if (sizeInp) textSizeSync = () => {
        const px = MB.textShownSize(m.style);
        if (+sizeInp.value === px) return;
        if (px > +sizeInp.max) sizeInp.max = String(px);
        if (px < +sizeInp.min) sizeInp.min = String(Math.max(1, px));
        sizeInp.value = String(px);
        if (sizeOut) sizeOut.textContent = px + 'px';
        MB.ui.showSlider(sizeInp); // the number box beside it, which no input event reaches here
      };
    } else if (m.type === 'svg') {
      panel.appendChild(svgProps(f));
    } else if (m.type === 'marker') {
      const form = styleForm(['stroke', 'markerOnly'], () => m.style, patch => {
        // switched to an icon without one chosen yet: the picker first (nothing changes if it is closed again)
        if (patch.markerShape === 'icon' && MB.markerShape(Object.assign({}, m.style, patch)) !== 'icon') { pickMarkerIcon(f); return; }
        const reshaped = 'markerShape' in patch && (patch.markerShape === 'icon') !== (MB.markerShape(m.style) === 'icon');
        MB.applyStyle(f, patch);
        if (reshaped) {
          rescaleBox(f); // under the Scale tool, the box fits what the marker is now
          MB.ui.renderProps(); focusShape(); // the icon's own rows and its Rotation row come and go
        }
      });
      panel.appendChild(form);
      const pickBtn = $('[data-act="pick-icon"]', form);
      if (pickBtn) pickBtn.addEventListener('click', () => pickMarkerIcon(f));
      // The size as it is now, after the Scale tool's handles resized the marker: the slider, its readout and its
      // number box are set outright, nothing is applied or saved (as rotSync does for the angle). The panel is not
      // drawn anew, so the keyboard stays where it is.
      const sizeInp = $('[data-k="markerSize"]', form), sizeOut = $('[data-val="markerSize"]', form);
      if (sizeInp) sizeSync = () => {
        const px = MB.markerSize(m.style);
        if (+sizeInp.value === px) return;
        if (px > +sizeInp.max) sizeInp.max = String(px);
        if (px < +sizeInp.min) sizeInp.min = String(Math.max(1, px)); // the handles shrink an icon below the slider's low end
        sizeInp.value = String(px);
        if (sizeOut) sizeOut.textContent = px + 'px';
        MB.ui.showSlider(sizeInp); // the number box beside it, which no input event reaches here
      };
      if (MB.markerShape(m.style) === 'icon') panel.appendChild(rotationRow(() => MB.getRotation(f), 'How far the icon is turned, clockwise', deg => {
        if (MB.getRotation(f) === deg) return; // the same angle: nothing to turn and nothing to save
        MB.setRotation(f, deg);
        MB.scaler.follow(f);
        MB.commitDebounced('rotate');
      }));
    } else if (m.type === 'ink') {
      panel.appendChild(styleForm(['stroke', 'wide'], () => m.style, patch => MB.applyStyle(f, patch)));
    } else if (m.type === 'line' || m.type === 'measure-line') {
      panel.appendChild(styleForm(['stroke'], () => m.style, patch => MB.applyStyle(f, patch)));
    } else {
      panel.appendChild(styleForm(['stroke', 'fill'], () => m.style, patch => MB.applyStyle(f, patch)));
    }

    if (m.type === 'rectangle') {
      // A rectangle keeps no angle of its own: the slider shows where its first side points, and its corners are
      // turned by the difference between the angle on the slider and the one the rectangle is at now (read afresh
      // each time: the knob may have turned it since the panel was drawn).
      const angleNow = () => MB.normAngle(MB.ringAngle((f.getLatLngs() || [])[0] || []));
      const row = rotationRow(angleNow, 'Where the rectangle\'s first side points, clockwise from north', deg => {
        const by = MB.normAngle(deg - angleNow());
        if (by < 0.01 || by > 359.99) return; // the angle it is at already (bar a hair of dust from the pixel round-trip): nothing to turn and nothing to save
        MB.scaler.rotateBy(f, by);
        MB.emit('featurechange', f);
        MB.commitDebounced('rotate');
      });
      panel.appendChild(row);
      // its corner handles put out again where its corners are now: once the slider is let go (or on each arrow
      // key), and never by selecting it afresh — the slider keeps the keyboard
      $('#propRot', row).addEventListener('change', () => MB.refreshEdit(f));
    }

    if (m.type === 'circle') {
      const r = document.createElement('div');
      const iu = MB.inputUnit('radius');
      const val = iu.fromMeters(f.getRadius());
      r.innerHTML = `<div class="row"><label>Radius</label><input type="number" id="propRadius" min="0.0001" step="any" value="${+val.toFixed(iu.label === 'NM' ? 3 : 2)}"><span class="unit">${iu.label}</span></div>`;
      panel.appendChild(r);
      // (and the knob on its edge moves to the edge it has now, as the angle field above puts the corners out again)
      $('#propRadius', panel).addEventListener('change', e => { const v = iu.toMeters(+e.target.value); if (v > 0) { f.setRadius(v); MB.updateTooltip(f); MB.ui.renderMeasureBox(); MB.refreshEdit(f); MB.commit('radius'); } });
    }
    panel.appendChild(attrForm(f)); // last: the object's data, after how it looks

    $('.obj-tools', head).addEventListener('click', e => {
      const btn = e.target.closest('button[data-act]');
      const act = btn && !btn.disabled && btn.dataset.act;
      if (act === 'zoom') MB.zoomToFeature(f);
      else if (act === 'dup') { const n = MB.duplicateFeature(m.id); if (n) MB.selectFeature(n); }
      else if (act === 'convert') MB.convertFeature(f);
      else if (act === 'front') MB.featureToEdge(m.id, true);
      else if (act === 'back') MB.featureToEdge(m.id, false);
      else if (act === 'del') MB.removeFeature(m.id);
      else if (act === 'copy-style') MB.copyStyle(f);
      else if (act === 'paste-style') { if (MB.pasteStyle(f)) MB.ui.renderProps(); } // its fields show the pasted values
    });
    const paste = $('[data-act="paste-style"]', head);
    if (paste) paste.disabled = !MB.canPasteStyle(f);
    if (MB.isFeatureLocked(f)) lockProps(panel, f);
  };

  // A locked object's properties: shown, every field and change disabled (looking, zooming to it and duplicating it
  // stay), and a note with what unlocks it.
  function lockProps(panel, f) {
    const byLayer = !f.mb.locked, lay = MB.getLayer(f.mb.layerId);
    panel.classList.add('props-locked');
    panel.querySelectorAll('input, select, textarea, button').forEach(el => {
      if (!el.matches('[data-act="zoom"], [data-act="dup"], [data-act="copy-style"]')) el.disabled = true; // looking, copying
    });
    const note = document.createElement('div');
    note.className = 'lock-note';
    note.innerHTML = `<span>${icons.lock}</span><span class="grow">${byLayer ? `Layer “${esc(lay ? lay.name : '')}” is locked` : 'This object is locked'}: its properties can't be changed.</span><button type="button" class="btn small with-icon">${MB.ICON.unlock}Unlock${byLayer ? ' layer' : ''}</button>`;
    note.querySelector('button').addEventListener('click', () => {
      if (byLayer) { MB.setLayerLocked(f.mb.layerId, false); MB.commit('layer lock'); } else MB.setFeatureLocked(f.mb.id, false);
    });
    panel.insertBefore(note, panel.firstChild);
  }

  let labelSizeSync = null; // the size row of the label shown in Properties (null while none is), so the zoom can refresh it

  function labelForm(f) {
    const lb = MB.getLabel(f), mode = lb.scale === 'map' ? 'map' : 'screen';
    const shownPx = () => Math.round(MB.labelShownPx(MB.getLabel(f), MB.map ? MB.map.getZoom() : 0));
    const sz = shownPx();
    const seg = (k, opts) => `<div class="seg small icons" data-ls="${k}">${opts.map(o => `<button type="button" data-v="${o[0]}" title="${o[2]}" aria-label="${o[2]}"${lb[k] === o[0] ? ' class="active"' : ''}>${o[1]}</button>`).join('')}</div>`;
    const sizing = `<div class="seg small" data-ls="scale">${[['screen', 'Fixed pixels'], ['map', 'Scale with map']].map(o =>
      `<button type="button" data-v="${o[0]}"${mode === o[0] ? ' class="active"' : ''} aria-pressed="${mode === o[0]}">${o[1]}</button>`).join('')}</div>`;
    const wrap = document.createElement('div');
    wrap.innerHTML = `<div class="section"><h3>Name label</h3>
      <label class="check"><input type="checkbox" data-lk="show"${lb.show ? ' checked' : ''}> Show name on the map</label>
      <div class="row align-row"><label>Alignment</label>${seg('h', [['left', ALIGN.left, 'Left of the object'], ['center', ALIGN.center, 'Centered on the object'], ['right', ALIGN.right, 'Right of the object']])}${seg('v', [['top', ALIGN.top, 'Above the object'], ['middle', ALIGN.middle, 'On the object'], ['bottom', ALIGN.bottom, 'Below the object']])}</div>
      <div class="row"><label>Text color</label><input type="color" data-lk="color" value="${esc(lb.color)}"><span class="grow"></span></div>
      <div class="row" title="The size it shows at now"><label>Text size</label><input type="range" data-lk="size" data-soft-max="${MB.LABEL_MAX_PX}" min="${Math.max(1, Math.min(9, sz))}" max="${Math.max(36, sz)}" step="1" value="${sz}"><span class="val" data-lv="size">${sz}px</span></div>
      <div class="row" title="Fixed pixels: the same size at every zoom. Scale with map: grows and shrinks with the map, like a label printed on it"><label>Sizing</label>${sizing}</div>
      <label class="check"><input type="checkbox" data-lk="bg"${lb.bg ? ' checked' : ''}> Label background</label>
      ${f.mb.name ? '' : '<p class="note" data-note>Enter a name above to show a label.</p>'}
    </div>`;
    // The size row shows the size the label is drawn at now: it follows the zoom and a change of sizing, and its own
    // change is no label change (the slider's number box follows it through the input event).
    let syncing = false;
    const showSize = () => {
      const inp = $('[data-lk="size"]', wrap), px = shownPx();
      if (!inp || +inp.value === px) return;
      syncing = true;
      if (px > +inp.max) inp.max = String(px);
      if (px < +inp.min) inp.min = String(Math.max(1, px));
      inp.value = String(px);
      $('[data-lv="size"]', wrap).textContent = px + 'px';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      syncing = false;
    };
    labelSizeSync = showSize;
    $$('[data-lk]', wrap).forEach(inp => {
      const handler = () => {
        if (syncing) return;
        const k = inp.dataset.lk;
        const v = inp.type === 'checkbox' ? inp.checked : (inp.type === 'range' ? +inp.value : inp.value);
        if (k === 'size') $('[data-lv="size"]', wrap).textContent = v + 'px';
        const patch = {}; patch[k] = v;
        MB.setLabel(f, patch);
        if (k === 'show' && v && !f.mb.name) { MB.toast('Give the object a name to show its label'); const n = $('#propName'); if (n) n.focus(); }
      };
      inp.addEventListener(inp.type === 'checkbox' ? 'change' : 'input', handler);
    });
    $$('[data-ls]', wrap).forEach(group => group.addEventListener('click', e => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      $$('button', group).forEach(x => { x.classList.toggle('active', x === b); if (x.hasAttribute('aria-pressed')) x.setAttribute('aria-pressed', x === b); });
      const k = group.dataset.ls, patch = {}; patch[k] = b.dataset.v;
      if (k !== 'scale' && !MB.getLabel(f).show) patch.show = true, ($('[data-lk="show"]', wrap).checked = true); // (a sizing switches no hidden label on)
      MB.setLabel(f, patch);
      if (k === 'scale') showSize(); // back to fixed pixels: the size it showed at is now its size
    }));
    return wrap;
  }

  // An object's attributes, last in Properties: one row per field of its layer (empty ones too), then any of its own.
  // A value is this object's; a field is the layer's (every object has it, as in the attribute table), so renaming
  // or removing one does it for all of them (asking first when others have a value in it). A field is added below;
  // the layer's attribute table has them all at once (attrtable.js).
  function attrForm(f) {
    const m = f.mb, keys = MB.attrs.fieldsOf(m.layerId), a = m.attrs || {}, val = MB.attrs.valueOf;
    Object.keys(a).forEach(k => { if (!keys.includes(k)) keys.push(k); });
    const table = () => MB.attrs.tableFor(m.layerId);
    const wrap = document.createElement('div');
    wrap.className = 'section attr-section';
    wrap.innerHTML = `<div class="attr-head"><h3>Attributes</h3>${MB.iconBtn('table', 'Attribute table: every object of the layer', 'data-act="attr-table"')}</div>
      ${keys.length ? `<table class="mb-datatable attr-edit"><thead><tr><th scope="col">Field</th><th scope="col">Value</th><th scope="col"><span class="sr-only">Remove</span></th></tr></thead><tbody>${keys.map((k, i) => `<tr data-i="${i}">
        <td><input type="text" class="attr-cell attr-key" data-ak value="${esc(k)}" title="${esc(k)}: renaming it renames it on every object of the layer" aria-label="Field name ${esc(k)}" spellcheck="false"></td>
        <td>${MB.attrs.cellHtml(val(m, k), `data-av aria-label="Value of ${esc(k)}"`)}</td>
        <td>${MB.iconBtn('trash', 'Remove the field', 'data-adel', 'danger', 'Remove the field ' + k)}</td></tr>`).join('')}</tbody></table>` : '<p class="note">None yet: fields and values of your own (an ID, a status, a note), kept with the object and in GeoJSON.</p>'}
      <form class="row attr-add"><input type="text" name="k" placeholder="Field" aria-label="New field" spellcheck="false"><input type="text" name="v" placeholder="Value" aria-label="Its value" spellcheck="false"><button type="submit" class="icon-btn" title="Add the field" aria-label="Add the field">${MB.ICON.plus}</button></form>`;
    const keyOf = el => keys[+el.closest('tr').dataset.i]; // (by the row: a field name can be anything)
    const focusRow = (sel, k) => { // drawn anew: the same field's box keeps the keyboard
      const fresh = MB.attrs.fieldsOf(m.layerId), own = Object.keys(m.attrs || {});
      own.forEach(x => { if (!fresh.includes(x)) fresh.push(x); });
      const i = fresh.indexOf(k), el = i < 0 ? null : $(`#propsBody .attr-edit tr[data-i="${i}"] ${sel}`);
      if (el) el.focus();
    };
    $$('textarea[data-av]:not([data-ml])', wrap).forEach(t => t.addEventListener('keydown', e => { // a long value of one line: Enter keeps it, as in a one-line box
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); t.blur(); }
    }));
    $$('[data-av]', wrap).forEach(inp => inp.addEventListener('change', () => {
      const k = keyOf(inp);
      MB.attrs.set(f, k, MB.attrs.typed(inp.value, val(m, k)));
      MB.commit('attribute');
    }));
    $$('input[data-ak]', wrap).forEach(inp => {
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); inp.value = keyOf(inp); inp.blur(); }
      });
      inp.addEventListener('change', () => {
        const from = keyOf(inp), to = inp.value.trim();
        if (to === from) { inp.value = from; return; }
        // the rename draws Properties anew (the table's commit), so it waits for the pointer to be released: between
        // a button's press and its release the panel would go, and the click that follows it with it (another row's
        // trash button, say). With the keyboard (Enter, Tab) nothing is held down and it runs on the next turn.
        MB.whenReleased(() => {
          const was = document.activeElement, here = !was || was === document.body || wrap.contains(was); // where that click left the keyboard
          const why = table().renameField(from, to);
          if (why) { MB.toast(why); inp.value = from; return; } // (done: Properties drawn anew by the table's commit)
          // the keyboard goes back to that field's value box only when the click left it in these attributes (or
          // nowhere): one that picked a tool, a Layers control or another object keeps it, and no box takes it (nor
          // opens a phone's keyboard) under what was clicked
          const at = document.activeElement;
          if (MB.selected === f && (here || !at || at === document.body)) focusRow('[data-av]', to);
        });
      });
    });
    $$('[data-adel]', wrap).forEach(b => b.addEventListener('click', async () => {
      const k = keyOf(b), i = +b.closest('tr').dataset.i, lay = MB.getLayer(m.layerId);
      const others = MB.layerFeatures(m.layerId).filter(o => o !== f && val(o.mb, k) != null && val(o.mb, k) !== '').length;
      if (others && !(await MB.ask(`Remove the field "${k}" from every object of "${lay ? lay.name : 'this layer'}"? ${others} other object${others === 1 ? ' has a value' : 's have values'} in it.`, 'Remove field', 'Cancel', { yesIcon: 'trash' }))) return;
      table().deleteField(k); // (Properties drawn anew by the table's commit)
      // the keyboard: on the field that took its place (or the one before it, or the new field's box)
      const rows = $$('#propsBody .attr-edit tbody tr'), row = rows[Math.min(i, rows.length - 1)];
      const to = row ? $('[data-ak]', row) : $('#propsBody .attr-add input[name="k"]');
      if (to) to.focus();
    }));
    $('form', wrap).addEventListener('submit', e => {
      e.preventDefault();
      const k = e.target.k.value.trim(), v = MB.attrs.typed(e.target.v.value, null);
      const why = MB.attrs.badKey(k);
      if (why) { MB.toast(why); e.target.k.focus(); return; }
      if (v == null) { // no value yet: a field of the layer, for every object
        const lay = MB.getLayer(m.layerId);
        if (lay && !MB.attrs.fieldsOf(m.layerId).includes(k)) lay.fields = (lay.fields || []).concat(k);
      } else MB.attrs.set(f, k, v);
      MB.commit('attribute');
      MB.ui.renderProps();
      focusRow('[data-av]', k);
    });
    $('[data-act="attr-table"]', wrap).addEventListener('click', () => MB.attrTable.open(table()));
    return wrap;
  }

  function bindNameTip(f) {
    MB.updateLabel(f);
    if (f.mb.type === 'text' || MB.isMeasureType(f.mb.type)) return;
    if (MB.measureLabelText(f)) { MB.updateTooltip(f); return; } // its tooltip is its measurement label (placed by the name label)
    if (f.getTooltip()) f.unbindTooltip();
    const labelShown = MB.labelTypes.includes(f.mb.type) && MB.getLabel(f).show;
    if (f.mb.name && !labelShown) f.bindTooltip(esc(f.mb.name), { // (escaped: a tooltip's string is set as HTML)
      direction: 'top', className: 'mb-name-tip', offset: f.mb.type === 'marker' ? [0, MB.markerShape(f.mb.style) === 'pin' ? -30 : -4] : [0, 0] });
  }
  MB.ui.bindNameTip = bindNameTip;

  MB.ui.renderMeasureBox = function () {
    const box = $('#propMeasure');
    const f = MB.selected;
    if (!box || !f) return;
    const mm = MB.featureMeasure(f);
    const rows = [];
    const dist = v => MB.formatDistance(v) + ` <span class="alt">${MB.formatDistanceAlt(v)}</span>`;
    if (mm.length != null) rows.push(['length', dist(mm.length)]);
    if (mm.perimeter != null) rows.push(['perimeter', dist(mm.perimeter)]);
    if (mm.area != null) rows.push(['area', MB.formatArea(mm.area) + ` <span class="alt">${MB.formatAreaAlt(mm.area)}</span>`]);
    if (mm.radius != null) rows.push(['radius', dist(mm.radius)]);
    if (mm.width != null) rows.push(['Size', MB.formatDistance(mm.width) + ' × ' + MB.formatDistance(mm.height)]);
    rows.push(['position', MB.formatLatLng(MB.featureCenter(f))]);
    // A box before each row the object can show on the map (ticked: shown in its measurement label).
    const can = MB.measureKeys(f.mb.type), shown = MB.shownMeasures(f);
    box.classList.toggle('with-show', can.length > 0);
    box.innerHTML = rows.map(([k, v]) => {
      const name = MB.measureNames[k] || k;
      const head = can.includes(k)
        ? `<label class="mm-show" title="Show on map"><input type="checkbox" data-show="${k}" aria-label="Show ${name.toLowerCase()} on the map"${shown.includes(k) ? ' checked' : ''}>${name}</label>`
        : `<span class="mm-name">${name}</span>`;
      return `<div>${head}<span>${v}</span></div>`;
    }).join('');
    box.onchange = e => { const k = e.target.dataset.show; if (k) MB.setShowMeasure(f, k, e.target.checked); };
  };

  // Zoom display: show the object only when the map zoom is greater or less than a level (features.js).
  function zoomForm(f) {
    const m = f.mb, z = m.zoom || {};
    const wrap = document.createElement('div');
    wrap.className = 'section zoom-display';
    const zoomNow = () => MB.snapZoom(MB.map.getZoom()); // the map settles on quarter levels
    const level = z.level != null ? z.level : zoomNow();
    wrap.innerHTML = `<label class="check" title="Show this object only above or below a zoom level"><input type="checkbox" id="propZoomOn"${z.on ? ' checked' : ''}> <b>Zoom display</b></label>
      <div class="row"><label>Show when ${MB.zoomIcon} is</label><select id="propZoomOp"${z.on ? '' : ' disabled'}><option value=">"${z.op !== '<' ? ' selected' : ''}>Greater than</option><option value="<"${z.op === '<' ? ' selected' : ''}>Less than</option></select></div>
      <div class="row"><label>${MB.zoomIcon} Level</label><input type="number" id="propZoomLevel" min="0" max="22" step="${MB.ZOOM_STEP}" value="${esc(String(level))}"${z.on ? '' : ' disabled'}></div>
      <p class="note" id="propZoomNote"></p>`;
    const on = $('#propZoomOn', wrap), op = $('#propZoomOp', wrap), lv = $('#propZoomLevel', wrap);
    const apply = e => {
      // first switched on: from the zoom now (the map may have moved since the panel was drawn)
      if (e && e.target === on && on.checked && (!m.zoom || m.zoom.level == null)) lv.value = zoomNow();
      const v = parseFloat(lv.value);
      m.zoom = MB.normZoomRule({ on: on.checked, op: op.value, level: isFinite(v) ? v : zoomNow() });
      lv.value = m.zoom.level;
      op.disabled = lv.disabled = !on.checked;
      MB.applyZoomDisplay(f);
      MB.ui.renderZoomNote();
      MB.ui.renderLayers();
      MB.commit('zoom display');
    };
    on.addEventListener('change', apply);
    op.addEventListener('change', apply);
    lv.addEventListener('change', apply);
    setTimeout(() => MB.ui.renderZoomNote(), 0);
    return wrap;
  }
  // Under the zoom display fields: the zoom now, and whether the rule shows the object at it.
  MB.ui.renderZoomNote = function () {
    const note = $('#propZoomNote'), f = MB.selected;
    if (!note || !f) return;
    const z = f.mb.zoom, now = MB.formatZoom(MB.map.getZoom());
    if (!z || !z.on) { note.innerHTML = `Always shown (now ${MB.zoomIcon}${now}).`; return; }
    note.innerHTML = MB.zoomAllows(f)
      ? `Shown now (${MB.zoomIcon}${now}).`
      : `Hidden now (${MB.zoomIcon}${now}); shown while selected.`;
  };

  // An image's angle for its slider: whole degrees (a free turn of the knob leaves a fraction behind, which would
  // spill out of the readout).
  const rotVal = svg => Math.round(MB.normAngle(svg.rotation)) % 360;

  function svgProps(f) {
    const svg = f.mb.svg, lib = MB.state.svgLibrary[svg.svgId] || {};
    const wrap = document.createElement('div');
    const isGround = svg.mode === 'ground', raster = lib.kind === 'raster';
    const wVal = isGround ? +MB.fromMeters(svg.width).toFixed(2) : svg.width;
    wrap.innerHTML = `<div class="section"><h3>Image</h3>
      <div class="row"><label>File</label><select data-k="svgId">${Object.values(MB.state.svgLibrary).map(l => `<option value="${l.id}"${l.id === svg.svgId ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
      ${raster ? '<p class="note">A picture scales with the map: its width is on the ground.</p>' : `<div class="row"><label>Sizing</label><div class="seg small"><button data-mode="pin"${!isGround ? ' class="active"' : ''}>Fixed pixels</button><button data-mode="ground"${isGround ? ' class="active"' : ''}>Scale with map</button></div></div>`}
      <div class="row"><label>Width</label><input type="number" data-k="width" min="1" step="any" value="${wVal}"><span class="unit">${isGround ? MB.lengthUnitLabel() : 'px'}</span></div>
      <div class="row"><label>Rotation</label><input type="range" data-k="rotation" min="0" max="359" step="1" value="${rotVal(svg)}"><span class="val" data-val="rotation">${rotVal(svg)}°</span></div>
      <div class="row"><label>Opacity</label><input type="range" data-k="opacity" min="0" max="1" step="0.05" value="${svg.opacity == null ? 1 : svg.opacity}"><span class="val" data-val="opacity">${Math.round((svg.opacity == null ? 1 : svg.opacity) * 100)}%</span></div>
      <p class="note">${esc(lib.name || '')} · ${lib.width ? lib.width + '×' + lib.height : ''}</p></div>`;
    // a new sizing, the width converted so the image keeps about its size on screen; a symbol's angle is not an
    // image-on-the-ground's (and files written before a ground image could be turned keep a pin's angle in them),
    // so a change of sizing starts square with the map again
    const toMode = mode => {
      const c = MB.svgCenter(f);
      const mpp = 156543.03392 * Math.cos(c.lat * Math.PI / 180) / Math.pow(2, MB.map.getZoom());
      svg.width = mode === 'ground' ? svg.width * mpp : Math.max(8, Math.round(svg.width / mpp));
      svg.rotation = 0;
      svg.mode = mode;
    };
    $$('[data-mode]', wrap).forEach(b => b.addEventListener('click', () => {
      const mode = b.dataset.mode;
      if (mode === svg.mode) return;
      toMode(mode);
      MB.rebuildFeature(f);
      MB.commit('svg mode');
    }));
    let syncing = false;
    $$('[data-k]', wrap).forEach(inp => {
      inp.addEventListener(inp.tagName === 'SELECT' ? 'change' : 'input', () => {
        if (syncing) return; // the row showing the angle the knob left the image at: nothing to change and nothing to save
        const k = inp.dataset.k;
        if (k === 'width') { const v = +inp.value; if (!(v > 0)) return; svg.width = isGround ? MB.toMeters(v) : v; }
        else if (k === 'svgId') {
          svg.svgId = inp.value;
          if ((MB.state.svgLibrary[svg.svgId] || {}).kind === 'raster' && svg.mode !== 'ground') toMode('ground'); // a picture lies on the ground
          MB.rebuildFeature(f); MB.ui.renderProps(); MB.commit('svg image'); return;
        }
        else svg[k] = k === 'rotation' ? MB.normAngle(inp.value) : +inp.value;
        const valEl = $(`[data-val="${k}"]`, wrap);
        if (valEl) valEl.textContent = k === 'rotation' ? rotVal(svg) + '°' : Math.round(svg.opacity * 100) + '%';
        MB.refreshSvg(f);
        MB.scaler.follow(f); // the Scale tool's box around the turned image
        if (f._mbHandle) f._mbHandle.setLatLng(f.getBounds().getCenter());
        MB.ui.renderMeasureBox();
        MB.commitDebounced('svg');
      });
    });
    // the angle as it is now, after the knob turned the image (its number box follows the input event; nothing is
    // turned or saved by it)
    const rotInp = $('[data-k="rotation"]', wrap);
    rotSync = () => {
      const deg = rotVal(svg);
      if (!rotInp || +rotInp.value === deg) return;
      syncing = true;
      rotInp.value = String(deg);
      $('[data-val="rotation"]', wrap).textContent = deg + '°';
      rotInp.dispatchEvent(new Event('input', { bubbles: true }));
      syncing = false;
    };
    return wrap;
  }

  /* ================= SVG panel ================= */

  MB.ui.renderSvgPanel = function () {
    const panel = $('#tab-svg');
    const lib = Object.values(MB.state.svgLibrary);
    const d = MB.svgDefaults;
    const isGround = d.mode === 'ground';
    panel.innerHTML = `<div class="panel-head"><h3>Image library</h3><button class="btn small with-icon" data-act="upload">${MB.ICON.upload}Upload</button></div>
      <div class="drop-zone" id="svgDrop">Drop SVG, PNG, JPEG, WebP or GIF files here, or click to upload</div>
      ${lib.length ? '<div class="svg-grid">' + lib.map(l => `<div class="svg-card${MB.svgPlace.svgId === l.id && MB.tools.current === 'svg' ? ' active' : ''}" data-id="${l.id}" title="Click to place on the map"><button class="del" title="Remove from library" aria-label="Remove from library">${MB.ICON.trash}</button><img src="${l.dataUrl}" alt=""><div class="name">${esc(l.name)}</div></div>`).join('') + '</div>'
        : '<p class="note">Upload an image, then click it to place it.</p>'}
      <div class="section" style="margin-top:16px"><h3>Placement defaults</h3>
        <p class="note">Pictures (PNG, JPEG, WebP, GIF) always scale with the map; these sizes are for SVGs.</p>
        <div class="row"><label>Sizing</label><div class="seg small"><button data-mode="pin"${!isGround ? ' class="active"' : ''} title="Same size at every zoom (symbols)">Fixed pixels</button><button data-mode="ground"${isGround ? ' class="active"' : ''} title="Real-world size on the ground (site plans)">Scale with map</button></div></div>
        <div class="row"><label>Width</label><input type="number" id="svgDefWidth" min="1" step="any" value="${isGround ? +MB.fromMeters(d.widthM).toFixed(2) : d.widthPx}"><span class="unit">${isGround ? MB.lengthUnitLabel() : 'px'}</span></div>
        ${isGround ? '' : `<div class="row" title="A symbol's own angle; an image laid on the ground starts square with the map"><label>Rotation</label><input type="range" id="svgDefRot" min="0" max="359" value="${MB.normAngle(d.rotation)}"><span class="val" id="svgDefRotVal">${MB.normAngle(d.rotation)}°</span></div>`}
        <div class="row"><label>Opacity</label><input type="range" id="svgDefOp" min="0" max="1" step="0.05" value="${d.opacity}"><span class="val" id="svgDefOpVal">${Math.round(d.opacity * 100)}%</span></div>
      </div>`;
    const upload = () => $('#svgUpload').click();
    $('[data-act="upload"]', panel).addEventListener('click', upload);
    const drop = $('#svgDrop', panel);
    drop.addEventListener('click', upload);
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); MB.addImageFiles(e.dataTransfer.files); });
    $$('.svg-card', panel).forEach(card => {
      card.addEventListener('click', e => {
        if (e.target.closest('.del')) { MB.removeSvg(card.dataset.id); return; }
        MB.svgPlace.svgId = card.dataset.id;
        if (MB.tools.current !== 'svg') MB.tools.set('svg'); else MB.emit('tool', 'svg');
      });
    });
    $$('[data-mode]', panel).forEach(b => b.addEventListener('click', () => { d.mode = b.dataset.mode; MB.ui.renderSvgPanel(); }));
    $('#svgDefWidth', panel).addEventListener('change', e => { const v = +e.target.value; if (v > 0) { if (isGround) d.widthM = MB.toMeters(v); else d.widthPx = v; } });
    const defRot = $('#svgDefRot', panel); // (no angle to set while new images are laid on the ground)
    if (defRot) defRot.addEventListener('input', e => { d.rotation = MB.normAngle(e.target.value); $('#svgDefRotVal').textContent = d.rotation + '°'; });
    $('#svgDefOp', panel).addEventListener('input', e => { d.opacity = +e.target.value; $('#svgDefOpVal').textContent = Math.round(d.opacity * 100) + '%'; });
  };

  function initSvgUpload() {
    $('#svgUpload').addEventListener('change', e => { MB.addImageFiles(e.target.files).then(ids => { if (ids.length) { MB.svgPlace.svgId = ids[0]; } }); e.target.value = ''; });
    MB.on('svglibrary', () => MB.ui.renderSvgPanel());
    // allow dropping images and project files anywhere on the map
    const mapEl = $('#map');
    mapEl.addEventListener('dragover', e => e.preventDefault());
    mapEl.addEventListener('drop', e => {
      e.preventDefault();
      const files = Array.from(e.dataTransfer.files || []);
      const svgs = files.filter(f => MB.isSvgFile(f) || MB.isRasterFile(f));
      const others = files.filter(f => /\.(geo)?json$/i.test(f.name) || MB.isProjectFileName(f.name));
      const imports = files.filter(f => MB.imports && MB.imports.isImportFile(f)); // KML, KMZ, shapefiles: layers (fileimports.js)
      const zips = files.filter(f => /\.zip$/i.test(f.name)); // a zipped shapefile, KML or GeoJSON, or a zip of map sources
      const maps = files.filter(f => !/\.zip$/i.test(f.name) && MB.mapSources && MB.mapSources.isMapSourceFile(f)); // MOBAC / ATAK map sources
      const mavLogs = files.filter(f => MB.mavLogs && MB.mavLogs.isLogFile(f)); // MAVLink flight logs (.bin, .tlog, .ulg)
      const bfLogs = files.filter(f => MB.betaflight && MB.betaflight.isLogFile(f)); // Betaflight blackbox logs (.bbl, .bfl, .gps.csv)
      // TEMPORARY (js/mapkit/pending.js): a dropped file this build would take in and then draw nothing of is
      // refused out loud, with the reason of its area, instead of disappearing without a word. A project file and a
      // base-map source are not among them: both are ported. (A zip says which it is only once it is sorted, below.)
      const dataWhy = pendingWhy('tab', 'data'), imageWhy = pendingWhy('tool', 'svg');
      if (dataWhy && (imports.length || mavLogs.length || bfLogs.length)) MB.toast(dataWhy);
      else if (imageWhy && svgs.length) MB.toast(imageWhy);
      if (imports.length && !dataWhy) MB.imports.openFiles(imports);
      if (maps.length) MB.mapSources.importFiles(maps);
      if (zips.length) (MB.imports ? MB.imports.sortZips(zips) : Promise.resolve({ geo: [], other: zips })).then(({ geo, other }) => {
        if (geo.length) { if (dataWhy) MB.toast(dataWhy); else MB.imports.openFiles(geo); }
        if (other.length && MB.mapSources) MB.mapSources.importFiles(other);
      });
      if (mavLogs.length && !dataWhy) MB.mavLogs.openFiles(mavLogs);
      if (bfLogs.length && !dataWhy) MB.betaflight.openFiles(bfLogs);
      if (svgs.length && !imageWhy) MB.addImageFiles(svgs).then(ids => { if (ids.length) { MB.svgPlace.svgId = ids[0]; MB.tools.set('svg'); } });
      if (others.length) MB.openFile(others[0]);
    });
  }

  /* ================= places (POI) panel ================= */

  MB.ui.renderPlaces = function () {
    const panel = $('#tab-places');
    panel.innerHTML = `<div class="panel-head"><h3>Points of interest</h3></div>
      <p class="note">Searches OpenStreetMap within the current view.</p>
      <div class="row"><label>Category</label><select id="poiCat"><option value="">— choose —</option>${MB.poiCategories.map((c, i) => `<option value="${i}">${c[0]}</option>`).join('')}</select></div>
      <div class="row"><label>OSM tag</label><input type="text" id="poiTag" placeholder="amenity=cafe, shop=*"></div>
      <div class="row"><label>Name contains</label><input type="text" id="poiName" placeholder="optional"></div>
      <div class="btn-row"><button class="btn primary with-icon" type="button" id="poiSearch">${MB.ICON.search}Search in current view</button><button class="btn ghost with-icon" type="button" id="poiClear">${MB.ICON.sweep}Clear</button></div>
      <div id="poiStatus" class="note" style="margin-top:10px"></div>
      <div id="poiResults"></div>`;
    $('#poiSearch', panel).addEventListener('click', () => MB.ui.runPoiSearch());
    $('#poiClear', panel).addEventListener('click', () => { MB.ui.clearPoiResults(); });
    $('#poiCat', panel).addEventListener('change', () => { $('#poiTag').value = ''; });
    ['#poiTag', '#poiName'].forEach(s => $(s, panel).addEventListener('keydown', e => { if (e.key === 'Enter') MB.ui.runPoiSearch(); }));
  };

  MB.ui.poiLayer = null;
  MB.ui.clearPoiResults = function () {
    if (MB.ui.poiLayer) { MB.map.removeLayer(MB.ui.poiLayer); MB.ui.poiLayer = null; }
    $('#poiResults').innerHTML = ''; $('#poiStatus').textContent = '';
  };

  MB.ui.runPoiSearch = async function (preset) {
    const catSel = $('#poiCat'), tagInp = $('#poiTag'), nameInp = $('#poiName'), status = $('#poiStatus'), out = $('#poiResults');
    let key = null, value = null, name = nameInp.value.trim();
    if (preset) {
      const idx = MB.poiCategories.findIndex(c => c[2].split('|').includes(preset) || c[0].toLowerCase() === preset.toLowerCase());
      if (idx >= 0) catSel.value = String(idx);
      else if (preset.includes('=')) tagInp.value = preset;
      else { nameInp.value = preset; name = preset; }
    }
    const tag = tagInp.value.trim();
    if (tag) { const p = tag.split('='); key = p[0].trim(); value = (p[1] || '*').trim(); }
    else if (catSel.value !== '') { const c = MB.poiCategories[+catSel.value]; key = c[1]; value = c[2]; }
    if (!key && !name) { status.textContent = 'Choose a category, type an OSM tag, or a name.'; return; }
    status.textContent = 'Searching…'; out.innerHTML = '';
    try {
      const pois = await MB.busy.track('poi', 'points of interest', MB.search.findPois(key, value, name, MB.map.viewBounds(), 150));
      MB.ui.showPois(pois);
      status.textContent = pois.length ? `${pois.length} result${pois.length > 1 ? 's' : ''} in view` : 'Nothing found in the current view. Try zooming out or another category.';
    } catch (e) { status.textContent = 'Search failed: ' + e.message; }
  };

  MB.ui.showPois = function (pois) {
    if (MB.ui.poiLayer) MB.map.removeLayer(MB.ui.poiLayer);
    const g = L.featureGroup([]).addTo(MB.map);
    MB.ui.poiLayer = g;
    const center = MB.map.getCenter();
    pois.sort((a, b) => a.latlng.distanceTo(center) - b.latlng.distanceTo(center));
    const out = $('#poiResults');
    const list = document.createElement('div');
    list.className = 'poi-list';
    pois.forEach(p => {
      const cm = L.circleMarker(p.latlng, { radius: 6, color: '#fff', weight: 1.5, fillColor: '#2f80ed', fillOpacity: .9 });
      cm.bindTooltip(esc(p.name), { direction: 'top', className: 'mb-name-tip', offset: [0, -6] });
      cm.on('click', () => addPoi(p));
      cm.addTo(g);
      const item = document.createElement('div');
      item.className = 'poi-item';
      item.innerHTML = `<span class="pname">${esc(p.name)}<div class="pkind">${esc(p.kind)}${p.tags['addr:street'] ? ' · ' + esc((p.tags['addr:housenumber'] || '') + ' ' + p.tags['addr:street']) : ''}</div></span>
        <span class="pdist">${MB.formatDistance(p.latlng.distanceTo(center))}</span>${MB.iconBtn('pinAdd', 'Add as marker to the active layer', '', '', 'Add "' + p.name + '" as a marker to the active layer')}`;
      item.addEventListener('click', e => {
        if (e.target.closest('button')) { addPoi(p); return; } // (the icon inside it is not the click's target)
        MB.map.panTo(p.latlng); cm.openTooltip();
      });
      list.appendChild(item);
    });
    out.innerHTML = '';
    if (pois.length) {
      const all = document.createElement('div');
      all.className = 'btn-row';
      all.innerHTML = `<button class="btn small with-icon wrap" type="button">${MB.ICON.pinAdd}Add all ${pois.length} as markers to "${esc(MB.activeLayer().name)}"</button>`;
      all.querySelector('button').addEventListener('click', () => {
        const added = MB.batch(() => pois.map(p => addPoi(p, true)).filter(Boolean));
        MB.commit('add pois'); MB.ui.clearPoiResults();
        if (!MB.noteAdded(added[0], added.length)) MB.toast(added.length + ' markers added');
      });
      out.appendChild(all);
      out.appendChild(list);
      if (g.getBounds().isValid() && !pois.every(p => onScreen(p.latlng))) MB.map.fitBounds(g.getBounds().pad(0.1));
    }
    function addPoi(p, silent) {
      const f = MB.restoreFeature({ type: 'marker', latlng: [p.latlng.lat, p.latlng.lng], name: p.name, style: MB.newShapeStyle(true) });
      if (f) bindNameTip(f);
      if (!silent) { MB.commit('add poi'); if (!MB.noteAdded(f)) MB.toast('Added "' + p.name + '"'); }
      return f;
    }
  };

  /* ================= settings panel ================= */

  // Segmented controls that are radio groups (role="radiogroup"): one tab stop, the checked option, and the arrow
  // keys move the choice. A group that had the focus before its panel was redrawn gets it back (by its aria-label).
  MB.ui.focusedRadioGroup = root => {
    const g = document.activeElement && document.activeElement.closest('[role="radiogroup"]');
    return g && root.contains(g) ? g.getAttribute('aria-label') : null;
  };
  MB.ui.radios = function (root, refocus) {
    // the root itself can be the group (the rectangle tool's modes), or hold them (the annotation bar)
    const groups = Array.from(root.querySelectorAll('[role="radiogroup"]'));
    if (root.getAttribute && root.getAttribute('role') === 'radiogroup') groups.unshift(root);
    groups.forEach(g => {
      const opts = Array.from(g.querySelectorAll('[role="radio"]:not([disabled])'));
      if (!opts.length) return;
      const checked = opts.find(b => b.getAttribute('aria-checked') === 'true') || opts[0];
      g.querySelectorAll('[role="radio"]').forEach(b => { b.tabIndex = b === checked ? 0 : -1; });
      g.addEventListener('keydown', e => {
        const i = opts.indexOf(document.activeElement), d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (i < 0 || !d) return;
        e.preventDefault();
        const next = opts[(i + d + opts.length) % opts.length];
        next.focus();
        next.click();
      });
      if (refocus && g.getAttribute('aria-label') === refocus) checked.focus();
    });
  };

  MB.ui.renderSettings = function () {
    const panel = $('#tab-settings');
    const s = MB.state;
    const refocus = MB.ui.focusedRadioGroup(panel); // a choice made from the keyboard keeps the focus through the redraw
    panel.innerHTML = `<div class="panel-head"><h3>Settings</h3></div>
      <div class="section"><h3>Units</h3>
        <div class="field"><span class="field-label">Distance and area</span>
          <div class="seg" id="unitsSeg2" role="radiogroup" aria-label="Distance and area units">${[['metric', 'Metric', 'm, km · m², km²'], ['imperial', 'Imperial', 'ft, mi · ft², mi²'], ['nautical', 'Nautical', 'NM (ft or m below 0.1 NM) · ft², mi²']].map(([v, t, tip]) => `<button type="button" role="radio" aria-checked="${s.units === v}" data-units="${v}" title="${tip}"${s.units === v ? ' class="active"' : ''}>${t}</button>`).join('')}</div></div>
        ${s.units === 'nautical' ? `<div class="field"><span class="field-label">Distances under 0.1 NM</span>
          <div class="seg" role="radiogroup" aria-label="Short distances">${[['ft', 'Feet'], ['m', 'Meters']].map(([v, t]) => `<button type="button" role="radio" aria-checked="${(s.shortUnit === 'm' ? 'm' : 'ft') === v}" data-short="${v}"${(s.shortUnit === 'm' ? 'm' : 'ft') === v ? ' class="active"' : ''}>${t}</button>`).join('')}</div></div>` : ''}
        <div class="field"><label class="field-label" for="setCoordFormat">Coordinates</label>
          <select id="setCoordFormat">${[['dd', 'Decimal degrees'], ['dm', 'Degrees and decimal minutes'], ['dms', 'Degrees, minutes, seconds']].map(([v, t]) => `<option value="${v}"${(s.coordFormat || 'dd') === v ? ' selected' : ''}>${t}</option>`).join('')}</select>
          <p class="field-hint">Map center: ${esc(MB.formatLatLng(MB.map.getCenter()))}</p></div>
      </div>
      <div class="section"><h3>Map overlays</h3><div id="overlaySection"></div></div>
      <div class="section"><h3>Terrain</h3><div id="elevationSection"></div></div>
      <div class="section"><h3>Data sources</h3><div id="dataSettingsSection"></div></div>
      <div class="section"><h3>Grid systems</h3><div id="gridSection"></div></div>
      <div class="section"><h3>Offline areas</h3><div id="offlineSection"></div></div>
      <div class="section" id="interfaceSection"><h3>Interface</h3>
        <div class="field"><span class="field-label">Toolbar</span>
          <div class="seg icons" role="radiogroup" aria-label="Toolbar position">${[['left', 'Left side', 'sideLeft'], ['right', 'Right side', 'sideRight']].map(([v, t, i]) => `<button type="button" role="radio" aria-checked="${MB.ui.toolbarSide() === v}" data-tb-side="${v}" title="${t}" aria-label="${t}"${MB.ui.toolbarSide() === v ? ' class="active"' : ''}>${MB.ICON[i]}</button>`).join('')}</div></div>
        <div class="field"><label class="field-label" for="setTipDelay">Tooltip delay</label><select id="setTipDelay">${[0, 500, 1000, 2000, 3000, 5000].map(ms => `<option value="${ms}"${MB.tooltipDelay() === ms ? ' selected' : ''}>${ms === 0 ? 'Immediate' : (ms / 1000) + ' s'}</option>`).join('')}</select></div>
        <div class="field"><label class="field-label" for="setPrefetch">Preload the next ${MB.zoomIcon} level</label><select id="setPrefetch" aria-describedby="setPrefetchHint">${[['off', 'Off (fastest map)'], ['on', 'On, after the map is still']].map(([v, t]) => `<option value="${v}"${((MB.settings && MB.settings.prefetchTiles) === 'on' ? 'on' : 'off') === v ? ' selected' : ''}>${t}</option>`).join('')}</select>
          <p class="field-hint" id="setPrefetchHint">Never on volunteer-run map servers.</p></div>
        <label class="check"><input type="checkbox" id="setTileFade"${MB.settings && MB.settings.tileFade === true ? ' checked' : ''}> Fade in map tiles</label>
        ${clockSettingsHtml()}
      </div>
      <div class="section"><h3>Drawing</h3>
        <label class="check"><input type="checkbox" id="setMeasure"${s.showMeasurements ? ' checked' : ''}> Measurement labels on shapes</label>
        <label class="check"><input type="checkbox" id="setContinue"${s.continueDrawing ? ' checked' : ''}> Keep drawing tool active</label>
        <label class="check"><input type="checkbox" id="setSnap"${s.snapping ? ' checked' : ''}> Snap to other shapes</label>
      </div>
      <div class="section"><h3>Project</h3>
        <div class="info-line" id="saveWhere"></div>
        <div id="desktopFilesBox"></div>
        <div id="cloudBox"></div>
        <div class="btn-row"><button class="btn small with-icon" id="setPersist" hidden><svg class="mi" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>Keep on this device</button><button class="btn small danger with-icon" id="setReset"><svg class="mi" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>Reset project</button></div>
      </div>
`;
    if (MB.data && MB.data.renderOverlays) MB.data.renderOverlays();
    if (MB.elevation && MB.elevation.renderSection) MB.elevation.renderSection();
    if (MB.data && MB.data.renderSettingsSection) MB.data.renderSettingsSection();
    if (MB.grids) MB.grids.renderSection();
    if (MB.offline && MB.offline.renderSection) MB.offline.renderSection();
    $$('#unitsSeg2 button', panel).forEach(b => b.addEventListener('click', () => MB.setUnits(b.dataset.units)));
    MB.ui.radios($('.section', panel), refocus); // Units (Grid systems sets up its own)
    MB.ui.radios($('#interfaceSection', panel), refocus);
    $$('[data-tb-side]', panel).forEach(b => b.addEventListener('click', () => MB.ui.setToolbarSide(b.dataset.tbSide)));
    $$('[data-short]', panel).forEach(b => b.addEventListener('click', () => MB.setShortUnit(b.dataset.short)));
    $('#setCoordFormat', panel).addEventListener('change', e => MB.setCoordFormat(e.target.value));
    $('#setMeasure', panel).addEventListener('change', e => { s.showMeasurements = e.target.checked; MB.refreshAllTooltips(); MB.autosave(); });
    $('#setTipDelay', panel).addEventListener('change', e => { MB.settings.tooltipDelayMs = +e.target.value; MB.saveSettings(); });
    $('#setPrefetch', panel).addEventListener('change', e => { MB.settings.prefetchTiles = e.target.value; MB.saveSettings(); MB.tilePrefetch.lastKey = ''; MB.tilePrefetch.schedule(); });
    $('#setTileFade', panel).addEventListener('change', e => { MB.settings.tileFade = e.target.checked; MB.saveSettings(); MB.applyTileFade(); });
    bindClockSettings(panel);
    $('#setContinue', panel).addEventListener('change', e => { s.continueDrawing = e.target.checked; MB.autosave(); MB.tools.refreshDraw(); });
    $('#setSnap', panel).addEventListener('change', e => { s.snapping = e.target.checked; MB.autosave(); MB.tools.applySnapping(); });
    $('#setReset', panel).addEventListener('click', async () => {
      if (!(await MB.ask('Delete this project (its layers, objects and image library) and its saved copies on this device? Other projects stay.', 'Delete project', 'Cancel', { danger: true }))) return;
      await MB.projects.flush();
      await MB.clearAutosave();
      MB.projects.startFresh();
      MB.toast('Project reset');
    });
    $('#setPersist', panel).addEventListener('click', () => MB.projects.persist(true).then(ok => MB.toast(ok ? 'Kept on this device: the browser will not clear it to free space.' : 'The browser did not agree to keep it. Save important projects to a file.', 4500)));
    MB.ui.renderSaveWhere();
    MB.ui.renderDesktopFiles();
    if (MB.cloudUI) MB.cloudUI.renderSettings();
  };

  // Settings → Interface → the clock on the map (clock.js): on or off, which times, and the zone of the local time.
  // Its choices show only while it is on, and the zone only with local time.
  const CLOCK_MODES = [['local', 'Local', 'Local time'], ['utc', 'UTC', 'UTC only'], ['both', 'Both', 'Local time and UTC']];
  function clockZoneOptions(cur) {
    const dev = MB.clock.deviceZone(), groups = new Map();
    MB.clock.zones().forEach(z => {
      const i = z.indexOf('/'), region = i < 0 ? 'Other' : z.slice(0, i);
      if (!groups.has(region)) groups.set(region, []);
      groups.get(region).push(z);
    });
    if (cur && !MB.clock.zones().includes(cur)) groups.set('Other', (groups.get('Other') || []).concat(cur)); // (a zone this browser does not list)
    const opt = z => `<option value="${esc(z)}"${z === cur ? ' selected' : ''}>${esc(MB.clock.zoneTitle(z.slice(z.indexOf('/') + 1)))}</option>`;
    return `<option value=""${cur ? '' : ' selected'}>This device${dev ? ' (' + esc(MB.clock.zoneTitle(dev)) + ')' : ''}</option>`
      + Array.from(groups, ([region, list]) => `<optgroup label="${esc(region)}">${list.map(opt).join('')}</optgroup>`).join('');
  }
  function clockSettingsHtml() {
    if (!MB.clock) return '';
    const c = MB.clock.config();
    return `<label class="check"><input type="checkbox" id="setClock"${c.show ? ' checked' : ''}> Show the time on the map</label>
        <div class="field" id="clockModeField"${c.show ? '' : ' hidden'}><span class="field-label">Clock</span>
          <div class="seg" role="radiogroup" aria-label="Clock shows">${CLOCK_MODES.map(([v, t, tip]) => `<button type="button" role="radio" aria-checked="${c.mode === v}" data-clock-mode="${v}" title="${tip}"${c.mode === v ? ' class="active"' : ''}>${t}</button>`).join('')}</div></div>
        <div class="field" id="clockZoneField"${c.show && c.mode !== 'utc' ? '' : ' hidden'}><label class="field-label" for="setClockZone">Local time zone</label>
          <select id="setClockZone">${clockZoneOptions(c.zone)}</select></div>`;
  }
  function bindClockSettings(panel) {
    const box = $('#setClock', panel);
    if (!box) return;
    const sync = () => { // the choices as the settings now are (no redraw: the focus stays where it is)
      const c = MB.clock.config();
      $('#clockModeField', panel).hidden = !c.show;
      $('#clockZoneField', panel).hidden = !c.show || c.mode === 'utc';
      $$('[data-clock-mode]', panel).forEach(b => {
        const on = b.dataset.clockMode === c.mode;
        b.setAttribute('aria-checked', on); b.classList.toggle('active', on); b.tabIndex = on ? 0 : -1;
      });
    };
    box.addEventListener('change', () => { MB.clock.set({ show: box.checked }); sync(); });
    $$('[data-clock-mode]', panel).forEach(b => b.addEventListener('click', () => { MB.clock.set({ mode: b.dataset.clockMode }); sync(); }));
    $('#setClockZone', panel).addEventListener('change', e => MB.clock.set({ zone: e.target.value }));
  }

  /* ================= saving status ================= */

  // At the top bar's right, before undo: Saving… / Saved / Not saved, with the details on hover.
  function initSaveStatus() {
    const el = $('#saveStatus');
    const render = st => {
      const at = st.savedAt ? new Date(st.savedAt).toLocaleTimeString() : '';
      const view = {
        idle: ['', ''],
        saving: ['Saving…', 'Saving on this device'],
        saved: ['Saved', `Saved on this device${at ? ' at ' + at : ''} (${st.where})${MB.desktopFiles.file ? '\nFile: ' + MB.desktopFiles.file : ''}${fileNote()}`],
        error: ['Not saved', 'Autosave failed: ' + st.error + '. Save the project to a file.'],
        readonly: ['Not saving', 'This map is open in another tab or window; changes here are not saved.']
      }[st.status] || ['', ''];
      el.textContent = view[0];
      el.title = view[1];
      el.dataset.state = st.status;
      MB.ui.renderSaveWhere();
    };
    MB.on('savestate', render);
    MB.on('desktopfiles', () => { render(MB.projects); MB.ui.renderDesktopFiles(); });
    // Chrome and Edge: the project's file, and a button beside the status when saving to it needs a click
    const BF = MB.browserFiles;
    function fileNote() {
      if (!BF.available || !BF.name) return '';
      return '\nFile: ' + BF.name + ({ saving: '', paused: ' (paused: click "Resume saving to file")', conflict: ' (changed outside GenGIS: not saved to)', denied: ' (the browser did not allow saving to it)' }[BF.state] || '');
    }
    if (BF.available) {
      const resume = document.createElement('button');
      resume.type = 'button'; resume.id = 'fileResume'; resume.className = 'btn small file-resume file-resume-ic'; resume.hidden = true;
      el.insertAdjacentElement('afterend', resume);
      resume.addEventListener('click', () => BF.resume());
      // a file with ▶ (resume saving to it) or ! (changed outside GenGIS); its words beside it, except on a phone
      const fileWith = mark => `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 3h8l4 4v14H6z M14 3v4h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>${mark}</svg>`;
      const PLAY = '<path d="M10 11.5l4.5 2.75L10 17z" fill="currentColor"/>', BANG = '<path d="M12 10.5v3.5M12 16.8v.2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
      // A project kept in the cloud does not need its file to be safe: the reminder stays out of the top bar (Settings
      // → Project still shows the file, with its own resume button); a file changed elsewhere is still said there.
      const cloudKept = () => { const st = MB.cloud && MB.cloud.ready && MB.cloud.status(MB.state.projectId); return !!st && st !== 'signin' && st !== 'error'; }; // (signed out or failing: the file matters again)
      const paint = () => {
        const need = BF.name && (BF.state === 'paused' || BF.state === 'denied' || BF.state === 'conflict') && (BF.state === 'conflict' || !cloudKept());
        resume.hidden = !need;
      };
      MB.on('cloudsync', paint);
      MB.on('project', paint);
      MB.on('browserfiles', () => {
        paint();
        const words = BF.state === 'conflict' ? 'File changed: choose…' : 'Resume saving to file';
        resume.innerHTML = fileWith(BF.state === 'conflict' ? BANG : PLAY) + `<span>${esc(words)}</span>`;
        resume.classList.toggle('warn', BF.state === 'conflict');
        resume.title = BF.state === 'conflict' ? '"' + BF.name + '" was changed outside GenGIS: choose what to do' : 'Resume saving to "' + BF.name + '" (allow saving changes to it again)';
        resume.setAttribute('aria-label', words);
        render(MB.projects); MB.ui.renderDesktopFiles();
      });
    }
    render(MB.projects);
    // the desktop app, Chrome and Edge: Save as, and Save project writes the project's file rather than downloading a copy
    if (MB.desktopFiles.available || BF.available) {
      $$('[data-act="saveas"]').forEach(b => b.classList.remove('hidden'));
      $$('#menu [data-act="save"] span').forEach(s => { s.textContent = 'Save project'; });
    }
  }

  // An explanation behind an "i" (hover, or a tap on a touch screen), as in the Data panel; its box needs .info-line.
  const infoTip = text => `<span class="ds-info" tabindex="0" role="img" aria-label="${esc(text)}">i</span><span class="ds-tip" role="tooltip">${esc(text)}</span>`;
  const fileIcons = {
    file: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 3h8l4 4v14H6z M14 3v4h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    folder: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M3 6h6l2 2h10v11H3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    saveAs: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 4h11l3 3v13H5z M8 4v5h7V4 M8 20v-6h8v6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    choose: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M3 6h6l2 2h10v11H3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 11v6M9 14h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    reveal: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    resume: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M8 5l11 7-11 7z" fill="currentColor"/></svg>',
    unlink: MB.ICON.unlink, // the same drawing the question about a file uses
    ok: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M5 12l5 5 9-10" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    pause: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M8 5v14M16 5v14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    warn: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 3l10 18H2z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 10v5M12 18v.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
  };
  const iconBtn = (attr, key, title) => `<button type="button" class="icon-btn mini" ${attr} title="${esc(title)}" aria-label="${esc(title)}">${fileIcons[key]}</button>`;
  const baseName = p => String(p || '').split(/[\\/]/).pop();

  // Settings -> Project, desktop app: the projects folder and the open project's file. Chrome and Edge: the file
  // this project is saved to, if one was picked. One line each, actions as icons, the explanations behind an "i".
  MB.ui.renderDesktopFiles = function () {
    const box = $('#desktopFilesBox'), F = MB.desktopFiles, B = MB.browserFiles;
    if (!box) return;
    if (!F.available && B.available) {
      const st = { saving: ['ok', 'Saved to it a moment after every change'], paused: ['pause', 'Paused: resume to save to it again'],
        conflict: ['warn', 'Changed outside GenGIS: not saved to'], denied: ['warn', 'The browser did not allow saving to it'] }[B.state];
      const resume = B.name && B.state !== 'saving' ? iconBtn('data-bf="resume"', 'resume', B.state === 'conflict' ? 'The file changed outside GenGIS: choose what to do' : 'Resume saving to this file') : '';
      box.innerHTML = `<div class="desktop-files"><div class="info-line">
          <span class="file-ic">${fileIcons.file}</span>
          <span class="file-name"${B.name ? ` title="${esc(B.name)}"` : ''}>${B.name ? esc(B.name) : '<span class="dim">No file</span>'}</span>
          ${B.name && st ? `<span class="file-state ${esc(B.state)}" title="${esc(st[1])}" role="img" aria-label="${esc(st[1])}">${fileIcons[st[0]]}</span>` : ''}
          ${resume}${iconBtn('data-bf="saveas"', 'saveAs', 'Save as (pick a file to keep this project in)')}${B.name ? iconBtn('data-bf="unlink"', 'unlink', 'Stop saving to this file (the file stays as it is)') : ''}
          ${infoTip('Pick a file with Save as (or open one) and this project is also saved to it, a moment after every change. After the browser restarts it asks once before writing again.')}
        </div></div>`;
      const on = (k, fn) => { const b = box.querySelector('[data-bf="' + k + '"]'); if (b) b.addEventListener('click', fn); };
      on('saveas', () => B.saveAs()); on('resume', () => B.resume()); on('unlink', () => B.unlink());
      return;
    }
    if (!F.available) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="desktop-files">
        <div class="info-line"><span class="file-ic">${fileIcons.folder}</span><span class="path" title="${esc(F.folder || '')}">${esc(F.folder || '…')}</span>
          ${iconBtn('data-df="folder"', 'choose', 'Change the projects folder…')}${iconBtn('data-df="show"', 'reveal', 'Show in folder')}</div>
        <div class="info-line"><span class="file-ic">${fileIcons.file}</span><span class="file-name"${F.file ? ` title="${esc(F.file)}"` : ''}>${F.file ? esc(baseName(F.file)) : '<span class="dim">No file yet</span>'}</span>
          ${iconBtn('data-df="saveas"', 'saveAs', 'Save as')}${infoTip('Each named project is also kept as a file in this folder, saved a moment after every change. An untitled map gets one once it is named or saved.')}</div>
      </div>`;
    box.querySelector('[data-df="folder"]').addEventListener('click', () => F.chooseFolder());
    box.querySelector('[data-df="show"]').addEventListener('click', () => F.reveal());
    box.querySelector('[data-df="saveas"]').addEventListener('click', () => F.saveAs());
  };

  // Settings → Project: where projects are kept and whether the browser may clear them.
  MB.ui.renderSaveWhere = function () {
    const p = MB.projects, note = $('#saveWhere'), btn = $('#setPersist');
    if (!note) return;
    const kept = p.persisted === true ? ' The browser will not clear them to free space.'
      : (p.persisted === false ? ' The browser may clear them if the device runs low on space: save important projects to a file, or keep them on this device.' : '');
    const html = `<span class="note">Saved on this device as you work.</span>${infoTip('Projects are saved automatically on this device as you work; reopen them from Project → Recent projects.' + kept)}`;
    if (note._html !== html) { note.innerHTML = html; note._html = html; } // a rebuild would close an open tip
    if (btn) btn.hidden = p.persisted !== false;
  };

  /* ================= scale + status controls ================= */

  MB.ui.setupScale = function () {
    if (!MB.scaleControl) MB.scaleControl = new MB.TwoBlockScale({ position: 'bottomright', maxWidth: 200 }).addTo(MB.map);
    MB.scaleControl.update();
  };

  function initStatus() {
    const Status = L.Control.extend({
      onAdd() {
        const div = L.DomUtil.create('div', 'mb-status');
        div.textContent = '—';
        this._div = div;
        return div;
      }
    });
    const ctl = new Status({ position: 'bottomleft' }).addTo(MB.map);
    MB.statusControl = ctl;
    // the zoom level after a magnifier, not the word; the elevation after a mountain, beside the point it belongs to
    ctl._div.innerHTML = '<span class="coords"></span><span class="elev" hidden>' + MB.ICON.mountain + '<span class="sr-only">Elevation </span><span></span></span>'
      + '<span class="zoom"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/></svg><span class="sr-only">Zoom </span><span></span></span>';
    const coords = ctl._div.querySelector('.coords'), zoom = ctl._div.querySelector('.zoom'), zoomText = zoom.lastChild;
    const elev = ctl._div.querySelector('.elev'), elevText = elev.lastChild;
    const TERRAIN = ' A terrain model: expect errors of several meters, and more on steep ground and summits;'
      + ' forests and buildings can read high.';
    let last = null, elevShown = ''; // the point the line is showing, and what the elevation says about it now

    // The height of the ground at the point beside it. Read anew for that point on every pointer move and on every
    // 'elevation' event: a tile arriving only says "ask again", so what is shown always belongs to these coordinates.
    const renderElev = p => {
      const E = MB.elevation;
      // Presenter mode hides the whole status line (app.css), so there is nothing to look up for it either.
      const hide = !p || !E || !E.config().on || !!(MB.presenter && MB.presenter.active);
      if (hide) {
        if (E && E.pause) E.pause(); // and let go of whatever was being waited for
        if (!elev.hidden) { elev.hidden = true; elevText.textContent = ''; elev.title = ''; elevShown = ''; }
        return;
      }
      elev.hidden = false;
      // The zoom the app counts in (256 px tiles), which is what the module expects.
      const r = E.read(p.lat, p.lng, MB.map.getZoom());
      let text = '—', title = E.reasonText(r.reason);
      if (r.state === 'loading') { text = '…'; title = ''; }
      else if (r.state === 'value') {
        text = E.format(r.m, MB.state.units, r.approx);
        title = 'Elevation above sea level, from ' + E.source().name + '.' + TERRAIN
          + (r.approx ? ' Zoomed out, this is an average; zoom in for full detail.' : '');
      }
      if (elevShown === text + '\n' + title) return; // written only when it changed
      elevShown = text + '\n' + title;
      elevText.textContent = text;
      elev.title = title;
    };
    const upd = ll => {
      const z = MB.formatZoom(MB.map.getZoom());
      const p = ll || MB.map.getCenter(), g = MB.mgrs && MB.mgrs.on ? MB.mgrs.forward(p.lat, p.lng, 5) : null; // with the MGRS grid shown
      coords.textContent = MB.formatLatLng(p) + (g ? '  ·  ' + g.text : '');
      if (zoomText.textContent !== z) { zoomText.textContent = z; zoom.title = 'Zoom ' + z; } // (screen readers: the hidden "Zoom ")
      last = p;
      renderElev(p);
    };
    let at = null, frame = 0;
    MB.map.on('mousemove', e => { at = e.latlng; if (!frame) frame = requestAnimationFrame(() => { frame = 0; upd(at); }); }); // one write per frame
    MB.map.on('moveend zoomend', () => upd());
    MB.on('project', () => upd());
    MB.on('mgrs', () => upd());
    MB.on('units', () => upd()); // the coordinate format, and meters or feet
    MB.on('elevation', () => renderElev(last)); // a tile arrived, or the setting changed
    MB.on('presenter', () => renderElev(last)); // presenting hides the line: stop looking tiles up for it at once
    upd();
  }

  /* ================= keyboard ================= */

  function initKeys() {
    // What covers the map: a dialog showing (one hidden has no boxes) or presenter mode. The app's own shortcuts do
    // not act behind it: a dialog's keys reach it through its own listener, and focus dropped inside one (a list drawn
    // anew) must not leave Delete, f or Ctrl+Z working on the map underneath.
    const covered = () => !!((MB.presenter && MB.presenter.active) || $$('.modal:not(.hidden)').some(m => m.getClientRects().length));
    document.addEventListener('keydown', e => {
      const t = e.target;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      // desktop app: Ctrl+F goes to the search (a browser keeps it for finding in the page), unless a dialog or
      // presenter mode covers it
      if (document.documentElement.dataset.titlebar && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (!covered()) MB.ui.focusSearch();
        return;
      }
      if (e.key === 'Escape') {
        if (MB.contextMenu && MB.contextMenu.isOpen()) { MB.contextMenu.hide(); return; }
        if (MB.presenter && MB.presenter.active) { MB.presenter.exit(); return; }
        if (typing) { t.blur(); return; }
        // a dialog is up and focus has dropped outside it (a list drawn anew): Escape closes the top-most one, as its
        // own ✕ and the Android back button do, rather than acting on the map behind it
        // (preventDefault: the press is answered here, so a dialog with an Escape listener of its own on the document
        //  — Recent projects — leaves it alone and two dialogs never close at once)
        if (covered()) { e.preventDefault(); const top = $$('.modal:not(.hidden)').filter(m => m.getClientRects().length).pop(), x = top && top.querySelector('.modal-x'); if (x) x.click(); return; }
        if (MB.measure.active && MB.measure.pts.length) { MB.measure.cancel(); return; }
        if (MB.tools.current !== 'select') { MB.tools.set('select'); return; }
        if (MB.selected || (MB.multi && MB.multi.size)) { MB.deselect(); return; }
        if (MB.data.picked) { MB.data.pick(null); return; }
        MB.search.clearMarker();
        return;
      }
      if (typing) return;
      if (covered()) return; // a dialog or presenter mode is up: nothing here acts on the map behind it
      // the circle tool: typing a digit starts a radius in its box (the key itself lands there, so it is not taken)
      if (MB.tools.current === 'circle' && !e.ctrlKey && !e.metaKey && !e.altKey && /^[\d.,]$/.test(e.key)) {
        const box = MB.circleRadius.box();
        if (box) { box.focus(); return; }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) MB.redo(); else MB.undo(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); MB.redo(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); MB.saveToFile(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && MB.selectedGroup()) { e.preventDefault(); const c = MB.duplicateLayer(MB.selectedGroup()); if (c) MB.selectGroup(c.id); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && MB.selected) { e.preventDefault(); const n = MB.duplicateFeature(MB.selected.mb.id); if (n) MB.selectFeature(n); return; }
      // Shift+N: the map back to north and flat (the compass button does the same, js/compass.js).
      if (e.shiftKey && e.key.toLowerCase() === 'n' && MB.compass) { e.preventDefault(); MB.compass.faceNorth(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Delete' || e.key === 'Backspace') { if (MB.multi && MB.multi.size > 1) { e.preventDefault(); MB.deleteMulti(); return; } if (MB.selected) { e.preventDefault(); if (MB.isFeatureLocked(MB.selected)) MB.toast('Object is locked'); else MB.removeFeature(MB.selected.mb.id); } return; }
      if (e.key === 'Enter' && MB.measure.active) { MB.measure.finish(); return; }
      if (e.key === '/') { e.preventDefault(); MB.ui.focusSearch(); return; }
      if (e.key.toLowerCase() === 'f') { e.preventDefault(); MB.presenter.enter(); return; }
      if (e.key.toLowerCase() === 'i' && MB.icons) { e.preventDefault(); MB.icons.open(); return; } // the icon picker
      const map = { v: 'select', g: 'move', k: 'scale', m: 'marker', t: 'text', l: 'line', p: 'polygon', r: 'rectangle', c: 'circle', s: 'svg', n: 'annotate', d: 'measure-distance', a: 'measure-area' };
      const tool = map[e.key.toLowerCase()];
      // TEMPORARY (js/mapkit/pending.js): a key whose tool this build has not ported says why and arms nothing, so
      // the tool in hand - and the mode or preset a key would have stepped on the way - stays as it was.
      if (tool && refusePending('tool', tool)) { e.preventDefault(); return; }
      if (tool === 'rectangle' && MB.rectDraw) { e.preventDefault(); MB.rectDraw.key(); return; } // R: the rectangle, and its next mode
      if (tool === 'polygon' && MB.shapes) { e.preventDefault(); MB.shapes.polygonKey(); return; } // P: a plain polygon, whatever preset the button holds
      if (tool) { e.preventDefault(); MB.tools.set(tool); }
    });
  }

  /* ================= what this build cannot do yet =================
   * TEMPORARY, with js/mapkit/pending.js. The map engine is being replaced, and the parts of the app that draw on
   * the map are not ported. Their tools and panels are switched off here, each with the reason on it, so that no
   * control looks available and then does nothing: a build with gaps refuses out loud. Deleted with the lists. */

  const PENDING_UI = [
  ];

  function applyPending() {
    if (!MB.pending) return;
    for (const [area, selectors] of PENDING_UI) {
      if (!MB.pending.has(area)) continue;
      const why = MB.pending.why(area);
      selectors.forEach(sel => $$(sel).forEach(el => {
        el.disabled = true;
        el.title = why;
        el.setAttribute('aria-disabled', 'true');
      }));
    }
  }

  // The one gate every other route to a switched-off control goes through. The buttons above are disabled; the
  // letter keys, the map's right-click menu, the icon picker, a dropped file, an address with ?poi= and MB.tools.set
  // itself ask here. The answer comes off the very table that disables the buttons, so taking an area - or one
  // selector inside an area - off that table opens every route to it at once, which is how the tools of an area are
  // switched back on one at a time.
  //   kind 'tool': a tool by the name MB.tools.set knows it by; the preset shapes are armed from a button of their
  //                own, whatever preset it holds, so they are named here by that button
  //   kind 'tab':  a side panel by its name
  //   kind 'sel':  anything else, by the selector the table names it with (the icon picker: '#iconBtn')
  const PENDING_BTN = new Map([['shape', '#shapeBtn']]);
  function pendingWhy(kind, name) {
    if (!MB.pending) return '';
    const sel = kind === 'tool' ? (PENDING_BTN.get(name) || `[data-tool="${name}"]`)
      : kind === 'tab' ? `[data-tab="${name}"]` : name;
    for (const [area, selectors] of PENDING_UI) {
      if (MB.pending.has(area) && selectors.some(s => s.includes(sel))) return MB.pending.why(area);
    }
    return '';
  }
  // The same answer, said out loud. Whether the route is refused, so the caller can leave everything as it was.
  function refusePending(kind, name) {
    const why = pendingWhy(kind, name);
    if (why) MB.toast(why);
    return !!why;
  }
  MB.pendingWhy = pendingWhy;
  MB.refusePending = refusePending;

  /* ================= init ================= */

  MB.ui.init = function () {
    initTopbar();
    initSaveStatus();
    initSearch();
    initToolbar();
    initTabs();
    initSvgUpload();
    initKeys();
    initStatus();
    if (MB.clock) MB.clock.init(); // (the column places it above the coordinates)
    MB.ui.setupScale();
    fitAll(); // the corners are built: dock the overlays, size the scale bar, fit the toolbar above what is there
    MB.ui.renderLayers();
    MB.ui.renderProps();
    MB.ui.renderSvgPanel();
    MB.ui.renderPlaces();
    MB.ui.renderSettings();
    applyPending(); // after the menus and the panels are built: everything this build cannot do, switched off

    MB.on('layers', () => { MB.ui.renderLayersSoon(); if (MB.selected) MB.ui.renderProps(); });
    MB.on('features', () => MB.ui.renderLayersSoon());
    MB.on('styleclipboard', () => {
      const p = $('#propsBody [data-act="paste-style"]');
      if (MB.selected && p) { p.disabled = !MB.canPasteStyle(MB.selected); p.title = pasteTip(MB.selected); p.setAttribute('aria-label', p.title); }
      else if (MB.multi && MB.multi.size > 1) MB.ui.renderProps(); // the multi panel's Paste style button
    });
    MB.on('datapick', picked => {
      MB.ui.renderProps();
      if (picked && !$('#sidebar').classList.contains('collapsed')) MB.ui.showTab('props'); // a closed panel (the phone's sheet) stays closed
    });
    MB.on('selection', l => {
      if (l && MB.data.picked) MB.data.picked = null; // an object of one's own replaces a data feature in Properties
      // Picked on the map (not in the layer list): show its properties and its row, opening its layer if collapsed.
      const reveal = !quietSelect && !!(l || (MB.multi && MB.multi.size > 1));
      const opened = reveal && l && l.mb && MB.ui.collapsed.delete(l.mb.layerId);
      MB.ui.renderProps();
      if (opened) MB.ui.renderLayers(); else markSelectedRows(); // a pending redraw marks them too
      if (reveal) { MB.ui.showTab('props'); revealRow(l); }
    });
    MB.on('multi-contextmenu', info => MB.menus.multi(info));
    // a selected text that scales with the map: its size slider follows the zoom
    MB.map.on('zoomend', () => { const f = MB.selected; if (f && f.mb.type === 'text' && f.mb.style.textScale === 'map') MB.ui.renderProps(); });
    // the same for a name label that scales with the map: only its size row follows (Properties drawn anew would
    // take the keyboard out of the name and attribute boxes)
    MB.map.on('zoomend', () => {
      const f = MB.selected;
      if (labelSizeSync && f && f.mb && MB.labelTypes.includes(f.mb.type) && MB.getLabel(f).scale === 'map') labelSizeSync();
    });
    // zoom display: the list dims what the zoom hides, the selected object's note says whether it is shown
    MB.on('zoomdisplay', () => MB.ui.renderLayersSoon());
    MB.map.on('zoomend', () => MB.ui.renderZoomNote());
    MB.on('featurechange', l => { if (l === MB.selected) { MB.ui.renderMeasureBox(); if (rotSync) rotSync(); if (sizeSync) sizeSync(); if (textSizeSync) textSizeSync(); } }); // (the knob turned it, a handle resized it: its Rotation and Size rows follow, the panel is not drawn anew)
    MB.on('project', () => { MB.ui.renderSettings(); MB.ui.renderSvgPanel(); $('#basemapSelect').value = MB.state.basemap; });
    // (TEMPORARY, js/mapkit/pending.js: while the Places tab is switched off the address's ?poi= says so and the
    //  panel is left where it is, rather than opening a tab that cannot answer)
    MB.on('poi-request', term => { if (refusePending('tab', 'places')) return; MB.ui.showTab('places'); setTimeout(() => MB.ui.runPoiSearch(term), 800); });
    MB.on('feature-contextmenu', info => MB.menus.feature(info));
    MB.map.on('contextmenu', e => { if (MB.presenter.active) return; MB.menus.map(e); });
    $('#presentBtn').addEventListener('click', () => MB.presenter.enter());
    MB.on('history', () => MB.ui.renderLayersSoon()); // the layer list after any change (color swatches, labels)
  };
})(window.MB);
