/* GenGIS map kit - the base map: one raster source and layer, fed by the app's own tile addresses.
 *
 * The engine is never told a provider's address. It is given gengis://t/<n>/{z}/{x}/{y}, where n is which base map
 * is on screen, and asks this file for every tile; this file asks MB.tileAddress (js/tiles.js) what that tile is
 * called and loads it as an <img crossorigin>. A blended base map - several tile sources drawn over one another,
 * each at its own alpha - is several pictures of that same tile, and they are composed here, behind that one
 * address, so that the engine is handed one picture and no sublayer's address either. Two reasons, both
 * load-bearing:
 *   - a provider's API key lives in its address. The address the engine holds, logs, reports in an error and shows
 *     in a developer tool is a number and three coordinates, and the real one exists only inside the <img>. A tile
 *     that fails is refused with a fixed message that names no address at all;
 *   - the service worker caches a tile only when the browser says the request is for an image
 *     (sw.js: request.destination === 'image'). An <img> says that; the engine's own fetch() does not, so the
 *     offline areas and the rolling tile cache would both stop working.
 * The addresses themselves are the app's, not the engine's: MB.tileAddress works every one of them out from the base
 * map as plain data (MB.baseMapSpec), which is also what an offline area is downloaded and found again by - so what
 * the map asks for and what a download stored can never drift apart (tests/e2e/tiles.spec.js pins both).
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit = MB.kit || {};

  const SCHEME = 'gengis';
  // What the base map's source and layer are called on the engine's style. A base map gets a name of its own each
  // time one is put on the map: the engine keeps what it loaded under a name, so reusing one would keep the tiles of
  // the base map that had just been taken off.
  const NAME = n => 'mb-basemap-' + n;

  // Which base map a tile address belongs to. A number and nothing else: the address the engine keeps must say
  // nothing about the provider. The spec is held here, never in the address.
  let generation = 0;
  const specs = new Map();

  /* ---------------------------------------------------------------- what became of the tiles asked for
   * The engine's own answer to "is this source loaded" is "nothing is in flight", and a tile that came back 404 is
   * not in flight either. A picture of the map taken on that answer can be a map with holes in it, or - at a level
   * the provider does not have, or with the device offline - no base map at all, saved without a word. So every
   * tile this file is asked for is counted here, by which base map asked for it, and the app reads these counts as
   * well (map.baseMapTally, js/export.js).
   *
   * A tile the engine gave up on while the map was moving is no failure: it is counted apart, because a view that
   * is panned quickly cancels tiles by the dozen and none of them says anything about the provider.
   */
  const tallies = new Map();
  function tally(gen) {
    let t = tallies.get(gen);
    if (!t) tallies.set(gen, t = { asked: 0, got: 0, failed: 0, canceled: 0 });
    return t;
  }
  const genOf = url => { const m = /^gengis:\/\/t\/(\d+)\//.exec(String(url)); return m ? +m[1] : null; };

  // A tile as an <img crossorigin>, which is a request the browser calls an image - and only those are cached by
  // the service worker. Its address is built here and goes nowhere else.
  function loadImage(url, abort) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous'; // a server without CORS leaves the tile out rather than taint an export
      img.onload = () => resolve({ data: img });
      // Never the address, and never the browser's own message about it: a key could be in either.
      img.onerror = () => reject(new Error('tile not loaded'));
      if (abort && abort.signal) {
        abort.signal.addEventListener('abort', () => {
          img.src = '';
          const e = new Error('tile request canceled');
          e.canceled = true; // the map moved on; nothing is wrong with the tile or the provider
          reject(e);
        });
      }
      img.src = url;
    });
  }

  // gengis://t/<generation>/<z>/<x>/<y> -> the pictures that base map asks for that tile: one for most sources, and
  // one per sublayer drawn at this level for a blended one, each with the alpha it is drawn at.
  function picturesOf(url) {
    const m = /^gengis:\/\/t\/(\d+)\/(-?\d+)\/(-?\d+)\/(-?\d+)$/.exec(url);
    if (!m) return null;
    const spec = specs.get(+m[1]);
    if (!spec) return null;
    const z = +m[2], x = +m[3], y = +m[4];
    if (spec.kind === 'blended') {
      const parts = MB.tileAddress.blendAt(spec, x, y, z);
      return parts.length ? parts : null; // (no sublayer reaches this level: this base map has no such tile)
    }
    const urls = MB.tileAddress.urlsAt(spec, x, y, z);
    return urls && urls.length === 1 ? [{ url: urls[0], alpha: 1 }] : null;
  }
  // The one address a tile of a single-picture source is asked for by (what the tests read).
  function addressOf(url) {
    const parts = picturesOf(url);
    return parts && parts.length === 1 && parts[0].alpha >= 1 ? parts[0].url : null;
  }

  /* Several pictures of the same ground over one another, each at the alpha its source gives it: what a blended
   * base map is - a MOBAC <customMultiLayerMapSource>, and the ATAK files that carry one.
   *
   * It happens here, behind the one address the engine was given, for the two reasons a single tile is loaded here
   * as well: no sublayer's address - key and all - ever reaches the engine, a log or an error message; and every
   * picture is fetched as an <img>, which is the only kind of request the service worker caches, so an offline area
   * and the rolling tile cache answer for a blended base map exactly as they do for any other.
   * A sublayer that will not load is left out rather than taking the tile down with it, which is what the previous
   * library's own per-tile blending did; a tile none of them loads for is no tile.
   * `known` is what a tile that was short of a sublayer already has, part by part: those are not asked for again.
   * The answer carries the pictures it was made of (`pictures`, with a gap where one is missing). `onLost` is told the
   * address of each that did not load.
   */
  function blend(parts, abort, known, onLost) {
    return Promise.all(parts.map((p, i) => (known && known[i] ? Promise.resolve({ data: known[i] }) : loadImage(p.url, abort)).then(r => ({ img: r.data, alpha: p.alpha }), e => { if (e && e.canceled) return { canceled: true }; if (onLost) onLost(p.url); return null; })))
      .then(loaded => {
        // The map moved on while part of it was still on its way: nobody will draw it, and it is short of nothing.
        if (loaded.some(g => g && g.canceled)) { const e = new Error('tile request canceled'); e.canceled = true; throw e; }
        const got = loaded.filter(g => g && g.img);
        if (!got.length) throw new Error('tile not loaded');
        // A sublayer short of its picture: the tile is drawn with what there is, and the caller sees that it is
        // short, because the engine keeps what it is handed and would show that gap until the base map was switched.
        const pictures = loaded.map(g => g && g.img);
        const top = got[got.length - 1].img;
        if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return { data: top, pictures };
        let w = 0, h = 0;
        for (const g of got) { w = Math.max(w, g.img.naturalWidth || g.img.width); h = Math.max(h, g.img.naturalHeight || g.img.height); }
        if (!w || !h) return { data: top, pictures };
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return { data: top, pictures };
        // Bottom first, each over the one before it. Every picture came from an <img crossorigin>, so the canvas
        // stays readable and an export of the map is never tainted by a blended base map.
        for (const g of got) { ctx.globalAlpha = g.alpha; ctx.drawImage(g.img, 0, 0, w, h); }
        return createImageBitmap(canvas).then(data => { keepBitmap(data); return { data, pictures }; }, () => ({ data: top, pictures }));
      });
  }

  /* An ImageBitmap holds its picture until it is closed. The engine uploads it to the graphics card and keeps a
   * texture, not the bitmap, and nothing of the engine's closes it - so a long look at a blended base map would
   * hold on to every tile it had ever drawn, tens of megabytes an hour. Each one is closed at the second idle after
   * it was handed over: by then the engine has certainly drawn with it (a tile that arrives makes the map draw
   * before it falls idle), and nothing of ours still points at it.
   */
  let freshBitmaps = [], usedBitmaps = [];
  function keepBitmap(b) { if (b && typeof b.close === 'function') freshBitmaps.push(b); }
  function closeDrawnBitmaps() {
    for (const b of usedBitmaps) { try { b.close(); } catch (e) { /* already gone */ } }
    usedBitmaps = freshBitmaps;
    freshBitmaps = [];
  }

  /* A tile that cannot be had. Said as "there is no such tile" (404), whatever the reason was: that is the one answer
   * on which the engine looks at its tiles again there and then and asks for the level above, step by step, until one
   * is there. Any other it writes down as an error and leaves at that until the map is moved - so a map with only
   * coarser levels on the device stayed empty when it was zoomed in with no network. The step is taken in the same
   * breath, so there is no moment between two levels at which nothing is on its way (baseMapLoaded).
   * What it does not do is draw: it says that it is idle only after a frame, and a tile it still had comes back
   * without a word. So one frame is asked for, however many tiles were refused at once. */
  function refused(error, gen) {
    const base = bases.get(gen);
    if (base && !base._frame) {
      base._frame = setTimeout(() => { base._frame = 0; try { base._map.engine().triggerRepaint(); } catch (e) { /* the map has gone */ } });
    }
    return Object.assign(error, { status: 404 });
  }

  /* ---------------------------------------------------------------- the connection coming back
   * What fails while there is no connection stays failed: the engine shows a coarser tile there, or none, until the
   * map is moved well away and back. So those tiles are asked for again once the connection is there.
   *
   * An <img> does not say why it did not load, and neither does the service worker (sw.js answers 504 for want of a
   * connection, and a server's own 404 without CORS looks no different). So once the map has come to rest with tiles
   * that failed, their server is called at its bare address - no path, no key, no tile: any answer at all means that
   * it was reached, and that the tile was refused by it, which is not asked again (a regional map past its edge, open
   * sea). No answer means that there is no connection, and those tiles are kept in mind as cut off. The server is
   * called again when something has happened since - a tile came, the map was moved, the page was shown - and once it
   * answers, the ones cut off are asked for again, each once. A map at rest calls nobody.
   * A break may be over by the time the map is at rest (a phone going from WiFi to mobile data), and then looks like a
   * refusal. So where the server answers and nothing at all is drawn, the finest tiles are asked for once more - and not
   * again until some tile has come: a server that refuses everything is asked that one time more, wherever the map goes.
   * Where the browser says that it is online again they are asked for at once. (The Android app is never told.)
   */
  const REACH_MS = 8000; // ms without an answer: no connection
  const originOf = url => { try { const u = new URL(url, location.href); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch (e) { return null; } };
  function reach(origin) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), REACH_MS);
    return fetch(origin + '/', { method: 'HEAD', mode: 'no-cors', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctrl.signal })
      .then(() => true, () => false).then(ok => { clearTimeout(timer); return ok; });
  }
  // A tile, or a sublayer of one, did not load: which server it was asked of, and (once known) whether it was cut off.
  // base._lost: the engine's address of the tile -> Map of server -> cut off.
  function lose(base, url, address) {
    const origin = originOf(address);
    if (!origin) return;
    let from = base._lost.get(url);
    if (!from) base._lost.set(url, from = new Map());
    from.set(origin, false);
    if (base._lost.size > MAX_LOST) base._lost.delete(base._lost.keys().next().value);
  }
  // Something happened that may mean the connection is back.
  function news(base) { if (base._lost.size) base._news = true; }
  function lookAgain(base) {
    const map = base._map;
    if (!base._lost.size || base._looking || map.baseMap() !== base || !map.baseMapLoaded()) return;
    const inView = new Set(tilesInView(map, base).map(t => t.url)), since = base._news, origins = new Set(), asked = new Map();
    base._news = false;
    for (const [url, from] of base._lost) {
      if (!inView.has(url)) { base._lost.delete(url); continue; } // (asked for anew when it is back in the view)
      asked.set(url, from);
      for (const [origin, cut] of from) if (!cut || since) origins.add(origin);
    }
    if (!origins.size) return;
    base._looking = true;
    Promise.all([...origins].map(o => reach(o).then(ok => [o, ok]))).then(answers => {
      base._looking = false;
      if (bases.get(base._gen) !== base) return;
      const back = new Set(), refused = [];
      for (const [url, from] of asked) {
        if (base._lost.get(url) !== from) continue; // (it has been asked for since)
        for (const [origin, ok] of answers) {
          if (!from.has(origin)) continue;
          if (!ok) from.set(origin, true);
          else if (from.get(origin)) back.add(url);
          else { from.delete(origin); refused.push(url); }
        }
        if (!from.size) base._lost.delete(url);
      }
      const last = !back.size && !base._lastAsk && !tilesInView(map, base).some(t => t.tile.hasData());
      if (askAgain(base, last ? refused : back) && last) base._lastAsk = true;
      if (base._news || [...base._lost.values()].some(from => [...from.values()].includes(false))) lookAgain(base);
    });
  }
  // The browser says that there is a connection: no server is called first. Were it wrong, they fail once more.
  function online(base) {
    if (base._map.baseMap() !== base) return;
    askAgain(base, [...base._lost].filter(([, from]) => [...from.values()].includes(true)).map(([url]) => url));
    news(base); // (and what has failed only just now is looked into)
    lookAgain(base);
  }
  // Only the finest of them: the coarser ones above were asked for to have something to show, and are wanted only if
  // these are then refused. What is drawn there now stays until they are in. Answers whether any was still in the view.
  function askAgain(base, urls) {
    const at = [...urls].map(u => u.split('/').slice(-3).map(Number));
    const under = ([z, x, y]) => at.some(([fz, fx, fy]) => fz > z && fx >> (fz - z) === x && fy >> (fz - z) === y);
    const want = new Set(at.filter(t => !under(t)).map(t => t.join('/')));
    if (!want.size) return false;
    const map = base._map, keeper = keeperOf(map, base), short = [];
    let found = false;
    for (const { id, url, tile } of tilesInView(map, base)) {
      const c = tile.tileID.canonical;
      if (!want.has([c.z, c.x, c.y].join('/'))) continue;
      base._lost.delete(url);
      found = true;
      // Not by refreshTiles, for one that failed: the engine then takes it for a tile that has a picture, and drops the
      // coarser one that is shown in its place.
      if (tile.state === 'errored') keeper._reloadTile(id, 'loading');
      else if (tile.hasData()) short.push({ z: c.z, x: c.x, y: c.y });
    }
    if (short.length) { try { map.engine().refreshTiles(base.id, short); } catch (e) { /* the source has gone */ } }
    if (found) base.fire('loading'); // (the view may be another by now, with nothing on its way to end it)
    return found;
  }
  // The tiles the engine holds for the view, those that failed too, each with its address. (None, if it keeps them
  // under another name one day: then nothing is asked for again.)
  function tilesInView(map, base) {
    const keeper = keeperOf(map, base), held = keeper && keeper._reloadTile && keeper._inViewTiles;
    if (!held) return [];
    return held.getAllIds().map(id => { const tile = held.getTileById(id), c = tile.tileID.canonical; return { id, tile, url: `${SCHEME}://t/${base._gen}/${c.z}/${c.x}/${c.y}` }; });
  }

  function handler(params, abort) {
    const gen = genOf(params.url);
    const t = gen === null ? null : tally(gen);
    let parts = null;
    try { parts = picturesOf(params.url); } catch (e) { parts = null; } // (a template the app cannot fill: no tile)
    if (!parts) {
      if (t) { t.asked++; t.failed++; }
      return Promise.reject(refused(new Error('tile not available'), gen));
    }
    if (t) t.asked++;
    const base = bases.get(gen), lost = address => { if (base) lose(base, params.url, address); };
    if (base) base._lost.delete(params.url); // (what becomes of it now is what counts)
    const tile = parts.length === 1 && parts[0].alpha >= 1
      ? loadImage(parts[0].url, abort).catch(e => { if (!(e && e.canceled)) lost(parts[0].url); throw e; })
      : blended(gen, params.url, parts, abort, lost);
    if (!t) return tile;
    return tile.then(r => { t.got++; if (base) { base._lastAsk = false; news(base); } return r; }, e => { if (e && e.canceled) { t.canceled++; throw e; } t.failed++; throw refused(e, gen); });
  }
  // A blended tile, and what is remembered of it when it is short of a sublayer (askForTheRestLater).
  function blended(gen, url, parts, abort, lost) {
    const base = bases.get(gen);
    if (!base) return blend(parts, abort);
    const short = base._short, busy = base._busy, was = short.get(url);
    busy.set(url, (busy.get(url) || 0) + 1); // (the world is drawn in copies: one tile can be asked for twice at once)
    const over = () => { if (busy.get(url) > 1) busy.set(url, busy.get(url) - 1); else busy.delete(url); };
    return blend(parts, abort, was && was.pictures, lost).then(({ data, pictures }) => {
      over();
      short.delete(url);
      if (pictures.some(p => !p)) {
        short.set(url, { pictures, tries: was ? was.tries + 1 : 0, at: Date.now() });
        if (short.size > MAX_SHORT) short.delete(short.keys().next().value);
        askForTheRestLater(base);
      }
      return { data };
    }, e => { over(); throw e; }); // (canceled: if it was short, it is so as before)
  }

  /* A sublayer that was briefly down leaves its tiles one picture short, and the engine keeps what it was handed:
   * without this the gap would stay until the base map was switched, where the previous library drew the sublayer
   * again the next time the view came back. So a tile that is short is asked for again a little later - twice,
   * further apart each time, and never again, because a sublayer that is really gone must not turn into a stream
   * of requests. That includes one that simply has nothing for this piece of ground (a regional overlay past its
   * edge, answered with a 404): an <img> says only that it did not load, never why, so it has its two asks as well.
   *
   * Only the short tiles are asked for, and never by handing the source its addresses again: the engine then takes
   * every tile of the view for one that has a picture, those that failed among them, and drawing one that has none
   * throws - on every frame until it is answered, with nothing on the map at all, the user's own drawing included.
   * A short tile was drawn, and it keeps the pictures it has (`pictures`): only what is missing is asked for, so
   * asking again can never leave it with less.
   */
  const RETRY_MS = [4000, 12000]; // (the tests shorten these through kit.baseMapProtocol.retryMs)
  // And the allowance comes back after this long: a sublayer that goes down again an hour later is worth asking
  // for again, where asking every few seconds for one that is gone is not.
  const RETRY_AGAIN_MS = 5 * 60 * 1000;
  const MAX_SHORT = 400; // how many short tiles are kept at once, with their pictures: past that the oldest stay short
  const MAX_LOST = 400;  // and how many that failed are kept in mind
  const bases = new Map(); // generation -> the base map on the map, while it is on it
  // The short tiles that may be asked for now: with asks left, and not being asked for already.
  function due(base) {
    return [...base._short].filter(([url, s]) => {
      if (s.tries >= protocol.retryMs.length && Date.now() - s.at >= protocol.retryAgainMs) s.tries = 0;
      return !base._busy.has(url) && s.tries < protocol.retryMs.length;
    });
  }
  function askForTheRestLater(base) {
    const left = base._retry ? [] : due(base);
    if (!left.length) return;
    base._retry = setTimeout(() => {
      base._retry = null;
      const map = base._map;
      if (!map || map.baseMap() !== base) return; // switched away
      const tiles = due(base).map(([url]) => { const [z, x, y] = url.split('/').slice(-3).map(Number); return { z, x, y }; });
      // The engine takes the ones that are in the view. The others wait until the map has moved (setBaseMap).
      if (tiles.length) { try { map.engine().refreshTiles(base.id, tiles); } catch (e) { /* the source has gone */ } }
    }, protocol.retryMs[Math.min(...left.map(([, s]) => s.tries))]);
  }

  let added = false;
  function register() {
    if (added || !window.maplibregl) return;
    window.maplibregl.addProtocol(SCHEME, handler);
    added = true;
    window.addEventListener('online', () => { for (const base of bases.values()) online(base); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) for (const base of bases.values()) { news(base); lookAgain(base); } });
  }

  /* ---------------------------------------------------------------- the layer on the map */

  // What the app holds as MB.baseLayer: the base map on screen, which answers what it is called, what it credits and
  // when it is loading, and nothing else. It is not an object of the project and nothing else is drawn with it.
  const BaseMap = kit.Evented.extend({
    initialize(map, spec) {
      this._map = map;
      this.spec = spec;
      this.options = Object.assign({}, spec.options);
      this._gen = ++generation;
      this.id = NAME(this._gen); // its own name on the engine's style
      this._short = new Map();   // the tiles drawn without one of their sublayers (see askForTheRestLater)
      this._busy = new Map();    // and the blended tiles being asked for
      this._lost = new Map();    // the tiles that did not load, and of which server (see lookAgain)
      specs.set(this._gen, spec);
      bases.set(this._gen, this);
    },
    getAttribution() { return this.options.attribution || null; },
    // The level of this base map's own grid the map is asking for tiles at: the nearest whole zoom (tiles exist at
    // whole levels only - between two, the nearest is shown scaled), one less again where its tiles are 512 px.
    tileZoom(zoom) { return Math.round(zoom === undefined ? this._map.getZoom() : zoom); },
    tileLevel(zoom) { return MB.tileAddress.level(this.spec, this.tileZoom(zoom)); },
    tileSize() { return this.options.tileSize || 256; },
    // The addresses of one tile of that grid.
    urlsAt(x, y, level) { return MB.tileAddress.urlsAt(this.spec, x, y, level === undefined ? this.tileLevel() : level); },
    // The tiles short of a sublayer now, and how often each has been answered (js/export.js).
    shortTiles() { return [...this._short].map(([url, s]) => ({ at: url.split('/').slice(-3).join('/'), answered: s.tries + 1 })); },
    forget() {
      clearTimeout(this._retry);
      clearTimeout(this._frame);
      this._retry = null;
      this._short.clear();
      this._lost.clear();
      specs.delete(this._gen);
      bases.delete(this._gen);
      tallies.delete(this._gen);
    }
  });

  // The one address the engine is given for every tile of this base map.
  const tileTemplate = base => `${SCHEME}://t/${base._gen}/{z}/{x}/{y}`;
  // The base map a layer of the engine's belongs to, let go of: its spec, its counts and anything it had waiting.
  function forgetById(id) {
    const m = /^mb-basemap-(\d+)$/.exec(String(id));
    const base = m && bases.get(+m[1]);
    if (base) base.forget();
  }

  // The whole of what a base map tells the engine: one raster source, one raster layer, and the map's zoom range.
  function describe(base) {
    const spec = base.spec, o = base.options;
    const size = base.tileSize();
    const level = z => MB.tileAddress.level(spec, z);
    const source = {
      type: 'raster',
      tiles: [tileTemplate(base)],
      tileSize: size,
      // The levels this provider has, on its own grid.
      minzoom: Math.max(0, level(o.minZoom === undefined ? 0 : o.minZoom)),
      maxzoom: Math.max(0, level(o.maxZoom === undefined ? 19 : o.maxZoom)),
      attribution: ''
    };
    if (source.maxzoom < source.minzoom) source.maxzoom = source.minzoom;
    // Its coverage, as the engine takes a box: west, south, east, north. Nothing outside it is ever asked for.
    if (spec.bounds) {
      const b = kit.latLngBounds(spec.bounds);
      if (b.isValid()) source.bounds = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    }
    return source;
  }

  // Put a base map on the map, taking the one that was there off. Returns what the app then holds as MB.baseLayer -
  // at once, because the app asks it about itself in the same breath (js/store.js, MB.setBasemap).
  //
  // The engine only takes a source once its style is up, which is a frame or two after the map is made, while the
  // app sets its base map during start-up. So what the engine is told waits for the style, and the base map itself
  // does not: by the time the style is up, the base map on screen is whichever one was asked for last, and the ones
  // asked for before it are never built at all.
  //
  // `over` puts one on over the other instead: the base map that was there stays on the map, underneath, until the
  // new one is taken off again (dropBaseMap). That is how a picture of the map is given a sharper base map without
  // the map going black while its tiles come in - which is minutes of an empty map, behind the export dialog, on a
  // slow line.
  function setBaseMap(map, spec, opts) {
    const gl = map.engine();
    const over = !!(opts && opts.over);
    register();
    const was = map._baseMap;
    // Credits: one base map's go up as the other's come down. Laid over another, nothing changes - the one
    // underneath is still on the map, and the two are the same provider.
    if (!over && was && map.attributionControl) map.attributionControl.removeAttribution(was.getAttribution());
    const base = new BaseMap(map, spec);
    if (over) base._under = was;
    map._baseMap = base;
    if (!over && map.attributionControl) map.attributionControl.addAttribution(base.getAttribution());
    map.whenStyleReady(() => {
      if (map._baseMap !== base) return; // another base map was asked for in the meantime: that one is the map's
      // The one that was there comes off first, and the new one goes on under a name of its own. A name is never
      // reused: handed the same name again in the same breath, the engine keeps the tiles it had loaded under it and
      // asks for nothing - so the map would go on showing the base map that had just been taken off.
      if (!over) {
        for (const id of Object.keys(map._baseMapIds || {})) {
          map.removeEngineLayer(id);
          if (gl.getSource(id)) gl.removeSource(id);
          delete map._baseMapIds[id];
          // Every base map that had a layer here is let go of, not only the one that was last the map's: a sharper
          // one laid over another (over, below) leaves two, and the one underneath would keep its spec, its tally
          // and its retry for the rest of the session.
          forgetById(id);
        }
        if (was) was.forget(); // (only now: until the layer goes, the tiles already in flight are still that base map's)
      }
      map._baseMapIds = map._baseMapIds || {};
      map._baseMapIds[base.id] = true;
      gl.addSource(base.id, describe(base));
      // In the base map's own slot, which is the bottom of the stack: a base map is usually swapped long after the
      // project is drawn, and it has to land underneath it rather than over everything (js/mapkit/map.js).
      map.addEngineLayer({
        id: base.id, type: 'raster', source: base.id,
        paint: { 'raster-fade-duration': 0 }
      }, 'base');
      // A fade is asked for afterwards: the engine takes it from a change of this property and not from the layer as
      // it is added, so given above it would be written down and never drawn.
      if (map._fadeMs) gl.setPaintProperty(base.id, 'raster-fade-duration', map._fadeMs);
    });
    // The map follows the base map's own zoom range, as it always has.
    map.setZoomRange(base.options.minZoom === undefined ? 0 : base.options.minZoom,
      base.options.maxZoom === undefined ? 19 : base.options.maxZoom);

    // What the busy pill listens for (js/busy.js): the base map starting to load, and the map falling idle with it
    // loaded. Listened for once per map, and passed on to whichever base map is on screen.
    if (!map._baseMapWatch) {
      map._baseMapWatch = true;
      gl.on('dataloading', e => {
        if (map._baseMap && e.sourceId === map._baseMap.id && e.dataType === 'source') map._baseMap.fire('loading');
      });
      gl.on('idle', () => {
        if (map._baseMap && map.baseMapLoaded()) map._baseMap.fire('load'); // (idle, but not with all of its tiles: see there)
        closeDrawnBitmaps(); // the tiles the engine has finished drawing with (see keepBitmap)
        if (map._baseMap) lookAgain(map._baseMap);
      });
      // A tile that was short when it left the view may be back in it.
      gl.on('moveend', () => { if (map._baseMap) { askForTheRestLater(map._baseMap); news(map._baseMap); } });
    }
    return base;
  }

  /* ---------------------------------------------------------------- a sharper base map, for a picture
   * An export at two or four times the screen's pixels must carry a base map with that much real detail in it, not
   * the tiles of the view blown up. The way to real detail is the same one the previous library took: ask the very
   * same provider for a level deeper and draw those tiles at a quarter of the size, so the ground covered and the
   * scale are unchanged and only the detail goes up. In the spec that is zoomOffset +k with tiles of 256 / 2^k, and
   * because it is a spec it goes through MB.tileAddress like every other address - the tiles an export fetches are
   * the tiles a download of the same view would store.
   * Null where there is nothing to be had: a base map of one level only, a WMS source (whose request carries a box
   * of ground and a pixel size, not a level), or an export at the screen's own density. */
  function deeperSpec(spec, scale, zoom) {
    if (!spec || scale <= 1 || spec.kind === 'wms') return null;
    const o = spec.options || {};
    const size = o.tileSize || 256;
    const k = Math.min(Math.floor(Math.log(scale + 0.01) / Math.LN2), Math.floor(Math.log(size) / Math.LN2) - 6);
    if (!(k >= 1)) return null;
    const max = o.maxZoom === undefined ? 19 : o.maxZoom;
    const level = MB.tileAddress.level(spec, Math.round(zoom));
    if (level + k > MB.tileAddress.level(spec, max)) return null; // the provider has no such level
    // A blended base map has a range per sublayer as well, and the deeper level must be inside every one of them
    // that is drawn at this level: a sublayer that stops here would simply be missing from the picture, which is
    // worse than a picture at the screen's own detail.
    if (spec.kind === 'blended' && MB.tileAddress.blendAt(spec, 0, 0, level + k).length < MB.tileAddress.blendAt(spec, 0, 0, level).length) return null;
    const options = Object.assign({}, o, { tileSize: size / Math.pow(2, k), zoomOffset: (o.zoomOffset || 0) + k });
    return Object.assign({}, spec, { options });
  }

  kit.Map.include({
    setBaseMap(spec, opts) { return setBaseMap(this, spec, opts); },
    // The one underneath, hidden: a base map lying over another is there so that the map is never blank while its
    // tiles come in, and the moment it is drawn in full the one underneath must stop showing through it - a base
    // map that is not fully opaque would otherwise be drawn twice, in the picture and on screen.
    coverBaseMap(base) {
      const under = base && base._under;
      const gl = this.engine();
      return this.whenStyleReady(() => {
        if (!under || !gl.getLayer(under.id)) return;
        if (!base._covered) {
          base._covered = true;
          // What it was drawn at: nothing at all where the style's own default stands, which is what it goes back to.
          base._underOpacity = typeof gl.getPaintProperty === 'function' ? gl.getPaintProperty(under.id, 'raster-opacity') : undefined;
        }
        gl.setPaintProperty(under.id, 'raster-opacity', 0);
      });
    },
    // A base map that was laid over another one, taken off again, leaving the one underneath exactly as it was:
    // still loaded, still drawn, never asked for its tiles again. What a picture of the map does with the sharper
    // base map it borrowed. Answers the one that is on the map now.
    dropBaseMap(base) {
      const under = base && base._under;
      if (!base || !under || this._baseMap !== base) return this._baseMap || null;
      const gl = this.engine();
      this._baseMap = under;
      this.whenStyleReady(() => {
        this.removeEngineLayer(base.id);
        if (gl.getSource(base.id)) gl.removeSource(base.id);
        if (this._baseMapIds) delete this._baseMapIds[base.id];
        if (base._covered && gl.getLayer(under.id)) gl.setPaintProperty(under.id, 'raster-opacity', base._underOpacity);
        base.forget();
      });
      return under;
    },
    // The same base map a level deeper, for a picture at more than the screen's density (null: there is none to be
    // had). What it answers is a spec, so the caller puts it on the map with setBaseMap like any other.
    sharperBaseMap(scale) {
      const base = this._baseMap;
      return base ? deeperSpec(base.spec, scale, this.getZoom()) : null;
    },
    baseMap() { return this._baseMap || null; },
    // Whether the base map is really on the map now: its own layer is there, which it is not until the style is up
    // (the tests wait on this before they ask the map for a tile address).
    baseMapOnMap() { return !!(this._baseMap && this.styleReady() && this.engine().getLayer(this._baseMap.id)); },
    // How long a tile takes to fade in; a map that is never told shows it the moment it is ready. Settings > Interface
    // switches it. The engine has one length for the whole layer, so a tile that was on the device already would fade
    // like one from the network.
    setTileFade(ms) {
      this._fadeMs = ms;
      const gl = this.engine();
      return this.whenStyleReady(() => {
        const id = this._baseMap && this._baseMap.id;
        if (id && gl.getLayer(id)) gl.setPaintProperty(id, 'raster-fade-duration', this._fadeMs);
      });
    }
  });

  // The engine's own keeper of the tiles of a source. It is private to the engine, so it may be missing: then its
  // public answers have to do. (tests/mapkitbasemap.test.js looks the names up in the vendored engine)
  function keeperOf(map, base) {
    const style = map.engine().style, all = style && style.tileManagers;
    return (base && all && all[base.id]) || null;
  }

  // Whether every tile of the view is there or has failed: what a picture of the map waits for, so an export is never
  // a half-loaded map. The engine answers for the source it is drawing from - but from a tile that fails until the
  // next one is asked for, its answer is yes, with all the others still on their way. So its tiles are asked as well.
  kit.Map.include({
    baseMapLoaded() {
      const base = this._baseMap;
      try {
        const keeper = keeperOf(this, base);
        return !!(base && this.engine().isSourceLoaded(base.id) && (!keeper || !keeper.areTilesLoaded || keeper.areTilesLoaded()));
      } catch (e) { return false; }
    },
    // How many tiles of the view have no picture of their own: failed, or not here yet. (Also where a coarser one is
    // drawn in their place: the map is covered there, but not at the detail it was asked for.)
    baseMapMissing() {
      try {
        const keeper = keeperOf(this, this._baseMap);
        return keeper && keeper._inViewTiles ? keeper._inViewTiles.getAllTiles().filter(t => !t.hasData()).length : 0;
      } catch (e) { return 0; }
    },
    // What became of the tiles the base map on screen has asked for: { asked, got, failed, canceled } are counts, and
    // `partial` is how many tiles are short of a sublayer now.
    // "Loaded" above is the engine's own answer and means only that nothing is in flight - a tile that came back
    // 404 is not in flight either - so a picture of the map asks this as well (js/export.js).
    // (Of the one on screen, or of one it lies over.)
    baseMapTally(of) {
      const base = of || this._baseMap;
      const t = base && tallies.get(base._gen);
      return { asked: t ? t.asked : 0, got: t ? t.got : 0, failed: t ? t.failed : 0, canceled: t ? t.canceled : 0, partial: base ? base._short.size : 0 };
    }
  });

  kit.BaseMap = BaseMap;
  const protocol = kit.baseMapProtocol = { scheme: SCHEME, register, handler, addressOf, picturesOf, blend, deeperSpec, specs, tallies, retryMs: RETRY_MS, retryAgainMs: RETRY_AGAIN_MS };
})(window.MB);
