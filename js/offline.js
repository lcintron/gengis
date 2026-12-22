/* GenGIS - offline areas: pre-download base-map tiles (and optionally data layers) for a region.
 * Tiles go into the Cache Storage cache "map-builder-offline" which the service worker checks first and never trims.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const esc = MB.escapeHtml;
  const KEY = 'gengis.offline', OLD_KEY = 'map-builder.offline.v1';
  const ADDR = 2, ADDR_KEY = 'gengis.offline.addr'; // which addressing an area was stored under, and the device's marker
  const CACHE = 'map-builder-offline';
  const COMMUNITY = { osm: 3000, hot: 3000, topo: 3000, cyclosm: 3000 }; // per-download caps for volunteer-run tile servers
  const MAX_TILES = 60000;
  const KB_PER_TILE = { esriSat: 40, default: 22 };
  const SLICE = 300; // cache entries the clean-up looks at before it hands the page back
  // An area stored under the old addresses: the Re-download button beside it puts it right (a new record has no flag).
  const STALE_NOTE = '<span class="warn">Download again: the map cannot find these tiles</span>';

  MB.offline = {
    areas: [], job: null,

    init() {
      try { this.areas = JSON.parse(MB.storedItem(KEY, OLD_KEY) || '[]'); } catch (e) { this.areas = []; }
      if (!Array.isArray(this.areas)) this.areas = [];
      // Areas downloaded before the addresses were fixed are put right here, once per device, in the background: a
      // download or a delete waits for it (this.ready), start-up never does and nothing it hits is thrown into it.
      this.ready = this.migrate().catch(e => console.warn('Offline areas: clean-up', e));
    },
    save() { localStorage.setItem(KEY, JSON.stringify(this.areas)); MB.emit('offline'); },

    supported() { return !!(window.caches && location.protocol.startsWith('http')); },

    /* ----- tile math (MB.tileAddress, js/tiles.js: the addresses the map itself asks for) ----- */

    // The addresses an area's tiles are kept under, over its own zoom range. Null when the base map it was
    // downloaded from is gone, or when it is a WMS source that is not the one on screen.
    areaUrls(a) {
      const A = MB.tileAddress, spec = this.areaSpec(a);
      return A.can(spec) ? A.urls(spec, a.bounds, a.zMin, a.zMax) : null;
    },

    // Every address of every one of these areas, each worked out by its own addressing: what a delete or the one-off
    // clean-up must leave alone, whichever base map it belongs to.
    addresses(areas) {
      const out = new Set();
      for (const a of areas) {
        try { const urls = this.areaUrls(a); if (urls) for (const u of urls) out.add(u); } catch (e) { /* a template this app cannot fill: its tiles stay */ }
      }
      return out;
    },

    // What an area's tiles are addressed by, kept with the area itself so that an edit to the provider afterwards
    // cannot make a delete look for the wrong tiles - or leave another area's unprotected. Only for a provider of
    // the user's own: a built-in base map is the app's own definition, which cannot be edited here, and a WMS
    // source's addresses are the map library's own arithmetic, asked of the live layer. The address template keeps
    // its {key} placeholder, so no API key is ever written to storage.
    addressing(key) {
      const A = MB.tileAddress, spec = key && key.startsWith('custom:') ? A.spec(key) : null;
      if (!spec || spec.kind === 'wms' || !A.can(spec)) return null;
      const p = MB.getProvider(key.slice(7));
      const hide = u => (p && p.key ? String(u).split(encodeURIComponent(p.key)).join('{key}') : String(u));
      const options = Object.assign({}, spec.options);
      delete options.attribution; // long, kept with the provider already, and no part of where a tile is
      // The screen density too: a provider with {r} in its address is stored under @2x on a high-density screen, and
      // the same device can report another density later (another monitor), which would move every one of its tiles.
      const out = { kind: spec.kind, url: hide(spec.url), options, retina: A.retina() };
      if (spec.kind === 'blended') out.sublayers = spec.sublayers.map(l => Object.assign({}, l, { url: hide(l.url) }));
      return out;
    },

    // The spec an area's tiles are under: the addressing kept with it, with the API key as the settings have it now;
    // or, where it has none (an area downloaded before the stamp, a built-in base map, a WMS source), the base map
    // as it stands today.
    areaSpec(a) {
      const s = a.spec;
      if (!s) return MB.tileAddress.spec(a.basemap);
      const p = String(a.basemap).startsWith('custom:') && MB.getProvider && MB.getProvider(a.basemap.slice(7));
      const key = encodeURIComponent((p && p.key) || '');
      const fillKey = u => String(u).replace(/\{key\}/g, key);
      const out = { kind: s.kind, url: fillKey(s.url), options: Object.assign({}, s.options), retina: !!s.retina };
      if (s.sublayers) out.sublayers = s.sublayers.map(l => Object.assign({}, l, { url: fillKey(l.url) }));
      return out;
    },

    // A 512 px tile covers four times the ground of a 256 px one, and weighs about four times as much.
    estimateMB(tiles, basemapKey, spec) {
      const kb = (KB_PER_TILE[basemapKey] || KB_PER_TILE.default) * (spec && spec.options.tileSize === 512 ? 4 : 1);
      return tiles * kb / 1024;
    },

    capFor(basemapKey) { return COMMUNITY[basemapKey] || MAX_TILES; },

    /* ----- download ----- */
    async download(opts, onProgress) {
      if (this.job) throw new Error('A download is already running');
      await this.ready; // the one-off clean-up must never meet tiles this download has stored but not yet listed
      const prev = opts.id ? this.areas.find(a => a.id === opts.id) : null; // what a re-download replaces, read before it does
      const bounds = L.latLngBounds(opts.bounds); // (the data layers below are loaded by cells of ground)
      const want = this.areaUrls({ basemap: MB.state.basemap, bounds: MB.tileAddress.box(bounds), zMin: opts.zMin, zMax: opts.zMax });
      if (!want) throw new Error('This base map cannot be saved for offline use');
      const urls = Array.from(want);
      const job = { cancelled: false, done: 0, failed: 0, bytes: 0, total: urls.length, ctrl: new AbortController() };
      this.job = job;
      const cache = await caches.open(CACHE);
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* ignore */ }
      let i = 0;
      const worker = async () => {
        while (i < urls.length && !job.cancelled) {
          const url = urls[i++];
          try {
            const hit = await cache.match(url);
            if (hit) { job.done++; job.bytes += +(hit.headers.get('content-length') || 0); }
            else {
              const res = await fetch(url, { mode: 'cors', signal: job.ctrl.signal });
              if (!res.ok) throw new Error('HTTP ' + res.status);
              const buf = await res.arrayBuffer();
              job.bytes += buf.byteLength;
              const stored = new Response(buf, { headers: { 'Content-Type': res.headers.get('content-type') || 'image/png', 'Content-Length': String(buf.byteLength), 'X-MB-Offline': '1' } });
              await cache.put(url, stored);
              job.done++;
            }
          } catch (e) { if (job.cancelled) break; job.failed++; }
          if (onProgress) onProgress(job);
        }
      };
      const workers = [];
      for (let w = 0; w < 6; w++) workers.push(worker());
      await Promise.all(workers);
      // data layers
      job.dataCells = 0;
      if (opts.includeData && !job.cancelled) {
        for (const ds of MB.data.catalog()) {
          if (!ds.enabled || job.cancelled) continue;
          const seen = new Set();
          for (let z = opts.zMin; z <= opts.zMax; z++) {
            if (z < MB.data.minZoomOf(ds.def)) continue;
            const level = MB.data.levelFor(ds.def, z);
            if (seen.has(level.idx)) continue;
            seen.add(level.idx);
            if (level.whole) { await MB.data.loadCell(ds, { key: 'all', bounds: L.latLngBounds([-90, -180], [90, 180]) }, level); job.dataCells++; continue; }
            const cells = MB.data.cellsFor(bounds, level.cellSize).slice(0, 200);
            for (const cell of cells) { if (job.cancelled) break; await MB.data.loadCell(ds, cell, level); job.dataCells++; if (onProgress) onProgress(job); }
          }
        }
      }
      const box = [[bounds.getSouth(), bounds.getWest()], [bounds.getNorth(), bounds.getEast()]];
      const addressing = this.addressing(MB.state.basemap);
      if (job.cancelled) {
        // No record is made of a cancelled download, so what it had already fetched belongs to no area: it goes,
        // unless a listed area (this one, where it was a re-download) holds that very address. It counts as the
        // running job until that is done, so nothing else reaches into the cache in the middle of it.
        const dropped = { basemap: MB.state.basemap, bounds: box, zMin: opts.zMin, zMax: opts.zMax };
        if (addressing) dropped.spec = addressing;
        try { await this.prune(dropped, this.areas); } catch (e) { console.warn('Offline areas: cancelled download', e); }
        this.job = null;
        return job;
      }
      this.job = null;
      const area = {
        id: opts.id || MB.uid(), name: opts.name || 'Area ' + (this.areas.length + 1), bounds: box,
        zMin: opts.zMin, zMax: opts.zMax, basemap: MB.state.basemap, basemapName: currentBasemapName(), tiles: job.done, failed: job.failed, bytes: job.bytes,
        dataCells: job.dataCells, created: Date.now(), addr: ADDR
      };
      if (addressing) area.spec = addressing; // how to find these very tiles again, whatever becomes of the provider
      this.areas = this.areas.filter(a => a.id !== area.id).concat([area]);
      this.save();
      // A re-download leaves behind exactly what the new record covers: levels or ground the old one had and the new
      // one does not are deleted, unless another area still holds them.
      if (prev) await this.prune(prev, this.areas);
      return job;
    },

    cancel() { if (this.job) { this.job.cancelled = true; this.job.ctrl.abort(); } },

    // Says what it did: "busy" (a download is filling the same cache, so nothing was touched), "gone" (no such
    // area), "deleted", or "kept" (the record went, but its tiles have no address to be deleted by and stay).
    async remove(id) {
      await this.ready; // the one-off clean-up may be at work in the same cache
      if (this.job) return 'busy'; // the download in flight would be recorded as holding tiles this had deleted
      const area = this.areas.find(a => a.id === id);
      if (!area) return 'gone';
      this.areas = this.areas.filter(a => a.id !== id);
      this.save();
      const deleted = await this.prune(area, this.areas);
      // The last area gone, nothing is left to keep: the cache itself goes, so tiles whose address the app can no
      // longer work out cannot be left behind either. (Never while a download is filling it.)
      let emptied = false;
      if (!this.areas.length && !this.job) { try { await caches.delete(CACHE); emptied = true; } catch (e) { /* ignore */ } }
      MB.emit('offline');
      return deleted || emptied ? 'deleted' : 'kept';
    },

    // An area's tiles deleted, unless one of the areas that stay holds the very same address - whatever base map
    // that area is on: one address can belong to two providers, and two providers can be the same tiles at another
    // tile size. Its own addresses are worked out as they were downloaded (areaSpec), from plain data: no layer of
    // the map library's is built for this. False when it has no addresses to go by, so nothing was deleted.
    async prune(area, keepers) {
      const A = MB.tileAddress, spec = this.areaSpec(area);
      if (!A.can(spec)) return false; // its provider is gone, or it is a WMS source that is not on screen
      const keep = this.addresses(keepers);
      const cache = await caches.open(CACHE);
      for (let z = area.zMin; z <= area.zMax; z++) {
        const r = A.range(spec, area.bounds, z);
        if (!r) continue;
        for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
          try {
            for (const u of A.urlsAt(spec, x, y, r.z)) if (!keep.has(u)) await cache.delete(u);
          } catch (e) { /* no address to be had for this tile: leave it */ }
        }
      }
      return true;
    },

    /* ----- areas stored before the addresses were fixed (one run per device) ----- */

    // Flag those areas for downloading again, take the tiles they stored under addresses the map never asks for out
    // of the cache, and say so once. The marker is set last, so a run cut short happens again from the start.
    async migrate() {
      if (!this.supported() || localStorage.getItem(ADDR_KEY) === String(ADDR)) return;
      const specs = new Map(); // a provider is parsed and its key filled in once, however many areas name it
      const specOf = k => { if (!specs.has(k)) specs.set(k, MB.tileAddress.spec(k)); return specs.get(k); };
      let flagged = 0;
      for (const a of this.areas) {
        if (a.addr || a.stale || !misaddressed(specOf(a.basemap))) continue;
        a.stale = true; flagged++;
      }
      if (flagged) this.save();
      await this.cleanStrays(specOf);
      localStorage.setItem(ADDR_KEY, String(ADDR));
      // Said once, and not from behind the start-up splash, which covers a toast. The areas themselves say it too.
      if (flagged) afterSplash().then(() => MB.toast(flagged === 1 ? 'An offline area needs downloading again (Settings, Offline areas)'
        : flagged + ' offline areas need downloading again (Settings, Offline areas)'));
    },

    // The stray tiles: cache entries that look like the addresses of a base map whose addressing the fix changed,
    // and that no listed area covers now. Everything else is left where it is - another provider's tiles, another
    // screen density's, a provider this device no longer has, an address this app cannot work out: an orphan costs
    // disk space, a wrong deletion costs a user their map.
    async cleanStrays(specOf) {
      if (!(await caches.has(CACHE))) return; // nothing was ever downloaded here (and the cache is not made to look)
      if (!this.areas.length) { await caches.delete(CACHE); return; } // no area is listed, so no tile can be kept
      const patterns = [];
      for (const key of basemapKeys()) {
        const p = misaddressed(specOf(key)) && MB.tileAddress.pattern(specOf(key));
        if (p) patterns.push(p);
      }
      if (!patterns.length) return;
      const wanted = this.addresses(this.areas); // every address every listed area holds, by its own addressing
      const cache = await caches.open(CACHE);
      const keys = await cache.keys();
      for (let i = 0; i < keys.length; i++) {
        const url = keys[i].url;
        if (!wanted.has(url) && patterns.some(p => p.test(url))) await cache.delete(url);
        if (i % SLICE === SLICE - 1) await new Promise(r => setTimeout(r)); // tens of thousands of tiles: the page gets its turn back
      }
    },

    async stats() {
      const out = { tiles: 0, bytes: null };
      // Only if there is one: the service worker asks whether that cache exists on every tile the map draws, so an
      // empty one made just to count it would cost a lookup per tile for ever (sw.js, hasOfflineAreas).
      try { if (await caches.has(CACHE)) { const c = await caches.open(CACHE); out.tiles = (await c.keys()).length; } } catch (e) { /* ignore */ }
      try { if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); out.bytes = e.usage; out.quota = e.quota; } } catch (e) { /* ignore */ }
      return out;
    },

    /* ----- UI ----- */
    renderSection() {
      const box = document.getElementById('offlineSection');
      if (!box) return;
      if (!this.supported()) { box.innerHTML = '<p class="note">Offline areas need the app to be served over http(s) (not opened as a file).</p>'; return; }
      const list = this.areas.slice().sort((a, b) => b.created - a.created);
      box.innerHTML = `<div class="btn-row" style="margin:0 0 8px"><button class="btn small primary with-icon" data-act="new" title="Download the current view for offline use">${MB.ICON.download}Download view</button></div>
        ${list.length ? list.map(a => `<div class="area-item" data-id="${a.id}">
          <div class="area-head"><span class="aname">${esc(a.name)}</span><span class="badge">${esc(a.basemapName || a.basemap)}</span>${MB.iconBtn('goto', 'Go to', 'data-act="goto"', '', 'Go to ' + a.name)}${MB.iconBtn('download', 'Re-download', 'data-act="refresh"', '', 'Re-download ' + a.name)}${MB.iconBtn('trash', 'Delete', 'data-act="delete"', 'danger', 'Delete ' + a.name)}</div>
          <div class="note">${MB.zoomIcon}${a.zMin}–${a.zMax} · ${a.stale ? STALE_NOTE : `${a.tiles.toLocaleString()} tiles · ${(a.bytes / 1048576).toFixed(1)} MB${a.dataCells ? ' · ' + a.dataCells + ' data cells' : ''}${a.failed ? ' · <span class="warn">' + a.failed + ' failed</span>' : ''}`} · ${new Date(a.created).toLocaleDateString()}</div>
        </div>`).join('') : '<p class="note">Map tiles for a region, usable offline.</p>'}
        <div id="offlineStats" class="note" style="margin-top:6px"></div>`;
      box.querySelector('[data-act="new"]').addEventListener('click', () => this.openDialog());
      box.querySelectorAll('.area-item').forEach(item => {
        const a = this.areas.find(x => x.id === item.dataset.id);
        item.addEventListener('click', async e => {
          const btn = e.target.closest('[data-act]'), act = btn && btn.dataset.act; // (the click may land on its icon)
          if (act === 'goto') MB.map.fitBounds(a.bounds);
          else if (act === 'delete') {
            if (await MB.ask('Delete offline area "' + a.name + '" and its cached tiles?', 'Delete', 'Cancel', { danger: true })) {
              const how = await this.remove(a.id); // what it says is what happened: a download in flight stops a delete
              MB.toast(how === 'busy' ? 'A download is running: delete this area once it is done'
                : how === 'kept' ? 'Offline area deleted; its tiles could not be found' : 'Offline area deleted');
            }
          }
          else if (act === 'refresh') { if (MB.state.basemap !== a.basemap) MB.setBasemap(a.basemap); MB.map.fitBounds(a.bounds); setTimeout(() => this.openDialog(a), 400); }
        });
      });
      this.stats().then(st => { const el = document.getElementById('offlineStats'); if (el) el.textContent = `Offline tile cache: ${st.tiles.toLocaleString()} tiles` + (st.bytes ? ` · app storage ${(st.bytes / 1048576).toFixed(0)} MB` + (st.quota ? ` of ~${(st.quota / 1073741824).toFixed(1)} GB available` : '') : ''); });
    },

    openDialog(existing) {
      const bounds = MB.map.getBounds();
      const bm = MB.state.basemap, cap = this.capFor(bm);
      const community = !!COMMUNITY[bm];
      const zNow = Math.round(MB.map.getZoom());
      const A = MB.tileAddress, spec = A.spec(bm), box = A.box(bounds);
      const maxZ = (spec && spec.options.maxZoom) || 19;
      const anyData = MB.data.catalog().some(ds => ds.enabled);
      const el = document.createElement('div');
      el.className = 'modal';
      el.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="oaTitle">
        ${MB.modalCloseHtml}<h2 id="oaTitle">Download area for offline use</h2>
        <p class="note">Current view, <b>${esc(currentBasemapName())}</b>.${community ? ' Volunteer-run server: capped at ' + cap.toLocaleString() + ' tiles; use a keyed provider for large areas.' : ''}</p>
        <div class="row"><label>Name</label><input type="text" id="oaName" value="${esc(existing ? existing.name : 'Area ' + (this.areas.length + 1))}"></div>
        <div class="row"><label>Min ${MB.zoomIcon}</label><input type="range" id="oaMin" min="${Math.max(2, zNow - 6)}" max="${maxZ}" value="${existing ? existing.zMin : Math.max(2, zNow - 2)}"><span class="val" id="oaMinVal"></span></div>
        <div class="row"><label>Max ${MB.zoomIcon}</label><input type="range" id="oaMax" min="${Math.max(2, zNow - 6)}" max="${maxZ}" value="${existing ? existing.zMax : Math.min(maxZ, zNow + 3)}"><span class="val" id="oaMaxVal"></span></div>
        ${anyData ? '<label class="check"><input type="checkbox" id="oaData" checked> Include enabled data layers</label>' : ''}
        <div class="measure-box" id="oaEstimate"></div>
        <div id="oaProgress" class="hidden"><div class="progress"><div class="bar" id="oaBar"></div></div><div class="note" id="oaStatus"></div></div>
        <div class="row right"><button class="btn ghost with-icon" data-act="close">${MB.ICON.close}Cancel</button><button class="btn primary with-icon" id="oaStart">${MB.ICON.download}Download</button></div>
      </div>`;
      document.body.appendChild(el);
      const $ = s => el.querySelector(s);
      const update = () => {
        let zMin = +$('#oaMin').value, zMax = +$('#oaMax').value;
        if (zMin > zMax) { zMax = zMin; $('#oaMax').value = zMax; $('#oaMax').dispatchEvent(new Event('input')); } // its number box follows (update runs once more, unclamped)
        $('#oaMinVal').textContent = zMin; $('#oaMaxVal').textContent = zMax;
        const tiles = A.can(spec) ? A.count(spec, box, zMin, zMax) : 0; // exactly the addresses the download will store
        const over = tiles > cap;
        $('#oaEstimate').innerHTML = `<div><span>Tiles</span><span>${tiles.toLocaleString()}${over ? ' (over the ' + cap.toLocaleString() + ' cap)' : ''}</span></div><div><span>Estimated size</span><span>~${this.estimateMB(tiles, bm, spec).toFixed(1)} MB</span></div><div><span>Area</span><span>${MB.formatDistance(bounds.getSouthWest().distanceTo(L.latLng(bounds.getSouth(), bounds.getEast())))} × ${MB.formatDistance(bounds.getSouthWest().distanceTo(L.latLng(bounds.getNorth(), bounds.getWest())))}</span></div>`;
        $('#oaStart').disabled = over || tiles === 0;
        return { zMin, zMax, tiles };
      };
      $('#oaMin').addEventListener('input', update); $('#oaMax').addEventListener('input', update);
      update();
      const close = () => { if (this.job) this.cancel(); el.remove(); };
      el.addEventListener('click', e => { if (e.target === el || e.target.closest('[data-act="close"]')) close(); });
      $('#oaStart').addEventListener('click', async () => {
        const { zMin, zMax, tiles } = update();
        $('#oaStart').disabled = true; $('#oaMin').disabled = true; $('#oaMax').disabled = true;
        $('#oaProgress').classList.remove('hidden');
        const t0 = Date.now();
        const includeData = anyData && $('#oaData').checked;
        try {
          const job = await this.download({ id: existing && existing.id, name: $('#oaName').value.trim(), bounds, zMin, zMax, includeData }, j => {
            const pct = Math.round((j.done + j.failed) / j.total * 100);
            $('#oaBar').style.width = pct + '%';
            $('#oaStatus').textContent = `${(j.done + j.failed).toLocaleString()} / ${j.total.toLocaleString()} tiles · ${(j.bytes / 1048576).toFixed(1)} MB` + (j.failed ? ` · ${j.failed} failed` : '') + (j.dataCells ? ` · data cells ${j.dataCells}` : '');
          });
          if (job.cancelled) { MB.toast('Download cancelled'); }
          else { MB.toast(`Offline area saved: ${job.done.toLocaleString()} tiles in ${Math.round((Date.now() - t0) / 1000)} s`); el.remove(); }
        } catch (e) { MB.toast('Download failed: ' + e.message); $('#oaStart').disabled = false; }
        this.renderSection();
      });
    }
  };

  // Whether the addresses this base map's tiles were stored under before the fix (MB.tileAddress, js/tiles.js) are
  // the ones the map asks for. A 512 px provider's tiles were counted on a grid a level too fine and labeled a level
  // too low, so none of its addresses was right; a row counted from the south was flipped against the level on
  // screen instead of the level being addressed, so every level but that one was wrong. A quadkey carries its row in
  // its own digits and was never flipped, so only a template that spells the row out was affected there. A blended
  // source and a WMS one were addressed by the map library itself, and were right.
  function misaddressed(s) {
    if (!s || !s.url || (s.kind !== 'xyz' && s.kind !== 'quadkey')) return false;
    if (s.options.tileSize === 512) return true;
    return /\{ *-y *\}/.test(s.url) || (!!s.options.tms && /\{ *y *\}/.test(s.url));
  }

  // Every base map this device has: the built-in ones and the user's own providers.
  const basemapKeys = () => Object.keys(MB.basemaps).concat(((MB.settings && MB.settings.providers) || []).map(p => 'custom:' + p.id));

  // The start-up splash covers everything a toast could say, so a notice waits for it to go (a few seconds at most).
  async function afterSplash() {
    for (let i = 0; i < 40 && document.getElementById('splash'); i++) await new Promise(r => setTimeout(r, 150));
  }

  function currentBasemapName() {
    const k = MB.state.basemap;
    if (MB.basemaps[k]) return MB.basemaps[k].name;
    const p = k.startsWith('custom:') && MB.getProvider(k.slice(7));
    return p ? p.name : k;
  }
})(window.MB);
