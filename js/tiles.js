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
  // too, so an address template may name one of them ({tileSize}, {minZoom}...). Copied from the vendored library
  // (vendor/leaflet/leaflet.js: the grid layer's defaults, then the tile layer's over them), and held to it by
  // tests/offline.test.js. One is the device's own, so it is read when a template names it; two have no value there
  // either, and naming one of those is the same error in the library as it is here.
  const LIB_OPTIONS = {
    tileSize: 256, opacity: 1, updateWhenIdle: () => !!(window.L && L.Browser && L.Browser.mobile), updateWhenZooming: true,
    updateInterval: 200, zIndex: 1, bounds: null, maxNativeZoom: undefined, minNativeZoom: undefined, noWrap: false,
    pane: 'tilePane', className: '', keepBuffer: 2,
    minZoom: 0, maxZoom: 18, subdomains: 'abc', errorTileUrl: '', zoomOffset: 0, tms: false, zoomReverse: false,
    detectRetina: false, crossOrigin: false, referrerPolicy: false
  };
  // Literal text of an address, as a pattern that matches that text and nothing else.
  const quote = t => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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
    // No spec, no address template (a key that is a name of Object's own answers a spec with no url), or a WMS
    // source that is not the one on screen: nothing can be worked out, so nothing is downloaded, deleted or
    // preloaded. A blended source is addressed by its sublayers alone, so an address of its own is not asked of it.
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
      return [fill(s.url, Object.assign(data, LIB_OPTIONS, s.options))]; // (the options win over the tile's own values, as the library)
    },

    // What this base map's addresses look like, as a pattern: its own template with a pattern where a tile's numbers
    // go, and every literal part of it - the host, each path segment, a key, a version - matching exactly. Two
    // providers that differ only by a path segment are never taken for one another. Used to recognize an address
    // already in the offline cache as this base map's (js/offline.js, the one-off clean-up); null where the template
    // cannot be filled in at all. Rows counted from the south reached negative numbers before the fix, so a row may
    // carry a minus sign. Another screen density's "@2x" is another address and is not matched.
    pattern(s) {
      // Only a base map that addresses a tile by one template of its own: a blended source asks per sublayer, and a
      // WMS address is the map library's own box of ground rather than a template.
      if (!s || !s.url || (s.kind !== 'xyz' && s.kind !== 'quadkey')) return null;
      const marks = { x: '\u0000x', y: '\u0000y', '-y': '\u0000y', z: '\u0000z', q: '\u0000q', s: '\u0000s', key: '', r: this.density(s) ? '@2x' : '' };
      let filled;
      try { filled = fill(s.url, Object.assign(marks, LIB_OPTIONS, s.options)); } catch (e) { return null; }
      const subs = s.options.subdomains && s.options.subdomains.length ? s.options.subdomains : 'abc';
      const server = Array.from(subs).map(quote).join('|'); // "abc" by letter, a list by entry, as pick() takes them
      return new RegExp('^' + quote(filled)
        .replace(/\u0000[xyz]/g, '-?\\d{1,10}')
        .replace(/\u0000q/g, '[0-3]{0,24}')
        .replace(/\u0000s/g, '(?:' + server + ')') + '$');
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
