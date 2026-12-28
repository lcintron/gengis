/* GenGIS - offline areas: pre-download base-map tiles (and optionally data layers) for a region.
 * Tiles go into the Cache Storage cache "map-builder-offline" which the service worker checks first and never trims.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const esc = MB.escapeHtml;
  const KEY = 'gengis.offline', OLD_KEY = 'map-builder.offline.v1';
  const ADDR = 2, ADDR_KEY = 'gengis.offline.addr'; // which addressing an area was stored under, and the device's marker
  const ASIDE_KEY = 'gengis.offline.unread'; // a stored list that was no list at all, kept rather than thrown away
  const LOCK = 'gengis.offline', DOWNLOAD_LOCK = 'gengis.offline.download'; // held across every window of the app
  const CACHE = 'map-builder-offline';
  const COMMUNITY = { osm: 3000, hot: 3000, topo: 3000, cyclosm: 3000 }; // per-download caps for volunteer-run tile servers
  const MAX_TILES = 60000;
  const MAX_DATA_CELLS = 200; // of a data layer at one level of detail: each is a request to its service
  const KB_PER_TILE = { esriSat: 40, default: 22 };
  const SLICE = 300; // tiles looked at before the clean-up and a delete hand the page back
  const NAMES = 2000; // addresses named before the same (no cache call of their own: a slice of these is quick)
  // An area that is missing tiles it should hold: the Re-download button beside it puts it right (a new record has
  // no flag). True whether it lost all of them or some.
  const STALE_NOTE = '<span class="warn">Download again: some tiles are missing</span>';

  // Of the data cells over an area with more of them than a download takes, those nearest a place. They are looked for
  // in a box around it that grows until it holds enough: a wide area has hundreds of thousands.
  function nearestCells(bounds, size, middle) {
    const s = bounds.getSouth(), w = bounds.getWest(), n = bounds.getNorth(), e = bounds.getEast();
    const lat = middle ? middle.lat : (s + n) / 2, east = (w + e) / 2;
    const lng = middle ? middle.lng + 360 * Math.round((east - middle.lng) / 360) : east; // (in the bounds' own world)
    const narrow = Math.max(0.1, Math.cos(lat * Math.PI / 180)); // a degree east, in degrees north
    const away = c => { const m = c.bounds.getCenter(); return Math.hypot(m.lat - lat, (m.lng - lng) * narrow); };
    for (let reach = 8 * size; ; reach *= 2) {
      const box = [[Math.max(s, lat - reach), Math.max(w, lng - reach / narrow)], [Math.min(n, lat + reach), Math.min(e, lng + reach / narrow)]];
      const all = box[0][0] === s && box[0][1] === w && box[1][0] === n && box[1][1] === e;
      const cells = MB.data.cellsFor(MB.kit.latLngBounds(box), size, Infinity).map(cell => ({ cell, away: away(cell) })).sort((a, b) => a.away - b.away).slice(0, MAX_DATA_CELLS);
      // (past the reach of the box there may be nearer ones than its corners)
      if (all || (cells.length === MAX_DATA_CELLS && cells[MAX_DATA_CELLS - 1].away <= reach)) return cells.map(c => c.cell);
    }
  }

  MB.offline = {
    areas: [], job: null, listUnread: false, lock: Promise.resolve(), looking: null,

    init() {
      this.read();
      // Areas downloaded before the addresses were fixed are put right here, once per device, in the background: a
      // download or a delete waits for it (the lock), start-up never does and nothing it hits is thrown into it.
      this.ready = this.cleanUp().catch(e => console.warn('Offline areas: clean-up', why(e)));
    },

    // The one-off clean-up, started at every start of the app and over with at once on all but the first after the
    // fix. It is not put in this window's chain: a turn there would be held for as long as it waits for the lock -
    // which, in a window opened while another downloads, is the whole of that download - and a delete asked
    // meanwhile would sit behind it instead of being answered.
    cleanUp() {
      if (!this.supported() || localStorage.getItem(ADDR_KEY) === String(ADDR)) return Promise.resolve(); // nothing to do on this device
      if (!locks()) return this.queue(() => this.migrate()); // the chain is the whole of the mutual exclusion here
      // A turn of this window's is taken now, so whatever the window is asked for next comes after the clean-up
      // rather than in the middle of it. The lock is then asked for without waiting: held here and then, the work
      // is done in this turn; held by another window, the turn is given up and the lock waited for outside the
      // chain, because a turn held while waiting is held for the whole of that window's download and a delete asked
      // meanwhile would sit behind it; refused altogether, the chain is again all there is, so the work is done in
      // this turn as well.
      let later = null;
      return this.chain(async () => {
        let got = false;
        try {
          await navigator.locks.request(LOCK, { ifAvailable: true }, h => { got = !!h; return h ? this.migrate() : undefined; });
        } catch (e) {
          if (got) throw e;
          return this.migrate();
        }
        if (!got) later = held(LOCK, () => this.migrate());
      }).then(() => later);
    },

    // The stored list, read afresh. Another window of the app keeps its own copy and may have written since, so
    // everything that changes the list reads it again first. Anything in it that is not a record of an area is kept
    // aside and written back untouched (save below), never thrown away: a list that cannot be read is not an empty
    // one, and nothing in the cache is ever deleted on its word (listUnread) - those tiles are still being served to
    // the map. A text that is no list at all is put aside under its own key for the same reason.
    read() {
      let raw = null;
      try { raw = MB.storedItem(KEY, OLD_KEY); } catch (e) { raw = null; }
      let list = [];
      this.unread = [];
      this.listUnread = !!localStorage.getItem(ASIDE_KEY); // once a list could not be read here, none is trusted again
      if (raw != null && String(raw) !== '') {
        let text = null;
        try { list = JSON.parse(raw); } catch (e) { text = String(raw); }
        if (!Array.isArray(list)) { text = text === null ? String(raw) : text; list = []; }
        if (text !== null) { try { localStorage.setItem(ASIDE_KEY, text.slice(0, 20000)); } catch (e) { /* ignore */ } this.listUnread = true; }
      }
      this.areas = list.filter(isRecord);
      this.unread = list.filter(a => !isRecord(a));
      if (this.unread.length) this.listUnread = true; // something is there that this cannot read
    },

    // The list as this window has it, with whatever it could not read still in it.
    save() { localStorage.setItem(KEY, JSON.stringify(this.areas.concat(this.unread || []))); MB.emit('offline'); },

    // One at a time, in every window of the app at once. A download, a delete, the prune that follows either, and the
    // one-off clean-up all change the same cache, and none of them may act on what it found there with another of
    // them in between: a download that took a tile for stored while a delete was on its way to it recorded an area
    // that holds almost nothing - and the other window's delete does that just as well as this one's. The browser's
    // own lock carries the turn across windows; the chain below keeps this window's own turns in the order they were
    // asked for (and is the whole of it where there are no locks to be had).
    // The steps inside a turn (prune, dropOld) are never queued again - that would wait for itself.
    queue(fn, signal) { return this.chain(() => held(LOCK, fn, signal)); },

    // A place in this window's own chain, taken the moment it is asked for - before the browser's lock is waited
    // for, so that two things asked for in one turn of the page happen in the order they were asked: a delete and
    // the re-download that follows it must not change places.
    chain(fn) {
      const run = this.lock.then(fn, fn); // (what happened in the turn before is not this turn's business)
      this.lock = run.then(() => {}, () => {});
      return run;
    },

    // Whether a download is filling the cache in another window of the app, which holds a lock of its own for as
    // long as it runs. This window's own is known without asking (this.job), and anything it asks for after a
    // delete is behind that delete in the chain, so only the other windows are the question here.
    async downloadingElsewhere() {
      if (!locks()) return false;
      let free = false;
      try { await navigator.locks.request(DOWNLOAD_LOCK, { ifAvailable: true }, h => { free = !!h; }); } catch (e) { return false; }
      return !free;
    },

    supported() { return !!(window.caches && location.protocol.startsWith('http')); },

    /* ----- tile math (MB.tileAddress, js/tiles.js: the addresses the map itself asks for) ----- */

    // The addresses an area's tiles are kept under, over its own zoom range. Null when the base map it was
    // downloaded from is gone.
    areaUrls(a) {
      const A = MB.tileAddress, spec = this.areaSpec(a);
      return A.can(spec) ? A.urls(spec, a.bounds, a.zMin, a.zMax) : null;
    },

    // Every address of every one of these areas, each worked out by its own addressing and written as Cache Storage
    // itself names it: what a delete or the one-off clean-up must leave alone, whichever base map it belongs to.
    // In slices: at 60,000 tiles an area this is a tenth of a second of work, and nothing may hold the page up.
    async addresses(areas) {
      const out = new Set();
      let n = 0;
      for (const a of areas) {
        try {
          const urls = this.areaUrls(a);
          if (!urls) continue;
          for (const u of urls) {
            const key = asCached(u);
            if (key) out.add(key); // (an address no entry can be named by is never in there to be kept)
            if (++n % NAMES === 0) await pause();
          }
        } catch (e) { /* a template this app cannot fill: its tiles stay */ }
      }
      return out;
    },

    // What an area's tiles are addressed by, kept with the area itself so that an edit to the provider - or to a
    // built-in base map's own options - afterwards cannot make a delete look for the wrong tiles, or leave another
    // area's unprotected. The address is the template as it is written, with its {key} placeholder still in it, and
    // for a built-in base map the key its group gives, by the group's name: no API key is ever stored. A WMS source
    // has no such record: a box of ground is no template, so such an area is addressed by its provider as it stands.
    addressing(key) {
      const A = MB.tileAddress, spec = A.spec(key);
      if (!spec || spec.kind === 'wms' || !A.can(spec)) return null;
      const options = Object.assign({}, spec.options);
      delete options.attribution; // long, kept with the base map already, and no part of where a tile is
      // The screen density too: a provider with {r} in its address is stored under @2x on a high-density screen, and
      // the same device can report another density later (another monitor), which would move every one of its tiles.
      const out = { kind: spec.kind, options, retina: A.retina() };
      // Whether the base map covers a box of ground rather than the world, and which: the map library holds that as
      // an object of its own, so an address template naming {bounds} is filled with "[object Object]", and an area
      // downloaded under such an address has to go on being looked for under it. (The provider's own coverage, not
      // the area's box - and coordinates either way, never anything of a key.)
      if (spec.bounds) out.bounds = spec.bounds.map(c => c.slice());
      if (String(key).startsWith('custom:')) {
        const p = (MB.getProvider && MB.getProvider(key.slice(7))) || {};
        out.url = String(p.url || spec.url); // as the user wrote it: {key} and all
        if (spec.kind === 'blended') {
          const subs = Array.isArray(p.sublayers) ? p.sublayers : [];
          out.sublayers = spec.sublayers.map((l, i) => Object.assign({}, l, { url: String((subs[i] && subs[i].url) || l.url) }));
        }
      } else {
        const def = MB.basemaps[key] || {}, grp = MB.builtinKeyGroups[def.keyGroup];
        const k = def.keyGroup ? MB.builtinKey(def.keyGroup) : '';
        out.url = k && grp ? spec.url.split(grp.param + '=' + encodeURIComponent(k)).join(grp.param + '={key}') : spec.url;
        if (def.keyGroup) out.keyGroup = def.keyGroup; // where to ask for that key again, never the key itself
      }
      return out;
    },

    // The spec an area's tiles are under: the addressing kept with it, with the API key as the settings have it now;
    // or, where it has none (an area downloaded before the stamp, a WMS source), the base map as it stands today.
    areaSpec(a) {
      const s = a.spec;
      if (!s || !s.url) return MB.tileAddress.spec(a.basemap);
      const p = String(a.basemap).startsWith('custom:') && MB.getProvider && MB.getProvider(a.basemap.slice(7));
      const key = encodeURIComponent((p ? p.key : s.keyGroup ? MB.builtinKey(s.keyGroup) : '') || '');
      const fillKey = u => String(u).replace(/\{key\}/g, key);
      const out = { kind: s.kind, url: fillKey(s.url), options: Object.assign({}, s.options), retina: !!s.retina };
      if (Array.isArray(s.bounds)) out.bounds = s.bounds.map(c => (Array.isArray(c) ? c.slice() : c)); // its coverage, as downloaded
      if (s.sublayers) out.sublayers = s.sublayers.map(l => Object.assign({}, l, { url: fillKey(l.url) }));
      return out;
    },

    // A 512 px tile covers four times the ground of a 256 px one, and weighs about four times as much.
    estimateMB(tiles, basemapKey, spec) {
      const kb = (KB_PER_TILE[basemapKey] || KB_PER_TILE.default) * (spec && spec.options.tileSize === 512 ? 4 : 1);
      return tiles * kb / 1024;
    },

    capFor(basemapKey) { return COMMUNITY[basemapKey] || MAX_TILES; },

    // The cells of each enabled data layer that an area holds: for every level of detail its zooms show, those over
    // the area. `cut`: there are more than a download asks a service for, and only those nearest `middle` (the middle
    // of the view; the area's own without one) are taken.
    dataParts(bounds, zMin, zMax, middle) {
      const parts = [];
      MB.data.catalog().filter(ds => ds.enabled).forEach(ds => {
        const seen = new Set();
        for (let z = zMin; z <= zMax; z++) {
          if (z < MB.data.minZoomOf(ds.def)) continue;
          const level = MB.data.levelFor(ds.def, z);
          if (seen.has(level.idx)) continue;
          seen.add(level.idx);
          const cells = level.whole ? [{ key: 'all', bounds: MB.kit.latLngBounds([-90, -180], [90, 180]) }] : MB.data.cellsFor(bounds, level.cellSize, MAX_DATA_CELLS);
          const cut = cells.length > MAX_DATA_CELLS;
          parts.push({ ds, level, cells: cut ? nearestCells(bounds, level.cellSize, middle) : cells, cut });
        }
      });
      return parts;
    },

    /* ----- download ----- */
    // The job is taken here and not inside: from this moment a delete is refused rather than left waiting for a
    // download that may run for minutes, and a second download cannot slip in while this one waits its turn.
    download(opts, onProgress) {
      if (this.job) return Promise.reject(new Error('A download is already running'));
      const job = { cancelled: false, done: 0, failed: 0, bytes: 0, total: 0, ctrl: new AbortController() };
      this.job = job;
      // It waits for a delete, for a prune and for the one-off clean-up, in this window or another: all of them are
      // at work in the same cache. While it runs it holds a lock of its own, which is how a delete in another window
      // knows to refuse rather than wait for it. The job's own signal ends the wait as well as the fetches: canceled
      // before it began, the turn leaves this window's chain there and then - a download that is not going to happen
      // must not keep the next delete waiting for another window's download to end. Nothing of it touched the cache,
      // so there is nothing to clear up either.
      return this.queue(() => held(DOWNLOAD_LOCK, () => this.runDownload(job, opts, onProgress), job.ctrl.signal), job.ctrl.signal)
        .catch(e => {
          if (!(job.cancelled && e && e.name === 'AbortError')) throw e;
          // Nothing of it reached the cache, but a cache left standing empty by an earlier session is still nobody
          // else's to find: it is looked for with the lock alone, outside this window's chain, so that whatever the
          // user asks for next is answered rather than queued behind that look. The look is not waited for here -
          // the lock it needs may be held by another window's download for minutes, and the user is owed the word
          // that their download was canceled now. Its own failure is named rather than thrown into nothing, and the
          // promise is kept (this.looking) for anything that does want to know when it is over.
          this.looking = held(LOCK, () => this.dropEmptyCache())
            .catch(err => console.warn('Offline areas: canceled download', why(err)));
          return job;
        })
        .finally(() => { if (this.job === job) this.job = null; });
    },

    async runDownload(job, opts, onProgress) {
      if (job.cancelled) { await this.dropEmptyCache(); return job; } // canceled while it waited its turn
      job.started = true; // from here it is filling the cache, and a delete is refused rather than queued behind it
      this.read(); // another window may have added or deleted an area while this waited
      const prev = opts.id ? this.areas.find(a => a.id === opts.id) : null; // what a re-download replaces, read before it does
      const bounds = MB.kit.latLngBounds(opts.bounds); // (the data layers below are loaded by cells of ground)
      const box = MB.tileAddress.box(bounds);
      // The base map really on screen, which is the project's own wherever the map can draw it. A base map the map
      // cannot draw is not the one the user is looking at, and storing its tiles would fill the cache with pictures
      // of a map that was never shown (js/store.js, MB.shownBasemap).
      const basemap = MB.shownBasemap();
      const want = this.areaUrls({ basemap, bounds: box, zMin: opts.zMin, zMax: opts.zMax });
      if (!want) throw new Error('This base map cannot be saved for offline use');
      const urls = Array.from(want);
      job.total = urls.length;
      const addressing = this.addressing(basemap);
      // No record is made of a download that was canceled or that stopped on an error, so what it had already
      // fetched belongs to no area: it goes, unless a listed area (this one, where it was a re-download) holds that
      // very address. This is still the running job while that happens.
      const dropped = { basemap, bounds: box, zMin: opts.zMin, zMax: opts.zMax };
      if (addressing) dropped.spec = addressing;
      try {
        return await this.fill(job, opts, onProgress, { urls, bounds, box, prev, addressing, dropped, basemap });
      } catch (e) {
        try { await this.prune(dropped, this.areas); } catch (e2) { console.warn('Offline areas: download that stopped', why(e2)); }
        throw e;
      }
    },

    async fill(job, opts, onProgress, at) {
      const { urls, bounds, box, prev, addressing, dropped, basemap } = at;
      const cache = await caches.open(CACHE);
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* ignore */ }
      let i = 0;
      const worker = async () => {
        while (i < urls.length && !job.cancelled) {
          const url = urls[i++];
          const key = asCached(url);
          // An address no entry can be named by (a user name or a password in it): neither the cache nor the network
          // is asked for it - either would answer with an error carrying the address - and it counts as a failure.
          if (!key) { job.failed++; if (onProgress) onProgress(job); continue; }
          try {
            const hit = await cache.match(key);
            if (hit) { job.done++; job.bytes += +(hit.headers.get('content-length') || 0); }
            else {
              const res = await fetch(url, { mode: 'cors', signal: job.ctrl.signal });
              if (!res.ok) throw new Error('HTTP ' + res.status);
              const buf = await res.arrayBuffer();
              job.bytes += buf.byteLength;
              const stored = new Response(buf, { headers: { 'Content-Type': res.headers.get('content-type') || 'image/png', 'Content-Length': String(buf.byteLength), 'X-MB-Offline': '1' } });
              await cache.put(key, stored); // under the name the cache uses itself, which is what every comparison names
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
        for (const { ds, level, cells } of this.dataParts(bounds, opts.zMin, opts.zMax, opts.middle)) {
          for (const cell of cells) {
            if (job.cancelled || !ds.enabled) break;
            await MB.data.loadCell(ds, cell, level); job.dataCells++;
            if (onProgress) onProgress(job);
          }
        }
      }
      if (job.cancelled) {
        try { await this.prune(dropped, this.areas); await this.dropEmptyCache(); } catch (e) { console.warn('Offline areas: canceled download', why(e)); }
        return job;
      }
      const area = {
        id: opts.id || MB.uid(), name: opts.name || 'Area ' + (this.areas.length + 1), bounds: box,
        zMin: opts.zMin, zMax: opts.zMax, basemap, basemapName: currentBasemapName(), tiles: job.done, failed: job.failed, bytes: job.bytes,
        dataCells: job.dataCells, created: Date.now(), addr: ADDR
      };
      if (addressing) area.spec = addressing; // how to find these very tiles again, whatever becomes of the provider
      this.read(); // again: this download has taken minutes, and another window may have written the list meanwhile
      this.areas = this.areas.filter(a => a.id !== area.id).concat([area]);
      this.save();
      // A re-download leaves behind exactly what the new record covers: levels or ground the old one had and the new
      // one does not are deleted, unless another area still holds them.
      if (prev) await this.prune(prev, this.areas);
      return job;
    },

    cancel() {
      const job = this.job;
      if (!job) return;
      job.cancelled = true;
      job.ctrl.abort();
      // Canceled before it ever began filling the cache - while it waited for its turn, or for a download in another
      // window - there is nothing of it to stop or to clear up, so the job goes now instead of when that turn comes:
      // what the user asks for next is answered rather than refused by a download that is only waiting. The turn
      // itself is still taken and still finds the job canceled (runDownload), so nothing of it is ever written.
      if (!job.started && this.job === job) this.job = null;
    },

    // Says what it did: "busy" (a download is running, so nothing was touched), "onscreen" (a WMS area whose own
    // base map is not the one on screen, which is only ever deleted while it is: see removeNow), "gone" (no such
    // area), "deleted", or "kept" (the record went; not one of its tiles could be found).
    // A delete waits for nothing a download does: one can run for minutes, in this window or in another. This
    // window's own download is answered at once, before anything is awaited, so a delete asked for after a download
    // was asked for is refused rather than left waiting - and so that a delete asked for first keeps its place.
    remove(id) {
      if (this.job) return Promise.resolve('busy');
      return this.chain(async () => {
        if (await this.downloadingElsewhere()) return 'busy';
        return held(LOCK, () => this.removeNow(id));
      });
    },

    async removeNow(id) {
      this.read(); // another window may have changed the list since this one last saw it
      const area = this.areas.find(a => a.id === id);
      if (!area) return 'gone';
      const spec = this.areaSpec(area);
      // A WMS area is only ever deleted while its own base map is the one on screen, as it always has been: its
      // tiles are addressed by the provider as it stands now and by nothing kept with the area (addressing), so the
      // base map being up is the user's own sign that the two still agree. The record stays.
      if (spec && spec.kind === 'wms' && area.basemap !== MB.state.basemap) return 'onscreen';
      this.areas = this.areas.filter(a => a.id !== id);
      this.save();
      // Whatever the cache makes of it, the record is gone and the app says what really happened: an address the
      // cache cannot be asked for (and nothing else about one) never reaches a message or a log.
      let went = { addressed: 0, deleted: 0, kept: 0 };
      try { went = await this.prune(area, this.areas); } catch (e) { console.warn('Offline areas: delete', why(e)); }
      // The last area gone, nothing is left to keep: the cache itself goes, so tiles whose address the app can no
      // longer work out cannot be left behind either. The list is read once more first - another window may have
      // saved an area while this ran, and its tiles would go with it.
      const emptied = await this.dropEmptyCache();
      MB.emit('offline');
      return went.deleted || went.kept || emptied ? 'deleted' : 'kept';
    },

    // With no area listed there is nothing to keep, so the cache itself goes rather than stay behind - empty, or
    // holding tiles nothing can name any more - for the service worker to look in on every tile the map draws
    // (sw.js, hasOfflineAreas). Never on the word of a list this app could not read. Only ever called from inside a
    // turn, so no download of any window is filling the cache while it runs. Says whether it went.
    async dropEmptyCache() {
      this.read();
      if (this.areas.length || this.listUnread) return false;
      try { return await caches.delete(CACHE); } catch (e) { return false; }
    },

    // An area's tiles deleted, unless one of the areas that stay holds the very same address - whatever base map
    // that area is on: one address can belong to two providers, and two providers can be the same tiles at another
    // tile size. Its own addresses are worked out as they were downloaded (areaSpec), from plain data: no layer of
    // the map library's is built for this. Answers how many addresses it had, how many entries it really deleted and
    // how many it left to another area, so a delete can say what happened instead of what it meant to do.
    // Only ever called from inside a queued turn (queue): the cache must not change under it.
    async prune(area, keepers) {
      const A = MB.tileAddress, spec = this.areaSpec(area), out = { addressed: 0, deleted: 0, kept: 0 };
      if (!A.can(spec)) return out; // its provider is gone, so nothing says where its tiles are
      if (!(await caches.has(CACHE))) return out; // nothing was downloaded here (and none is made to look)
      const keep = await this.addresses(keepers);
      const cache = await caches.open(CACHE);
      let n = 0;
      for (let z = area.zMin; z <= area.zMax; z++) {
        const r = A.range(spec, area.bounds, z);
        if (!r) continue;
        for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
          let urls = [];
          try { urls = A.urlsAt(spec, x, y, r.z); } catch (e) { continue; } // no address to be had for this tile: leave it
          for (const u of urls) {
            const key = asCached(u);
            if (!key) continue; // no entry can be named by it, and asking would carry it into an error
            out.addressed++;
            if (keep.has(key)) { out.kept++; continue; }
            if (await cache.delete(key)) out.deleted++;
            if (++n % SLICE === 0) await pause(); // a large area: the page gets its turn back
          }
        }
      }
      return out;
    },

    /* ----- areas stored before the addresses were fixed (one run per device) ----- */

    // Flag every area from before the stamp that is missing tiles it should hold, take out of the cache the tiles
    // those areas stored under addresses the map never asks for, and say so once. The marker is set last, so a run
    // cut short happens again from the start.
    // Nothing here lists the cache: Cache Storage refuses to list one of tens of thousands of entries (a single
    // download may hold 60,000, and the devices with most to clean are the ones that would fail), so every address
    // this works on is one it can name itself - the area's own, as the map asks for them and as the old arithmetic
    // asked for them.
    async migrate() {
      if (!this.supported() || localStorage.getItem(ADDR_KEY) === String(ADDR)) return;
      this.read();
      const done = () => localStorage.setItem(ADDR_KEY, String(ADDR));
      const has = await caches.has(CACHE); // (no cache is made to look in: the service worker asks whether one exists)
      // No area is listed, so no tile in there can be kept - but a list that could not be read is not an empty one.
      if (!this.areas.length) { if (has && !this.listUnread) await caches.delete(CACHE); done(); return; }
      const cache = has ? await caches.open(CACHE) : null;
      let changed = false;
      for (const a of this.areas) {
        if (a.addr || a.stale || !couldBeAffected(this.areaSpec(a))) continue;
        if (await this.missesTiles(cache, a)) { a.stale = true; changed = true; }
      }
      if (changed) this.save();
      if (cache) {
        const keep = await this.addresses(this.areas); // what the listed areas hold now, whatever happens below
        // Every area from before the stamp on such a base map, flagged or not: one that holds everything it should
        // can still have stored tiles elsewhere as well (a row flipped against the level on screen landed on a row
        // of another place), and nothing else will ever come looking for those.
        for (const a of this.areas) if (!a.addr && couldBeAffected(this.areaSpec(a))) await this.dropOld(cache, a, keep);
      }
      done();
      // Said once, and not from behind the start-up splash, which covers a toast. Every flagged area is counted, not
      // only those this run flagged, so a run that was cut short and finished later still says it. The areas
      // themselves say it too (renderSection).
      const flagged = this.areas.filter(a => a.stale).length;
      // Said after the clean-up itself is over, so nothing waits for the splash: a failure of its own is named here
      // in the same words, rather than left to the browser to report whole (an unhandled rejection, stack and all).
      if (flagged) {
        afterSplash().then(() => MB.toast(flagged === 1 ? 'An offline area needs downloading again (Settings, Offline areas)'
          : flagged + ' offline areas need downloading again (Settings, Offline areas)'))
          .catch(e => console.warn('Offline areas: clean-up', why(e)));
      }
    },

    // Whether the cache is missing an address this area should hold. It stops at the first one that is missing: an
    // area stored under the old addresses usually has none of them, and one that is whole has to be read through.
    async missesTiles(cache, area) {
      const urls = this.areaUrls(area);
      if (!urls) return false; // nothing can be worked out for it, so nothing can be said about it
      if (!cache) { for (const u of urls) return !!u; return false; } // no cache at all: it holds nothing it should
      let n = 0;
      try {
        for (const u of urls) {
          const key = asCached(u);
          if (!key) return false; // no entry can be named by it, so nothing can be said about this area
          if (!(await cache.match(key))) return true;
          if (++n % SLICE === 0) await pause();
        }
      } catch (e) { return false; } // an address this app cannot build: leave the area alone
      return false;
    },

    // The tiles this area stored under the addresses the old arithmetic gave (MB.tileAddress.oldUrlsAt), deleted
    // unless a listed area holds that very address. Everything else in the cache is left where it is: an orphan
    // costs disk space, a wrong deletion costs a user their map.
    async dropOld(cache, area, keep) {
      const A = MB.tileAddress, spec = this.areaSpec(area);
      if (!A.can(spec)) return;
      let n = 0;
      for (let z = area.zMin; z <= area.zMax; z++) {
        const r = A.oldRange(spec, area.bounds, z);
        if (!r) continue;
        for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
          let urls = [];
          try { urls = A.oldUrlsAt(spec, x, y, r.z); } catch (e) { continue; }
          for (const u of urls) {
            const key = asCached(u);
            if (!key || keep.has(key)) continue; // (an address no entry can be named by is never asked for)
            await cache.delete(key); // a storage failure stops the run here, and the marker below is never set
            if (++n % SLICE === 0) await pause(); // a large area: the page gets its turn back
          }
        }
      }
    },

    // What the panel says under the list. The tiles are the areas' own counts and not the cache's: Cache Storage
    // refuses to list a cache of tens of thousands of entries, and opening one to count it would make an empty cache
    // where none exists - which the service worker then looks in on every tile the map draws (sw.js,
    // hasOfflineAreas). The storage figure is the browser's own, for all of the app's data.
    async stats() {
      // An area that is missing tiles is left out of the count: what it says it holds is what it was downloaded
      // with, and that is exactly what is not there any more.
      const out = { tiles: this.areas.reduce((n, a) => n + (a.stale ? 0 : Math.max(0, +a.tiles) || 0), 0), bytes: null };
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
                : how === 'onscreen' ? `Show the base map "${a.basemapName || a.basemap}" first: this area's tiles are only deleted while it is on screen`
                  : how === 'kept' ? 'Offline area deleted; its tiles could not be found' : 'Offline area deleted');
            }
          }
          else if (act === 'refresh') { if (MB.state.basemap !== a.basemap) MB.setBasemap(a.basemap); MB.map.fitBounds(a.bounds); setTimeout(() => this.openDialog(a), 400); }
        });
      });
      this.stats().then(st => { const el = document.getElementById('offlineStats'); if (el) el.textContent = `Offline areas: ${st.tiles.toLocaleString()} tiles` + (st.bytes ? ` · app storage ${(st.bytes / 1048576).toFixed(0)} MB` + (st.quota ? ` of ~${(st.quota / 1073741824).toFixed(1)} GB available` : '') : ''); });
    },

    openDialog(existing) {
      // The upright box around what is on screen: tiles and data cells are squares of a north-up grid, so a turned or
      // tilted view is downloaded as the box it fits in - everything the screen shows and the ground around it, never
      // less. (A data layer with too many cells there is stored around the middle of the view, and the estimate names it.)
      const bounds = MB.map.viewBounds(), middle = MB.map.getCenter();
      const bm = MB.shownBasemap(), cap = this.capFor(bm);
      const community = !!COMMUNITY[bm];
      const zNow = Math.round(MB.chosenZoom());
      const A = MB.tileAddress, spec = A.spec(bm), box = A.box(bounds);
      const maxZ = (spec && spec.options.maxZoom) || 19;
      const anyData = MB.data.catalog().some(ds => ds.enabled);
      const el = document.createElement('div');
      el.className = 'modal';
      el.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="oaTitle">
        ${MB.modalCloseHtml}<h2 id="oaTitle">Download area for offline use</h2>
        <p class="note">The area around the view, <b>${esc(currentBasemapName())}</b>.${community ? ' Volunteer-run server: capped at ' + cap.toLocaleString() + ' tiles; use a keyed provider for large areas.' : ''}</p>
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
        const part = anyData && $('#oaData').checked ? Array.from(new Set(this.dataParts(bounds, zMin, zMax, middle).filter(p => p.cut).map(p => p.ds.def.name))) : [];
        $('#oaEstimate').innerHTML = `<div><span>Tiles</span><span>${tiles.toLocaleString()}${over ? ' (over the ' + cap.toLocaleString() + ' cap)' : ''}</span></div><div><span>Estimated size</span><span>~${this.estimateMB(tiles, bm, spec).toFixed(1)} MB</span></div><div><span>Area</span><span>${MB.formatDistance(bounds.getSouthWest().distanceTo(MB.kit.latLng(bounds.getSouth(), bounds.getEast())))} × ${MB.formatDistance(bounds.getSouthWest().distanceTo(MB.kit.latLng(bounds.getNorth(), bounds.getWest())))}</span></div>`
          + (part.length ? `<div><span>Data</span><span class="warn">Stored only around the middle, zoom in for a smaller area: ${esc(part.join(', '))}</span></div>` : '');
        $('#oaStart').disabled = over || tiles === 0;
        return { zMin, zMax, tiles };
      };
      $('#oaMin').addEventListener('input', update); $('#oaMax').addEventListener('input', update);
      if (anyData) $('#oaData').addEventListener('change', update);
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
          const started = this.download({ id: existing && existing.id, name: $('#oaName').value.trim(), bounds, middle, zMin, zMax, includeData }, j => {
            const pct = Math.round((j.done + j.failed) / j.total * 100);
            $('#oaBar').style.width = pct + '%';
            $('#oaStatus').textContent = `${(j.done + j.failed).toLocaleString()} / ${j.total.toLocaleString()} tiles · ${(j.bytes / 1048576).toFixed(1)} MB` + (j.failed ? ` · ${j.failed} failed` : '') + (j.dataCells ? ` · data cells ${j.dataCells}` : '');
          });
          // It may be waiting for a delete or for the one-off clean-up, here or in another window: say so rather
          // than show an empty bar. (After a moment, so a download that starts at once never flashes it.)
          const job = this.job;
          const waiting = setTimeout(() => { if (job && !job.started) $('#oaStatus').textContent = 'Waiting for the last change to the offline areas…'; }, 150);
          const done = await started.finally(() => clearTimeout(waiting));
          if (done.cancelled) { MB.toast('Download canceled'); }
          else { MB.toast(`Offline area saved: ${done.done.toLocaleString()} tiles in ${Math.round((Date.now() - t0) / 1000)} s`); el.remove(); }
        } catch (e) { MB.toast('Download failed: ' + e.message); $('#oaStart').disabled = false; }
        this.renderSection();
      });
    }
  };

  // A record of an area, or something else that found its way into the stored list. Everything below reads the
  // bounds and the zoom range without looking again, so what has none of its own is no record.
  const corner = c => Array.isArray(c) && c.length === 2 && c.every(v => typeof v === 'number' && isFinite(v));
  const isRecord = a => !!a && typeof a === 'object' && typeof a.id === 'string' && typeof a.basemap === 'string' &&
    Array.isArray(a.bounds) && a.bounds.length === 2 && a.bounds.every(corner) &&
    typeof a.zMin === 'number' && isFinite(a.zMin) && typeof a.zMax === 'number' && isFinite(a.zMax);

  // An address as Cache Storage itself names it: the parsed form, with the host in lower case and punycode, the
  // default port dropped, a space written as %20, dot segments resolved - and no fragment, which the cache leaves
  // out of both the name and the match. Every comparison with what is in the cache goes through this on both sides,
  // or one spelling of an address would not find the other's tiles and would delete them as nobody's.
  // It is resolved against the page, as the browser resolves what it fetches: an address with no scheme of its own
  // ("//tiles.example.com/…", "/tiles/…", "tiles/…", and "https:host/…" on an https page) is a real address of a
  // real tile, and naming none of those left such a provider with nothing stored at all.
  // Empty where an address can name no entry at all: a user name or a password in it makes a request impossible, so
  // the cache holds nothing under it and must not be asked for it either - the error would carry the password.
  // (The URL parser and not a request: this runs once per tile of every area, and a request costs several times as
  // much for the same string.)
  const asCached = u => {
    let p;
    try { p = new URL(String(u), location.href); } catch (e) { return ''; }
    if (p.username || p.password) return '';
    p.hash = '';
    return p.href;
  };

  // What an error may be told about: its name, and its message with anything that reads like an address taken out.
  // A message from the cache or the network carries the address it was handed, and an address can hold an API key or
  // a password, which may never reach a log. What counts as one, and nothing else, so that the rest of the message
  // is still worth reading: a scheme and what follows it (or a bare //host/...); a name and password against a host;
  // a host with a path after it, or with a port and then a path - dotted, bracketed by IPv6 number, or one of the
  // names that need no dot; a value under a name a key rides under; and a query of its own with a name=value in it.
  // A decimal, a file name, a position in a stack trace ("offline.js:412:15"), a word that ends in one of those
  // names ("monkey=3"), a question in prose and a ratio are none of those and come through as written.
  // Known limits, all of them shapes no browser writes: a key in plain words ("the key is abc123"), a bearer token
  // after a header name, a session id after a semicolon, an IPv6 zone, a lone "k=KEY" under a name nothing can
  // know, and a query of nothing but a key ("?KEY") - which cannot be told from "see ?help".
  // the names a key or a password rides under, whatever is around them (as js/project.js has them for an address)
  const SECRET = '(?:x[-_]?)?api[-_]?key|auth[-_]?key|map[-_]?key|subscription[-_]?key|key|(?:access|auth|id)[-_]?token|token|auth|authorization|' +
    'signature|sig|(?:client[-_]?)?secret|app[-_]?id|ticket|session(?:[-_]?id)?|pass(?:word|wd)?|pwd';
  const SECRET_VALUE = new RegExp('\\b(?:' + SECRET + ')=\\S*(?:[\\t\\n\\r]\\s*\\S+)*', 'gi'); // (the value may go on after a line break)
  const SAY = 1000; // how much of a message is read at all: a console line is 200 characters, so this is room enough
  const why = e => {
    const name = (e && e.name) || 'Error';
    let said = String((e && e.message) || '');
    if (said.length > SAY) {
      // Cut back to the last space before that, so no rule below reads more than a bounded amount of text whatever
      // the message is, and nothing is cut through the middle: half an address can read as a word, and the password
      // in it with it. One word longer than the whole of that is no message anyone wrote: none of it is shown.
      let end = SAY;
      while (end > 0 && !/[^\S\t\n\r]/.test(said[end - 1])) end -= 1;
      said = end > 0 ? said.slice(0, end) : '<address>';
    }
    const hide = t => t
      .replace(/(\S*:\/\/|\/\/)\S*/g, '<address>')                    // a scheme and what follows it, or //host/...
      .replace(/\bdata:[\w.+-]+\/[^\s,]*,\S*/gi, '<address>')            // a data: address, which carries its own body
      .replace(/[\w.%+-]*:[^\s:@/]*@[\w.-]+\S*/g, '<address>')            // name:password@host (the name may be empty)
      .replace(/\[[0-9a-f:]*:[0-9a-f:]*\](?::\d{1,5})?[/?#]\S*/gi, '<address>') // an address written by IPv6 number
      // a host with something after it: dotted, or one of the hosts that need no dot (a name with a port, localhost).
      // A port is followed by a path or a query; a line and a column after a file name are followed by neither.
      .replace(/\b(?:www\.[\w-]+(?:\.[\w-]+)*\S*|[\w-]+(?:\.[\w-]+)+(?=\/)\S*|[\w-]+(?:\.[\w-]+)+:\d{1,5}(?=[/?#])\S*|localhost(?::\d{1,5})?(?=[/?#])\S*|[\w-]{2,}:\d{1,5}(?=[/?#])\S*)/gi, '<address>')
      .replace(SECRET_VALUE, '<address>')                               // key=..., token=..., with or without a ? or #
      .replace(/\?[\w.%+-]+=\S*/g, '<address>');                        // a query of its own, with a name=value in it
    // An address may be broken over lines, in the middle of a key's name too, and the browser says it as it was given:
    // it is looked for with the breaks taken out as well. (First the values under a name that starts a line, which is
    // no name of its own once it has the line before against it. And what is known by the word it starts with keeps
    // a space there.) The indentation of the next line goes with the break.
    const join = t => t.replace(/[\t\n\r]\s*(?=data:|localhost\b|www\.)/gi, ' ').replace(/[\t\n\r]\s*/g, '');
    const flat = join(said), found = flat === said ? '' : hide(join(said.replace(SECRET_VALUE, '<address>')));
    const text = (found && found !== flat ? found : hide(said)).slice(0, 200).trim();
    return text ? name + ': ' + text : name;
  };

  // A turn handed back to the page, so long work never holds it up.
  const pause = () => new Promise(r => setTimeout(r));

  // The browser's own locks, where it has them: they are held per origin, so every window of the app waits for the
  // same turn. Without them (an older browser) a window only ever waits for itself.
  const locks = () => !!(navigator.locks && navigator.locks.request);
  // Where the lock itself cannot be had - a browser that refuses these names, a context that is not allowed them -
  // the turn falls back to this window's own chain, which is how the app works where there are no locks at all. (A
  // failure of the work itself is not that: it is handed back as it is, and nothing is run twice.)
  // The browser's lock around fn, with the chain as the only mutual exclusion where it cannot be had at all. A
  // signal may be given to give up waiting for it: the request then leaves the browser's queue and this rejects
  // with its AbortError, rather than falling back to doing the work unlocked.
  const held = (name, fn, signal) => {
    if (!locks()) return fn();
    let ran = false;
    const run = () => { ran = true; return fn(); };
    const req = signal ? navigator.locks.request(name, { signal }, run) : navigator.locks.request(name, run);
    return req.catch(e => {
      if (ran) return Promise.reject(e);                       // it ran, and failed on its own account
      if (signal && signal.aborted) return Promise.reject(e);  // the wait was given up on purpose
      return fn();                                             // no lock to be had: the chain is the whole of it
    });
  };

  // Whether the addresses this base map's tiles were stored under before the fix (MB.tileAddress, js/tiles.js) could
  // differ from the ones the map asks for. A 512 px provider's tiles were counted on a grid a level too fine and
  // labeled a level too low, so none of its addresses was right; a row counted from the south was flipped against
  // the level on screen instead of the level being addressed, so every level but that one was wrong. A quadkey
  // carries its row in its own digits and was never flipped, so only a template that spells the row out was affected
  // there. A blended source and a WMS one were addressed by the map library itself - but a blended sublayer that
  // names no zoom range was left out of a download altogether, so such an area is short of tiles as well.
  function misaddressed(s) {
    if (!s || !s.url || (s.kind !== 'xyz' && s.kind !== 'quadkey')) return false;
    if (s.options.tileSize === 512) return true;
    return /\{ *-y *\}/.test(s.url) || (!!s.options.tms && /\{ *y *\}/.test(s.url));
  }
  const couldBeAffected = s => misaddressed(s) ||
    !!(s && s.kind === 'blended' && (s.sublayers || []).some(l => l.minZoom === undefined || l.maxZoom === undefined));

  // The start-up splash covers everything a toast could say, so a notice waits for it to go (a few seconds at most).
  async function afterSplash() {
    for (let i = 0; i < 40 && document.getElementById('splash'); i++) await new Promise(r => setTimeout(r, 150));
  }

  function currentBasemapName() {
    const k = MB.shownBasemap();
    if (MB.basemaps[k]) return MB.basemaps[k].name;
    const p = k.startsWith('custom:') && MB.getProvider(k.slice(7));
    return p ? p.name : k;
  }
})(window.MB);
