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
        isSourceLoaded: () => true, // the engine's own answer: "nothing in flight", a tile that failed included
        getContainer: () => container,
        getCanvasContainer: () => container,
        getCanvas: () => doc.createElement('canvas'),
        resize() {}, jumpTo(to) { if (to.zoom !== undefined) engine._zoom = to.zoom; }, easeTo(to) { engine.jumpTo(to); },
        flyTo(to) { engine.jumpTo(to); }, fitBounds() {}, cameraForBounds: () => ({ zoom: 9 }), remove() {},
        addSource(id, s) { engine.sources[id] = s; }, removeSource(id) { delete engine.sources[id]; },
        getSource: id => engine.sources[id] || null,
        addLayer(l) { engine.layers[l.id] = l; engine.paint[l.id] = Object.assign({}, l.paint); },
        removeLayer(id) { delete engine.layers[id]; delete engine.paint[id]; },
        refreshTiles() {},
        getLayer: id => engine.layers[id] || null,
        setPaintProperty(id, k, v) { engine.paint[id] = Object.assign({}, engine.paint[id], { [k]: v }); },
        getPaintProperty: (id, k) => (engine.paint[id] || {})[k],
        keyboard: h(), scrollZoom: h(), dragPan: h(), doubleClickZoom: h(), boxZoom: h(), touchZoomRotate: h()
      };
      engine.keyboard.disableRotation = () => {};
      engine.touchZoomRotate.disableRotation = () => {};
      return engine;
      function h() { let on = true; return { enable() { on = true; }, disable() { on = false; }, isEnabled: () => on }; }
    }
  };
  const win = makeWindow(doc, { maplibregl, devicePixelRatio: opts.dpr || 1 });
  // A canvas, as far as composing a blended tile uses one: what was drawn on it, in order, and at what alpha.
  const drawn = [];
  const makeCanvas = () => {
    const c = { width: 0, height: 0, _ctx: null };
    c.getContext = () => (c._ctx = c._ctx || {
      globalAlpha: 1,
      drawImage(img, x, y, w, h) { drawn.push({ src: img._src, alpha: c._ctx.globalAlpha, w, h }); }
    });
    return c;
  };
  const document = Object.assign({}, win.document, {
    createElement: tag => (tag === 'canvas' ? makeCanvas() : win.document.createElement(tag))
  });
  const ctx = Object.assign({
    Math, Date, JSON, Number, isNaN, Array, Object, String, WeakMap, Map, Set, Promise, Error, URL, RegExp,
    Image: FakeImage, console: { warn() {}, log() {}, error() {} },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, AbortController,
    requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: () => {},
    createImageBitmap: canvas => Promise.resolve({ blended: true, width: canvas.width, height: canvas.height })
  }, win, { document });
  vm.createContext(ctx);
  const files = ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js',
    'js/mapkit/map.js', 'js/mapkit/basemap.js', 'js/util.js', 'js/store.js',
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
  return { MB, map, gl: engine, protocols, images, drawn, doc, ctx };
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
test('a base map with no address of any kind is still the project\'s own, with the default imagery in its place', () => {
  const { MB } = loadApp();
  MB.setBasemap('osm');
  // a provider with no address at all can never be drawn: the project keeps it, the map shows the default
  MB.settings.providers = PROVIDERS.concat([{ id: 'blank', name: 'No address', type: 'xyz', url: '', key: '', maxZoom: 19, subdomains: 'abc', attribution: 'test' }]);
  MB.getProvider = id => MB.settings.providers.find(p => p.id === id);
  MB.said = [];
  MB.setBasemap('custom:blank');
  assert.equal(MB.state.basemap, 'custom:blank', 'the project keeps the base map it asks for');
  assert.ok(MB.map.baseMapOnMap(), 'there is still a map on screen');
  const shown = MB.kit.baseMapProtocol.addressOf(srcOf(MB).tiles[0].replace('{z}', '12').replace('{x}', '1').replace('{y}', '2'));
  assert.match(shown, /server\.arcgisonline\.com/, 'and the default imagery is what is drawn');
  const said = (MB.said || []).join(' | ');
  assert.match(said, /no tile address/, 'the app says why: ' + said);
  assert.match(said, /keeps it/, 'and that the project keeps its own');
  assert.match(said, /Esri World Imagery/, 'and what is shown instead');
  // and that is the base map a download would store, because it is the one on screen
  assert.equal(MB.shownBasemap(), 'esriSat');
});

test('a project whose base map has no address still comes up with a map on screen', () => {
  const { MB, gl } = loadApp({ noStyleYet: true });
  MB.settings.providers = PROVIDERS.concat([{ id: 'blank', name: 'No address', type: 'xyz', url: '', key: '', maxZoom: 19, subdomains: 'abc', attribution: 'test' }]);
  MB.getProvider = id => MB.settings.providers.find(p => p.id === id);
  // as js/project.js does it while a project is opened, before the engine's style is up
  MB.setBasemap('custom:blank');
  gl.fire('load');
  assert.equal(MB.state.basemap, 'custom:blank');
  assert.ok(srcOf(MB), 'the map has a base map');
  assert.equal(MB.map.baseMapOnMap(), true);
});

/* A blended base map - several tile sources drawn over one another - is drawn like any other: the engine is given
 * one address of the app's own and this file composes the sublayers behind it (tests/e2e/blended.spec.js watches
 * that happen in a browser). */
