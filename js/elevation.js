/* GenGIS - elevation of a point from terrain tiles (Mapterhorn or AWS Terrain Tiles).
 * Off unless switched on: a lookup asks a third party for the tile of ground under the point, so nothing here runs
 * until the user says so. A tile is fetched once, decoded to meters in memory and read with bilinear interpolation
 * between pixel centers; the value is shown in whole meters or feet, because the data itself steps by about a meter.
 * The module never reads the map: a map zoom is always passed in, so the status line and (later) a profile along a
 * line can ask about any point without this file knowing what is on screen.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const DEFAULT = { on: false, source: 'mapterhorn' };
  const MIN_ZOOM = 8;         // below this map zoom nothing is shown: the value would be an average over a county
  const DWELL = 120;          // ms the wanted tile must stay the same before it is asked for (a sweep asks for nothing)
  const MAX_POINTER = 2;      // tile requests in flight at once for the readout
  const FAIL_FOR = 15000;     // ms a failed tile is left alone
  const FUSE = 300, FUSE_WINDOW = 600000; // a guard against a regression that asks once per pointer move, not a quota
  const MAX_ABSENT = 2000;    // tiles remembered as "not there" (a 404 is cacheable for a week anyway)
  const LO = -12000, HI = 9000; // meters: a value outside the deepest trench and the highest peak is no data
  const MAX_LAT = 85.0511;    // the Web Mercator limit: there are no tiles past it
  const FEET = 3.28084;

  // The built-in sources, as plain data. A user-defined one later is a record of the same shape.
  const SOURCES = [
    {
      id: 'mapterhorn', name: 'Mapterhorn',
      url: 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp',
      encoding: 'terrarium', tileSize: 512,
      maxZoom: 12,   // always there on land
      deepZoom: 17,  // may be a 404: how deep the data goes varies by place (the cap below learns it)
      fullZoom: 12,  // the level at which the worldwide data is at its own detail
      credit: 'Elevation: &copy; <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Mapterhorn</a>'
    },
    {
      id: 'aws', name: 'AWS Terrain Tiles',
      url: 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png',
      encoding: 'terrarium', tileSize: 256,
      maxZoom: 15, fullZoom: 13,
      credit: 'Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Mapzen, USGS and others</a>'
    }
  ];

  const cache = new Map();    // tile key -> grid, in use order (the first key is the least recently used)
  const pending = new Map();  // tile key -> { promise, ctrl, pointer } (one request per tile)
  const absent = new Map();   // tile key -> true: answered 404
  const failed = new Map();   // tile key -> when it failed
  const caps = new Map();     // source and the zoom-12 ancestor tile -> the deepest level known to exist there
  const stamps = [];          // when each request went out (the fuse)
  let bytes = 0;              // what the cache holds
  let wanted = null;          // the tile the pointer is waiting on: { key, src, z, x, y }
  let dwell = null, inflight = 0, busy = 0, credit = '', waiters = [];

  const tileKey = (src, z, x, y) => src.id + '/' + z + '/' + x + '/' + y;
  // The zoom-12 ancestor of a deeper tile: one cap covers roughly a 10 km square.
  const capKey = (src, z, x, y) => { const d = z - src.maxZoom; return src.id + '/' + (x >> d) + '/' + (y >> d); };
  const clampTo = (v, s) => Math.max(0, Math.min(s - 1, v));
  const none = () => ({ state: 'none' });

  function failedRecently(key) { const t = failed.get(key); return t != null && E._now() - t < FAIL_FOR; }
  function markFailed(key) { failed.set(key, E._now()); }
  function markAbsent(key) { absent.set(key, true); if (absent.size > MAX_ABSENT) absent.delete(absent.keys().next().value); }

  // The fuse: how many tiles have been asked for in the last ten minutes.
  function fuseOk() {
    const now = E._now();
    while (stamps.length && now - stamps[0] > FUSE_WINDOW) stamps.shift();
    return stamps.length < FUSE;
  }

  /* ----- the cache: decoded grids, bounded by bytes ----- */
  function cacheGet(key) {
    const g = cache.get(key);
    if (g) { cache.delete(key); cache.set(key, g); } // most recently used last
    return g;
  }
  function cachePut(key, g) {
    if (cache.has(key)) bytes -= cache.get(key).bytes;
    cache.delete(key);
    cache.set(key, g);
    bytes += g.bytes;
    for (const k of cache.keys()) {
      if (bytes <= E._budget) break;
      bytes -= cache.get(k).bytes;
      cache.delete(k);
    }
  }

  /* ----- reading the pixels ----- */
  let canvas = null, ctx = null;

  // One tile's pixels, at 1:1, with the browser's own color handling left out of it.
  async function decodeImage(blob) {
    let bmp;
    try {
      bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    } catch (e) {
      if (!e || e.name !== 'TypeError') throw e; // older Safari refuses the options themselves, not the image
      bmp = await createImageBitmap(blob);
    }
    const w = bmp.width, h = bmp.height;
    if (!canvas) {
      canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : document.createElement('canvas');
      ctx = null;
    }
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; ctx = null; }
    if (!ctx) ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0);
    const img = ctx.getImageData(0, 0, w, h);
    if (bmp.close) bmp.close();
    return img;
  }

  // Those pixels as meters, in the image's own size: a tile of another size than the record says still reads right.
  function toGrid(src, img) {
    const w = img && img.width, h = img && img.height;
    if (!w || w !== h) return null; // not a square tile: there is no telling which pixel is where
    const px = img.data, out = new Float32Array(w * h);
    for (let i = 0, p = 0; i < out.length; i++, p += 4) {
      const m = px[p + 3] < 255 ? NaN : E.decode(src.encoding, px[p], px[p + 1], px[p + 2]);
      out[i] = m >= LO && m <= HI ? m : NaN;
    }
    return { size: w, data: out, bytes: out.byteLength };
  }

  function valueAt(g, loc) {
    const s = g.size;
    return E.sample((loc.x + loc.fx) * s, (loc.y + loc.fy) * s, E.homeGetter(g, loc.x, loc.y));
  }

  /* ----- fetching ----- */

  // One tile: its grid, or null when it is not there, failed, or nobody is allowed to ask right now.
  function fetchTile(src, z, x, y, pointer) {
    const key = tileKey(src, z, x, y);
    const have = pending.get(key);
    if (have) { if (!pointer) have.pointer = false; return have.promise; } // asked for twice: one request
    const cached = cacheGet(key);
    if (cached) return Promise.resolve(cached);
    if (absent.has(key) || failedRecently(key) || !fuseOk()) return Promise.resolve(null);
    const ctrl = new AbortController();
    const entry = { ctrl, pointer: !!pointer };
    stamps.push(E._now());
    entry.promise = (async () => {
      try {
        const res = await E._fetch(E.url(src, z, x, y), { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctrl.signal });
        if (res.status === 404) { markAbsent(key); return null; }
        if (!res.ok) { markFailed(key); return null; }
        const g = toGrid(src, await E._decodeImage(await res.blob()));
        if (!g) { markFailed(key); return null; } // garbage, or not a square tile
        cachePut(key, g);
        return g;
      } catch (e) {
        if (!ctrl.signal.aborted) markFailed(key); // an abort is not a failure: the tile may be wanted again at once
        return null;
      } finally {
        pending.delete(key);
        MB.emit('elevation'); // the status line recomputes for the point it is showing now
      }
    })();
    pending.set(key, entry);
    return entry.promise;
  }

  // A tile with Mapterhorn's fall-back: where the data does not go that deep the service answers 404, so remember
  // how deep this square goes and try the level above at once. Answers { g, z, x, y }, or null.
  async function load(src, z, x, y, pointer) {
    busy++;
    if (pointer) inflight++;
    try {
      for (;;) {
        const g = await fetchTile(src, z, x, y, pointer);
        if (g) return { g, z, x, y };
        if (!absent.has(tileKey(src, z, x, y)) || !src.deepZoom || z <= src.maxZoom) return null;
        caps.set(capKey(src, z, x, y), z - 1);
        z -= 1; x >>= 1; y >>= 1;
      }
    } finally {
      busy--;
      if (pointer) { inflight--; pump(); }
      checkIdle();
    }
  }

  // Requests the pointer alone asked for, for tiles it has since left.
  function abortPointer(exceptKey) {
    pending.forEach((entry, key) => { if (entry.pointer && key !== exceptKey) entry.ctrl.abort(); });
  }

  function cancelPointer() {
    clearTimeout(dwell); dwell = null; wanted = null;
    abortPointer(null);
  }

  // The pointer has moved to another tile: drop a want it has left behind and let go of the requests for it.
  function forget(key) {
    if (wanted && wanted.key !== key) { clearTimeout(dwell); dwell = null; wanted = null; }
    abortPointer(key);
  }

  function pump() {
    while (wanted && !dwell && inflight < MAX_POINTER) {
      const w = wanted;
      wanted = null;
      if (cache.has(w.key) || absent.has(w.key) || failedRecently(w.key)) continue; // answered while it waited
      load(w.src, w.z, w.x, w.y, true).catch(() => null);
    }
    checkIdle();
  }

  function checkIdle() {
    if (dwell || wanted || pending.size || busy || !waiters.length) return;
    const list = waiters;
    waiters = [];
    list.forEach(r => r());
  }

  /* ----- the credit ----- */
  // Modeled on setCredit in js/datalayers.js: keep what is up, take it down before putting another up, so the
  // control's adds and removes stay balanced.
  function applyCredit() {
    const ctl = MB.map && MB.map.attributionControl;
    const cfg = E.config();
    const text = cfg.on ? E.source(cfg.source).credit || '' : '';
    if (!ctl || credit === text) return;
    if (credit) ctl.removeAttribution(credit);
    if (text) ctl.addAttribution(text);
    credit = text;
  }

  const E = MB.elevation = {
    SOURCES,

    /* ----- settings ----- */
    config() {
      const s = (MB.settings && MB.settings.elevation) || {};
      const known = SOURCES.some(x => x.id === s.source);
      return { on: s.on == null ? DEFAULT.on : !!s.on, source: known ? s.source : DEFAULT.source };
    },

    set(patch) {
      const cfg = Object.assign(this.config(), patch || {});
      MB.settings = MB.settings || {};
      MB.settings.elevation = { on: !!cfg.on, source: this.source(cfg.source).id };
      MB.saveSettings();
      applyCredit();
      failed.clear();
      cancelPointer(); // whatever the pointer had started belongs to the old setting
      MB.emit('elevation');
    },

    init() {
      applyCredit();
      // Back online: a tile that failed while the connection was down deserves another try. Not a gate on
      // navigator.onLine, though - a tile still fresh in the browser's cache answers offline.
      window.addEventListener('online', () => { failed.clear(); MB.emit('elevation'); });
    },

    source(id) {
      const key = id == null ? this.config().source : id;
      return SOURCES.find(s => s.id === key) || SOURCES[0];
    },

    /* ----- the math (pure) ----- */
    decode(encoding, r, g, b) {
      if (encoding === 'mapbox') return -10000 + (r * 65536 + g * 256 + b) * 0.1;
      return r * 256 + g + b / 256 - 32768; // terrarium
    },

    // One data pixel per screen pixel: a 512 px tile at level g holds what a 256 px tile holds at g + 1.
    levelFor(src, mapZoom) {
      const deepest = src.deepZoom || src.maxZoom;
      return Math.max(0, Math.min(deepest, Math.round(mapZoom) - (src.tileSize === 512 ? 1 : 0)));
    },

    // Which tile of the level a point falls in, and where inside it (0 to 1).
    locate(lat, lng, level) {
      if (!(Math.abs(lat) <= MAX_LAT)) return null;
      const n = Math.pow(2, level);
      const wrap = ((lng + 180) % 360 + 360) % 360 - 180; // the same ground, however many turns around the world
      const gx = (wrap + 180) / 360 * n;
      const r = lat * Math.PI / 180;
      const gy = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
      const x = Math.min(n - 1, Math.floor(gx)), y = Math.min(n - 1, Math.floor(gy));
      return { x, y, fx: gx - x, fy: gy - y };
    },

    // The one place a tile's address is built, so a stored tile and a requested one cannot differ.
    url(src, z, x, y) {
      return String(src.url)
        .replace(/\{z\}/g, () => z).replace(/\{x\}/g, () => x).replace(/\{y\}/g, () => y)
        .replace(/\{key\}/g, () => encodeURIComponent(src.key || ''));
    },

    // Bilinear between pixel centers, in the level's global pixel coordinates. The getter says where a pixel comes
    // from: the readout clamps to the tile it has, a profile reads across the tiles it loaded.
    sample(gx, gy, getPixel) {
      const x0 = Math.floor(gx - 0.5), y0 = Math.floor(gy - 0.5);
      const tx = gx - 0.5 - x0, ty = gy - 0.5 - y0;
      const a = getPixel(x0, y0), b = getPixel(x0 + 1, y0), c = getPixel(x0, y0 + 1), d = getPixel(x0 + 1, y0 + 1);
      const top = a + (b - a) * tx, bot = c + (d - c) * tx; // any pixel with no data makes the answer no data
      return top + (bot - top) * ty;
    },

    // Pixels of one tile, clamped to its edge: the readout's value is then the same whatever else is cached, and at
    // a tile edge it is out by under half a pixel.
    homeGetter(g, tileX, tileY) {
      const s = g.size, ox = tileX * s, oy = tileY * s;
      return (gx, gy) => g.data[clampTo(gy - oy, s) * s + clampTo(gx - ox, s)];
    },

    // Whole meters or whole feet, never decimals: the data steps by about a meter and its error is several.
    format(m, units, approx) {
      if (m == null || isNaN(m)) return '';
      const feet = units === 'imperial' || units === 'nautical';
      const v = Math.round(feet ? m * FEET : m);
      return (approx ? '≈ ' : '') + v.toLocaleString() + (feet ? ' ft' : ' m');
    },

    /* ----- lookups ----- */

    // What to show for a point right now, and whatever is missing is set going. Never an older value for another
    // point: a tile's arrival only emits 'elevation', and the caller reads again for the point it is showing.
    read(lat, lng, mapZoom) {
      const cfg = this.config();
      if (!cfg.on) return none();
      if (!(mapZoom >= MIN_ZOOM)) return none();
      const src = this.source(cfg.source);
      const z = capped(src, this.levelFor(src, mapZoom), lat, lng);
      const loc = this.locate(lat, lng, z);
      if (!loc) return none();
      const key = tileKey(src, z, loc.x, loc.y);
      forget(key); // the pointer is here now: anything else it was waiting for is stale
      const g = cacheGet(key);
      if (g) {
        const m = valueAt(g, loc);
        return isNaN(m) ? none() : { state: 'value', m, approx: z < src.fullZoom };
      }
      if (absent.has(key) || failedRecently(key) || !fuseOk()) return none();
      if (pending.has(key)) return { state: 'loading' };
      schedule(src, z, loc.x, loc.y, key);
      return { state: 'loading' };
    },

    // Meters at a point, or null. Asks at once (no dwell) and is not aborted when the pointer moves on.
    async at(lat, lng, opts) {
      opts = opts || {};
      const cfg = this.config();
      if (!cfg.on) return null;
      const src = this.source(opts.source == null ? cfg.source : opts.source);
      const z = capped(src, opts.zoom == null ? src.deepZoom || src.maxZoom : this.levelFor(src, opts.zoom), lat, lng);
      const loc = this.locate(lat, lng, z);
      if (!loc) return null;
      const r = await load(src, z, loc.x, loc.y, false);
      if (!r) return null;
      const at = this.locate(lat, lng, r.z); // the fall-back may have answered from a level above
      const m = valueAt(r.g, at);
      return isNaN(m) ? null : m;
    },

    // Resolves once no tile is waiting to be asked for and none is in flight (the tests).
    idle() {
      if (!dwell && !wanted && !pending.size && !busy) return Promise.resolve();
      return new Promise(r => waiters.push(r));
    },

    /* ----- seams the tests replace, and the cache bound they shrink ----- */
    _fetch: (u, o) => fetch(u, o),
    _decodeImage: decodeImage,
    _now: () => Date.now(),
    _budget: (navigator.deviceMemory && navigator.deviceMemory <= 4 ? 12 : 24) * 1024 * 1024,
    _stats: () => ({ bytes, tiles: cache.size, pending: pending.size })
  };

  // As deep as this square is known to go (Mapterhorn only: AWS states its depth and keeps to it).
  function capped(src, z, lat, lng) {
    if (!src.deepZoom || z <= src.maxZoom) return z;
    const a = E.locate(lat, lng, src.maxZoom);
    if (!a) return z;
    const c = caps.get(src.id + '/' + a.x + '/' + a.y);
    return c == null ? z : Math.min(z, c);
  }

  // The dwell: a pointer sweeping over ten tiles asks for none of them, the tile it stops on is asked for once.
  function schedule(src, z, x, y, key) {
    if (wanted && wanted.key === key) return; // already waiting for this one
    abortPointer(key);                        // the pointer has left the tiles it was waiting on
    wanted = { key, src, z, x, y };
    clearTimeout(dwell);
    dwell = setTimeout(() => { dwell = null; pump(); }, DWELL);
  }
})(window.MB);
