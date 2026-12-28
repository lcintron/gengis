/* GenGIS - base-map tile addresses, and the preload of the next zoom level of the current view, so zooming in finds
 * its tiles in the browser's cache instead of starting from a blank grid.
 * MB.tileAddress works a tile's address out of a base map as plain data (MB.baseMapSpec, js/store.js). Offline areas
 * (js/offline.js) and the preload below both go through it, so what is stored offline is what the map asks for.
 * Nothing of it asks the map library anything: every address, a WMS tile's box of ground included, is this file's own
 * arithmetic, written to give the very addresses the library gives today - an area a user has already downloaded is
 * kept under the address it was fetched with, so an address that changed would lose it.
 * The preload is off unless switched on (Settings > Interface): it competes with the tiles on screen for the
 * connection, which made the map slower to fill than it saves. When on it is gentle: it starts only after the map
 * has been still for a while, stops as soon as it moves again, takes the center of the view one level in, and a few
 * at a time. Never on volunteer-run servers (OpenStreetMap and friends), whose usage policies ask for no bulk loading.
 * MB.keepFirstTiles, last here: the tiles of the very first visit, handed to the service worker to keep.
 *
 * How an address is filled in and a WMS tile's box worked out is adapted from Leaflet 1.9.4 (BSD 2-Clause:
 * js/mapkit/LICENSE-leaflet).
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
  // What this device is, read once as this file loads - as the library the addresses come from read it too
  // (Leaflet 1.9.4: Browser.retina, Browser.mobile, both worked out as that library was parsed). Read again on every address they
  // would be able to disagree with the map: the browser's own zoom, or a window dragged onto a denser screen,
  // changes devicePixelRatio with no reload, and the map would go on drawing the tiles it started with while a
  // download stored the other ones and an area recorded the other density - so nothing stored would be found again
  // until the page was reloaded.
  const RETINA = (window.devicePixelRatio || 1) > 1;  // Browser.retina, as that library had it
  // Browser.mobile: a device that reports a screen orientation, or one whose user agent says so.
  const MOBILE = typeof orientation !== 'undefined' ||
    /mobile/.test(String((typeof navigator !== 'undefined' && navigator.userAgent) || '').toLowerCase());
  // A value the library holds as an object of its own - a box of ground, a projection - which has no text: a
  // template that names one is filled with "[object Object]", and is filled with the same here. Nonsense in an
  // address either way, but it is the nonsense the map really asks for, and an offline area is kept under the
  // address it was fetched with.
  const OPAQUE = {};
  // The options a tile layer carried before a base map added any, in the library these addresses were first built
  // by: its own template filling saw these too, so an address template may name one of them ({tileSize},
  // {minZoom}...). All 25 of them, written out from Leaflet 1.9.4 (the layer's defaults, then the grid layer's,
  // then the tile layer's) and pinned by tests/offline.test.js, because an address an area was downloaded with
  // must stay the address the map asks for. One is the device's own; two have no value there either.
  const LIB_OPTIONS = {
    pane: 'tilePane', attribution: null, bubblingMouseEvents: true,
    tileSize: 256, opacity: 1, updateWhenIdle: MOBILE, updateWhenZooming: true,
    updateInterval: 200, zIndex: 1, bounds: null, maxNativeZoom: undefined, minNativeZoom: undefined, noWrap: false,
    className: '', keepBuffer: 2,
    minZoom: 0, maxZoom: 18, subdomains: 'abc', errorTileUrl: '', zoomOffset: 0, tms: false, zoomReverse: false,
    detectRetina: false, crossOrigin: false, referrerPolicy: false
  };
  // The whole set a template is filled from, as the library holds it on the layer it would draw this base map with:
  // its own defaults under the base map's, the coverage area as the object the library makes of it, and a word of
  // subdomains split into its letters ({subdomains} is "a,b,c") - which the tile layer's own initialize does, but a
  // WMS layer, whose initialize is its own, never does, so there a word stays a word. A WMS layer carries two more
  // options than the rest: whether to send the request in capitals, and the projection it is asked in.
  const merged = (s, wms) => {
    const o = Object.assign({}, LIB_OPTIONS, s.options);
    if (!wms && typeof o.subdomains === 'string') o.subdomains = o.subdomains.split('');
    if (wms) { o.uppercase = false; o.crs = s.crs === 'EPSG:4326' ? OPAQUE : null; }
    if (s.bounds) o.bounds = OPAQUE;
    return o;
  };
  const PLAIN = { options: {} }; // a base map with nothing of its own: its grid is the map's own zoom (oldRange)
  // Whether a blended source's sublayer is drawn at this level, written as js/mapsources.js createTile asks it: a
  // sublayer that names no zoom range (a definition from a project file) is drawn at every level, so it is fetched
  // at every level too.
  const covers = (l, g) => !(g < l.minZoom || g > l.maxZoom);

  /* ---------- a WMS tile's box of ground ---------- */
  // A WMS server is not asked for a tile by its column and row but for a picture of a box of ground, so the address
  // carries that box. It is the tile's own corner pixels read back as ground on the grid the map is drawn on
  // (EPSG:3857, which is the map's own projection), then put into the projection the server is asked in. Written
  // out here to give the very numbers the map library gives, digit for digit: an offline area is found again by the
  // whole address, box included.
  // So every step below is the library's own step in the library's own order, down to which way round a conversion
  // between degrees and radians is written: dividing by pi/180 and multiplying by 180/pi disagree in the last digit
  // for about a quarter of all tiles.
  // The engine has a say in the last digits too, and no code here can take it away: Math.exp, Math.atan, Math.log
  // and Math.sin are not pinned by the language, and V8's became correctly rounded - the nearest double there is -
  // at some version between Chromium 130 and 159, which moved about 13% of web-mercator boxes. An older engine
  // works out a box a few parts in 10^15 away. The addresses are pinned as the correctly rounded ones
  // (tests/fixtures/tiles/wms-engine.json), which any machine can check given four functions worked out to the last
  // digit (tests/exactmath.js, used by tests/offline.test.js).
  const EARTH = 6378137;          // the sphere the web mercator grid is drawn on
  const MAX_LAT = 85.0511287798;  // where that grid stops, north and south
  const RAD = Math.PI / 180;      // degrees to radians, as the projection does it
  const DEG = 180 / Math.PI;      // and radians to degrees, as reading one back does it
  // A pixel of the map's own grid at map zoom z, as a point of ground.
  const asGround = (px, py, z) => {
    const scale = 256 * Math.pow(2, z), a = 0.5 / (Math.PI * EARTH);
    const x = (px / scale - 0.5) / a, y = (py / scale - 0.5) / -a;
    return { lat: (2 * Math.atan(Math.exp(y / EARTH)) - Math.PI / 2) * DEG, lng: x * DEG / EARTH };
  };
  // That point in the projection the box is given in: meters of web mercator, or - for EPSG:4326 - the longitude
  // and latitude themselves.
  const asBoxPoint = (ll, geo) => {
    if (geo) return { x: ll.lng, y: ll.lat };
    const s = Math.sin(Math.max(Math.min(MAX_LAT, ll.lat), -MAX_LAT) * RAD);
    return { x: EARTH * ll.lng * RAD, y: EARTH * Math.log((1 + s) / (1 - s)) / 2 };
  };
  // The box of tile x, y at map zoom z as the request spells it: west, south, east, north - or south, west, north,
  // east from WMS 1.3.0 on when it is asked in EPSG:4326, whose own axis order puts latitude first.
  const wmsBox = (s, x, y, z, geo, v13) => {
    const t = s.options.tileSize || 256;
    const a = asBoxPoint(asGround(x * t, y * t, z), geo), b = asBoxPoint(asGround(x * t + t, y * t + t, z), geo);
    const min = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, max = { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) };
    return (geo && v13 ? [min.y, min.x, max.y, max.x] : [min.x, min.y, max.x, max.y]).join(',');
  };
  // What WMS itself is asked for when a base map says nothing (the map library's own defaults for the request).
  const WMS_DEFAULTS = { service: 'WMS', request: 'GetMap', layers: '', styles: '', format: 'image/jpeg', transparent: false, version: '1.1.1' };
  // The request parameters of a WMS tile, in the order they are sent: those defaults; then everything a base map
  // carries that is no option of the tile layer (js/mapsources.js, isLibOption - which is how a <customWmsMapSource>
  // names its layers, format, version and styles); then the size of the picture asked for; then the extra
  // parameters the provider asks with; and last the projection, named "crs" from WMS 1.3.0 on and "srs" before it.
  // (js/mapsources.js is asked, and not asked whether it is there: with no list of those names every option of the
  // base map would be sent to the server as a request parameter, the credits among them. An address that cannot be
  // built is this module's kind of error, never a half address.)
  const wmsParams = (s, retina) => {
    const p = Object.assign({}, WMS_DEFAULTS);
    for (const k in s.options) if (!MB.mapSources.isLibOption(k)) p[k] = s.options[k];
    const t = s.options.tileSize || 256, px = t * (s.options.detectRetina && retina ? 2 : 1);
    p.width = px;
    p.height = px;
    Object.assign(p, s.params || {});
    p[parseFloat(p.version) >= 1.3 ? 'crs' : 'srs'] = s.crs === 'EPSG:4326' ? 'EPSG:4326' : 'EPSG:3857';
    return p;
  };
  const query = p => Object.keys(p).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(p[k])).join('&');

  // Where a base map's tiles are, and what each one is called, from its spec (MB.baseMapSpec) and plain arithmetic:
  // the very addresses the map asks for. Offline areas are downloaded, found again and deleted by these, and the
  // preload below fetches these, so the two can never name different tiles.
  // A zoom given here is always the map's own zoom - the number the sliders and the status line show. The level an
  // address names is one less where a provider's tiles are 512 px, whose grid is one level coarser (level()).
  MB.tileAddress = {
    // The base map as plain data, and nothing besides: every address below is worked out from this alone, so a base
    // map that is not the one on screen is addressed as readily as the one that is.
    spec: key => MB.baseMapSpec(key),
    // No spec (a key that is a name of Object's own - "constructor", "toString" - is no base map at all) or no
    // address template: nothing can be worked out, so nothing is downloaded, deleted or preloaded. A blended source
    // is addressed by its sublayers alone, so an address of its own is not asked of it.
    can: s => !!s && (s.kind === 'blended' ? !!(s.sublayers && s.sublayers.length) : !!s.url),
    // This screen's pixel density as it was when the app started, which is when the map library read it too
    // (RETINA above): the map and a download have to agree on it for as long as the page is up.
    retina: () => RETINA,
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

    // What a blended source is made of at column x, row y of level g: the address of each of its sublayers that is
    // drawn at this level, bottom first, with the alpha that sublayer is drawn at (<layersAlpha>, 1 where it names
    // none). The blending itself belongs to whatever draws the map (js/mapkit/basemap.js composes them behind the
    // one address the engine is given); this is only where the pictures are and how much of each is seen.
    blendAt(s, x, y, g) {
      if (!s || s.kind !== 'blended') return [];
      const q = MB.mapSources ? MB.mapSources.quadkey(x, y, g) : '';
      const out = [];
      (s.sublayers || []).forEach((l, i) => {
        if (!covers(l, g)) return;
        const a = s.alphas && s.alphas[i];
        out.push({
          url: fill(l.url, { x, y: l.tms ? Math.pow(2, g) - 1 - y : y, z: g, s: pick(subParts(l.subdomains), x, y), q, r: '', key: '' }),
          // Only a number is an alpha. A definition that names none, or names nonsense - a null out of a project
          // file, a word - draws the sublayer as it is, which is what the previous library did with it.
          alpha: typeof a === 'number' && isFinite(a) ? Math.max(0, Math.min(1, a)) : 1
        });
      });
      return out;
    },

    // Every address column x, row y of level g is asked for by: a blended source asks once per sublayer that covers
    // that level (as js/mapsources.js blends them), any other source once.
    urlsAt(s, x, y, g) {
      if (s.kind === 'wms') {
        // The server's own address first (a template like any other), then the request: the parameters, and last the
        // box of ground. The pixels that box is measured from are the map's own zoom, not the level named above.
        const south = Math.pow(2, g) - 1 - y;
        const data = { r: this.retina() ? '@2x' : '', s: pick(s.options.subdomains, x, y), x, y, z: g, '-y': south };
        if (s.options.tms) data.y = south;
        const url = fill(s.url, Object.assign(data, merged(s, true)));
        const p = wmsParams(s, this.retina());
        const geo = s.crs === 'EPSG:4326', v13 = parseFloat(p.version) >= 1.3;
        return [url + (url.includes('?') ? '&' : '?') + query(p) +
          '&bbox=' + wmsBox(s, x, y, g - (s.options.zoomOffset || 0), geo, v13)];
      }
      const q = MB.mapSources ? MB.mapSources.quadkey(x, y, g) : ''; // Bing's quadkey addresses ({q})
      if (s.kind === 'blended') return this.blendAt(s, x, y, g).map(p => p.url);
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
      if (!A.can(spec)) return; // (a base map with no address template: nothing to preload)
      const z = Math.round(MB.chosenZoom());
      const maxZ = spec.options.maxZoom || 19;
      const b = MB.map.flatBounds().pad(-0.25); // the center half of the view as it is flat and north-up: where a zoom in lands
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

  /* ---------- the tiles of the first visit ---------- */

  /* On the very first visit the map is drawn before the service worker is in charge of the page, so it keeps none of
   * those tiles and the next visit without a network has no map. When it takes over, the tiles on screen are asked
   * for once more (js/app.js): the browser still has them, and this time they pass the worker, which keeps them.
   * As an <img>, because it keeps those and nothing else (sw.js).
   * Where the browser has not kept them that is a second download of the view, and nothing tells beforehand. So it is
   * for the app's own base maps that need no key and are not on a volunteer-run server, and for no other. */
  MB.keepFirstTiles = async function () {
    await MB.map.whenDrawn(60000); // its own tiles first: until they are in, the browser has nothing to answer with
    const map = MB.map, base = map.baseMap(), key = MB.state.basemap, net = navigator.connection;
    const def = Object.prototype.hasOwnProperty.call(MB.basemaps, key) ? MB.basemaps[key] : null;
    if (!def || def.keyGroup || COMMUNITY.includes(key)) return;
    if (!navigator.onLine || (net && net.saveData) || document.hidden) return;
    if (!base || !map.baseMapLoaded() || map.getBearing() || map.getPitch()) return; // (turned or tilted, the box around the view holds tiles that are not in it)
    const A = MB.tileAddress, z = base.tileZoom();
    for (const url of A.urls(base.spec, A.box(map.getBounds()), z, z)) {
      const img = new Image();
      img.crossOrigin = 'anonymous'; // as the map asked for it, or the browser would not find it
      img.fetchPriority = 'low';
      img.src = url;
    }
  };
})(window.MB);
