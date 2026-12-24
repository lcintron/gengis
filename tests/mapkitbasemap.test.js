'use strict';
// The base map on the map (js/mapkit/basemap.js): one raster source and layer, built from the base map as plain
// data (MB.baseMapSpec) and from nothing else, and fed tile by tile through a protocol of the app's own.
//
// Two things make that route the one it has to be, and both are checked here:
//   - the address the engine holds, logs and shows in a developer tool is gengis://t/<n>/{z}/{x}/{y} - a number and
//     three coordinates. A provider's API key lives in its real address, and the real address exists only inside the
//     <img> this file makes. A tile that fails is refused with a fixed message that names no address at all;
//   - a tile is fetched as an <img>, which is a request the browser calls an image, and sw.js keeps only those
//     (request.destination === 'image'). Fetched any other way, the offline areas and the rolling tile cache would
//     both stop working - which tests/e2e/sw.spec.js proves in a browser, and which is why the <img> is pinned here.
// The addresses themselves are MB.tileAddress's (js/tiles.js), which is also what an offline area is downloaded and
// found again by: what the map asks for and what a download stored can never drift apart.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeDocument, makeWindow } = require('./fakedom');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const PROVIDERS = JSON.parse(read('tests/fixtures/tiles/providers.json')).providers;
const plain = v => JSON.parse(JSON.stringify(v));

/* ---------------------------------------------------------------- the app, with a fake engine under it */

// Every <img> the handler makes, so a test can answer or fail each one by hand.
function loadApp(opts) {
  opts = opts || {};
  const doc = makeDocument(['map']);
  const container = doc.getElementById('map');
  container.clientWidth = 1280;
  container.clientHeight = 800;
  const images = [];
  function FakeImage() {
    const img = { crossOrigin: null, onload: null, onerror: null, _src: '' };
    Object.defineProperty(img, 'src', { get: () => img._src, set(v) { img._src = v; images.push(img); } });
    return img;
  }
  let engine = null;
  const protocols = {};
  const maplibregl = {
    setWorkerUrl() {},
    addProtocol(scheme, handler) { protocols[scheme] = handler; },
    removeProtocol(scheme) { delete protocols[scheme]; },
    Map: function (options) {
      const listeners = {};
      engine = {
        options, sources: {}, layers: {}, paint: {}, minZoom: options.minZoom, maxZoom: options.maxZoom,
        _zoom: options.zoom,
        on(t, fn) { (listeners[t] = listeners[t] || []).push(fn); return engine; },
        once(t, fn) { const wrap = e => { engine.off(t, wrap); fn(e); }; return engine.on(t, wrap); },
        off(t, fn) { const l = listeners[t]; if (l) l.splice(l.indexOf(fn), 1); return engine; },
        fire(t, d) { for (const fn of (listeners[t] || []).slice()) fn(Object.assign({ type: t }, d)); },
        listening: t => (listeners[t] || []).length,
        getCenter: () => ({ lng: options.center[0], lat: options.center[1] }),
        getZoom: () => engine._zoom,
        getMinZoom: () => engine.minZoom,
        getMaxZoom: () => engine.maxZoom,
        setMinZoom(z) { engine.minZoom = z; },
        setMaxZoom(z) { engine.maxZoom = z; },
        getBearing: () => 0, getPitch: () => 0,
        isMoving: () => false, isZooming: () => false, isRotating: () => false, isStyleLoaded: () => true,
        getContainer: () => container,
        getCanvasContainer: () => container,
        getCanvas: () => doc.createElement('canvas'),
        resize() {}, jumpTo(to) { if (to.zoom !== undefined) engine._zoom = to.zoom; }, easeTo(to) { engine.jumpTo(to); },
        flyTo(to) { engine.jumpTo(to); }, fitBounds() {}, cameraForBounds: () => ({ zoom: 9 }), remove() {},
        addSource(id, s) { engine.sources[id] = s; }, removeSource(id) { delete engine.sources[id]; },
        getSource: id => engine.sources[id] || null,
        addLayer(l) { engine.layers[l.id] = l; engine.paint[l.id] = Object.assign({}, l.paint); },
        removeLayer(id) { delete engine.layers[id]; delete engine.paint[id]; },
        getLayer: id => engine.layers[id] || null,
        setPaintProperty(id, k, v) { engine.paint[id] = Object.assign({}, engine.paint[id], { [k]: v }); },
        keyboard: h(), scrollZoom: h(), dragPan: h(), doubleClickZoom: h(), boxZoom: h(), touchZoomRotate: h()
      };
      engine.keyboard.disableRotation = () => {};
      engine.touchZoomRotate.disableRotation = () => {};
      return engine;
      function h() { let on = true; return { enable() { on = true; }, disable() { on = false; }, isEnabled: () => on }; }
    }
  };
  const win = makeWindow(doc, { maplibregl, devicePixelRatio: opts.dpr || 1 });
  const ctx = Object.assign({
    Math, Date, JSON, Number, isNaN, Array, Object, String, WeakMap, Map, Set, Promise, Error, URL, RegExp,
    Image: FakeImage, console: { warn() {}, log() {}, error() {} },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, AbortController,
    requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: () => {}
  }, win);
  vm.createContext(ctx);
  const files = ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js',
    'js/mapkit/map.js', 'js/mapkit/basemap.js', 'js/mapkit/pending.js', 'js/util.js', 'js/store.js',
    'js/mapsources.js', 'js/tiles.js'];
  for (const f of files) vm.runInContext(read(f), ctx, { filename: f });
  const MB = ctx.window.MB;
  MB.settings = { providers: PROVIDERS, keys: {}, dataServices: [], search: {} };
  MB.getProvider = id => PROVIDERS.find(p => p.id === id);
  MB.autosave = () => {};
  MB.toast = m => { (MB.said = MB.said || []).push(m); };
  const map = MB.map = MB.kit.map('map', { center: [40.7128, -74.006], zoom: 13, minZoom: 0, maxZoom: 19 });
  MB.kit.control.attribution({ prefix: false }).addTo(map);
  if (!opts.noStyleYet) engine.fire('load'); // the engine announcing that its style is parsed
  return { MB, map, gl: engine, protocols, images, doc, ctx };
}

