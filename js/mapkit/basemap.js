/* GenGIS map kit - the base map: one raster source and layer, fed by the app's own tile addresses.
 *
 * The engine is never told a provider's address. It is given gengis://t/<n>/{z}/{x}/{y}, where n is which base map
 * is on screen, and asks this file for every tile; this file asks MB.tileAddress (js/tiles.js) what that tile is
 * called and loads it as an <img crossorigin>. Two reasons, both load-bearing:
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
        abort.signal.addEventListener('abort', () => { img.src = ''; reject(new Error('tile request canceled')); });
      }
      img.src = url;
    });
  }

  // gengis://t/<generation>/<z>/<x>/<y> -> the one address that base map asks for that tile by.
  function addressOf(url) {
    const m = /^gengis:\/\/t\/(\d+)\/(-?\d+)\/(-?\d+)\/(-?\d+)$/.exec(url);
    if (!m) return null;
    const spec = specs.get(+m[1]);
    if (!spec) return null;
    const urls = MB.tileAddress.urlsAt(spec, +m[3], +m[4], +m[2]);
    // One picture per tile. A blended base map answers with one address per sublayer and needs them drawn over one
    // another, which is still to come (js/mapkit/pending.js, area "tiles").
    return urls && urls.length === 1 ? urls[0] : null;
  }

  function handler(params, abort) {
    let url = null;
    try { url = addressOf(params.url); } catch (e) { url = null; } // (a template the app cannot fill: no tile)
    if (!url) return Promise.reject(new Error('tile not available'));
    return loadImage(url, abort);
  }

  let added = false;
  function register() {
    if (added || !window.maplibregl) return;
    window.maplibregl.addProtocol(SCHEME, handler);
    added = true;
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
      specs.set(this._gen, spec);
    },
    getAttribution() { return this.options.attribution || null; },
    // The level of this base map's own grid the map is asking for tiles at: the nearest whole zoom (tiles exist at
    // whole levels only - between two, the nearest is shown scaled), one less again where its tiles are 512 px.
    tileZoom(zoom) { return Math.round(zoom === undefined ? this._map.getZoom() : zoom); },
    tileLevel(zoom) { return MB.tileAddress.level(this.spec, this.tileZoom(zoom)); },
    tileSize() { return this.options.tileSize || 256; },
    // The addresses of one tile of that grid.
    urlsAt(x, y, level) { return MB.tileAddress.urlsAt(this.spec, x, y, level === undefined ? this.tileLevel() : level); },
    forget() { specs.delete(this._gen); }
  });

  // The whole of what a base map tells the engine: one raster source, one raster layer, and the map's zoom range.
  function describe(base) {
    const spec = base.spec, o = base.options;
    const size = base.tileSize();
    const level = z => MB.tileAddress.level(spec, z);
    const source = {
      type: 'raster',
      tiles: [`${SCHEME}://t/${base._gen}/{z}/{x}/{y}`],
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
  function setBaseMap(map, spec, fadeMs) {
    const gl = map.engine();
    register();
    const was = map._baseMap;
    if (was && map.attributionControl) map.attributionControl.removeAttribution(was.getAttribution());
    const base = new BaseMap(map, spec);
    map._baseMap = base;
    if (map.attributionControl) map.attributionControl.addAttribution(base.getAttribution());
    map.whenStyleReady(() => {
      if (map._baseMap !== base) return; // another base map was asked for in the meantime: that one is the map's
      // The one that was there comes off first, and the new one goes on under a name of its own. A name is never
      // reused: handed the same name again in the same breath, the engine keeps the tiles it had loaded under it and
      // asks for nothing - so the map would go on showing the base map that had just been taken off.
      for (const id of Object.keys(map._baseMapIds || {})) {
        map.removeEngineLayer(id);
        if (gl.getSource(id)) gl.removeSource(id);
        delete map._baseMapIds[id];
      }
      if (was) was.forget(); // (only now: until the layer goes, the tiles already in flight are still that base map's)
      map._baseMapIds = map._baseMapIds || {};
      map._baseMapIds[base.id] = true;
      gl.addSource(base.id, describe(base));
      // In the base map's own slot, which is the bottom of the stack: a base map is usually swapped long after the
      // project is drawn, and it has to land underneath it rather than over everything (js/mapkit/map.js).
      map.addEngineLayer({
        id: base.id, type: 'raster', source: base.id,
        paint: { 'raster-fade-duration': map._fadeMs === undefined ? 200 : map._fadeMs }
      }, 'base');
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
      gl.on('idle', () => { if (map._baseMap) map._baseMap.fire('load'); });
    }
    return base;
  }

  kit.Map.include({
    setBaseMap(spec) { return setBaseMap(this, spec); },
    baseMap() { return this._baseMap || null; },
    // Whether the base map is really on the map now: its own layer is there, which it is not until the style is up
    // (the tests wait on this before they ask the map for a tile address).
    baseMapOnMap() { return !!(this._baseMap && this.engine().getLayer(this._baseMap.id)); },
    // How long a tile takes to fade in (0: the moment it is ready). Settings > Interface switches it.
    setTileFade(ms) {
      this._fadeMs = ms;
      const gl = this.engine();
      const id = this._baseMap && this._baseMap.id;
      if (id && gl.getLayer(id)) gl.setPaintProperty(id, 'raster-fade-duration', ms);
      return this;
    }
  });

  kit.BaseMap = BaseMap;
  kit.baseMapProtocol = { scheme: SCHEME, register, handler, addressOf, specs };
})(window.MB);
