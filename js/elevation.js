/* GenGIS - elevation of a point from terrain tiles (Mapterhorn or AWS Terrain Tiles).
 * Off unless switched on: a lookup asks a third party for the tile of ground under the point, so nothing here runs
 * until the user says so. A tile comes from the store (js/elevstore.js: this device's own copy, or one download),
 * is decoded to meters in memory and read with bilinear interpolation between pixel centers; the value is shown in
 * whole meters or feet, because the data itself steps by about a meter.
 * The module never reads the map: a map zoom is always passed in, so the status line and (later) a profile along a
 * line can ask about any point without this file knowing what is on screen.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const DEFAULT = { on: false, source: 'mapterhorn' };
  const DWELL = 120;          // ms the wanted tile must stay the same before it is asked for (a sweep asks for nothing)
  const MAX_POINTER = 2;      // tile requests in flight at once for the readout
  const MAX_LOOKUP = 6;       // and for lookups (at, lookup): the rest wait their turn, however many are asked for
  const FAIL_FOR = 15000;     // ms a failed tile is left alone
  // A guard against a regression that asks once per pointer move, not a quota. It counts tiles, so it is scaled by
  // what a tile covers: a 256 px source needs four of them for the same ground a 512 px one covers with one.
  const FUSE = 300, FUSE_WINDOW = 600000;
  const MAX_KEYS = 2000;      // tiles remembered as missing, as failed, and squares with a known depth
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
      minZoom: 8,    // below this map zoom its value would be an average over a county: nothing is shown
      credit: 'Elevation: &copy; <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Mapterhorn</a>'
    },
    {
      id: 'aws', name: 'AWS Terrain Tiles',
      url: 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png',
      encoding: 'terrarium', tileSize: 256,
      maxZoom: 15, fullZoom: 13,
      // Its coarse levels are bedrock under the ice sheets (Greenland Summit reads 259 m against a 3,216 m surface,
      // Vostok -93 m), and only from level 11 is the surface right: nothing is shown below that.
      minZoom: 11,
      credit: 'Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Mapzen, USGS and others</a>'
    }
  ];

  // Why there is no value, and what to say about it. One table for both readers (the status line's tooltip and the
  // map menu's message), so a point with no height is explained the same way wherever it is asked about. Every
  // reason has words of its own: a reader must never be handed an empty text to show.
  // ('canceled' is not here: a lookup the user's own change called off is answered by that change, not by a message.)
  const REASONS = {
    off: 'Elevation is switched off',
    zoom: 'Zoom in for elevation',
    range: 'No elevation data here',
    absent: 'No elevation data here',
    failed: 'Elevation is not available right now',
    limit: 'Too many elevation lookups; try again in a few minutes'
  };

  const cache = new Map();    // tile key -> grid, in use order (the first key is the least recently used)
  const pending = new Map();  // tile key -> { promise, ctrl, pointer } (one request per tile)
  const absent = new Map();   // tile key -> true: answered 404
  const failed = new Map();   // tile key -> when it failed
  const caps = new Map();     // source and the zoom-12 ancestor tile -> the deepest level known to exist there
  const stamps = [];          // when each request went out (the fuse)
  const slots = [];           // lookups waiting for one of the MAX_LOOKUP places to fetch in
  let bytes = 0;              // what the cache holds
  let wanted = null;          // the tile the pointer is waiting on: { key, src, z, x, y }
  let peeked = null;          // the tile last looked for on this device for the pointer: { key, ctrl, done }
  let dwell = null, inflight = 0, lookups = 0, busy = 0, credit = '', waiters = [], started = false;
  let gen = 0;                // bumped whenever the setting changes: what was asked under the old one is not wanted

  const num = v => typeof v === 'number' && Number.isFinite(v); // a number to work with (null and NaN are not)
  const tileKey = (src, z, x, y) => src.id + '/' + z + '/' + x + '/' + y;
  // How deep this source may be asked, and the level below which it is not worth asking at all.
  const deepestOf = src => { const d = src.deepZoom == null ? src.maxZoom : src.deepZoom; return num(d) ? d : null; };
  const alwaysOf = src => (num(src.maxZoom) ? src.maxZoom : 0); // the deepest level the source states it always has
  // The ancestor tile at that level: one cap covers roughly a 10 km square.
  const capKey = (src, z, x, y) => { const d = z - alwaysOf(src); return src.id + '/' + (x >> d) + '/' + (y >> d); };
  const clampTo = (v, s) => Math.max(0, Math.min(s - 1, v));
  const hostOf = src => String(src.url).replace(/^[a-z]+:\/\//i, '').split('/')[0]; // who the tiles come from, for the hint
  const none = reason => ({ state: 'none', reason });

  // What these maps remember is small and useful, but a session that wanders the world must not fill the memory with
  // it: each is held to MAX_KEYS, the entry written longest ago going first. Writing a key again puts it at the back,
  // so what is still being learned about (a square whose depth is lowered) is not the first thing forgotten.
  function remember(map, key, value) {
    map.delete(key);
    map.set(key, value);
    if (map.size > MAX_KEYS) map.delete(map.keys().next().value);
  }
  function failedRecently(key) { const t = failed.get(key); return t != null && E._now() - t < FAIL_FOR; }
  function markFailed(key) { remember(failed, key, E._now()); }
  function markAbsent(key) { remember(absent, key, true); }

  // The service answered "not that deep here": remember how deep this square goes, never deeper than it was already
  // known to go. Written before the arrival is announced, so a readout asking again sees the level that is left.
  function noteCap(src, z, x, y) {
    if (!deepestOf(src) || !(z > alwaysOf(src))) return;
    const k = capKey(src, z, x, y), had = caps.get(k);
    remember(caps, k, had == null ? z - 1 : Math.min(had, z - 1));
  }

  // The fuse: how many tiles have been asked for in the last ten minutes (as many as cover the same ground, whatever
  // the tile size).
  const fuseLimit = src => Math.round(FUSE * Math.pow(512 / (num(src.tileSize) ? src.tileSize : 512), 2));
  function fuseOk(src) {
    const now = E._now();
    while (stamps.length && now - stamps[0] > FUSE_WINDOW) stamps.shift();
    return stamps.length < fuseLimit(src);
  }
  // The same as the store asks it, once for each download: what this device already has costs nothing.
  const budgetOf = src => ({ take() { if (!fuseOk(src)) return false; stamps.push(E._now()); return true; } });

  // Why a tile did not answer, in the words the readers use.
  function whyNot(src, z, x, y) {
    if (!E.config().on) return 'off';
    const key = tileKey(src, z, x, y);
    if (absent.has(key)) return 'absent';
    if (!fuseOk(src)) return 'limit';
    return 'failed';
  }

  /* ----- the cache: decoded grids, bounded by bytes ----- */
  function clearCache() { cache.clear(); bytes = 0; }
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
    try {
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(bmp, 0, 0);
      return ctx.getImageData(0, 0, w, h);
    } finally {
      if (bmp.close) bmp.close(); // let the bitmap go even where the draw or the read threw
    }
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

  // A tile's bytes as a grid, or null for bytes that are not a tile: the store is then rid of them.
  async function gridOf(src, z, x, y, bytes) {
    let g = null;
    try { g = toGrid(src, await E._decodeImage(new Blob([bytes]))); } catch (e) { /* not a picture */ }
    if (!g) MB.elevStore.drop(src, z, x, y);
    return g;
  }

  // One tile: its grid, or null when it is not there, failed, or nobody is allowed to ask right now.
  function fetchTile(src, z, x, y, pointer) {
    const key = tileKey(src, z, x, y);
    const have = pending.get(key);
    // asked for twice: one request. One already called off is not joined, though - it is about to answer nothing.
    if (have && !have.ctrl.signal.aborted) { if (!pointer) have.pointer = false; return have.promise; }
    const cached = cacheGet(key);
    if (cached) return Promise.resolve(cached);
    // switched off between the want and the ask: no request leaves this module while it is off
    if (!E.config().on || absent.has(key) || failedRecently(key)) return Promise.resolve(null);
    const ctrl = new AbortController();
    const entry = { ctrl, pointer: !!pointer };
    const madeAt = gen; // the setting this tile is being fetched under
    entry.promise = (async () => {
      try {
        const r = await MB.elevStore.get(src, z, x, y, { signal: ctrl.signal, budget: budgetOf(src) });
        if (r.reason === 'absent') { markAbsent(key); noteCap(src, z, x, y); return null; } // the cap before the news
        if (r.reason === 'limit') return null; // (no failure: it may be asked for once there is room again)
        const g = r.bytes && await gridOf(src, z, x, y, r.bytes);
        if (!g) { markFailed(key); return null; } // the service failed, or sent garbage
        // Switched off, or switched over, while these bytes were being decoded: the tile is not ours to keep, and
        // nobody is owed a height from the setting that is gone.
        if (madeAt !== gen) return null;
        cachePut(key, g);
        return g;
      } catch (e) {
        // an abort is not a failure: the tile may be wanted again at once
        if (!ctrl.signal.aborted) markFailed(key);
        return null;
      } finally {
        if (pending.get(key) === entry) pending.delete(key); // (a fresh request for the same tile keeps its place)
        MB.emit('elevation'); // the status line recomputes for the point it is showing now
      }
    })();
    pending.set(key, entry);
    return entry.promise;
  }

  // The pointer's tile, looked for on this device only and at once: the dwell and the fuse hold back requests, and
  // what is stored needs none. Finding nothing says nothing - the dwell then goes on to ask for it.
  function peek(src, z, x, y, key) {
    if (peeked && peeked.key === key) return;
    dropPeek();
    const mine = peeked = { key, ctrl: new AbortController(), done: false };
    (async () => {
      let news = false;
      try {
        const r = await MB.elevStore.get(src, z, x, y, { local: true, signal: mine.ctrl.signal });
        if (r.reason === 'absent') { markAbsent(key); noteCap(src, z, x, y); news = true; }
        const g = r.bytes && await gridOf(src, z, x, y, r.bytes);
        if (g && peeked === mine) { if (!cache.has(key)) cachePut(key, g); news = true; }
      } catch (e) { /* called off: the pointer has moved on */ }
      mine.done = true;
      if (news && peeked === mine) {
        if (wanted && wanted.key === key) { clearTimeout(dwell); dwell = null; wanted = null; }
        MB.emit('elevation');
      }
      checkIdle();
    })();
  }
  function dropPeek() {
    if (peeked && !peeked.done) peeked.ctrl.abort();
    peeked = null;
  }

  // One of the places to fetch in that a lookup has to hold: a thousand lookups at once are a thousand tiles, and
  // this module is a guest on someone else's server. Null while a place is free, so a lookup started in the same
  // breath as something else reaches its tile without a turn of the event loop in between.
  function takeSlot() {
    if (lookups < MAX_LOOKUP) { lookups++; return null; }
    return new Promise(r => slots.push(r)).then(() => { lookups++; });
  }
  function freeSlot() {
    lookups--;
    const next = slots.shift();
    if (next) next();
  }

  // A tile with Mapterhorn's fall-back: where the data does not go that deep the service answers 404, so remember
  // how deep this square goes and try the level above at once. Answers { g, z, x, y }, or { reason }.
  async function load(src, z, x, y, pointer) {
    const mine = gen;
    busy++;
    // A tile already in hand answers at once: it is no reason to wait behind the other lookups.
    let slot = false;
    if (pointer) inflight++;
    else if (!cache.has(tileKey(src, z, x, y))) { slot = true; const turn = takeSlot(); if (turn) await turn; }
    try {
      // The setting may have changed while this waited its turn: nothing of the old one is asked for or answered.
      if (mine !== gen) return { reason: 'canceled' };
      for (;;) {
        const g = await fetchTile(src, z, x, y, pointer);
        // the user changed the setting while this was in the air: their change is the answer, not a height or a failure
        if (mine !== gen) return { reason: 'canceled' };
        if (g) return { g, z, x, y };
        if (!absent.has(tileKey(src, z, x, y))) return { reason: whyNot(src, z, x, y) };
        // not that deep here: one level out, as long as the source says it goes deeper than it always has
        if (!deepestOf(src) || !(z > alwaysOf(src))) return { reason: 'absent' };
        noteCap(src, z, x, y);
        z -= 1; x >>= 1; y >>= 1;
      }
    } finally {
      busy--;
      if (pointer) { inflight--; pump(); } else if (slot) freeSlot();
      checkIdle();
    }
  }

  // Requests the pointer alone asked for, for tiles it has since left.
  function abortPointer(exceptKey) {
    pending.forEach((entry, key) => { if (entry.pointer && key !== exceptKey) entry.ctrl.abort(); });
  }

  function cancelPointer() {
    clearTimeout(dwell); dwell = null; wanted = null;
    dropPeek();
    abortPointer(null);
    checkIdle(); // a want dropped without a fetch still leaves nothing to wait for
  }

  // Everything in flight, whoever asked for it: the setting it was asked under is gone.
  function abortAll() {
    pending.forEach(entry => entry.ctrl.abort());
  }

  // The pointer has moved to another tile: drop a want it has left behind and let go of the requests for it.
  function forget(key) {
    if (peeked && peeked.key !== key) dropPeek();
    if (wanted && wanted.key !== key) { clearTimeout(dwell); dwell = null; wanted = null; checkIdle(); }
    abortPointer(key);
  }

  function pump() {
    while (wanted && !dwell && inflight < MAX_POINTER) {
      const w = wanted;
      wanted = null;
      if (cache.has(w.key) || absent.has(w.key) || failedRecently(w.key)) continue; // answered while it waited
      // The readout is showing "…" for this tile: tell it how the want ended, even where nothing was asked for
      // (the fuse, a tile already known to be missing) - a fetch of its own announces itself, a refusal does not.
      load(w.src, w.z, w.x, w.y, true).then(() => MB.emit('elevation'), () => null);
    }
    checkIdle();
  }

  const quiet = () => !dwell && !wanted && !pending.size && !busy && !(peeked && !peeked.done);
  function checkIdle() {
    if (!quiet() || !waiters.length) return;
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

  // What the Settings section calls each source: the name, and in one line what picking it gets you.
  const CHOICE = {
    mapterhorn: 'Mapterhorn (30 m worldwide, finer in many countries)',
    aws: 'AWS Terrain Tiles (older data; sea depths are unreliable)'
  };

  function storedText() {
    const mb = MB.elevStore.stored() / 1048576;
    return 'Stored elevation: ' + (mb < 9.95 ? mb.toFixed(1) : Math.round(mb).toLocaleString()) + ' MB';
  }

  const E = MB.elevation = {
    SOURCES,

    /* ----- settings ----- */
    config() {
      const s = (MB.settings && MB.settings.elevation) || {};
      const known = SOURCES.some(x => x.id === s.source);
      return { on: s.on === true, source: known ? s.source : DEFAULT.source }; // only a stored true is on
    },

    set(patch) {
      const was = this.config();
      const cfg = Object.assign({}, was, patch || {});
      const next = { on: cfg.on === true, source: this.source(cfg.source).id }; // stored as a boolean, never a word
      if (next.on === was.on && next.source === was.source) return; // nothing changed: nothing is called off either
      MB.settings = MB.settings || {};
      MB.settings.elevation = next;
      MB.saveSettings();
      applyCredit();
      failed.clear();
      gen++;           // whatever was asked under the old setting is no longer anybody's answer
      cancelPointer(); // whatever the pointer had started belongs to the old setting
      abortAll();      // and so does everything else in flight
      if (!next.on) clearCache(); // switched off: the tiles it holds are megabytes nobody is going to read
      MB.emit('elevation');
    },

    init() {
      applyCredit();
      if (started) return; // (a second init must not listen a second time)
      started = true;
      MB.on('elevstore', () => { // tiles were written or cleared: the line in Settings, where it is there to see
        const el = document.getElementById('elevStored');
        if (el) el.textContent = storedText();
      });
      // Back online: a tile that failed while the connection was down deserves another try. Not a gate on
      // navigator.onLine, though - a tile still fresh in the browser's cache answers offline.
      window.addEventListener('online', () => { failed.clear(); MB.emit('elevation'); });
    },

    source(id) {
      const key = id == null ? this.config().source : id;
      return SOURCES.find(s => s.id === key) || SOURCES[0];
    },

    // The map zoom below which this source has nothing worth showing (and so neither has the readout).
    minZoom(id) { const z = this.source(id).minZoom; return num(z) ? z : 0; },

    // Why there is no value, in words for the reader. '' where there is nothing to say (it is switched off).
    reasonText(reason) { return REASONS[reason] == null ? REASONS.failed : REASONS[reason]; },

    // The credit this module has put on the map, '' when none: an export of the map leaves it out (js/export.js),
    // because an exported picture shows no readout to credit.
    creditNow() { return credit; },

    // The readout has stopped showing a height (switched off, presenter mode): let go of what it was waiting on.
    pause() { cancelPointer(); },

    /* ----- the math (pure) ----- */
    decode(encoding, r, g, b) {
      if (encoding === 'mapbox') return -10000 + (r * 65536 + g * 256 + b) * 0.1;
      return r * 256 + g + b / 256 - 32768; // terrarium
    },

    // One data pixel per screen pixel: a 512 px tile at level g holds what a 256 px tile holds at g + 1.
    // mapZoom is the app's own zoom number, the 256 px slippy-map convention (a MapLibre zoom is one lower: when the
    // readout's one call moves onto the engine facade, that is where the two are reconciled).
    // Null for a zoom that is not a number, or a source that does not say how deep it goes: there is no level then.
    levelFor(src, mapZoom) {
      const deepest = deepestOf(src);
      if (!num(mapZoom) || deepest == null) return null;
      return Math.max(0, Math.min(deepest, Math.round(mapZoom) - (src.tileSize === 512 ? 1 : 0)));
    },

    // Which tile of the level a point falls in, and where inside it (0 to 1).
    locate(lat, lng, level) {
      if (!num(lat) || !num(lng) || !num(level) || Math.abs(lat) > MAX_LAT) return null;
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
      let v = Math.round(feet ? m * FEET : m);
      if (v === 0) v = 0; // (a height just below zero rounds to -0, which would read "-0 m")
      return (approx ? '≈ ' : '') + v.toLocaleString() + (feet ? ' ft' : ' m');
    },

    /* ----- lookups ----- */

    // What to show for a point right now, and whatever is missing is set going. Never an older value for another
    // point: a tile's arrival only emits 'elevation', and the caller reads again for the point it is showing.
    // This serves one reader, the status line: it holds one wanted tile, so a second caller would starve the first.
    // mapZoom is the app's own zoom number (see levelFor).
    read(lat, lng, mapZoom) {
      const cfg = this.config();
      if (!cfg.on) { cancelPointer(); return none('off'); }
      const src = this.source(cfg.source);
      if (!(mapZoom >= this.minZoom(src.id))) { cancelPointer(); return none('zoom'); } // (a zoom that is no number lands here too)
      let z = capped(src, this.levelFor(src, mapZoom), lat, lng);
      let loc = this.locate(lat, lng, z);
      if (!loc) { cancelPointer(); return none('range'); } // past the Mercator limit, or no point at all
      // A tile known to be missing, at a level the source only promises for some places, means the level above is
      // the one to show - the same walk a lookup makes. (Its square's depth may have been forgotten to keep that
      // memory small; the mark that is left says it again, so the readout cannot end up saying "no data" where a
      // lookup at the same point finds a height.)
      while (absent.has(tileKey(src, z, loc.x, loc.y)) && deepestOf(src) && z > alwaysOf(src)) {
        noteCap(src, z, loc.x, loc.y);
        z -= 1;
        loc = this.locate(lat, lng, z);
      }
      const key = tileKey(src, z, loc.x, loc.y);
      forget(key); // the pointer is here now: anything else it was waiting for is stale
      const g = cacheGet(key);
      if (g) {
        const m = valueAt(g, loc);
        return isNaN(m) ? none('absent') : { state: 'value', m, approx: z < src.fullZoom };
      }
      if (absent.has(key)) return none('absent');
      if (failedRecently(key)) return none('failed');
      if (!fuseOk(src)) { peek(src, z, loc.x, loc.y, key); return none('limit'); } // (what is stored may still be shown)
      if (pending.has(key)) return { state: 'loading' };
      schedule(src, z, loc.x, loc.y, key);
      return { state: 'loading' };
    },

    // The height at a point, for a caller that can wait: a promise of { state: 'value', m, approx } or
    // { state: 'none', reason }. It asks at once (no dwell) and is not called off when the pointer moves on.
    // opts.zoom is a map zoom to sample at; with none it asks at the source's full detail. opts.mapZoom says which
    // zoom the point was chosen at, measured against the source's floor only (a press at world scale is not a place).
    async lookup(lat, lng, opts) {
      opts = opts || {};
      const cfg = this.config();
      if (!cfg.on) return none('off');
      const src = this.source(opts.source == null ? cfg.source : opts.source);
      if (opts.mapZoom != null && !(opts.mapZoom >= this.minZoom(src.id))) return none('zoom');
      const want = opts.zoom == null ? deepestOf(src) : this.levelFor(src, opts.zoom);
      const z = capped(src, want, lat, lng);
      const loc = this.locate(lat, lng, z);
      if (!loc) return none('range');
      const r = await load(src, z, loc.x, loc.y, false);
      if (!r.g) return none(r.reason);
      const at = this.locate(lat, lng, r.z); // the fall-back may have answered from a level above
      const m = valueAt(r.g, at);
      return isNaN(m) ? none('absent') : { state: 'value', m, approx: r.z < src.fullZoom };
    },

    // The same, as meters or null, for a caller that only wants the number.
    async at(lat, lng, opts) {
      const r = await this.lookup(lat, lng, opts);
      return r.state === 'value' ? r.m : null;
    },

    // Resolves once no tile is waiting to be asked for and none is in flight (the tests).
    idle() {
      if (quiet()) return Promise.resolve();
      return new Promise(r => waiters.push(r));
    },

    /* ----- Settings, Terrain ----- */
    // The tick in this section is the whole consent: while it is clear, nothing here asks anyone for anything. The
    // hint belongs to the checkbox and stays readable while it is clear, because it says who is about to be
    // contacted and for which points - that is what the tick agrees to.
    renderSection() {
      const box = document.getElementById('elevationSection');
      if (!box) return;
      const esc = MB.escapeHtml, cfg = this.config(), off = cfg.on ? '' : ' disabled';
      const focused = document.activeElement && box.contains(document.activeElement) ? document.activeElement.id : null;
      box.innerHTML = `<label class="check"><input type="checkbox" id="setElevation" aria-describedby="setElevHint"${cfg.on ? ' checked' : ''}> Elevation at the pointer</label>
        <p class="field-hint" id="setElevHint">Looks up elevation tiles from ${esc(hostOf(this.source(cfg.source)))} for the point shown in the status line, and for a point you pick in the map menu. A terrain model, not a survey.</p>
        <div class="field${off}"><label class="field-label" for="setElevSource">Source</label>
          <select id="setElevSource"${off}>${SOURCES.map(s => `<option value="${esc(s.id)}"${s.id === cfg.source ? ' selected' : ''}>${esc(CHOICE[s.id] || s.name)}</option>`).join('')}</select></div>
        <div class="info-line"><span class="note" id="elevStored">${esc(storedText())}</span><button type="button" class="btn small with-icon" id="elevClear" title="Delete the elevation tiles stored on this device" aria-label="Clear stored elevation">${MB.btnInner('trash', 'Clear')}</button></div>`;
      box.querySelector('#setElevation').addEventListener('change', e => { E.set({ on: e.target.checked }); E.renderSection(); });
      box.querySelector('#setElevSource').addEventListener('change', e => { E.set({ source: e.target.value }); E.renderSection(); });
      box.querySelector('#elevClear').addEventListener('click', () => E.clearStored());
      if (focused) { const el = box.querySelector('#' + focused); if (el) el.focus(); } // the redraw keeps the keyboard where it was
    },

    // The Clear button. What an offline area holds stays, and the message says so.
    async clearStored() {
      if (!(await MB.ask('Delete the elevation tiles stored on this device? They are downloaded again as needed.', 'Clear', 'Cancel', { danger: true }))) return;
      const r = await MB.elevStore.clear();
      absent.clear(); caps.clear(); failed.clear(); // what the service was remembered not to have goes with them
      MB.toast(!r.done ? 'The stored elevation could not be deleted'
        : r.kept ? 'Stored elevation cleared, except in offline areas' : 'Stored elevation cleared');
    },

    /* ----- seams the tests replace, and the cache bound they shrink ----- */
    _decodeImage: decodeImage,
    // How long ago, never what time it is: a clock put back an hour must not leave a failed tile refused for an hour.
    _now: () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()),
    _budget: (navigator.deviceMemory && navigator.deviceMemory <= 4 ? 12 : 24) * 1024 * 1024,
    _stats: () => ({ bytes, tiles: cache.size, pending: pending.size, absent: absent.size, failed: failed.size, caps: caps.size, lookups })
  };

  // As deep as this square is known to go (Mapterhorn only: AWS states its depth and keeps to it).
  function capped(src, z, lat, lng) {
    if (!num(z) || !deepestOf(src) || z <= alwaysOf(src)) return z;
    const a = E.locate(lat, lng, alwaysOf(src));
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
    peek(src, z, x, y, key);
  }
})(window.MB);