// A base map gets a name of its own on the engine's style each time one is put on the map, so what the engine was
// told is always asked for under the name of the base map the app is holding now.
const srcOf = MB => MB.map.engine().getSource(MB.baseLayer.id);
const layerOf = MB => MB.map.engine().getLayer(MB.baseLayer.id);
const paintOf = MB => MB.map.engine().paint[MB.baseLayer.id];

/* ---------------------------------------------------------------- what the engine is given */

test('a base map is one raster source and one raster layer, built from the spec and nothing else', () => {
  const { MB, gl } = loadApp();
  MB.setBasemap('osm');
  const src = srcOf(MB);
  assert.ok(src, 'the source is there');
  assert.equal(src.type, 'raster');
  assert.equal(src.tileSize, 256);
  assert.equal(src.maxzoom, 19, 'OpenStreetMap\'s own deepest level');
  assert.equal(src.minzoom, 0);
  assert.deepEqual(plain(src.tiles), ['gengis://t/1/{z}/{x}/{y}'], 'addressed through the app\'s own protocol');
  assert.equal(layerOf(MB).type, 'raster');
  assert.equal(layerOf(MB).source, MB.baseLayer.id);
  // and the map follows the base map's own zoom range, as it always has
  assert.equal(MB.map.getMaxZoom(), 19);
  MB.setBasemap('topo');
  assert.equal(MB.map.getMaxZoom(), 17, 'OpenTopoMap stops shallower');
  assert.equal(srcOf(MB).maxzoom, 17);
});