test('a blended base map is drawn, and the engine is told one address of our own for it', () => {
  const { MB } = loadApp();
  MB.said = [];
  MB.setBasemap('custom:blend');
  assert.equal(MB.state.basemap, 'custom:blend', 'it is the base map in use');
  assert.deepEqual(MB.said, [], 'nothing is refused and nothing is said');
  const src = srcOf(MB);
  assert.ok(src, 'the map has a base map');
  assert.match(src.tiles[0], /^gengis:\/\/t\/\d+\/\{z\}\/\{x\}\/\{y\}$/, 'addressed by a number of ours');
  assert.equal(JSON.stringify(src).includes('tiles.example.com'), false, 'and by nothing of the provider');

  // behind that address: one picture per sublayer that reaches this level, each with the alpha it is drawn at
  const url = src.tiles[0].replace('{z}', '12').replace('{x}', '1').replace('{y}', '2');
  const parts = MB.kit.baseMapProtocol.picturesOf(url);
  assert.equal(parts.length, 2, 'both sublayers');
  assert.match(parts[0].url, /\/base\//);
  assert.equal(parts[0].alpha, 1);
  assert.match(parts[1].url, /\/overlay\//);
  assert.equal(parts[1].alpha, 0.45, 'at the alpha the source gives it');
  // a single picture still has one address, so the rest of the app can go on asking for it
  MB.setBasemap('osm');
  const one = srcOf(MB).tiles[0].replace('{z}', '12').replace('{x}', '1').replace('{y}', '2');
  assert.match(MB.kit.baseMapProtocol.addressOf(one), /tile\.openstreetmap\.org/);
});

test('a level no sublayer of a blended source reaches has no tile at all', () => {
  const { MB } = loadApp();
  MB.setBasemap('custom:blend');
  const at = z => MB.kit.baseMapProtocol.picturesOf(srcOf(MB).tiles[0].replace('{z}', String(z)).replace('{x}', '1').replace('{y}', '2'));
  // the fixture's sublayers are 0-18 and 10-16: below 10 only the lower one is drawn
  assert.equal(at(12).length, 2);
  assert.equal(at(5).length, 1, 'only the sublayer that reaches that level');
  assert.match(at(5)[0].url, /\/base\//);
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

test('a tile appears the moment it is ready, unless a fade was asked for', () => {
  const { MB, gl } = loadApp();
  // The engine takes the length of a fade from a change of the property, and not from a layer as it is added.
  const fading = {};
  const set = gl.setPaintProperty;
  gl.setPaintProperty = (id, k, v) => { if (k === 'raster-fade-duration' && gl.paint[id][k] !== v) fading[id] = v; set(id, k, v); };
  MB.setBasemap('osm');
  assert.equal(paintOf(MB)['raster-fade-duration'], 0);
  MB.map.setTileFade(200);
  assert.equal(paintOf(MB)['raster-fade-duration'], 200);
  assert.equal(fading[MB.baseLayer.id], 200, 'asked for, on the base map that is there');
  MB.setBasemap('topo');
  assert.equal(paintOf(MB)['raster-fade-duration'], 200);
  assert.equal(fading[MB.baseLayer.id], 200, 'and on the next one');
  MB.map.setTileFade(0);
  assert.equal(fading[MB.baseLayer.id], 0);
  assert.match(read('js/ui.js'), /const on = !!\(MB\.settings && MB\.settings\.tileFade === true\)/, 'off until it is asked for');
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
  // One per way an address is built, bar the blended source, which has cases of its own: plain letters, a list of servers,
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
  assert.match(read('js/mapkit/map.js'), /this\._gl\.on\('error', e => \{\s*this\._tileErrors\+\+;\s*if \(e && \(e\.tile \|\| e\.sourceId\)\) this\._gl\.triggerRepaint\(\);\s*\}\);/);
  assert.equal(/console\.(log|warn|error)/.test(read('js/mapkit/basemap.js')), false, 'and js/mapkit/basemap.js logs nothing');
});

// With only coarser levels on the device, a map zoomed in with no network stayed empty until it was moved.
test('a tile that cannot be had is refused as not there, for the engine to go on to a coarser one, and one frame is asked for', async () => {
  const { MB, gl, images } = loadApp();
  MB.setBasemap('osm');
  const { handler } = MB.kit.baseMapProtocol, template = srcOf(MB).tiles[0];
  const at = (z, x, y) => template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  let frames = 0;
  gl.triggerRepaint = () => { frames++; };
  const refusals = [[12, 1205, 1539], [12, 1206, 1539], [12, 1207, 1539]].map(t => handler({ url: at(...t) }, null).then(() => null, e => e.status));
  images.slice(-3).forEach(i => i.onerror());
  assert.deepEqual(await Promise.all(refusals), [404, 404, 404]);
  assert.equal(frames, 0, 'not before the engine has heard of them');
  await new Promise(r => setTimeout(r, 5));
  assert.equal(frames, 1, 'one for all of them');

  // one the map has moved away from is no refusal
  let stop;
  const left = handler({ url: at(12, 1208, 1539) }, { signal: { addEventListener: (type, fn) => { stop = fn; } } }).then(() => null, e => e);
  stop();
  assert.equal((await left).status, undefined);
  await new Promise(r => setTimeout(r, 5));
  assert.equal(frames, 1);
  assert.ok(read('vendor/maplibre/maplibre-gl-csp.js').includes('e.state="errored",404!==t.status?this._source.fire(new Mt(te(t),{tile:e})):this.update(this.transform,this.terrain)'),
    'the engine still looks for a coarser tile at once where one is not there, and only then');
});

/* ---------------------------------------------------------------- the connection coming back */

// A map at rest with a few tiles, a server that is there or not, and the engine's own keeper of the tiles.
// (v.refuse: the addresses it refuses; v.gone: those that cannot be reached though the others can)
function cutOffView(app, basemap) {
  const { MB, gl, images, ctx } = app;
  const v = { online: true, refuse: () => false, calls: [], pictures: [], shown: [], tiles: [], gone: () => false };
  ctx.location = { href: 'https://app.test/' };
  ctx.fetch = (url, o) => { v.calls.push(o.method + ' ' + url); return v.online && !v.gone(url) ? Promise.resolve({ type: 'opaque' }) : Promise.reject(new TypeError('Failed to fetch')); };
  if (basemap) MB.setBasemap(basemap);
  const base = MB.baseLayer, load = tile => {
    const c = tile.tileID.canonical, n = images.length;
    const p = MB.kit.baseMapProtocol.handler({ url: srcOf(MB).tiles[0].replace('{z}', c.z).replace('{x}', c.x).replace('{y}', c.y) }, null)
      .then(() => { tile.state = 'loaded'; }, e => { assert.equal(e.status, 404); tile.state = 'errored'; });
    for (const img of images.slice(n)) { v.pictures.push(img._src); if (v.online && !v.gone(img._src) && !v.refuse(img._src)) img.onload(); else img.onerror(); }
    return p;
  };
  const keeper = {
    areTilesLoaded: () => v.tiles.every(t => t.state === 'loaded' || t.state === 'errored'),
    _inViewTiles: { getAllTiles: () => v.tiles, getAllIds: () => v.tiles.map((t, i) => String(i)), getTileById: i => v.tiles[+i] },
    _reloadTile(i, state) { const t = v.tiles[+i]; v.shown.push([t.tileID.canonical.z, t.state, state]); t.state = state; return load(t); }
  };
  gl.style = { tileManagers: { [base.id]: keeper } };
  gl.refreshTiles = (id, list) => { for (const c of list) { const t = v.tiles.find(x => x.tileID.canonical.z === c.z && x.tileID.canonical.x === c.x && x.tileID.canonical.y === c.y); v.shown.push([c.z, t.state, 'refresh']); load(t); } };
  v.base = base;
  const make = ([z, x, y]) => { const t = { state: 'loading', tileID: { canonical: { z, x, y } } }; t.hasData = () => t.state === 'loaded'; return t; };
  v.show = async at => { v.tiles = at.map(make); await Promise.all(v.tiles.map(load)); await v.idle(); };
  v.add = async at => { v.tiles.push(make(at)); await load(v.tiles[v.tiles.length - 1]); await v.idle(); };
  // The engine falls idle after a frame, as often as there is something to draw. A coarser tile it holds only while a
  // finer one under it is missing.
  const over = (c, f) => f.z > c.z && f.x >> (f.z - c.z) === c.x && f.y >> (f.z - c.z) === c.y;
  v.idle = async () => {
    for (let i = 0; i < 8; i++) {
      v.tiles = v.tiles.filter(t => { const finer = v.tiles.filter(f => over(t.tileID.canonical, f.tileID.canonical)); return !finer.length || finer.some(f => !f.hasData()); });
      gl.fire('idle');
      await new Promise(r => setTimeout(r, 3));
    }
  };
  v.states = () => v.tiles.map(t => t.state).join(' ');
  v.since = () => { const s = { calls: v.calls.splice(0), pictures: v.pictures.splice(0).length }; return s; };
  return v;
}
const AT_13 = [[13, 2411, 3079], [13, 2412, 3079], [12, 1205, 1539], [12, 1206, 1539]]; // two tiles, and the coarser ones above them

test('tiles that failed for want of a connection are asked for again when it is back, once, the finest of them only', async () => {
  const app = loadApp(), v = cutOffView(app, 'osm');
  v.online = false;
  await v.show(AT_13);
  assert.equal(v.states(), 'errored errored errored errored');
  const first = v.since();
  assert.equal(first.pictures, 4);
  assert.ok(first.calls.length && first.calls.every(c => /^HEAD https:\/\/[^/]+\/$/.test(c)), 'the server is called at its bare address: ' + first.calls);
  await v.idle();
  assert.deepEqual(v.since(), { calls: [], pictures: 0 }, 'a map at rest calls nobody');

  app.gl.fire('moveend'); // moved, still without a connection
  await v.idle();
  const second = v.since();
  assert.ok(second.calls.length > 0);
  assert.equal(second.pictures, 0, 'no tile is tried while its server is not there');

  v.online = true;
  await v.idle();
  assert.deepEqual(v.since(), { calls: [], pictures: 0 }, 'nothing says that it is back');
  let pill = 0;
  v.base.on('loading', () => pill++);
  app.gl.fire('moveend');
  await v.idle();
  assert.equal(v.states(), 'loaded loaded');
  assert.deepEqual(v.shown, [[13, 'errored', 'loading'], [13, 'errored', 'loading']], 'as tiles without a picture: what is drawn in their place stays');
  assert.equal(v.since().pictures, 2, 'each once');
  assert.ok(pill > 0, 'and the map says that it is loading');
  const engine = read('vendor/maplibre/maplibre-gl-csp.js');
  for (const has of ['_reloadTile(e,t){return n(this,void 0,void 0,(function*(){const i=this._inViewTiles.getTileById(e);i&&("loading"!==i.state&&(i.state=t),yield this._loadTile(i,e,t))}))}',
    'getAllIds(e=!1){return e?', 'getTileById(e){return this._tiles[e]}']) assert.ok(engine.includes(has), has);
});

test('a break that is over before its server is called: a view with nothing in it is asked for once more', async () => {
  const app = loadApp(), v = cutOffView(app, 'osm');
  // the tiles fail, and by the time the map is at rest the server is there
  const breakOff = async at => { v.gone = url => !/\/$/.test(url); const shown = v.show(at); v.gone = () => false; await shown; };
  await breakOff(AT_13);
  assert.equal(v.states(), 'loaded loaded');
  assert.equal(v.since().pictures, 4 + 2, 'the finest, once');
  await breakOff(AT_13); // and again, tiles having come in between
  assert.equal(v.states(), 'loaded loaded');
  v.since();

  // a server that really refuses everything (a key that is wrong): that one round, and no other wherever the map goes
  v.refuse = () => true;
  await v.show(AT_13);
  assert.equal(v.since().pictures, 4 + 2);
  for (const x of [100, 200, 300]) {
    await v.show([[13, x, 3079], [13, x + 1, 3079]]);
    app.gl.fire('moveend'); await v.idle();
    assert.equal(v.since().pictures, 2, 'each as often as ever');
  }
  // with something drawn, coarser as it may be, an answer is an answer
  v.refuse = src => /\/13\//.test(src);
  await v.show(AT_13);
  assert.equal(v.states(), 'errored errored loaded loaded');
  assert.equal(v.since().pictures, 4);
});

test('a server that answers once its tiles have left the view leaves the map loaded', async () => {
  const app = loadApp(), v = cutOffView(app, 'osm');
  v.online = false;
  await v.show([[13, 2411, 3079]]);
  let answer, pill = 0;
  app.ctx.fetch = () => new Promise(done => { answer = done; });
  app.gl.fire('moveend');
  await v.idle();
  assert.ok(answer, 'the server is called');
  v.online = true;
  await v.show([[13, 100, 3079]]); // far away, and in
  v.since();
  v.base.on('loading', () => pill++);
  answer({ type: 'opaque' });
  await v.idle();
  assert.deepEqual([pill, v.since().pictures, v.states()], [0, 0, 'loaded'], 'nothing is asked for, and nothing is said to be loading');
});

test('a tile the server refused is not asked for again, whatever comes after it', async () => {
  const app = loadApp(), v = cutOffView(app, 'osm');
  v.refuse = src => /2411/.test(src); // past the edge of a regional map
  await v.show([[13, 2411, 3079], [13, 2412, 3079]]);
  assert.equal(v.states(), 'errored loaded');
  assert.equal(v.since().calls.length, 1, 'its server is called once, and answers');
  for (let i = 0; i < 3; i++) { app.gl.fire('moveend'); await v.idle(); }
  assert.deepEqual(v.since(), { calls: [], pictures: 0 });
});

test('where the finer tile is then refused by the server, the coarser one that was cut off is asked for', async () => {
  const app = loadApp(), v = cutOffView(app, 'osm');
  v.online = false;
  await v.show(AT_13);
  v.since(); v.online = true; v.refuse = src => /\/13\//.test(src);
  app.gl.fire('moveend');
  await v.idle();
  assert.equal(v.states(), 'errored errored loaded loaded');
  assert.equal(v.since().pictures, 4);
  app.gl.fire('moveend');
  await v.idle();
  assert.deepEqual(v.since(), { calls: [], pictures: 0 }, 'and that is the end of it');
});

test('a tile that comes is a sign that the connection is back, and a tile no longer in the view is let go of', async () => {
  const app = loadApp(), v = cutOffView(app, 'osm');
  v.online = false;
  await v.show([[13, 2411, 3079], [13, 2412, 3079], [13, 2413, 3079]]);
  v.since(); v.online = true;
  v.tiles = v.tiles.slice(0, 2);
  await v.add([13, 2410, 3079]);
  assert.equal(v.states(), 'loaded loaded loaded');
  assert.equal(v.since().pictures, 3, 'the one that came and the two that had failed');
  assert.equal(v.base._lost.size, 0);
});

test('a blended tile short of a sublayer that was cut off gets it when the connection is back', async () => {
  const app = loadApp(), v = cutOffView(app, 'custom:blend');
  app.MB.kit.baseMapProtocol.retryMs = [];           // (its own two asks used up while there was no connection)
  v.gone = url => /\/overlay\//.test(url) || /^https?:\/\/[^/]+\/$/.test(url); // the bottom picture was on the device
  await v.show([[12, 1205, 1539]]);
  assert.equal(v.states(), 'loaded');
  assert.equal(v.base._short.size, 1);
  v.since(); v.gone = () => false;
  app.gl.fire('moveend');
  await v.idle();
  assert.equal(v.base._short.size, 0);
  assert.equal(v.shown.length, 1);
  assert.equal(v.shown[0][2], 'refresh', 'it has a picture, and keeps it meanwhile');
});

test('the page shown again starts it, and the browser saying that it is online does so without calling the server first', async () => {
  for (const how of ['visibilitychange', 'online']) {
    const app = loadApp(), listeners = {};
    for (const o of [app.ctx.window, app.ctx.document]) o.addEventListener = (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); };
    const v = cutOffView(app, 'osm'), tell = async () => { listeners[how].forEach(fn => fn({ type: how })); await v.idle(); };
    v.online = false;
    await v.show(AT_13);
    v.since();
    if (how === 'online') {
      await tell(); // told too soon: they fail once more, and are kept in mind
      assert.equal(v.since().pictures, 2);
      assert.equal(v.base._lost.size, 4);
    } else {
      app.ctx.document.hidden = true;
      await tell();
      assert.deepEqual(v.since(), { calls: [], pictures: 0 }, 'not while nobody looks');
      app.ctx.document.hidden = false;
    }
    v.online = true;
    await tell();
    assert.equal(v.states(), 'loaded loaded', how);
    const { calls, pictures } = v.since();
    assert.deepEqual([calls.length > 0, pictures], [how !== 'online', 2], how);
  }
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

/* ---------------------------------------------------------------- composing a blended tile
 * The engine asks for one picture per tile. A blended base map is several, and they are fetched and drawn over one
 * another here, behind the one address the engine was given - as <img crossorigin>, because only a request the
 * browser calls an image is cached by the service worker, and because a provider's address must never leave this
 * file. */

// The tile the protocol would fetch, and the pictures it asks for on the way.
function tileOf(app, key, z, x, y) {
  app.MB.setBasemap(key);
  const url = srcOf(app.MB).tiles[0].replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
  app.images.length = 0;
  app.drawn.length = 0;
  return { answer: app.protocols.gengis({ url }, null), asked: app.images };
}

test('a blended tile is every sublayer, fetched as an image and drawn over the one before it', async () => {
  const app = loadApp();
  const { answer, asked } = tileOf(app, 'custom:blend', 12, 1200, 1538);
  assert.equal(asked.length, 2, 'one picture per sublayer that reaches this level');
  assert.match(asked[0].src, /\/base\//);
  assert.match(asked[1].src, /\/overlay\//);
  for (const img of asked) assert.equal(img.crossOrigin, 'anonymous', 'asked for with CORS, so an export can read it');

  asked.forEach((img, i) => { img.naturalWidth = 256; img.naturalHeight = 256; img.onload(); });
  const got = await answer;
  assert.equal(got.data.blended, true, 'the engine is handed one picture');
  assert.deepEqual(app.drawn.map(d => [d.src.includes('/overlay/') ? 'over' : 'base', d.alpha]),
    [['base', 1], ['over', 0.45]], 'bottom first, each at the alpha its source gives it');
  assert.deepEqual([app.drawn[0].w, app.drawn[0].h], [256, 256], 'at the size of the largest of them');
});

test('a sublayer that will not load leaves the rest of the tile', async () => {
  const app = loadApp();
  const { answer, asked } = tileOf(app, 'custom:blend', 12, 1200, 1538);
  asked[0].naturalWidth = 256; asked[0].naturalHeight = 256; asked[0].onload();
  asked[1].onerror();
  const got = await answer;
  assert.equal(got.data.blended, true, 'the tile is still drawn');
  assert.deepEqual(app.drawn.map(d => d.src.includes('/overlay/') ? 'over' : 'base'), ['base'],
    'from the sublayer that loaded, and from that alone');
});

test('a tile no sublayer loads for is no tile, and the refusal names no address', async () => {
  const app = loadApp();
  const { answer, asked } = tileOf(app, 'custom:blend', 12, 1200, 1538);
  for (const img of asked) img.onerror();
  await assert.rejects(() => answer, e => {
    assert.match(e.message, /tile not loaded/);
    assert.equal(/tiles\.example\.com|http/.test(e.message), false, 'and says nothing of where it was asked for');
    return true;
  });
});

test('a tile a blended source has no sublayer for at all is refused, and never half drawn', async () => {
  const app = loadApp();
  // the fixture's sublayers are 0-18 and 10-16, so at level 19 neither of them draws
  app.MB.setBasemap('custom:blend');
  const url = srcOf(app.MB).tiles[0].replace('{z}', '19').replace('{x}', '1').replace('{y}', '2');
  assert.equal(app.MB.kit.baseMapProtocol.picturesOf(url), null);
  await assert.rejects(() => app.protocols.gengis({ url }, null), /tile not available/);
});

test('a base map of one picture is fetched straight through, with nothing composed', async () => {
  const app = loadApp();
  const { answer, asked } = tileOf(app, 'custom:letters', 12, 1200, 1538);
  assert.equal(asked.length, 1);
  asked[0].naturalWidth = 256; asked[0].naturalHeight = 256; asked[0].onload();
  const got = await answer;
  assert.equal(got.data, asked[0], 'the picture itself, as it always was');
  assert.deepEqual(app.drawn, [], 'nothing was drawn onto anything');
});

/* ---------------------------------------------------------------- a sharper base map, for a picture
 * A picture at more than the screen's density needs a base map with that much real detail in it. The detail comes
 * from the provider's own next level, drawn at a quarter of the tile size: the ground covered and the scale are
 * unchanged, and because it is a spec like any other, the tiles an export fetches are the tiles a download of the
 * same view would store. */

test('a picture above the screen\'s density asks the same provider for a level deeper', () => {
  const app = loadApp();
  app.MB.setBasemap('custom:letters');
  app.MB.map.setView([40.7128, -74.006], 12, { animate: false });
  assert.equal(app.MB.map.sharperBaseMap(1), null, 'at the screen\'s own density there is nothing sharper to get');

  const twice = app.MB.map.sharperBaseMap(2);
  assert.deepEqual({ tileSize: twice.options.tileSize, zoomOffset: twice.options.zoomOffset }, { tileSize: 128, zoomOffset: 1 },
    'one level deeper, at a quarter of the tile');
  assert.equal(twice.url, app.MB.baseMapSpec('custom:letters').url, 'the same provider, the same address');
  // and the addresses it asks for are that level's, worked out by the app as every other address is
  const A = app.MB.tileAddress;
  assert.equal(A.level(twice, 12), 13);
  assert.deepEqual(plain(A.urlsAt(twice, 1, 2, 13)), plain(A.urlsAt(app.MB.baseMapSpec('custom:letters'), 1, 2, 13)));

  const four = app.MB.map.sharperBaseMap(4);
  assert.deepEqual({ tileSize: four.options.tileSize, zoomOffset: four.options.zoomOffset }, { tileSize: 64, zoomOffset: 2 },
    'and two levels deeper at four times');
});

test('there is nothing sharper where a provider has no deeper level, and none at all for WMS', () => {
  const app = loadApp();
  // the fixture's zoom range is 6-14: at 14 it has no level left to give
  app.MB.setBasemap('custom:bounded');
  app.MB.map.setView([40.7128, -74.006], 14, { animate: false });
  assert.equal(app.MB.map.sharperBaseMap(2), null, 'the provider is already as deep as it goes');
  app.MB.map.setView([40.7128, -74.006], 12, { animate: false });
  assert.ok(app.MB.map.sharperBaseMap(2), 'two levels off its deepest, there is one to be had');

  // A WMS server is asked for a picture of a box of ground at a size in pixels, not for a level, so there is no
  // deeper level to ask for.
  app.MB.setBasemap('custom:wms111');
  assert.equal(app.MB.map.sharperBaseMap(2), null);
});

test('a base map already drawn at a deeper level is not taken deeper again past what the provider has', () => {
  const app = loadApp();
  app.MB.setBasemap('custom:big512'); // 512 px tiles: its grid is already one level coarser
  app.MB.map.setView([40.7128, -74.006], 12, { animate: false });
  const twice = app.MB.map.sharperBaseMap(2);
  assert.deepEqual({ tileSize: twice.options.tileSize, zoomOffset: twice.options.zoomOffset }, { tileSize: 256, zoomOffset: 0 },
    'a 512 px provider gives its detail by coming back to 256 px tiles');
});

/* ---------------------------------------------------------------- what became of the tiles asked for
 * The engine's own "is this source loaded" means "nothing is in flight", and a tile that came back 404 is not in
 * flight either - so a picture of the map taken on that answer alone can be a map with holes in it, or none at all.
 * These are the counts the app reads instead (js/export.js). */

test('a tile that never arrived is counted, and one the map moved on from is not', async () => {
  const app = loadApp();
  const { answer, asked } = tileOf(app, 'osm', 12, 1200, 1538);
  assert.deepEqual(plain(app.MB.map.baseMapTally()), { asked: 1, got: 0, failed: 0, canceled: 0, partial: 0 },
    'one asked for, nothing settled yet');
  asked[0].onerror();
  await assert.rejects(() => answer);
  assert.equal(app.MB.map.baseMapTally().failed, 1, 'a tile that failed');
  assert.equal(app.MB.map.baseMapLoaded(), true, 'while the engine still says the source is loaded: that is the bug');

  // a tile the engine gave up on while the map was moving says nothing about the provider
  const ctrl = new AbortController();
  const url = srcOf(app.MB).tiles[0].replace('{z}', '12').replace('{x}', '1').replace('{y}', '2');
  const dropped = app.protocols.gengis({ url }, ctrl);
  ctrl.abort();
  await assert.rejects(() => dropped);
  const t = app.MB.map.baseMapTally();
  assert.deepEqual([t.failed, t.canceled], [1, 1], 'counted apart from a failure');
});

// The engine's answer for a source is "loaded" from a tile that failed until the next is asked for, whatever else is
// still on its way: a picture taken on it had no base map in it, and "Loading map tiles" went too soon.
test('one tile that failed does not make a base map loaded while the others are on their way', () => {
  const app = loadApp();
  app.MB.setBasemap('osm');
  const { map, baseLayer } = app.MB, gl = app.gl;
  const tile = state => ({ state, hasData() { return ['loaded', 'reloading', 'expired'].includes(this.state); } });
  const tiles = [tile('errored'), tile('loading'), tile('expired')];
  gl.style = { tileManagers: { [baseLayer.id]: {
    areTilesLoaded: () => tiles.every(t => t.state === 'loaded' || t.state === 'errored'),
    _inViewTiles: { getAllTiles: () => tiles }
  } } };
  let loads = 0;
  baseLayer.on('load', () => { loads++; });
  gl.fire('idle');
  assert.deepEqual([map.baseMapLoaded(), map.baseMapMissing(), loads], [false, 2, 0], 'one failed, one not here yet, one with a picture that is being refreshed');
  tiles[1].state = tiles[2].state = 'loaded';
  gl.fire('idle');
  assert.deepEqual([map.baseMapLoaded(), map.baseMapMissing(), loads], [true, 1, 1], 'all settled, one of them missing');
  // the engine without those names, which are its own: its public answer
  delete gl.style;
  assert.deepEqual([map.baseMapLoaded(), map.baseMapMissing()], [true, 0]);
  const engine = read('vendor/maplibre/maplibre-gl-csp.js');
  for (const has of ['this.style)||void 0===t?void 0:t.tileManagers[e];if(void 0!==i)return i.loaded()', 'areTilesLoaded(){for(const e of this._inViewTiles.getAllTiles())if("loaded"!==e.state&&"errored"!==e.state)return!1;return!0}',
    'getAllTiles(){return Object.values(this._tiles)', 'hasData(){return"loaded"===this.state||"reloading"===this.state||"expired"===this.state}']) assert.ok(engine.includes(has), has);
});

test('a tile that arrived is counted, and each base map counts its own', async () => {
  const app = loadApp();
  const first = tileOf(app, 'osm', 12, 1200, 1538);
  first.asked[0].naturalWidth = 256; first.asked[0].naturalHeight = 256; first.asked[0].onload();
  await first.answer;
  assert.deepEqual(plain(app.MB.map.baseMapTally()), { asked: 1, got: 1, failed: 0, canceled: 0, partial: 0 });
  app.MB.setBasemap('topo');
  assert.deepEqual(plain(app.MB.map.baseMapTally()), { asked: 0, got: 0, failed: 0, canceled: 0, partial: 0 },
    'a base map just put on the map has asked for nothing yet');
});

// A view of one column of a blended base map, as the engine asks for it. A tile it is told to refresh is asked for
// again; nothing else is. `overlay(y)` says whether the overlay answers for that row, `under(y)` the same of the
// picture beneath it.
function blendedView(app, rows) {
  app.MB.kit.baseMapProtocol.retryMs = [10, 20]; // (4 and 12 seconds in the app)
  app.MB.setBasemap('custom:blend');
  app.MB.map.setView([40.7128, -74.006], 12, { animate: false });
  const view = { rounds: [], overlay: () => true, under: () => true, inView: () => true, asked: [], tiles: {} };
  view.ask = async (y, ctrl) => {
    const from = app.images.length;
    const answer = app.protocols.gengis({ url: srcOf(app.MB).tiles[0].replace('{z}', '12').replace('{x}', '1200').replace('{y}', y) }, ctrl);
    for (const img of app.images.slice(from)) {
      const over = /\/overlay\//.test(img.src);
      view.asked.push((over ? 'overlay ' : 'under ') + y);
      img.naturalWidth = 256; img.naturalHeight = 256;
      if ((over ? view.overlay : view.under)(y)) img.onload(); else img.onerror();
    }
    view.tiles[y] = await answer.then(r => r.data, () => null);
  };
  app.gl.refreshTiles = (id, tiles) => {
    assert.equal(id, app.MB.baseLayer.id);
    view.rounds.push(plain(tiles));
    if (view.rounds.length > 20) return; // (a loop without end fails, and does not hang)
    for (const t of tiles) { assert.deepEqual([t.z, t.x], [12, 1200]); if (view.inView(t.y)) view.ask(t.y); }
  };
  view.load = async () => { for (const y of rows) await view.ask(y); };
  view.short = () => app.MB.map.baseMapTally().partial;
  return view;
}
const wait = ms => new Promise(r => setTimeout(r, ms));

test('a blended tile short of one sublayer is drawn, counted, and asked for again - twice and no more', async () => {
  const app = loadApp();
  // one row the overlay has nothing for (past the edge of a regional overlay), and whole ones beside it
  const view = blendedView(app, [1538, 1539, 1540]);
  view.overlay = y => y !== 1539;
  await view.load();
  assert.equal(view.tiles[1539].blended, true, 'what there is beats a hole in the map');
  assert.equal(view.short(), 1, 'and the tile is known to be short of a picture');
  view.asked.length = 0;
  await wait(300);
  assert.deepEqual(view.rounds, [[{ z: 12, x: 1200, y: 1539 }], [{ z: 12, x: 1200, y: 1539 }]], 'that tile, twice more');
  assert.deepEqual(view.asked, ['overlay 1539', 'overlay 1539'], 'and of that tile, only what it is short of');
  assert.equal(view.short(), 1, 'it is still short');
});

test('a sublayer that is back is drawn, and has its two asks again the next time it goes', async () => {
  const app = loadApp();
  const view = blendedView(app, [1538, 1539]);
  view.overlay = () => false;
  await view.load();
  assert.equal(view.short(), 2);
  view.overlay = () => true;
  await wait(150);
  assert.equal(view.rounds.length, 1, 'one round, and nothing left to ask for');
  assert.equal(view.short(), 0, 'the tiles are whole');
  view.overlay = () => false;
  await view.load();
  await wait(300);
  assert.equal(view.rounds.length, 3);
});

// Asked for again, a tile keeps the pictures it has. The engine takes a tile that failed for one with no picture, so
// a server that went down altogether would otherwise turn a tile that was drawn into a hole.
test('asking again never leaves a tile with less than it had', async () => {
  const app = loadApp();
  const view = blendedView(app, [1538]);
  view.overlay = () => false;
  await view.load();
  view.under = () => false; // the whole server is down now
  view.tiles = {};
  await wait(150);
  assert.equal(view.tiles[1538].blended, true, 'still drawn with the picture it had');
  assert.equal(app.MB.map.baseMapTally().failed, 0);
});

test('a tile that failed altogether is not one of those asked for again', async () => {
  const app = loadApp();
  const view = blendedView(app, [1538, 1539]);
  view.overlay = () => false;
  view.under = y => y !== 1539;
  await view.load();
  assert.equal(view.tiles[1539], null);
  await wait(150);
  assert.ok(view.rounds.length, 'the short one is asked for');
  for (const r of view.rounds) assert.deepEqual(r.map(t => t.y), [1538],
    'and only that one: the engine draws a tile it is told to refresh, and this one has nothing to draw');
});

test('a short tile that is out of the view is asked for when the map has moved', async () => {
  const app = loadApp();
  const view = blendedView(app, [1538]);
  view.overlay = () => false;
  view.inView = () => false;
  await view.load();
  await wait(60);
  assert.equal(view.rounds.length, 1, 'the engine is asked once, and has no such tile in the view');
  view.overlay = view.inView = () => true;
  app.gl.fire('moveend');
  await wait(60);
  assert.equal(view.short(), 0, 'back in the view, it is whole');
});

test('a tile being asked for already is not asked for a second time', async () => {
  const app = loadApp();
  const view = blendedView(app, [1538, 1539]);
  view.overlay = () => false;
  await view.load();
  // one of the two is asked for by the engine itself, and the overlay is slow to answer
  app.protocols.gengis({ url: srcOf(app.MB).tiles[0].replace('{z}', '12').replace('{x}', '1200').replace('{y}', '1538') });
  await wait(60);
  assert.deepEqual(view.rounds[0].map(t => t.y), [1539]);
});

test('a blended tile the map moved on from is short of nothing', async () => {
  const app = loadApp();
  const view = blendedView(app, []);
  const from = app.images.length, ctrl = new AbortController();
  const answer = app.protocols.gengis({ url: srcOf(app.MB).tiles[0].replace('{z}', '12').replace('{x}', '1200').replace('{y}', '1538') }, ctrl);
  const under = app.images[from];
  under.naturalWidth = 256; under.naturalHeight = 256; under.onload(); // the bottom one was in already
  ctrl.abort();
  await assert.rejects(() => answer);
  const t = app.MB.map.baseMapTally();
  assert.deepEqual([t.canceled, t.partial, t.failed], [1, 0, 0]);
  await wait(60);
  assert.deepEqual(view.rounds, [], 'and nothing is asked for again on its account');
});

test('a blended map is not taken deeper where a sublayer would drop out of the picture', () => {
  const app = loadApp();
  app.MB.setBasemap('custom:blend'); // its sublayers are 0-18 and 10-16
  app.MB.map.setView([40.7128, -74.006], 12, { animate: false });
  assert.ok(app.MB.map.sharperBaseMap(2), 'at 12 both sublayers reach 13');
  app.MB.map.setView([40.7128, -74.006], 16, { animate: false });
  assert.equal(app.MB.map.sharperBaseMap(2), null, 'at 16 the overlay has no 17: a sharper picture would lose it');
  app.MB.map.setView([40.7128, -74.006], 17, { animate: false });
  assert.ok(app.MB.map.sharperBaseMap(2), 'at 17 the overlay is already out of the picture, so nothing is lost');
});

test('the picture handed to the engine is let go of once it has been drawn with', async () => {
  const app = loadApp();
  const closed = [];
  app.ctx.createImageBitmap = canvas => Promise.resolve({ blended: true, width: canvas.width, height: canvas.height, close() { closed.push(this); } });
  const { answer, asked } = tileOf(app, 'custom:blend', 12, 1200, 1538);
  asked.forEach(img => { img.naturalWidth = 256; img.naturalHeight = 256; img.onload(); });
  await answer;
  assert.equal(closed.length, 0, 'not while the engine may still be drawing with it');
  app.gl.fire('idle');
  assert.equal(closed.length, 0, 'nor at the first idle, which can be the one it was drawn in');
  app.gl.fire('idle');
  assert.equal(closed.length, 1, 'let go of once the map has settled with it on screen');
});

test('a sharper base map is laid over the one on screen, and taken off again without disturbing it', () => {
  const app = loadApp();
  app.MB.setBasemap('osm');
  const screen = app.MB.baseLayer;
  const tiles = srcOf(app.MB).tiles[0];
  assert.ok(app.MB.map.engine().getLayer(screen.id), 'the base map on screen');

  const deeper = app.MB.map.setBaseMap(app.MB.map.sharperBaseMap(2), { over: true });
  assert.ok(app.MB.map.engine().getLayer(screen.id), 'stays on the map while the sharper one loads: no black map');
  assert.ok(app.MB.map.engine().getLayer(deeper.id), 'with the sharper one over it');
  assert.equal(app.MB.map.baseMap(), deeper, 'and the sharper one is the map\'s now');
  assert.equal(app.MB.kit.baseMapProtocol.specs.has(screen._gen), true, 'the one underneath is still asked for its tiles');

  app.MB.map.coverBaseMap(deeper);
  assert.equal(app.MB.map.engine().paint[deeper.id]['raster-opacity'], undefined, 'the sharper one is drawn as it is');
  assert.equal(app.MB.map.engine().paint[screen.id]['raster-opacity'], 0,
    'and once it is drawn in full the one underneath stops showing through it: a base map is never drawn twice');

  const back = app.MB.map.dropBaseMap(deeper);
  assert.equal(back, screen, 'the one underneath is the map\'s again');
  assert.equal(app.MB.map.engine().getLayer(deeper.id), null, 'the sharper one is gone');
  assert.ok(app.MB.map.engine().getLayer(screen.id), 'and the one on screen was never taken off');
  assert.equal(app.MB.map.engine().paint[screen.id]['raster-opacity'], undefined, 'and is drawn again as it was');
  assert.equal(srcOf(app.MB).tiles[0], tiles, 'so it was never asked for its tiles again');
});

test('the credits do not change while a sharper base map is laid over the one on screen', () => {
  const app = loadApp();
  app.MB.setBasemap('osm');
  const credits = () => app.MB.map.attributionControl._container.textContent;
  const before = credits();
  const deeper = app.MB.map.setBaseMap(app.MB.map.sharperBaseMap(2), { over: true });
  assert.equal(credits(), before, 'the same provider, still on the map: the line under it does not flicker');
  app.MB.map.dropBaseMap(deeper);
  assert.equal(credits(), before);
});

test('a base map taken off is let go of whole, the one that was lying under another included', () => {
  const app = loadApp();
  app.MB.setBasemap('osm');
  const screen = app.MB.baseLayer;
  const deeper = app.MB.map.setBaseMap(app.MB.map.sharperBaseMap(2), { over: true });
  const gens = [screen._gen, deeper._gen];
  for (const g of gens) assert.equal(app.MB.kit.baseMapProtocol.specs.has(g), true, 'both are on the map');

  app.MB.setBasemap('topo'); // a project opened while a picture was being made: another base map, in their place
  for (const g of gens) {
    assert.equal(app.MB.kit.baseMapProtocol.specs.has(g), false, 'neither is still asked for its tiles');
    assert.equal(app.MB.kit.baseMapProtocol.tallies.has(g), false, 'and neither is still counted');
  }
});

test('left alone long enough, a tile that is still short may be asked for again', async () => {
  const app = loadApp();
  const view = blendedView(app, [1538]);
  view.overlay = () => false;
  await view.load();
  await wait(150);
  assert.equal(view.rounds.length, 2, 'both asks used up');
  app.gl.fire('moveend');
  await wait(60);
  assert.equal(view.rounds.length, 2, 'and moving the map does not give them back');
  app.MB.kit.baseMapProtocol.retryAgainMs = 10;
  view.overlay = () => true;
  app.gl.fire('moveend');
  await wait(60);
  assert.equal(view.rounds.length, 3);
  assert.equal(view.short(), 0);
});
