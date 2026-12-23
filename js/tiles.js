/* GenGIS - base-map tile addresses, and the preload of the next zoom level of the current view, so zooming in finds
 * its tiles in the browser's cache instead of starting from a blank grid.
 * MB.tileAddress works a tile's address out of a base map as plain data (MB.baseMapSpec, js/store.js). Offline areas
 * (js/offline.js) and the preload below both go through it, so what is stored offline is what the map asks for.
 * The preload is off unless switched on (Settings > Interface): it competes with the tiles on screen for the
 * connection, which made the map slower to fill than it saves. When on it is gentle: it starts only after the map
 * has been still for a while, stops as soon as it moves again, takes the center of the view one level in, and a few
 * at a time. Never on volunteer-run servers (OpenStreetMap and friends), whose usage policies ask for no bulk loading.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const COMMUNITY = ['osm', 'hot', 'topo', 'cyclosm'];
  const MAX_TILES = 24;   // per preload round
  const CONCURRENCY = 2;
  const SETTLE = 1500;    // ms of stillness before a round starts

  /* ---------- a tile's address ---------- */

  // An address template filled in as the map library's own does it: an unknown placeholder is an error, not an empty
  // string, so a provider whose address the app cannot build is never stored under half an address.
  const fill = (template, data) => String(template).replace(/\{ *([\w_ -]+) *\}/g, (m, k) => {
    const v = data[k];
    if (v === undefined) throw new Error('No value provided for variable ' + m);
    return typeof v === 'function' ? v(data) : v;
  });
  // Which server a tile is asked through: the letters of a word ("abc"), or a list (["mt0", "mt1"]), by column + row.
  const pick = (subs, x, y) => { const s = subs && subs.length ? subs : 'abc'; return s[Math.abs(x + y) % s.length]; };
  // A blended source's sublayer names its servers its own way (js/mapsources.js, subUrl): a word split on spaces
  // where that gives more than one name, otherwise by letter - so a padded " abc " is one name there, not three.
  const subParts = v => {
    if (Array.isArray(v)) return v;
    const s = String(v || 'abc'), words = s.split(/\s+/);
    return words.length > 1 ? words : s.split('');
  };
  // The options the map library's tile layer carries before a base map adds any: its own template filling sees these
  // too, so an address template may name one of them ({tileSize}, {minZoom}...). All 25 of them, copied from the
  // vendored library (vendor/leaflet/leaflet.js: the layer's defaults, then the grid layer's, then the tile
  // layer's), and held to it by tests/offline.test.js. One is the device's own, so it is read when a template names
  // it; two have no value there either, and naming one of those is the same error in the library as it is here.
  const LIB_OPTIONS = {
    pane: 'tilePane', attribution: null, bubblingMouseEvents: true,
    tileSize: 256, opacity: 1, updateWhenIdle: () => !!(window.L && L.Browser && L.Browser.mobile), updateWhenZooming: true,
    updateInterval: 200, zIndex: 1, bounds: null, maxNativeZoom: undefined, minNativeZoom: undefined, noWrap: false,
    className: '', keepBuffer: 2,
    minZoom: 0, maxZoom: 18, subdomains: 'abc', errorTileUrl: '', zoomOffset: 0, tms: false, zoomReverse: false,
    detectRetina: false, crossOrigin: false, referrerPolicy: false
  };
  // The whole set a template is filled from, as the library holds it: its own defaults under the base map's, and a
  // word of subdomains split into its letters, which the library's own initialize does ({subdomains} is "a,b,c").
  const merged = s => {
    const o = Object.assign({}, LIB_OPTIONS, s.options);
    if (typeof o.subdomains === 'string') o.subdomains = o.subdomains.split('');
    return o;
  };
  const PLAIN = { options: {} }; // a base map with nothing of its own: its grid is the map's own zoom (oldRange)
  // Whether a blended source's sublayer is drawn at this level, written as js/mapsources.js createTile asks it: a
  // sublayer that names no zoom range (a definition from a project file) is drawn at every level, so it is fetched
  // at every level too.
  const covers = (l, g) => !(g < l.minZoom || g > l.maxZoom);

  // Where a base map's tiles are, and what each one is called, from its spec (MB.baseMapSpec) and plain arithmetic:
  // the very addresses the map asks for. Offline areas are downloaded, found again and deleted by these, and the
  // preload below fetches these, so the two can never name different tiles.
  // A zoom given here is always the map's own zoom - the number the sliders and the status line show. The level an
  // address names is one less where a provider's tiles are 512 px, whose grid is one level coarser (level()).
  MB.tileAddress = {
    // The base map as plain data. A WMS tile's box of ground comes out of the map library's own projection
    // arithmetic, so such a spec carries the live layer to ask - which exists only while that base map is on screen.
    spec(key) {
      const s = MB.baseMapSpec(key);
      if (s && s.kind === 'wms') s.live = (key === MB.state.basemap && MB.baseLayer) || null;
      return s;
    },
    // No spec (a key that is a name of Object's own - "constructor", "toString" - is no base map at all), no address
    // template, or a WMS source that is not the one on screen: nothing can be worked out, so nothing is downloaded,
    // deleted or preloaded. A blended source is addressed by its sublayers alone, so an address of its own is not asked of it.
    can: s => !!s && (s.kind === 'blended' ? !!(s.sublayers && s.sublayers.length) : !!s.url && (s.kind !== 'wms' || !!s.live)),
    retina: () => !!(window.L && L.Browser && L.Browser.retina), // the one question put to the map library
    // Which density a spec's tiles are: this screen's, or the one a spec was stored with (an area keeps its own).
    density(s) { return s && s.retina !== undefined ? !!s.retina : this.retina(); },
    box: b => [[b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]],
    level: (s, z) => z + (s.options.zoomOffset || 0),

    // The tiles of a box of ground [[S, W], [N, E]] at map zoom z: the level they are on, and the first and last
    // column and row of that level. Null below the first level of the world (a 512 px provider at zoom 0).
    range(s, box, z) {
      const g = this.level(s, z);
      if (g < 0) return null;
      const n = Math.pow(2, g);
      const lng2x = lng => Math.floor((lng + 180) / 360 * n);
      const lat2y = lat => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); };
      const clamp = v => Math.max(0, Math.min(n - 1, v));
      return { z: g, x0: clamp(lng2x(box[0][1])), x1: clamp(lng2x(box[1][1])), y0: clamp(lat2y(box[1][0])), y1: clamp(lat2y(box[0][0])) };
    },

    // Every address column x, row y of level g is asked for by: a blended source asks once per sublayer that covers
    // that level (as js/mapsources.js blends them), any other source once.
    urlsAt(s, x, y, g) {
      if (s.kind === 'wms') {
        // A WMS address carries a box of ground, which the map library works out by unprojecting the tile's own
        // corner pixels: it has to be handed a point of the library's (a plain object has no arithmetic on it), and
        // the zoom those pixels are measured at is the map's own, not the level named above.
        const at = L.point(x, y);
        at.z = g - (s.options.zoomOffset || 0);
        return [s.live.getTileUrl(at)];
      }
      const q = MB.mapSources ? MB.mapSources.quadkey(x, y, g) : ''; // Bing's quadkey addresses ({q})
      if (s.kind === 'blended') {
        return s.sublayers.filter(l => covers(l, g))
          .map(l => fill(l.url, { x, y: l.tms ? Math.pow(2, g) - 1 - y : y, z: g, s: pick(subParts(l.subdomains), x, y), q, r: '', key: '' }));
      }
      // "@2x" on any high-density screen (the map requests those tiles there, so an area must hold the same ones).
      // A spec that says which density it was stored at is taken at its word: an area downloaded on one screen is
      // found again on another (js/offline.js, areaSpec).
      const data = { r: this.density(s) ? '@2x' : '', s: pick(s.options.subdomains, x, y), x, y, z: g, q };
      // Rows counted from the south, flipped against the level being addressed and not the one on screen. Only for
      // xyz: a quadkey address holds the row in its digits and is never flipped (js/mapsources.js, QuadKeyTileLayer).
      if (s.kind === 'xyz') {
        const south = Math.pow(2, g) - 1 - y;
        if (s.options.tms) data.y = south;
        data['-y'] = south;
      }
      return [fill(s.url, Object.assign(data, merged(s)))]; // (the options win over the tile's own values, as the library)
    },

    /* ----- the addressing as it was before it was fixed (df84bed), for the one-off clean-up and nothing else ----- */

    // Which tiles the old arithmetic took a box of ground at map zoom z to be: the grid of that zoom itself, whatever
    // the provider's tile size, labeled with the level the provider names - which is where a 512 px provider went
    // wrong. Null below the first level of the world.
    oldRange(s, box, z) {
      const r = this.range(PLAIN, box, z); // PLAIN: no zoom offset, so the grid of the map's own zoom
      const g = this.level(s, z);
      return r && g >= 0 ? { z: g, x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1 } : null;
    },

    // And what it called that tile - one address per row the old flip could have given it. A row counted from the
    // south was flipped against the last row of the level that was *on screen* (2^m - 1, m being that level on this
    // provider's own grid), while the row itself came from the level being addressed: at the zoom the map was
    // looking at that is this level's own last row, and from any other it is another level's. A flip that lands
    // outside this level's rows was a 404 and was never stored; one that lands on a row this level has was answered
    // with a real tile of another place and was stored - which is what a download reaching deeper than the view did
    // to most of the inhabited north (and, for a 512 px provider whose own grid is a level coarser, to the south).
    // So every 2^m - 1 - y this level has a row for is a candidate: the right one, and usually one more.
    // Only a template that spells the row out was moved by the flip at all; a blended source and a WMS one were
    // addressed by the map library itself and were right, so neither has an address of this kind.
    oldUrlsAt(s, x, y, g) {
      if (s.kind !== 'xyz' && s.kind !== 'quadkey') return [];
      const data = { r: this.density(s) ? '@2x' : '', s: pick(s.options.subdomains, x, y), x, y, z: g,
        q: MB.mapSources ? MB.mapSources.quadkey(x, y, g) : '' };
      const last = Math.pow(2, g) - 1;
      const rows = [];
      if (/\{ *-y *\}/.test(s.url) || (s.options.tms && /\{ *y *\}/.test(s.url))) {
        for (let m = 0; m <= g + 1; m++) { const inv = Math.pow(2, m) - 1 - y; if (inv >= 0 && inv <= last) rows.push(inv); }
      }
      if (!rows.length) rows.push(last - y); // the row is no part of this address (or no flip of it is a row here)
      return rows.map(inv => {
        const d = Object.assign({}, data);
        if (s.options.tms) d.y = inv;
        d['-y'] = inv; // (it was given for every kind, quadkey included)
        return fill(s.url, Object.assign(d, merged(s)));
      });
    },

    // Every address of a box of ground, over map zooms zMin to zMax.
    *urls(s, box, zMin, zMax) {
      for (let z = zMin; z <= zMax; z++) {
        const r = this.range(s, box, z);
        if (!r) continue;
        for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) yield* this.urlsAt(s, x, y, r.z);
      }
    },

    // How many addresses that is, without working any of them out.
    count(s, box, zMin, zMax) {
      let n = 0;
      for (let z = zMin; z <= zMax; z++) {
        const r = this.range(s, box, z);
        if (!r) continue;
        const per = s.kind === 'blended' ? s.sublayers.filter(l => covers(l, r.z)).length : 1;
        n += (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) * per;
      }
      return n;
    }
  };

  /* ---------- the next level, preloaded ---------- */

  MB.tilePrefetch = {
    timer: null, running: false, inflight: new Set(), lastKey: '', ctrl: null,

    init() {
      MB.map.on('moveend zoomend', () => this.schedule());
      MB.map.on('movestart zoomstart', () => this.cancel()); // the map moves again: the tiles it needs come first
      MB.on('basemap', () => { this.lastKey = ''; this.schedule(); });
      this.schedule();
    },

    // Only when switched on (an older 'auto' counts as off), and never on the community tile servers.
    enabled() {
      return !!(MB.settings && MB.settings.prefetchTiles === 'on') && !COMMUNITY.includes(MB.state.basemap);
    },

    schedule() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.run(), SETTLE);
    },
    cancel() {
      clearTimeout(this.timer);
      if (this.ctrl) { this.ctrl.abort(); this.ctrl = null; }
      this.lastKey = ''; // the same view, once still again, is preloaded again (what was cut short)
    },

    async run() {
      if (!this.enabled() || this.running || !navigator.onLine) return;
      const A = MB.tileAddress, spec = A.spec(MB.state.basemap);
      if (!A.can(spec)) return; // (a WMS base map off screen has no address to work out)
      const z = Math.round(MB.map.getZoom());
      const maxZ = spec.options.maxZoom || 19;
      const b = MB.map.getBounds().pad(-0.25); // the center half of the view: where a zoom in lands
      const key = MB.state.basemap + '|' + z + '|' + b.toBBoxString();
      if (key === this.lastKey) return;
      this.lastKey = key;
      const urls = [];
      try {
        if (z + 1 <= maxZ) for (const u of A.urls(spec, A.box(b), z + 1, z + 1)) { urls.push(u); if (urls.length >= MAX_TILES) break; }
      } catch (e) { return; }
      this.running = true;
      const ctrl = this.ctrl = new AbortController();
      let i = 0;
      const worker = async () => {
        while (i < urls.length && !ctrl.signal.aborted) {
          const url = urls[i++];
          if (this.inflight.has(url)) continue;
          this.inflight.add(url);
          try {
            // Low priority, into the browser's HTTP cache (the service worker keeps only tiles shown on the map).
            const res = await fetch(url, { mode: 'cors', priority: 'low', signal: AbortSignal.any ? AbortSignal.any([ctrl.signal, AbortSignal.timeout(20000)]) : ctrl.signal });
            if (res && res.body) await res.arrayBuffer();
          } catch (e) { /* ignore */ }
          this.inflight.delete(url);
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      if (this.ctrl === ctrl) this.ctrl = null;
      this.running = false;
    }
  };
})(window.MB);