// The engine refuses a source until its style is up, which is a frame or two after the map is made - and the app
// sets its base map during start-up, before that. Setting it then threw "Style is not done loading" out of start-up
// and left the app without a map at all.
test('a base map set before the engine\'s style is up waits for it, and only the last one asked for arrives', () => {
  const { MB, gl } = loadApp({ noStyleYet: true });
  MB.setBasemap('osm');
  assert.equal(MB.state.basemap, 'osm', 'the app holds it at once');
  assert.ok(MB.baseLayer, 'and so does MB.baseLayer, because js/store.js asks it in the same breath');
  assert.equal(srcOf(MB), null, 'but the engine has not been told yet');
  assert.equal(MB.map.baseMapOnMap(), false, 'which is what a test waits on');
  // a project opening a moment later asks for its own base map before the style is up
  MB.setBasemap('esriSat');
  gl.fire('load');
  const src = srcOf(MB);
  assert.ok(src, 'the style is up: the base map is on the map');
  assert.equal(MB.map.baseMapOnMap(), true);
  assert.equal(Object.keys(gl.sources).length, 1, 'the one that was asked for last, and only that one');
  const asked = MB.kit.baseMapProtocol.addressOf(src.tiles[0].replace('{z}', '12').replace('{x}', '1').replace('{y}', '2'));
  assert.match(asked, /server\.arcgisonline\.com/, 'and it is Esri World Imagery, not the OpenStreetMap asked for first');
  // from here on a base map arrives at once
  MB.setBasemap('osm');
  assert.match(MB.kit.baseMapProtocol.addressOf(srcOf(MB).tiles[0].replace('{z}', '12').replace('{x}', '1').replace('{y}', '2')),
    /tile\.openstreetmap\.org/);
});

// The engine's own isStyleLoaded() answers no while any source still has a tile in flight, which on a map that is
// drawing tiles is most of the time. Asking it before swapping a base map made the swap a silent no-op whenever the
// map was busy: the app said the new base map was on screen while the page went on asking the old one for tiles.
test('a base map is swapped while the map is busy loading tiles', () => {
  const { MB, gl } = loadApp();
  MB.setBasemap('osm');
  gl.isStyleLoaded = () => false; // the engine is loading tiles: its style "is not loaded"
  MB.setBasemap('esriSat');
  const asked = MB.kit.baseMapProtocol.addressOf(srcOf(MB).tiles[0].replace('{z}', '12').replace('{x}', '1').replace('{y}', '2'));
  assert.match(asked, /server\.arcgisonline\.com/, 'the base map the app says is on screen is the one the engine asks for');
  assert.equal(MB.map.baseMapOnMap(), true);
});

test('a 512 px provider is a 512 px source, whose grid is one level coarser than the map\'s zoom', () => {
  const { MB, gl } = loadApp();
  MB.setBasemap('custom:big512');
  const src = srcOf(MB);
  assert.equal(src.tileSize, 512);
  assert.equal(src.maxzoom, 19, 'the provider\'s zoom 20 is level 19 of its own grid');
  assert.equal(MB.map.getMaxZoom(), 20, 'while the map still goes to 20');
  // the level the address names at the zoom the map is at
  MB.map.setView([40.7128, -74.006], 12, { animate: false });
  assert.equal(MB.baseLayer.tileLevel(), 11);
  assert.equal(MB.baseLayer.tileZoom(), 12);
});

test('a provider\'s coverage is the box the engine is given, so nothing outside it is ever asked for', () => {
  const { MB, gl } = loadApp();
  MB.setBasemap('custom:bounded');
  assert.deepEqual(plain(srcOf(MB).bounds), [-74.3, 40.4, -73.6, 41], 'west, south, east, north');
  assert.equal(srcOf(MB).minzoom, 6, 'and its own levels');
  assert.equal(srcOf(MB).maxzoom, 14);
  MB.setBasemap('osm');
  assert.equal('bounds' in srcOf(MB), false, 'a provider with no coverage area is asked for the world');
});

test('the base map on screen is swapped, not stacked: the one before it goes, credits and all', () => {
  const { MB, gl } = loadApp();
  MB.setBasemap('osm');
  const first = MB.baseLayer;
  assert.match(MB.map.attributionControl.getContainer().innerHTML, /OpenStreetMap/);
  MB.setBasemap('esriSat');
  assert.notEqual(MB.baseLayer, first);
  assert.equal(Object.keys(gl.sources).length, 1, 'one source, not two');
  assert.equal(Object.keys(gl.layers).length, 1);
  const credits = MB.map.attributionControl.getContainer().innerHTML;
  assert.match(credits, /Esri/);
  assert.equal(/OpenStreetMap/.test(credits), false, 'the base map that went took its credit with it');
});

// A build with gaps must never write a base map of its own into a project. The project keeps the one it asks for,
// the default imagery is shown in its place, and the app says so - because a user who opened that project on a
// release would otherwise find its base map quietly changed, with nothing to say why.
test('a base map this build cannot draw is still the project\'s own, with the default imagery shown in its place', () => {
  const { MB, gl } = loadApp();
  MB.setBasemap('osm');
  MB.setBasemap('custom:blend'); // several pictures stacked per tile: js/mapkit/pending.js, area "tiles"
  assert.equal(MB.state.basemap, 'custom:blend', 'the project keeps the base map it asks for');
  const shown = MB.kit.baseMapProtocol.addressOf(srcOf(MB).tiles[0].replace('{z}', '12').replace('{x}', '1').replace('{y}', '2'));
  assert.match(shown, /server\.arcgisonline\.com/, 'and the default imagery is what is drawn');
  const said = (MB.said || []).join(' | ');
  assert.match(said, /not available in this build/, 'the app says why: ' + said);
  assert.match(said, /keeps it/, 'and that the project keeps its own');
  assert.match(said, /Esri World Imagery/, 'and what is shown instead');

  // a provider with no address at all can never be drawn, and is kept the same way
  MB.settings.providers = PROVIDERS.concat([{ id: 'blank', name: 'No address', type: 'xyz', url: '', key: '', maxZoom: 19, subdomains: 'abc', attribution: 'test' }]);
  MB.getProvider = id => MB.settings.providers.find(p => p.id === id);
  MB.said = [];
  MB.setBasemap('custom:blank');
  assert.equal(MB.state.basemap, 'custom:blank');
  assert.ok(MB.map.baseMapOnMap(), 'there is still a map on screen');
  assert.match((MB.said || []).join(' | '), /no tile address/);
});

test('a project whose base map this build cannot draw still comes up with a map on screen', () => {
  const { MB, gl } = loadApp({ noStyleYet: true });
  // as js/project.js does it while a project is opened, before the engine's style is up
  MB.setBasemap('custom:blend');
  gl.fire('load');
  assert.equal(MB.state.basemap, 'custom:blend');
  assert.ok(srcOf(MB), 'the map has a base map');
  assert.equal(MB.map.baseMapOnMap(), true);
});

test('the base map already on screen, asked for again, is not rebuilt - and one really edited is', () => {
  const { MB, gl } = loadApp();
  MB.setBasemap('custom:letters');
  const was = MB.baseLayer, id = MB.baseLayer.id;
  let told = 0;
  MB.on('basemap', () => told++);
  MB.setBasemap('custom:letters');
  assert.equal(MB.baseLayer, was, 'the same base map: nothing is taken off the map and asked for again');
  assert.equal(gl.getSource(id), gl.getSource(MB.baseLayer.id));
  assert.equal(told, 1, 'and everything that follows the base map is still told');

  // the provider edited in Settings is another base map, and is built
  MB.settings.providers = PROVIDERS.map(p => (p.id === 'letters' ? Object.assign({}, p, { url: 'https://tiles.example.com/other/{z}/{x}/{y}.png' }) : p));
  MB.getProvider = i => MB.settings.providers.find(p => p.id === i);
  MB.setBasemap('custom:letters');
  assert.notEqual(MB.baseLayer, was, 'another address: another base map');
  assert.match(MB.kit.baseMapProtocol.addressOf(gl.getSource(MB.baseLayer.id).tiles[0].replace('{z}', '12').replace('{x}', '1').replace('{y}', '2')),
    /\/other\//);
});

test('a base map this device does not know falls back to the default, as it always has', () => {
  const { MB, gl } = loadApp();
  MB.setBasemap('nosuchbasemap');
  assert.equal(MB.state.basemap, 'esriSat');
  assert.ok(srcOf(MB), 'and there is a base map on the map');
  MB.setBasemap('custom:no-such-provider');
  assert.equal(MB.state.basemap, 'esriSat');
});

test('how long a tile takes to fade in is the map\'s own paint property, set before or after the base map', () => {
  const { MB, gl } = loadApp();
  MB.map.setTileFade(0);
  MB.setBasemap('osm');
  assert.equal(paintOf(MB)['raster-fade-duration'], 0, 'set before there was a layer, it is in the layer');
  MB.map.setTileFade(200);
  assert.equal(paintOf(MB)['raster-fade-duration'], 200, 'and after, on the layer that is there');
  assert.match(read('js/ui.js'), /MB\.map\.setTileFade\(on \? TILE_FADE_MS : 0\)/, 'Settings > Interface switches it');
});

/* ---------------------------------------------------------------- the addresses */

test('the address the engine holds carries a number, and never a provider or a key', () => {
  const { MB, gl } = loadApp();
  MB.settings.keys = { carto: 'secret-key-abc' };
  MB.setBasemap('cartoVoyager');
  const template = srcOf(MB).tiles[0];
  assert.match(template, /^gengis:\/\/t\/\d+\/\{z\}\/\{x\}\/\{y\}$/, 'a number and three coordinates: ' + template);
  assert.equal(/carto|secret-key-abc|https?:/.test(template), false, 'nothing of the provider is in it');
  // the real address, which exists only inside the <img>, does carry the key
  const real = MB.kit.baseMapProtocol.addressOf(template.replace('{z}', '12').replace('{x}', '1205').replace('{y}', '1539'));
  assert.match(real, /basemaps\.cartocdn\.com/);
  assert.match(real, /key=secret-key-abc/);
});

test('every tile is asked for at the address the app itself works out, for every kind of base map', () => {
  const { MB, gl } = loadApp();
  // One per way an address is built, bar the blended source this build refuses: plain letters, a list of servers,
  // rows from the south, 512 px tiles, a quadkey, and the built-in whose address puts the row before the column.
  for (const key of ['osm', 'esriSat', 'custom:letters', 'custom:list', 'custom:tms', 'custom:big512', 'custom:quad']) {
    MB.setBasemap(key);
    assert.equal(MB.state.basemap, key, key + ': it is the base map in use');
    const template = srcOf(MB).tiles[0];
    const spec = MB.tileAddress.spec(key);
    for (const [z, x, y] of [[12, 1205, 1539], [3, 4, 2], [0, 0, 0]]) {
      const asked = MB.kit.baseMapProtocol.addressOf(`${template.replace('{z}', z).replace('{x}', x).replace('{y}', y)}`);
      const want = MB.tileAddress.urlsAt(spec, x, y, z);
      assert.equal(asked, want[0], `${key}: tile ${z}/${x}/${y}`);
    }
  }
});

test('a high-density screen asks for the @2x tiles, which is what an offline area holds there', () => {
  const { MB, gl } = loadApp({ dpr: 2 });
  MB.setBasemap('cartoLight');
  const template = srcOf(MB).tiles[0];
  const asked = MB.kit.baseMapProtocol.addressOf(template.replace('{z}', '12').replace('{x}', '1205').replace('{y}', '1539'));
  assert.match(asked, /@2x\.png$/);
  assert.equal(asked, MB.tileAddress.urlsAt(MB.tileAddress.spec('cartoLight'), 1205, 1539, 12)[0]);
});

test('an address the app cannot work out is no tile at all, never half an address', () => {
  const { MB } = loadApp();
  MB.setBasemap('osm');
  const P = MB.kit.baseMapProtocol;
  assert.equal(P.addressOf('gengis://t/99/12/1/2'), null, 'a base map that is no longer on screen');
  assert.equal(P.addressOf('gengis://t/1/12/1'), null, 'an address that is not one');
  assert.equal(P.addressOf('https://tiles.example.com/1/2/3.png'), null, 'and nothing of another scheme');
  // a template with a placeholder nothing can answer throws inside MB.tileAddress, and the handler refuses the tile
  MB.settings.providers = PROVIDERS.concat([{ id: 'nope', name: 'Unfillable', type: 'xyz', key: '',
    url: 'https://tiles.example.com/{z}/{x}/{nothing}.png', subdomains: 'abc', maxZoom: 19, tileSize: 256, attribution: 'test' }]);
  MB.getProvider = id => MB.settings.providers.find(p => p.id === id);
  MB.setBasemap('custom:nope');
  return P.handler({ url: 'gengis://t/' + 2 + '/12/1/2' }, { signal: { addEventListener() {} } })
    .then(() => assert.fail('the tile must be refused'), e => assert.match(e.message, /^tile not available$/));
});

/* ---------------------------------------------------------------- how a tile is fetched */

test('a tile is fetched as an <img crossorigin>, which is the request the service worker caches', async () => {
  const { MB, gl, images } = loadApp();
  MB.setBasemap('custom:letters');
  const template = srcOf(MB).tiles[0];
  const url = template.replace('{z}', '12').replace('{x}', '1205').replace('{y}', '1539');
  const abort = { signal: { addEventListener() {} } };
  const pending = MB.kit.baseMapProtocol.handler({ url }, abort);
  assert.equal(images.length, 1, 'one image request');
  const img = images[0];
  assert.equal(img.crossOrigin, 'anonymous', 'so a tile can be drawn into an exported picture');
  assert.equal(img.src, MB.tileAddress.urlsAt(MB.tileAddress.spec('custom:letters'), 1205, 1539, 12)[0]);
  img.onload();
  const got = await pending;
  assert.equal(got.data, img, 'the element itself is what the engine is handed');
  // sw.js keeps a tile only when the browser says the request was for an image
  assert.match(read('sw.js'), /const keep = req\.destination === 'image';/);
});

test('a tile that fails is refused with a message that holds no address at all', async () => {
  const { MB, gl, images } = loadApp();
  MB.settings.keys = { carto: 'secret-key-abc' };
  MB.setBasemap('cartoVoyager');
  const url = srcOf(MB).tiles[0].replace('{z}', '12').replace('{x}', '1205').replace('{y}', '1539');
  const pending = MB.kit.baseMapProtocol.handler({ url }, { signal: { addEventListener() {} } });
  images[0].onerror(new Error('net::ERR_CERT_AUTHORITY_INVALID at https://a.basemaps.cartocdn.com/...?key=secret-key-abc'));
  await pending.then(() => assert.fail('it must be refused'), e => {
    assert.equal(e.message, 'tile not loaded', 'a fixed message');
    assert.equal(/secret-key-abc|cartocdn|https?:/.test(e.message), false, 'with nothing of the address in it');
  });
  // nor is one logged: the engine's own error channel is read and dropped, counted and nothing more
  assert.match(read('js/mapkit/map.js'), /this\._gl\.on\('error', \(\) => \{ this\._tileErrors\+\+; \}\);/);
  assert.equal(/console\.(log|warn|error)/.test(read('js/mapkit/basemap.js')), false, 'and js/mapkit/basemap.js logs nothing');
});

test('a tile the engine no longer wants is dropped: the image is let go and the request refused', async () => {
  const { MB, gl, images } = loadApp();
  MB.setBasemap('custom:letters');
  const url = srcOf(MB).tiles[0].replace('{z}', '12').replace('{x}', '1205').replace('{y}', '1539');
  let onAbort = null;
  const pending = MB.kit.baseMapProtocol.handler({ url }, { signal: { addEventListener: (t, fn) => { onAbort = fn; } } });
  assert.equal(typeof onAbort, 'function', 'the handler listens for the engine giving up');
  onAbort();
  assert.equal(images[0].src, '', 'the image is let go, so the browser stops fetching it');
  await pending.then(() => assert.fail('it must be refused'), e => assert.match(e.message, /canceled/));
});

/* ---------------------------------------------------------------- what the app then holds */

test('MB.baseLayer answers what the app asks a base map, and nothing of the engine', () => {
  const { MB } = loadApp();
  MB.setBasemap('osm');
  const base = MB.baseLayer;
  assert.equal(base.getAttribution(), MB.basemaps.osm.attribution, 'what it credits (js/export.js reads this)');
  assert.equal(base.tileSize(), 256);
  MB.map.setView([40.7128, -74.006], 12, { animate: false });
  assert.equal(base.tileLevel(), 12);
  assert.deepEqual(plain(base.urlsAt(1205, 1539)), plain(MB.tileAddress.urlsAt(MB.tileAddress.spec('osm'), 1205, 1539, 12)));
  // and the busy pill hears it load (js/busy.js hooks these two)
  const heard = [];
  base.on('loading', () => heard.push('loading'));
  base.on('load', () => heard.push('load'));
  MB.map.engine().fire('dataloading', { sourceId: MB.baseLayer.id, dataType: 'source' });
  MB.map.engine().fire('idle');
  assert.deepEqual(heard, ['loading', 'load']);
});

// The same promise one level up: 'basemap' is also emitted for a base map that is already on screen (the menu, a
// project that names the one in use, a provider saved with nothing changed), and the pill's hook is called with the
// layer it already listens to. Hooking it again each time made one tile load say "loading" as many times as the base
// map had been announced.
test('the busy pill listens to each base layer once, however often the base map is announced', () => {
  const { MB, ctx, doc } = loadApp();
  doc.add('mapwrap', doc.createElement('div')); // the pill's host, which the page has
  vm.runInContext(read('js/busy.js'), ctx, { filename: 'js/busy.js' });
  MB.setBasemap('osm');
  MB.busy.init();
  const calls = [];
  MB.busy.set = k => calls.push('set ' + k);
  MB.busy.clear = k => calls.push('clear ' + k);

  for (let i = 0; i < 4; i++) MB.setBasemap('osm'); // the base map on screen, asked for again: no new layer
  calls.length = 0;
  MB.baseLayer.fire('loading');
  MB.baseLayer.fire('load');
  assert.deepEqual(calls, ['set tiles', 'clear tiles'], 'one tile load is one "loading" and one "load"');

  // and a base map really swapped is listened to, once
  MB.setBasemap('topo');
  calls.length = 0;
  MB.baseLayer.fire('loading');
  assert.deepEqual(calls, ['set tiles']);
});

test('swapping base maps does not pile up listeners on the engine', () => {
  const { MB, gl } = loadApp();
  MB.setBasemap('osm');
  const after = [gl.listening('idle'), gl.listening('dataloading')];
  assert.equal(after[1], 1, 'the base map is listened for once');
  for (const key of ['esriSat', 'topo', 'osm', 'cartoLight']) MB.setBasemap(key);
  assert.deepEqual([gl.listening('idle'), gl.listening('dataloading')], after,
    'and four base maps later it is still listened for the same number of times, not once per base map');
});
