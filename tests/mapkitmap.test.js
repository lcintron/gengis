'use strict';
// The map facade (js/mapkit/map.js): the only place in the app that knows MapLibre GL JS, and therefore the only
// place the two conversions that are easy to get wrong happen - the axis order ([lat, lng] against [lng, lat]) and
// the zoom offset (the app counts a zoom from a 256 px grid, the engine from a 512 px one, so its number is one
// lower). Every number and every place in 413 call sites above this file crosses it.
//
// The engine here is a fake that records what it was told and answers what it was set to. That is the point: a real
// engine would make these checks about WebGL, and what has to be proven is the translation. What needs a real engine
// is proven in the browser (tests/e2e).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeDocument, makeWindow } = require('./fakedom');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// The slippy-map projection, written out here with no app code in it: a place is a pixel of a world that is
// 256 * 2^zoom pixels square, which is the zoom the app counts in and every tile server states.
const WORLD = z => 256 * Math.pow(2, z);
const worldX = (lng, z) => (lng + 180) / 360 * WORLD(z);
const worldY = (lat, z) => (1 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / Math.PI) / 2 * WORLD(z);

/* ---------------------------------------------------------------- the engine, faked */

function fakeEngine(container, options) {
  const listeners = {};
  const gl = {
    options,
    told: [],                     // every camera move it was asked for, in order
    sources: {}, layers: {}, paint: {},
    _center: { lng: options.center[0], lat: options.center[1] },
    _zoom: options.zoom,
    _min: options.minZoom, _max: options.maxZoom,
    _moving: false, _zooming: false, _rotating: false,
    _bearing: 0, _pitch: 0,
    _styleLoaded: true,
    _canvasContainer: container.ownerDocument.createElement('div'),
    _canvas: container.ownerDocument.createElement('canvas'),

    on(type, fn) { (listeners[type] = listeners[type] || []).push(fn); return gl; },
    once(type, fn) { const wrap = e => { gl.off(type, wrap); fn(e); }; return gl.on(type, wrap); },
    off(type, fn) { const l = listeners[type]; if (l) l.splice(l.indexOf(fn), 1); return gl; },
    fire(type, data) { for (const fn of (listeners[type] || []).slice()) fn(Object.assign({ type }, data)); return gl; },
    listening: type => (listeners[type] || []).length,

    getCenter: () => ({ lng: gl._center.lng, lat: gl._center.lat }),
    getZoom: () => gl._zoom,
    getMinZoom: () => gl._min,
    getMaxZoom: () => gl._max,
    setMinZoom(z) { gl._min = z; },
    setMaxZoom(z) { gl._max = z; },
    getBearing: () => gl._bearing,
    getPitch: () => gl._pitch,
    isMoving: () => gl._moving,
    isZooming: () => gl._zooming,
    isRotating: () => gl._rotating,
    isStyleLoaded: () => gl._styleLoaded,
    getContainer: () => container,
    getCanvasContainer: () => gl._canvasContainer,
    getCanvas: () => gl._canvas,
    resize() { gl.told.push({ resize: true }); gl.fire('movestart'); gl.fire('resize'); gl.fire('moveend'); },
    // What a picture of the map is read from: the density it is drawn at, whether everything it was asked to draw
    // is drawn, and the frame itself. The density works as the engine's own does: a number forced on it, or the
    // screen's own when it has been given none - and giving it none is the only way to take one away.
    _override: undefined, _dpr: 1, _loaded: true,
    getPixelRatio: () => (gl._override === undefined ? gl._dpr : gl._override),
    setPixelRatio(r) { gl._override = r; gl.told.push({ pixelRatio: r }); gl.resize(); },
    loaded: () => gl._loaded,
    triggerRepaint() { gl.told.push({ repaint: true }); gl.fire('render'); },
    remove() { gl.told.push({ remove: true }); },

    jumpTo(to) { gl.told.push(Object.assign({ how: 'jumpTo' }, to)); gl._apply(to); },
    easeTo(to) { gl.told.push(Object.assign({ how: 'easeTo' }, to)); gl._apply(to); },
    flyTo(to) { gl.told.push(Object.assign({ how: 'flyTo' }, to)); gl._apply(to); },
    fitBounds(b, opts) { gl.told.push({ how: 'fitBounds', bounds: b, opts }); },
    cameraForBounds: (b, opts) => { gl.told.push({ how: 'cameraForBounds', bounds: b, opts }); return { zoom: gl._fitZoom === undefined ? 9 : gl._fitZoom, center: [0, 0], bounds: b }; },
    _apply(to) {
      if (to.center) gl._center = { lng: to.center[0], lat: to.center[1] };
      if (to.zoom !== undefined) gl._zoom = Math.max(gl._min, Math.min(gl._max, to.zoom));
      if (to.bearing !== undefined) gl._bearing = to.bearing;
      if (to.pitch !== undefined) gl._pitch = to.pitch;
    },

    // Turned, the facade stops doing the arithmetic itself and asks the engine instead. This answers as a real
    // engine does at pitch 0: the flat picture, turned clockwise about the middle of the screen by the bearing.
    // Tilted it only squashes the picture towards the middle row - enough to tell a tilted answer from a flat one,
    // nowhere near the engine's own perspective, which is what the browser tests are for.
    project(ll) {
      const z = gl._zoom + 1, half = { x: container.clientWidth / 2, y: container.clientHeight / 2 };
      const d = { x: worldX(ll[0], z) - worldX(gl._center.lng, z), y: worldY(ll[1], z) - worldY(gl._center.lat, z) };
      const a = -gl._bearing * Math.PI / 180, lean = Math.cos(gl._pitch * Math.PI / 180);
      return { x: d.x * Math.cos(a) - d.y * Math.sin(a) + half.x, y: (d.x * Math.sin(a) + d.y * Math.cos(a)) * lean + half.y };
    },
    unproject(p) {
      const z = gl._zoom + 1, half = { x: container.clientWidth / 2, y: container.clientHeight / 2 };
      const a = gl._bearing * Math.PI / 180, lean = Math.cos(gl._pitch * Math.PI / 180);
      const d = { x: p[0] - half.x, y: (p[1] - half.y) / lean };
      const f = { x: d.x * Math.cos(a) - d.y * Math.sin(a), y: d.x * Math.sin(a) + d.y * Math.cos(a) };
      const x = worldX(gl._center.lng, z) + f.x, y = worldY(gl._center.lat, z) + f.y;
      const lng = x / WORLD(z) * 360 - 180;
      const lat = (Math.atan(Math.exp((1 - 2 * y / WORLD(z)) * Math.PI)) - Math.PI / 4) * 360 / Math.PI;
      return { lng, lat };
    },

    addSource(id, src) { gl.sources[id] = src; },
    removeSource(id) { delete gl.sources[id]; },
    getSource: id => gl.sources[id] || null,
    addLayer(l) { gl.layers[l.id] = l; gl.paint[l.id] = Object.assign({}, l.paint); },
    removeLayer(id) { delete gl.layers[id]; delete gl.paint[id]; },
    getLayer: id => gl.layers[id] || null,
    setPaintProperty(id, k, v) { gl.paint[id] = Object.assign({}, gl.paint[id], { [k]: v }); },

    keyboard: handler('keyboard'), scrollZoom: handler('scrollZoom'), dragPan: handler('dragPan'),
    doubleClickZoom: handler('doubleClickZoom'), boxZoom: handler('boxZoom'), touchZoomRotate: handler('touchZoomRotate'),
    dragRotate: handler('dragRotate'), touchPitch: handler('touchPitch')
  };
  function handler() {
    let on = true;
    return { enable() { on = true; }, disable() { on = false; }, isEnabled: () => on };
  }
  return gl;
}

// The kit as the page loads it, with that fake engine under it.
function loadMap(mapOptions, winExtra, engineExtra) {
  const doc = makeDocument(['map']);
  // A canvas, as far as a picture of the map uses one: what was drawn onto it, and nothing else.
  const madeCanvases = [];
  const plainCreate = doc.createElement.bind(doc);
  doc.createElement = tag => {
    const el = plainCreate(tag);
    if (tag === 'canvas') {
      el.drawn = [];
      el.getContext = () => ({ drawImage: src => el.drawn.push(src) });
      madeCanvases.push(el);
    }
    return el;
  };
  const container = doc.getElementById('map');
  container.clientWidth = 1280;
  container.clientHeight = 800;
  let engine = null;
  const maplibregl = {
    workerUrl: null,
    setWorkerUrl(u) { maplibregl.workerUrl = u; },
    Map: function (options) { engine = fakeEngine(container, options); if (engineExtra && engineExtra.made) engineExtra.made(engine); return engine; },
    getVersion: engineExtra && engineExtra.getVersion,
    LngLat: function (lng, lat) { return { lng, lat }; }, // what a camera rule hands back a place as
    addProtocol(scheme, handler) { maplibregl.protocols = Object.assign({}, maplibregl.protocols, { [scheme]: handler }); },
    removeProtocol(scheme) { delete maplibregl.protocols[scheme]; }
  };
  const win = makeWindow(doc, Object.assign({ maplibregl }, winExtra));
  const ctx = Object.assign({ Math, Date, JSON, Number, isNaN, Array, Object, String, WeakMap, Set, Promise, Error, URL, Image: function () {}, setTimeout, clearTimeout }, win);
  vm.createContext(ctx);
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js', 'js/mapkit/map.js']) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  const kit = ctx.window.MB.kit;
  // the canvas container fills the map, as the engine's own stylesheet makes it
  const map = kit.map('map', mapOptions);
  engine.getCanvasContainer().clientWidth = container.clientWidth;
  engine.getCanvasContainer().clientHeight = container.clientHeight;
  map.invalidateSize();
  engine.fire('load'); // the engine announcing that its style is parsed
  return { kit, map, gl: engine, doc, win, container, maplibregl, madeCanvases };
}

const VIEW = { center: [40.7128, -74.006], zoom: 13, minZoom: 0, maxZoom: 19 };
// Values made inside the sandbox are of its own realm, so they are compared by their contents.
const plain = v => JSON.parse(JSON.stringify(v));
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= (tol === undefined ? 1e-9 : tol), `${what || ''}: ${a} is not ${b}`);

/* ---------------------------------------------------------------- what the engine is told to be */

test('the engine is started north-up, with the kit\'s own credits and a quarter-level wheel', () => {
  const { gl, maplibregl } = loadMap(VIEW);
  const o = gl.options;
  assert.deepEqual(plain(o.center), [-74.006, 40.7128], 'the place, longitude first');
  assert.equal(o.zoom, 12, 'the app\'s zoom 13 is the engine\'s 12');
  assert.equal(o.minZoom, -1, 'and the app\'s 0 its -1');
  assert.equal(o.maxZoom, 18);
  assert.equal(o.attributionControl, false, 'the credits are the kit\'s own control');
  assert.equal(o.zoomSnap, 0.25, 'a wheel notch is a quarter level');
  assert.equal(o.renderWorldCopies, true);
  // the camera orbits: turn and tilt are the engine's own gestures, never a roll and never past the horizon
  assert.equal(o.dragRotate, undefined, 'Ctrl+drag and right-drag turn and tilt (the engine\'s default)');
  assert.equal(o.touchPitch, undefined, 'and two fingers tilt');
  assert.equal(o.rollEnabled, false, 'the horizon stays level');
  assert.equal(o.maxPitch, 60);
  assert.deepEqual(plain(o.style), { version: 8, transition: { duration: 0, delay: 0 }, sources: {}, layers: [] }, 'an empty style: a base map adds the one source, and what changes in it does so at once');
  // the worker is loaded from a file of ours by an absolute address, because the desktop app runs from file://
  assert.equal(maplibregl.workerUrl, 'http://localhost/vendor/maplibre/maplibre-gl-csp-worker.js');
});

test('a device with no WebGL throws out of the facade, so the app can say so instead of showing an empty map', () => {
  const doc = makeDocument(['map']);
  const win = makeWindow(doc, { maplibregl: { setWorkerUrl() {}, Map: function () { throw new Error('WebGL not supported'); }, addProtocol() {} } });
  const ctx = Object.assign({ Math, Date, JSON, Number, isNaN, Array, Object, String, WeakMap, Set, Promise, Error, URL }, win);
  vm.createContext(ctx);
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js', 'js/mapkit/map.js']) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  assert.throws(() => ctx.window.MB.kit.map('map', VIEW), /WebGL/);
  // and js/app.js takes that as the one thing it cannot go on without
  assert.match(read('js/app.js'), /\} catch \(e\) \{ noMapMessage\(e\); return; \}/);
  assert.match(read('js/app.js'), /This device cannot draw the map/);
});

/* ---------------------------------------------------------------- the zoom, both ways */

test('the app\'s zoom is the engine\'s plus one, in every answer and in every order', () => {
  const { map, gl } = loadMap(VIEW);
  assert.equal(map.getZoom(), 13);
  assert.equal(map.getMinZoom(), 0);
  assert.equal(map.getMaxZoom(), 19);
  gl._zoom = 16.25;
  assert.equal(map.getZoom(), 17.25, 'a quarter level between two, where the wheel leaves it');
  map.setView([1, 2], 9, { animate: false });
  assert.equal(gl.told[gl.told.length - 1].zoom, 8, 'asked for 9, the engine is told 8');
  assert.equal(map.getZoom(), 9);
  map.setZoom(11, { animate: false });
  assert.equal(gl.told[gl.told.length - 1].zoom, 10);
  // the range the base map sets
  map.setZoomRange(6, 14);
  assert.deepEqual([gl._min, gl._max], [5, 13]);
  assert.deepEqual([map.getMinZoom(), map.getMaxZoom()], [6, 14]);
});

test('a zoom outside the map\'s range is held to it, as a base map\'s own range always did', () => {
  const { map } = loadMap(VIEW);
  map.setZoomRange(6, 14);
  map.setView([10, 20], 3, { animate: false });
  assert.equal(map.getZoom(), 6, 'the lowest level the provider has');
  map.setView([10, 20], 17, { animate: false });
  assert.equal(map.getZoom(), 14, 'and the highest');
});

test('the + and - buttons step to the next whole level, wherever the wheel has left the map between two', () => {
  const { map, gl } = loadMap(VIEW);
  const asked = () => gl.told[gl.told.length - 1].zoom + 1; // (in the app's own numbers)
  // The map at rest at a zoom, as a wheel notch leaves it: the engine says so, and the buttons count from there
  // (while it is still moving they count from where it is going - the case below).
  const restAt = z => { gl._zoom = z; gl.fire('zoomend'); };
  restAt(13.25); // the app's 14.25
  map.zoomIn();
  assert.equal(asked(), 15, 'in from 14.25 is 15, not 15.25');
  restAt(13.25);
  map.zoomOut();
  assert.equal(asked(), 14, 'and out is 14');
  // from a whole level it is the next one either way
  restAt(13);
  map.zoomIn();
  assert.equal(asked(), 15);
  restAt(13);
  map.zoomOut();
  assert.equal(asked(), 13);
  // an animated zoom, as the button has always been
  assert.equal(gl.told[gl.told.length - 1].how, 'easeTo');
});

test('two quick presses of + are two levels: the second counts from where the first one is going', () => {
  const { map, gl } = loadMap(VIEW);
  const asked = () => gl.told[gl.told.length - 1].zoom + 1; // (in the app's own numbers)
  map.zoomIn();
  assert.equal(asked(), 14, 'from 13, the first press asks for 14');
  gl._zoom = 12.4; // the frame on screen, part of the way there: what the engine answers mid-animation
  map.zoomIn();
  assert.equal(asked(), 15, 'the second press counts from 14, not from the frame being drawn');
  map.zoomOut();
  assert.equal(asked(), 14, 'and back out from 15');
  // the animation over, the next press counts from the map itself again
  gl.fire('zoomend');
  gl._zoom = 13.6; // app 14.6, where a wheel left it
  map.zoomIn();
  assert.equal(asked(), 15);
  // a fit works its own zoom out: the buttons count from the map again after one
  map.setZoom(18, { animate: false });
  map.fitBounds([[40, -75], [41, -74]]);
  gl._zoom = 10;
  map.zoomIn();
  assert.equal(asked(), 12, 'from the map, not from the zoom last asked for');
});

/* ---------------------------------------------------------------- how far out, and how far north */

// The engine's own rule will not show the world smaller than the map is tall: it zooms back in and re-centers on the
// equator, which took the view of a project saved from far out away from it ({ lat: 20, lng: 10, zoom: 1 } opened at
// { lat: 0, zoom: 1.55 } and was saved that way). The kit hands the engine a rule of its own instead.
test('the camera rule is the kit\'s own: as far out as the map\'s range allows, and no further north than Mercator', () => {
  const { map, gl, kit } = loadMap(VIEW);
  const constrain = gl.options.transformConstrain;
  assert.equal(typeof constrain, 'function', 'the engine is given the kit\'s rule');
  // as far out as the map's own range: zoom 1 stays zoom 1, whatever the map's height
  assert.deepEqual(plain(constrain({ lng: 10, lat: 20 }, 0)), { center: { lng: 10, lat: 20 }, zoom: 0 },
    'the whole world, where the project asked to look at it from');
  assert.equal(constrain({ lng: 10, lat: 20 }, -1).zoom, -1, 'the app\'s zoom 0, the lowest its range allows');
  assert.equal(constrain({ lng: 10, lat: 20 }, -5).zoom, -1, 'and no lower than that');
  assert.equal(constrain({ lng: 10, lat: 20 }, 30).zoom, 18, 'nor deeper than the map\'s own deepest level');
  // the range a base map sets is the range the rule holds to
  map.setZoomRange(6, 14);
  assert.equal(constrain({ lng: 10, lat: 20 }, 0).zoom, 5, 'the provider\'s own shallowest level');
  assert.equal(constrain({ lng: 10, lat: 20 }, 20).zoom, 13, 'and its deepest');
  // the poles: past the projection's own cutoff there is no map, so a center is brought back to it
  assert.equal(plain(constrain({ lng: 10, lat: 89 }, 5)).center.lat, kit.MAX_LATITUDE);
  assert.equal(plain(constrain({ lng: 10, lat: -89 }, 5)).center.lat, -kit.MAX_LATITUDE);
  assert.equal(plain(constrain({ lng: 200, lat: 10 }, 5)).center.lng, 200,
    'and the longitude is left alone: the world is drawn in copies');
});

test('a view from far out survives being set and read back, where the engine would have zoomed itself in', () => {
  const { map, gl } = loadMap(VIEW);
  // the engine applies the rule to every camera it is given, so the kit's rule is what the view becomes
  const rule = gl.options.transformConstrain;
  map.setView([20, 10], 1, { animate: false });
  const told = gl.told[gl.told.length - 1];
  const kept = plain(rule({ lng: told.center[0], lat: told.center[1] }, told.zoom));
  assert.deepEqual(kept, { center: { lng: 10, lat: 20 }, zoom: 0 }, 'the place and the zoom the project holds');
  assert.equal(map.getZoom(), 1, 'and the app reads its own zoom 1 back');
});

/* ---------------------------------------------------------------- places and pixels */

test('a place becomes a screen pixel by the slippy-map projection, and a pixel becomes that place again', () => {
  const { map } = loadMap(VIEW);
  const size = map.getSize();
  assert.deepEqual([size.x, size.y], [1280, 800]);
  const z = map.getZoom();
  // the middle of the map is the center it is looking at
  const mid = map.latLngToContainerPoint([40.7128, -74.006]);
  near(mid.x, size.x / 2, 1, 'the center sits in the middle, across');
  near(mid.y, size.y / 2, 1, 'and down');
  // and any other place, against the projection written out above
  for (const [lat, lng] of [[0, 0], [51.5074, -0.1278], [-33.8688, 151.2093], [60, -170]]) {
    const p = map.latLngToContainerPoint([lat, lng]);
    const want = {
      x: worldX(lng, z) - (worldX(-74.006, z) - size.x / 2),
      y: worldY(lat, z) - (worldY(40.7128, z) - size.y / 2)
    };
    near(p.x, want.x, 1, `${lat}, ${lng} across`);
    near(p.y, want.y, 1, `${lat}, ${lng} down`);
    const back = map.containerPointToLatLng([p.x, p.y]);
    near(back.lat, lat, 1e-4, 'and back to the place');
    near(back.lng, lng, 1e-4, 'and back to the place');
  }
});

test('project and unproject fill in the map\'s own zoom when none is given', () => {
  const { map, kit } = loadMap(VIEW);
  // js/scaletool.js works in unrounded screen pixels through map.project(ll) with no zoom at all: the kit's own
  // project gives NaN without one, so the facade has to supply the map's.
  const p = map.project([40.7128, -74.006]);
  assert.equal(Number.isFinite(p.x) && Number.isFinite(p.y), true, 'a real pixel, not NaN');
  assert.deepEqual([p.x, p.y], [kit.project([40.7128, -74.006], 13).x, kit.project([40.7128, -74.006], 13).y]);
  const back = map.unproject([p.x, p.y]);
  near(back.lat, 40.7128, 1e-9);
  near(back.lng, -74.006, 1e-9);
  // and a zoom given is the zoom used
  assert.deepEqual([map.project([40.7128, -74.006], 5).x], [kit.project([40.7128, -74.006], 5).x]);
});

test('toScreen and fromScreen are unrounded and each other\'s inverse: what an edit by hand works in', () => {
  const { map } = loadMap(VIEW);
  const size = map.getSize();
  // Not the two older answers: project is a pixel of the whole world (far larger than the screen), and
  // latLngToContainerPoint rounds to whole pixels, which at this zoom is meters of ground per step.
  const ll = [40.71345678, -74.00612345];
  const p = map.toScreen(ll);
  near(p.x, worldX(ll[1], 13) - (worldX(-74.006, 13) - size.x / 2), 1, 'across');
  near(p.y, worldY(ll[0], 13) - (worldY(40.7128, 13) - size.y / 2), 1, 'down');
  assert.equal(p.x === Math.round(p.x) && p.y === Math.round(p.y), false, 'unrounded');
  // the round trip, to the place it started from
  const back = map.fromScreen(p);
  near(back.lat, ll[0], 1e-9, 'the same place again');
  near(back.lng, ll[1], 1e-9);
  // and a pixel and back, to the pixel it started from
  const q = map.fromScreen([333.25, 211.75]);
  const again = map.toScreen(q);
  near(again.x, 333.25, 1e-9);
  near(again.y, 211.75, 1e-9);
  assert.equal(map.toScreen(ll).distanceTo(map.toScreen(ll)), 0, 'and it is a point, with the point arithmetic on it');
});

test('turned or tilted, the engine is asked where a place is on screen', () => {
  const { map, gl } = loadMap(VIEW);
  // The ground is no longer a plane on screen once the camera can turn (the rotation work, M10), and only the
  // engine can answer then. The fake one answers with numbers of its own, so it is plain who was asked.
  gl.project = ([lng, lat]) => ({ x: 1000 + lng, y: 2000 + lat });
  gl.unproject = ([x, y]) => ({ lng: x - 1000, lat: y - 2000 });
  const flat = map.toScreen([40.7128, -74.006]);
  assert.equal(flat.x < 900, true, 'north-up: the kit\'s own projection, not the engine');

  gl.getBearing = () => 30;
  const turned = map.toScreen([40.7128, -74.006]);
  assert.deepEqual([turned.x, turned.y], [1000 - 74.006, 2000 + 40.7128], 'turned: the engine, longitude first');
  const place = map.fromScreen([1200, 2100]);
  assert.deepEqual([place.lat, place.lng], [100, 200], 'and back through the engine');

  gl.getBearing = () => 0;
  gl.getPitch = () => 20;
  assert.deepEqual([map.toScreen([40.7128, -74.006]).x], [turned.x], 'tilted: the engine too');
});

test('the view\'s own box of ground is the corners of the map, and nothing wider', () => {
  const { map } = loadMap(VIEW);
  const b = map.getBounds(), size = map.getSize();
  const sw = map.containerPointToLatLng([0, size.y]), ne = map.containerPointToLatLng([size.x, 0]);
  near(b.getSouth(), sw.lat, 1e-9);
  near(b.getWest(), sw.lng, 1e-9);
  near(b.getNorth(), ne.lat, 1e-9);
  near(b.getEast(), ne.lng, 1e-9);
  assert.equal(b.contains([40.7128, -74.006]), true, 'the center is in the view');
  assert.deepEqual([map.viewBounds().getSouth(), map.viewBounds().getNorth()], [b.getSouth(), b.getNorth()],
    'flat and north-up what is loaded is the view itself');
  assert.deepEqual(map.flatBounds(), b, 'and so is the box of the flat view');
});

test('the center comes back inside the usual longitudes after a pan across the antimeridian', () => {
  const { map, gl } = loadMap({ center: [0, 179], zoom: 5, minZoom: 0, maxZoom: 19 });
  gl._center = { lng: 181.5, lat: 0 }; // the engine keeps counting past 180
  assert.equal(map.getCenter().lng, -178.5, 'the place a project file holds is written inside [-180, 180]');
  assert.equal(map.getCenter().lat, 0);
  // and the arithmetic still uses the engine's own number, so the view is not torn in half at the line
  const size = map.getSize();
  const mid = map.latLngToContainerPoint([0, 181.5]);
  near(mid.x, size.x / 2, 1, 'the place the engine is centered on is still in the middle');
});

test('a pointer event is where the app has always read it, in pixels and on the ground', () => {
  const { map } = loadMap(VIEW);
  const seen = [];
  map.on('click', e => seen.push(e));
  map._gl.fire('click', { point: { x: 500, y: 350 }, lngLat: { lng: 0, lat: 0 }, originalEvent: { clientX: 1, clientY: 2 } });
  assert.equal(seen.length, 1);
  const e = seen[0];
  assert.deepEqual([e.containerPoint.x, e.containerPoint.y], [500, 350], 'the pixel of the map it happened at');
  assert.deepEqual([e.layerPoint.x, e.layerPoint.y], [500, 350]);
  assert.deepEqual([e.latlng.lat, e.latlng.lng], [map.containerPointToLatLng([500, 350]).lat, map.containerPointToLatLng([500, 350]).lng],
    'and the ground under it, by this file\'s own projection');
  assert.equal(e.originalEvent.clientX, 1, 'the browser\'s own event is handed on');
  // what a piece of furniture over the map has already handled is not an event on the map
  map._gl.fire('click', { point: { x: 1, y: 1 }, originalEvent: { _stopped: true } });
  assert.equal(seen.length, 1, 'a handled press does not reach the map');
});

test('every event the app listens for arrives, in the app\'s own words', () => {
  const { map, gl } = loadMap(VIEW);
  const seen = [];
  const types = ['movestart', 'move', 'moveend', 'zoomstart', 'zoom', 'zoomend', 'resize', 'viewreset',
    'click', 'dblclick', 'mousemove', 'mousedown', 'mouseout', 'contextmenu'];
  map.on(types.join(' '), e => seen.push(e.type));
  for (const t of ['movestart', 'move', 'moveend', 'zoomstart', 'zoom']) gl.fire(t);
  for (const t of ['click', 'dblclick', 'mousemove', 'mousedown', 'mouseout']) {
    gl.fire(t, { point: { x: 10, y: 10 }, originalEvent: {} });
  }
  // The menu is the app's own rule on the page's own event, not the engine's (see _relayMenu).
  gl.getCanvasContainer().dispatch('contextmenu', { clientX: 10, clientY: 10 });
  gl.fire('zoomend');
  gl.resize();
  assert.deepEqual(seen.filter(t => t === 'viewreset').length, 1, 'the end of a zoom is the redraw the app calls viewreset');
  for (const t of types) assert.ok(seen.includes(t), t + ' reached the app');
});

test('the map tells the app how large it holds itself to be, and is told when that changed', () => {
  const { map, gl, container } = loadMap(VIEW);
  assert.deepEqual([map.getSize().x, map.getSize().y], [1280, 800]);
  let resizes = 0;
  map.on('resize', () => resizes++);
  // the side panel opening: the element is another size, and the map only knows once it is told
  container.clientWidth = 900;
  gl.getCanvasContainer().clientWidth = 900;
  assert.equal(map.getSize().x, 1280, 'until it is told, it goes on drawing for the size it had');
  map.invalidateSize();
  assert.equal(map.getSize().x, 900);
  assert.equal(resizes, 1, 'and everything that follows the size hears once');
});

test('a resize is no movement setting off: the menu of an object that opened the side panel stays', () => {
  const { map, gl } = loadMap(VIEW);
  const heard = [];
  map.on('movestart moveend resize', e => heard.push(e.type));
  map.invalidateSize(); // the app's own
  gl.resize();          // and the engine's, from its watch on the element
  assert.deepEqual(heard, ['resize', 'moveend', 'resize', 'moveend']);
  gl.fire('movestart');
  assert.equal(heard.pop(), 'movestart', 'a real one is heard as ever');
});

/* ---------------------------------------------------------------- what is on the map */

test('what is on the map follows the contract js/mapkit/model.js is written against', () => {
  const { map, kit } = loadMap(VIEW);
  const line = kit.polyline([[0, 0], [1, 1]]);
  const added = [], removed = [];
  map.on('layeradd', e => added.push(e.layer));
  map.on('layerremove', e => removed.push(e.layer));

  line.addTo(map);
  assert.equal(map.hasLayer(line), true);
  assert.equal(line._map, map, 'the object knows which map it is on');
  assert.deepEqual(added, [line], 'and the map says so');
  line.addTo(map);
  assert.equal(added.length, 1, 'added twice is on the map once');

  line.remove();
  assert.equal(map.hasLayer(line), false);
  assert.equal(line._map, null);
  assert.equal(line._mapToAdd, null);
  assert.deepEqual(removed, [line]);
  // taking off something that is not on it changes nothing
  map.removeLayer(line);
  assert.equal(removed.length, 1);

  // the object's own last chance to ask the map for anything, before it is on it
  const order = [];
  const watched = kit.polyline([[0, 0], [1, 1]]);
  watched.beforeAdd = m => order.push('beforeAdd ' + (m === map));
  watched.onAdd = () => order.push('onAdd ' + (watched._map === map));
  watched.addTo(map);
  assert.deepEqual(order, ['beforeAdd true', 'onAdd true'], 'beforeAdd first, and by then the map knows it is coming');

  // and anything that is not one of the model's objects is refused, rather than put on the map and never drawn
  assert.throws(() => map.addLayer({ a: 1 }), /not a layer/);
  assert.throws(() => map.addLayer(kit.divIcon({})), /not a layer/, 'an icon is no layer either');

  // What is taken off still knows its map while it is told: a tip closes itself on its object's own 'remove', and
  // it can only do that while the object still has a map to take it off.
  const steps = [];
  const going = kit.polyline([[0, 0], [1, 1]]);
  going.onRemove = () => steps.push('onRemove ' + (going._map === map));
  going.on('remove', () => steps.push('remove ' + (going._map === map)));
  map.on('layerremove', () => steps.push('layerremove ' + map.hasLayer(going)));
  going.addTo(map);
  map.removeLayer(going);
  assert.deepEqual(steps, ['onRemove true', 'layerremove false', 'remove true'],
    'onRemove first, then the map says so, then the object - and only then is its map cleared');
  assert.equal(going._map, null);
});

test('a popup put on the map is the one that is open, and closing it takes it off again', () => {
  const { map, kit } = loadMap(VIEW);
  const first = kit.popup().setLatLng([40, -74]).setContent('one');
  const second = kit.popup().setLatLng([41, -73]).setContent('two');
  map.openPopup(first);
  assert.equal(map.hasLayer(first), true);
  assert.equal(map._popup, first, 'the map knows which popup is open (js/mapkit/model.js writes it)');
  // one at a time, which is what a click on the map and the next object both rest on
  map.openPopup(second);
  assert.equal(map.hasLayer(first), false, 'the one before it closed itself');
  assert.equal(map.hasLayer(second), true);
  map.closePopup();
  assert.equal(map.hasLayer(second), false);
  // and a popup named by hand
  map.openPopup(first);
  map.closePopup(first);
  assert.equal(map.hasLayer(first), false);
  // closing when there is none open is no error (js/export.js does it before every picture)
  map.closePopup();
});

test('a group on the map puts what it holds on the map, and a layer hidden takes its objects off', () => {
  const { map, kit } = loadMap(VIEW);
  const group = kit.featureGroup();
  const a = kit.polyline([[0, 0], [1, 1]]), b = kit.marker([2, 3]);
  group.addLayer(a);
  assert.equal(map.hasLayer(a), false, 'in a group is not on a map');
  group.addTo(map);
  assert.equal(map.hasLayer(group), true);
  assert.equal(map.hasLayer(a), true, 'the group brought what it held');
  group.addLayer(b);
  assert.equal(map.hasLayer(b), true, 'and what it is given while it is on the map');
  // the layer's eye closed (js/store.js, MB.setLayerVisible): the group and its objects go off together
  map.removeLayer(group);
  assert.equal(map.hasLayer(group), false);
  assert.equal(map.hasLayer(a), false);
  assert.equal(map.hasLayer(b), false);
  assert.equal(group.getLayers().length, 2, 'while the group still holds them');
});

test('a layer with credits of its own has them put up and taken back', () => {
  const { map, kit } = loadMap(VIEW);
  kit.control.attribution({ prefix: false }).addTo(map);
  const l = kit.polyline([[0, 0], [1, 1]], { attribution: 'Somebody' });
  l.addTo(map);
  assert.equal(map.attributionControl.getContainer().innerHTML, 'Somebody');
  map.removeLayer(l);
  assert.equal(map.attributionControl.getContainer().innerHTML, '');
});

test('the panes are there, in the order and at the heights the app has always drawn in', () => {
  const { map, gl } = loadMap(VIEW);
  const z = name => +map.getPane(name).style.zIndex;
  assert.ok(z('tilePane') < z('overlayPane'));
  assert.ok(z('overlayPane') < z('shadowPane'));
  assert.ok(z('shadowPane') < z('markerPane'));
  assert.ok(z('markerPane') < z('tooltipPane'));
  assert.ok(z('tooltipPane') < z('popupPane'));
  assert.equal(map.getPane('overlayPane').className, 'mb-pane mb-overlay-pane');
  assert.equal(map.getPane('overlayPane').parentNode, gl.getCanvasContainer(), 'inside what the engine draws in');
  // a pane the app makes for itself, kept and answered by name
  const own = map.createPane('mb-adsb');
  own.style.zIndex = 362;
  assert.equal(map.getPane('mb-adsb'), own);
  assert.equal(own.className, 'mb-pane mb-adsb-pane');
  assert.equal(map.createPane('mb-adsb'), own, 'asked for twice, it is the same pane');
});

/* ---------------------------------------------------------------- the handlers */

test('each of the map\'s handlers can be switched off and on by the name the app switches it by', () => {
  const { map, gl } = loadMap(VIEW);
  const pairs = [['dragging', 'dragPan'], ['doubleClickZoom', 'doubleClickZoom'], ['boxZoom', 'boxZoom'],
    ['scrollWheelZoom', 'scrollZoom'], ['touchZoom', 'touchZoomRotate'], ['keyboard', 'keyboard']];
  for (const [ours, theirs] of pairs) {
    assert.equal(map[ours].enabled(), true, ours + ' is on to begin with');
    map[ours].disable();
    assert.equal(gl[theirs].isEnabled(), false, ours + ' switched the engine\'s ' + theirs + ' off');
    assert.equal(map[ours].enabled(), false);
    map[ours].enable();
    assert.equal(map[ours].enabled(), true);
  }
});

test('a press that dragged the view says so until the next press, however the drag ended', () => {
  const { map, gl } = loadMap(VIEW);
  const press = () => gl.fire('mousedown', { point: { x: 10, y: 10 }, originalEvent: {} });
  const touch = () => gl.fire('touchstart', { point: { x: 10, y: 10 }, originalEvent: { touches: [{}] } });
  assert.equal(map.dragging.moved(), false, 'nothing has been dragged yet');

  // a press that goes nowhere: the click it ends with is a click on what was under it
  press();
  assert.equal(map.dragging.moved(), false);

  // a press that pans the map: the click it ends with is the drag's, and so is the one after the drag has stopped
  press();
  gl.fire('dragstart');
  gl._moving = true;
  assert.equal(map.dragging.moved(), true, 'while it is being dragged');
  // The view is taken over in the middle of the press - a zoom, a flight, the view an opened project jumps to - so
  // the engine's own drag ends there and then. The press is still the same press, and its click is still the
  // drag's: this is the pan that used to drop the selection when it was broken off.
  gl._moving = false;
  gl.fire('dragend');
  gl.fire('moveend');
  assert.equal(map.dragging.moved(), true, 'and after the drag was broken off in the middle of the press');

  // the next press starts afresh
  press();
  assert.equal(map.dragging.moved(), false);
  touch();
  gl.fire('dragstart');
  assert.equal(map.dragging.moved(), true, 'a finger drags the map the same way');
  touch();
  assert.equal(map.dragging.moved(), false, 'and the next finger starts afresh too');
});

test('the click a pan leaves behind reaches nobody, not even when the pan was broken off', () => {
  const { map, gl } = loadMap(VIEW);
  const seen = [], asked = [];
  map.on('click', () => seen.push('map'));
  map.onPointer(type => { if (type === 'click') asked.push('object'); }); // what is drawn on the map (html.js, draw.js)
  const click = () => gl.fire('click', { point: { x: 500, y: 350 }, lngLat: { lng: 0, lat: 0 }, originalEvent: { clientX: 1, clientY: 2 } });

  gl.fire('mousedown', { point: { x: 500, y: 350 }, originalEvent: {} });
  click();
  assert.deepEqual([seen.length, asked.length], [1, 1], 'a press that went nowhere clicks what was under it');

  // the press panned the map, and a view change the app asked for ended the engine's drag in the middle of it
  gl.fire('mousedown', { point: { x: 500, y: 350 }, originalEvent: {} });
  gl.fire('dragstart');
  gl.fire('dragend');
  click();
  assert.deepEqual([seen.length, asked.length], [1, 1], 'the click it leaves behind is neither the map\'s nor an object\'s');

  gl.fire('mousedown', { point: { x: 500, y: 350 }, originalEvent: {} });
  click();
  assert.deepEqual([seen.length, asked.length], [2, 2], 'and the next press clicks again');
});

test('a press an object keeps from the engine is a new press all the same', () => {
  // The marker that is picked keeps its press to itself (it may be dragged), so the engine says nothing of it: the
  // page's own pointerdown, heard on the way down before anything can keep it, is all there is.
  const { map, gl, container } = loadMap(VIEW);
  gl.fire('mousedown', { point: { x: 10, y: 10 }, originalEvent: {} });
  gl.fire('dragstart');
  gl.fire('dragend');
  assert.equal(map.dragging.moved(), true, 'the click the pan leaves behind is the pan\'s');
  container.dispatch('pointerdown');
  assert.equal(map.dragging.moved(), false, 'and the click of the next press is a click');
});

test('a view change nobody pressed for is no drag', () => {
  const { map, gl } = loadMap(VIEW);
  gl._moving = true;
  gl.fire('movestart');
  gl.fire('move');
  assert.equal(map.dragging.moved(), false, 'the map is moving, but no press is moving it');
  gl._moving = false;
  gl.fire('moveend');
  assert.equal(map.dragging.moved(), false);
});

test('a handler the map was made without starts off', () => {
  const { map } = loadMap(Object.assign({}, VIEW, { doubleClickZoom: false, dragging: false }));
  assert.equal(map.doubleClickZoom.enabled(), false);
  assert.equal(map.dragging.enabled(), false);
  assert.equal(map.scrollWheelZoom.enabled(), true, 'and the rest are untouched');
});

/* ---------------------------------------------------------------- moving it */

test('a view is there the moment it is set, unless an animation was asked for', () => {
  const { map, gl } = loadMap(VIEW);
  map.setView([10, 20], 8, { animate: false });
  assert.equal(gl.told[gl.told.length - 1].how, 'jumpTo', 'the view is where it was put by the time this returns');
  map.setView([11, 21], 8);
  assert.equal(gl.told[gl.told.length - 1].how, 'jumpTo', 'and with no options said, the same');
  map.setView([12, 22], 8, { animate: true });
  assert.equal(gl.told[gl.told.length - 1].how, 'easeTo');
  map.panTo([13, 23]);
  const pan = gl.told[gl.told.length - 1];
  assert.equal(pan.how, 'easeTo', 'a pan to a point glides, as it always has');
  assert.deepEqual(plain(pan.center), [23, 13], 'longitude first');
  assert.equal('zoom' in pan, false, 'and a pan does not zoom');
});

test('fitBounds hands the engine the box the app asked for, with its padding and its deepest level', () => {
  const { map, gl } = loadMap(VIEW);
  map.fitBounds([[40.4, -74.3], [41, -73.6]], { maxZoom: 18, padding: [20, 30] });
  const told = gl.told[gl.told.length - 1];
  assert.equal(told.how, 'fitBounds');
  assert.deepEqual(plain(told.bounds), [[-74.3, 40.4], [-73.6, 41]], 'the corners, longitude first');
  assert.equal(told.opts.maxZoom, 17, 'the app\'s 18 is the engine\'s 17');
  assert.deepEqual(plain(told.opts.padding), { left: 20, right: 20, top: 30, bottom: 30 });
  // a box with no corners at all is no box: nothing happens
  const before = gl.told.length;
  map.fitBounds(map._gl && undefined);
  assert.equal(gl.told.length, before);
});

test('the zoom a box would be looked at from is the app\'s own number, and a quarter level at most', () => {
  const { map, gl } = loadMap(VIEW);
  gl._fitZoom = 9.37;
  const z = map.getBoundsZoom([[40.4, -74.3], [41, -73.6]]);
  assert.equal(z, 10.25, 'the engine\'s 9.37 is the app\'s 10.37, held down to the quarter level below it');
  gl._fitZoom = 9.37;
  assert.equal(map.getBoundsZoom([[40.4, -74.3], [41, -73.6]], true), 11, 'inside the box: the next level up');
});

/* ---------------------------------------------------------------- turning and tilting it */

test('the camera answers where it is looking from, and north-up it is looking from nowhere', () => {
  const { map } = loadMap(VIEW);
  assert.equal(map.getBearing(), 0, 'north-up');
  assert.equal(map.getPitch(), 0, 'and flat');
  assert.equal(map.screenAngle(), 0, 'so nothing drawn on it is turned');
  assert.deepEqual(plain(map.camera()), { bearing: 0, pitch: 0 });
});

test('the camera is turned and tilted as a move of its own, and never past the horizon', () => {
  const { map, gl } = loadMap(VIEW);
  map.setCamera({ bearing: 73, pitch: 40 });
  assert.equal(gl.told[gl.told.length - 1].how, 'jumpTo', 'there the moment it is set, like setView');
  assert.deepEqual(plain(map.camera()), { bearing: 73, pitch: 40 });
  assert.equal(map.screenAngle(), -73, 'the ground turns back by as much as the map turned');

  map.setCamera({ pitch: 85 });
  assert.equal(map.getPitch(), map.maxPitch(), 'tilted no further than the horizon');
  assert.equal(map.getBearing(), 73, 'and what was not asked for is left alone');

  map.setCamera({ bearing: 0, pitch: 0 }, { animate: true });
  const last = gl.told[gl.told.length - 1];
  assert.equal(last.how, 'easeTo', 'an animation when one is asked for');
  assert.deepEqual([last.bearing, last.pitch], [0, 0]);
});

// Neither option is in the engine's documentation, so the vendored file itself is asked: its mouse rotate handler must
// still take both of them, under these names, from the options the map is built with. (What they do to a drag is
// measured in a real engine, tests/e2e/camera.spec.js.)
test('a drag turns the map the same way wherever the pointer is, a quarter turn in 300 px', () => {
  const o = loadMap(VIEW).gl.options;
  assert.equal(o.aroundCenter, false, 'not around the middle of the screen, where the direction changes sides');
  assert.equal(o.rotateDegreesPerPixelMoved * 300, 90);
  const engine = read('vendor/maplibre/maplibre-gl-csp.js');
  assert.match(engine, /function\(\{enable:\w+,clickTolerance:\w+,aroundCenter:\w+=!0,minPixelCenterThreshold:\w+=100,rotateDegreesPerPixelMoved:\w+=\.8\},/,
    'the engine no longer reads aroundCenter and rotateDegreesPerPixelMoved: find what turns the map by the mouse now (js/mapkit/map.js)');
});

// The engine's private end of a camera step, which copies the camera for the sake of terrain.
test('the camera is copied at the end of a step only when there is terrain, or whenever the engine is another one', () => {
  const camera = { elevation: 0, pitch: 30 };
  const at = version => {
    const lib = { whole: 0 };
    const { gl } = loadMap(VIEW, {}, {
      getVersion: version && (() => version),
      made(engine) { engine.transform = camera; engine._applyUpdatedTransform = function (c) { assert.equal(this, engine); lib.whole++; lib.with = c; }; }
    });
    return { gl, copied(c) { const was = lib.whole; gl._applyUpdatedTransform(c || camera); return lib.whole > was; } };
  };
  const { gl, copied } = at('5.24.2');
  assert.equal(copied(), false, 'flat ground: there is nothing to lift the camera out of');
  gl.terrain = {};
  assert.equal(copied(), true, 'terrain, put on after the map was made');
  gl.terrain = null;
  assert.equal(copied(), false, 'and taken off again');
  gl.transformCameraUpdate = () => ({});
  assert.equal(copied(), true, 'somebody has a say in the camera');
  gl.transformCameraUpdate = null;
  assert.equal(copied({ elevation: 0, pitch: 30 }), true, 'the step was made on a copy, which has to be written back');
  camera.elevation = -1;
  assert.equal(copied(), true, 'under the ground');
  camera.elevation = 0; camera.pitch = 91;
  assert.equal(copied(), true, 'past the zenith');
  camera.pitch = 30;

  for (const other of ['5.24.3', '6.0.0', undefined]) assert.equal(at(other).copied(), true, 'another engine keeps its own way: ' + other);

  // and what was read, in the vendored file
  const engine = read('vendor/maplibre/maplibre-gl-csp.js');
  assert.ok(engine.includes('"5.24.2"'), 'this is another engine: read _applyUpdatedTransform again (js/mapkit/map.js, leaveOutTheLift)');
  assert.ok(engine.includes('_getTransformForUpdate(){return this.transformCameraUpdate||this.terrain?(this._requestedCameraState||(this._requestedCameraState=this.transform.clone()),this._requestedCameraState):this.transform}'),
    'a step is made on the camera itself unless there is terrain or a hook');
  assert.match(engine, /_elevateCameraIfInsideTerrain\(e\)\{if\(!this\.terrain&&e\.elevation>=0&&e\.pitch<=90\)return\{\};/, 'which is when nothing is lifted');
});

// A frame that is ready too late leaves every later one waiting a refresh for its turn, until one is left out.
test('one frame of a movement is left out once a few have been quick after a late one, and never where it would only cost frames', () => {
  const REFRESH = 1000 / 60;
  const CHROME = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36';
  // Frames of so many ms each, and which of them were drawn, as a string: '.' drawn, 'x' left out.
  const run = (frames, { version = '5.24.2', step = REFRESH, browser = CHROME } = {}) => {
    let clock = 0, told = null, at = 1000;
    const seen = { drawn: 0, asked: 0 };
    const { gl } = loadMap(VIEW, {
      performance: { now: () => clock },
      navigator: { userAgent: browser },
      MessageChannel: function () { const port1 = {}; this.port1 = port1; this.port2 = { postMessage() { told = port1; } }; }
    }, {
      getVersion: () => version,
      made(engine) {
        engine.moving = true;
        engine.isMoving = () => engine.moving;
        engine.easing = false;
        engine.isEasing = () => engine.easing;
        engine._render = function () { assert.equal(this, engine); seen.drawn++; return this; };
        engine.triggerRepaint = () => { seen.asked++; };
      }
    });
    // each frame: how long the page is busy with it, which the browser says when it is over
    const frame = (ms, after = step) => {
      at += after; clock = at;
      const was = seen.drawn;
      gl._render(at);
      clock = at + ms;
      if (told) { told.onmessage(); told = null; }
      return seen.drawn > was ? '.' : 'x';
    };
    const go = (list, after) => list.map((ms, i) => frame(ms, i ? step : after)).join('');
    return { gl, seen, go, drawn: go(frames) };
  };
  const times = (n, ms) => Array.from({ length: n }, () => ms);
  const quick = times(12, 6), late = 20;

  const { seen, drawn, gl, go } = run([...quick, late, ...quick]);
  assert.equal(drawn, '.....x......' + '.' + '.....x......', 'after five quick ones in a row, and once');
  assert.equal(seen.asked, 2, 'and the next is asked for, so nothing the finger did is lost');
  assert.equal(go([late, 6, 6, 12, 6, 6, 6, 6, 6, 6]), '.........x', 'not while frames are still slow');

  // the start of a movement is late by itself, on all but a fast device
  const rest = r => { r.gl.moving = false; const was = r.go([6]); r.gl.moving = true; return was; };
  assert.equal(rest({ gl, go }), '.', 'the movement is over: drawn, always');
  assert.equal(go(times(8, 6), 500), '.....x..', 'the next one');
  // on a fresh page too, where no frame is known yet when it starts: only then is a fast device told from another
  assert.equal(run([14, 9, ...times(10, 6)]).drawn, '......x.....', 'a page just opened');
  const fast = run([9, ...times(11, 2)]);
  assert.equal(fast.drawn, '............', 'a page just opened on a fast device');
  rest(fast);
  assert.equal(fast.go(times(12, 2), 500), '............', 'a fast device');
  assert.equal(fast.go([late, ...times(8, 2)]), '......x..', 'unless a frame of it was late');

  // the finger held still after a late frame: what waited has long been shown
  assert.equal(go([late, 6, 6, 6, 6, 6]), '......');
  assert.equal(go(times(10, 6), 600), '..........', 'the drag going on is drawn from its first frame');

  // the map moving by itself - a glide after a flick, a flight, an arrow key - is left alone, late frames and all
  const eased = (r, list, after) => { r.gl.easing = true; const was = r.go(list, after); r.gl.easing = false; return was; };
  const flick = run(quick);
  assert.equal(flick.go([late, 6, 6]), '...', 'the finger lets go while the map is behind');
  assert.equal(eased(flick, [...times(8, 6), late, ...times(12, 6)]), '.....................', 'and it glides');
  // a finger that catches the glide leads the map from then on, though it never came to rest between
  const caught = run(quick);
  eased(caught, times(8, 6));
  assert.equal(caught.go(times(8, 6)), '.x......', 'the start of a drag, as any other');
  rest(flick);
  assert.equal(eased(flick, times(12, 6), 500), '............', 'nor is the start of a flight counted as late');

  // a picture that is asked for at once is no frame of the movement
  go([late, 6, 6, 6, 6, 6]);
  const was = seen.drawn;
  gl._render(0);
  assert.equal(seen.drawn, was + 1, 'a redraw is always drawn');
  assert.equal(go([6]), 'x');

  const all = (frames, how) => assert.doesNotMatch(run(frames, how).drawn, /x/);
  const often = [...quick, late, ...quick, late, ...quick];
  all([...times(30, 13), ...times(8, 6)]);                     // a device that is mostly late
  all([].concat(...times(12, 0).map(() => [12, 13, 14, 6, 6, 6, 20])));
  all(often, { step: 2 * REFRESH });                           // every other refresh only: a battery saver
  assert.match(run([...times(12, 4), 14, ...times(12, 4)], { step: 1000 / 90 }).drawn, /x/, 'and at 90 Hz as at 60');
  // where nobody has measured that it helps, and an engine nobody has read
  all(often, { browser: 'Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0' });
  all(often, { browser: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' });
  all(often, { version: '5.24.3' });

  // what was read, in the vendored file: a frame that is asked for ends in _render, looked up on the map each time
  const engine = read('vendor/maplibre/maplibre-gl-csp.js');
  assert.ok(engine.includes('triggerRepaint(){this.style&&!this._frameRequest&&(this._frameRequest=new AbortController,rt.frame(this._frameRequest,(e=>{this._frameRequest=null;try{this._render(e)}'),
    'this is another engine: read _render again (js/mapkit/map.js, catchUp)');
  assert.ok(engine.includes('this._frameRequest=null),this._render(0)),this}'), 'a redraw has no time');
  // and that a finger moving the map ends an easing first, when it is felt and again when its step is made
  assert.ok(engine.includes('isEasing(){return!!this._easeFrameId}'));
  assert.ok(engine.includes('_stop(e,t){var i;if(this._easeFrameId&&(this._cancelRenderFrame(this._easeFrameId),delete this._easeFrameId'));
  assert.ok(engine.includes('(Object.keys(o).length||jb(r))&&this._map._stop(!0)'), 'when it is felt');
  assert.ok(engine.includes('return void this._fireEvents(t,i,!0);r._stop(!0);'), 'when its step is made');
});

// The engine waits 40 ms after the first event of a gesture to tell a wheel from a trackpad. A notch of a mouse says
// what it is, and starts at once; anything that could be a trackpad is left to the engine's own rule.
test('the first notch of a wheel is not held back, and a trackpad is left to the engine', () => {
  let now = 1000;
  const { gl } = loadMap(VIEW, { performance: { now: () => now } });
  const zoom = gl.scrollZoom, host = gl.getCanvasContainer();
  const told = e => { delete zoom._type; delete zoom._lastWheelEventTime; host.dispatch('wheel', e); return zoom._type === 'wheel' && zoom._lastWheelEventTime === now; };
  const notch = { deltaY: 100, wheelDeltaY: -120, ctrlKey: false };

  assert.equal(told(notch), true, 'a notch');
  now += 60;
  assert.equal(told(notch), false, 'the ones that follow are the engine\'s: it knows by then');
  for (const [what, e, wheel] of [
    ['two notches in one event, the other way', { deltaY: -200, wheelDeltaY: 240 }, true],
    ['a notch on a screen of three pixels to one', { deltaY: 100 / 3, wheelDeltaY: -120 }, true],
    ['a notch in lines, as Firefox gives it', { deltaMode: 1, deltaY: 3 }, true],
    ['one line, upwards', { deltaMode: 1, deltaY: -1 }, true],
    ['a part of a line, from a fine wheel or a touchpad', { deltaMode: 1, deltaY: 0.15 }, false],
    ['the same upwards', { deltaMode: 1, deltaY: -0.9 }, false],
    ['a swipe on a trackpad', { deltaY: 14, wheelDeltaY: -42 }, false],
    ['a swipe in a browser that gives 120 for all of them', { deltaY: 6, wheelDeltaY: -120 }, false],
    ['a pinch on a trackpad', { deltaY: 100, wheelDeltaY: -120, ctrlKey: true }, false],
    ['a browser that says nothing of notches', { deltaY: 100 }, false],
    ['a swipe to the side', { deltaY: 0, wheelDeltaY: 0 }, false]
  ]) {
    now += 1000;
    assert.equal(told(Object.assign({ ctrlKey: false }, e)), wheel, what);
  }
  // a swipe under way is never taken for a wheel, whatever one of its steps looks like
  now += 1000;
  told({ deltaY: 14, wheelDeltaY: -42 });
  now += 16;
  assert.equal(told(notch), false);

  const engine = read('vendor/maplibre/maplibre-gl-csp.js');
  assert.match(engine, /-\(this\._lastWheelEventTime\|\|0\);this\._lastWheelEventTime=\w+,.{0,120}:\w+>400\?\(this\._type=null,.{0,60}setTimeout\(this\._onTimeout,40,\w+\)\):this\._type\|\|\(this\._type=/,
    'the engine no longer tells a wheel from a trackpad this way: see what it does with the first notch now (js/mapkit/map.js, _startWheelAtOnce)');
});

test('the bearing is on the map\'s own element, for what the page draws on the ground to turn by', () => {
  const { map, container } = loadMap(VIEW);
  assert.equal(container.style['--mb-bearing'], '0deg', 'north-up to begin with');
  map.setCamera({ bearing: 73.26 });
  assert.equal(container.style['--mb-bearing'], '73.3deg', 'to a tenth of a degree, which is finer than a pixel');
  map._gl._bearing = 10;
  map._gl.fire('rotate');
  assert.equal(container.style['--mb-bearing'], '10deg', 'written again on every frame of a turn');
});

test('a press that turned the map is not a press that clicked it', () => {
  const { map, gl } = loadMap(VIEW);
  assert.equal(map.cameraDragged(), false);
  gl.fire('mousedown', { point: { x: 10, y: 10 }, originalEvent: {} });
  gl.fire('rotatestart');
  assert.equal(map.cameraDragged(), true, 'the right-drag that turned it: no menu on the way up');
  gl.fire('mousedown', { point: { x: 10, y: 10 }, originalEvent: {} });
  assert.equal(map.cameraDragged(), false, 'the next press starts clean');
  gl.fire('pitchstart');
  assert.equal(map.cameraDragged(), true, 'a tilt counts too');
});

test('a right-press that stayed still opens the menu, and one that turned the map opens nothing', () => {
  const { map, gl, win } = loadMap(VIEW);
  const seen = [];
  map.on('contextmenu', e => seen.push(e.containerPoint));
  // The press as the page reports it: the hand's own movement, which is what the kit measures (the engine stops
  // passing moves on the moment one of its handlers has taken the press).
  const host = gl.getCanvasContainer();
  const press = (from, to) => {
    host.dispatch('mousedown', { clientX: from.x, clientY: from.y, button: 2 });
    win.dispatch('mousemove', { clientX: to.x, clientY: to.y });
    // the page raises its menu while the button is still down on some systems, and after it on others
    host.dispatch('contextmenu', { clientX: to.x, clientY: to.y });
    win.dispatch('mouseup', { clientX: to.x, clientY: to.y, button: 2 });
  };

  press({ x: 300, y: 200 }, { x: 302, y: 203 });
  assert.equal(seen.length, 1, 'a hand that shifted three pixels still clicked');
  assert.deepEqual([seen[0].x, seen[0].y], [300, 200], 'and the menu is of what the button went down on');

  press({ x: 300, y: 200 }, { x: 360, y: 200 });
  assert.equal(seen.length, 1, 'a right-drag turned the map and opens no menu');

  // the engine turns the map once the pointer is 5 px away in a straight line, so that is where the menu stops
  for (const [x, y, opens] of [[4, 0, 1], [3, 3, 1], [5, 0, 0], [0, -5, 0], [4, 4, 0], [-3, 4, 0]]) {
    const before = seen.length;
    press({ x: 300, y: 200 }, { x: 300 + x, y: 200 + y });
    assert.equal(seen.length - before, opens, `${x}, ${y}: ${opens ? 'a click' : 'a drag'}`);
  }
  seen.length = 1;

  // and the menu after it is a menu again: the drag is not held against the next press
  press({ x: 300, y: 200 }, { x: 300, y: 200 });
  assert.equal(seen.length, 2);
});

test('a menu asked for by the keyboard or by a finger is not read against the last drag of the mouse', () => {
  const { map, gl, win } = loadMap(VIEW);
  const seen = [];
  map.on('contextmenu', e => seen.push(e.containerPoint));
  const host = gl.getCanvasContainer();

  // a drag of the mouse, over and done with
  host.dispatch('mousedown', { clientX: 100, clientY: 100, button: 0 });
  win.dispatch('mousemove', { clientX: 400, clientY: 100 });
  win.dispatch('mouseup', { clientX: 400, clientY: 100, button: 0 });
  map._press.ended = Date.now() - 5000;     // a while ago: another gesture entirely

  // Shift+F10, or the menu key: no press at all, and the menu opens where the page puts it
  host.dispatch('contextmenu', { clientX: 250, clientY: 160, button: 0 });
  assert.equal(seen.length, 1, 'the keyboard\'s own menu opens');
  assert.deepEqual([seen[0].x, seen[0].y], [250, 160], 'at the point the page gave');

  // and a long press of a finger, which raises the menu with no mouse press before it
  map._press = null;
  host.dispatch('contextmenu', { clientX: 310, clientY: 220 });
  assert.equal(seen.length, 2);
  assert.deepEqual([seen[1].x, seen[1].y], [310, 220]);
});

// The button comes up wherever the hand has got to. Let go over the side panel, the press used to stay open - and
// where the system raises the menu at the press (a Mac, Linux), what waited for its end was then done at the end of
// the next one: a left click opened the menu, or took a point off a line.
test('a right-press let go of outside the map is over, and leaves nothing for the next one', () => {
  const { map, gl, win } = loadMap(VIEW);
  const host = gl.getCanvasContainer();
  let menus = 0, done = 0;
  map.on('contextmenu', () => menus++);
  const down = (x, button) => host.dispatch('mousedown', { clientX: x, clientY: 200, button });
  const held = () => { host.dispatch('contextmenu', { clientX: 300, clientY: 200 }); map.whenPressEnds(() => { if (!map.pressDragged()) done++; }); };

  // dragged onto the panel: the only move that is seen of it is the one it is let go of with
  down(300, 2);
  held();
  assert.deepEqual([menus, done], [0, 0], 'held while the button is down');
  win.dispatch('mouseup', { clientX: 1500, clientY: 200, button: 2 });
  assert.equal(map.pressDragged(), true, 'it was a drag');
  assert.deepEqual([menus, done], [0, 0], 'so it opens nothing and does nothing');
  down(300, 0);
  win.dispatch('mouseup', { clientX: 300, clientY: 200, button: 0 });
  assert.deepEqual([menus, done], [0, 0], 'and neither does the left click after it');

  // another button coming up is not this one, and a press the page was never told the end of does not outlive the next
  down(300, 2);
  held();
  win.dispatch('mouseup', { clientX: 300, clientY: 200, button: 0, buttons: 2 });
  assert.deepEqual([menus, done], [0, 0]);
  assert.equal(map._press.down, true, 'the right button is still down');
  down(300, 0);
  win.dispatch('mouseup', { clientX: 300, clientY: 200, button: 0 });
  assert.deepEqual([menus, done], [0, 0], 'dropped when the next press begins');

  // taken away from the hand, by the browser or by another window
  for (const how of ['pointercancel', 'blur']) {
    down(300, 2);
    held();
    win.dispatch(how, {});
    assert.deepEqual([menus, done], [0, 0], how + ': it never became a click');
    assert.equal(map._press.down, false, how + ': and it is over');
  }

  // and one that stayed still still does both, once
  down(300, 2);
  held();
  win.dispatch('pointerup', { clientX: 300, clientY: 200, button: 2 });
  win.dispatch('mouseup', { clientX: 300, clientY: 200, button: 2 });
  assert.deepEqual([menus, done], [1, 1]);

  // Ctrl and a press on a Mac, with Ctrl let go of first: down as the right button and up as the left, none left down
  down(300, 2);
  held();
  win.dispatch('mouseup', { clientX: 300, clientY: 200, button: 0, buttons: 0 });
  assert.equal(map._press.down, false, 'the press is over');
  assert.deepEqual([menus, done], [2, 2]);
});

// Windows raises the menu after the button has come up, at whatever is under the pointer by then.
test('a right-drag let go of outside the map opens no menu there, and a right-click there opens its own', () => {
  const { map, gl, win } = loadMap(VIEW);
  const host = gl.getCanvasContainer(), panel = {};
  host.contains = el => el !== panel;
  const press = (button, x) => { host.dispatch('mousedown', { clientX: 300, clientY: 200, button }); win.dispatch('mouseup', { clientX: x, clientY: 200, button }); };
  const menuAt = x => {
    const e = win.dispatch('contextmenu', { target: panel, clientX: x, clientY: 200 });
    return [e.defaultPrevented, e.propagationStopped];
  };
  press(2, 1500.67); // (a release is told in parts of a pixel where the screen is scaled, a menu in whole ones)
  assert.equal(map.pressDragged(), true);
  assert.deepEqual(menuAt(1500), [true, true], 'the end of the drag is no right-click on the panel');
  assert.deepEqual(menuAt(1500), [false, false], 'a right-click there straight after it is, on the very same pixel too');
  press(2, 1500);
  assert.deepEqual(menuAt(1520), [false, false], 'nor is a menu somewhere else its end');
  // where the drag raised no menu of its own, the next press anywhere says that none is coming
  win.dispatch('mousedown', { target: panel, clientX: 1500, clientY: 200, button: 2 });
  assert.deepEqual(menuAt(1500), [false, false], 'the menu of that press is its own');
  press(0, 1500);
  assert.deepEqual(menuAt(1500), [false, false], 'and so is one after a drag with the left button');
});

test('the menu is the app\'s own, and the browser\'s never appears over the map', () => {
  const { map, gl } = loadMap(VIEW);
  const seen = [];
  map.on('contextmenu', () => seen.push(1));
  const host = gl.getCanvasContainer();

  const taken = host.dispatch('contextmenu', { clientX: 10, clientY: 10, _stopped: true });
  assert.equal(seen.length, 0, 'what an object on the map took is not the map\'s menu');

  const own = host.dispatch('contextmenu', { clientX: 10, clientY: 10 });
  assert.equal(seen.length, 1);
  assert.equal(own.defaultPrevented, true, 'and the browser\'s own menu is kept away');
  assert.ok(taken);
});

test('freezing the drag for the length of an edit holds the whole camera still', () => {
  const { map, gl } = loadMap(VIEW);
  map.dragging.disable();
  assert.deepEqual([gl.dragPan.isEnabled(), gl.dragRotate.isEnabled(), gl.touchPitch.isEnabled()], [false, false, false],
    'pan, turn and tilt: no freeze list had to learn two new names');
  assert.equal(map.dragging.enabled(), false);
  map.dragging.enable();
  assert.deepEqual([gl.dragPan.isEnabled(), gl.dragRotate.isEnabled(), gl.touchPitch.isEnabled()], [true, true, true],
    'and all three come back');
  assert.equal(map.dragging.enabled(), true);
});

test('turned, every pixel answer is the engine\'s own, and flat every one of them is unchanged', () => {
  const { map } = loadMap(VIEW);
  const place = [40.72, -74.0];
  const flat = {
    screen: map.toScreen(place), layer: map.latLngToLayerPoint(place), container: map.latLngToContainerPoint(place),
    plane: map.toPlane(place)
  };
  near(flat.layer.x, Math.round(flat.screen.x), 0, 'flat: the rounded pixel of the kit\'s own projection');
  near(flat.plane.x, flat.screen.x, 1e-9, 'flat: the plane is the screen itself');
  near(flat.plane.y, flat.screen.y, 1e-9);
  assert.deepEqual([flat.container.x, flat.container.y], [flat.layer.x, flat.layer.y]);

  map.setCamera({ bearing: 73 });
  const turned = {
    screen: map.toScreen(place), layer: map.latLngToLayerPoint(place), container: map.latLngToContainerPoint(place)
  };
  assert.equal(Math.abs(turned.screen.x - flat.screen.x) > 1, true, 'the place is somewhere else on a turned screen');
  assert.deepEqual([turned.layer.x, turned.layer.y], [Math.round(turned.screen.x), Math.round(turned.screen.y)],
    'turned: the rounded answer is the engine\'s own, not flat arithmetic');
  assert.deepEqual([turned.container.x, turned.container.y], [turned.layer.x, turned.layer.y]);
  const back = map.containerPointToLatLng([turned.screen.x, turned.screen.y]);
  near(back.lat, place[0], 1e-6, 'and a pixel is the ground under it again');
  near(back.lng, place[1], 1e-6);
  // a click's latlng, which is read through the same pair
  const seen = [];
  map.on('click', e => seen.push(e));
  map._gl.fire('click', { point: { x: turned.screen.x, y: turned.screen.y }, originalEvent: {} });
  near(seen[0].latlng.lat, place[0], 1e-6, 'a click lands on the ground under the pointer');
});

test('the plane of the ground is the screen with the tilt taken out, and a place survives the round trip', () => {
  const { map } = loadMap(VIEW);
  const place = [40.72, -74.0];

  // Flat and north-up the two are the same answer, digit for digit, however far from the middle of the screen the
  // place is: everything that edits on the plane (js/scaletool.js) must move a flat map by the very numbers it
  // always did.
  for (const ll of [place, [40.9, -74.4], [40.5, -73.5], [41.2, -75.1]]) {
    const plane = map.toPlane(ll), screen = map.toScreen(ll);
    assert.equal(plane.x, screen.x, 'x of ' + ll);
    assert.equal(plane.y, screen.y, 'y of ' + ll);
    const back = map.fromPlane(plane), there = map.fromScreen(screen);
    assert.equal(back.lat, there.lat);
    assert.equal(back.lng, there.lng);
  }

  map.setCamera({ bearing: 73 });
  const p = map.toPlane(place);
  const screen = map.toScreen(place);
  near(p.x, screen.x, 1, 'turned but flat, the plane is the screen itself - the same turn, the same way round');
  near(p.y, screen.y, 1);

  map.setCamera({ pitch: 40 });
  const tilted = map.toPlane(place);
  near(tilted.x, p.x, 1e-9, 'the tilt moves the screen, never the plane');
  near(tilted.y, p.y, 1e-9);
  assert.equal(Math.abs(map.toScreen(place).y - screen.y) > 1, true, 'the screen did move');
  const back = map.fromPlane(tilted);
  near(back.lat, place[0], 1e-9, 'there and back again');
  near(back.lng, place[1], 1e-9);
});

test('the box around a turned or tilted view holds all four corners, and so does what is loaded for it', () => {
  const { map } = loadMap(VIEW);
  const flat = map.getBounds();
  map.setCamera({ bearing: 45 });
  const turned = map.getBounds();
  assert.equal(turned.getNorth() > flat.getNorth(), true, 'turned 45 degrees, the corners reach further than the edges did');
  assert.equal(turned.getWest() < flat.getWest(), true);
  assert.equal(turned.contains(map.getCenter()), true);

  // tilted, the far edge is a long way off, and none of it is left out
  map.setCamera({ bearing: 0, pitch: 60 });
  const far = { south: -60, west: -140, north: 70, east: 10 };
  map._gl.unproject = ([x, y]) => ({ lng: x < 100 ? far.west : far.east, lat: y < 100 ? far.north : far.south });
  const load = map.viewBounds();
  assert.deepEqual([load.getSouth(), load.getWest(), load.getNorth(), load.getEast()], [far.south, far.west, far.north, far.east]);

  // and the same place flat and north-up is still there to be asked for
  const box = map.flatBounds();
  near(box.getNorth(), flat.getNorth(), 1e-3);
  near(box.getSouth(), flat.getSouth(), 1e-3);
  near(box.getWest(), flat.getWest(), 1e-3);
  near(box.getEast(), flat.getEast(), 1e-3);
});

test('a box is fitted to the screen as it is turned, and not by turning the map back to north', () => {
  const { map, gl } = loadMap(VIEW);
  map.setCamera({ bearing: 73 });
  map.fitBounds([[40.7, -74.1], [40.8, -73.9]]);
  const fit = gl.told.filter(t => t.how === 'fitBounds').pop();
  assert.equal(fit.opts.bearing, 73, 'told the bearing: asked without one the engine turns the map back to north');
  map.getBoundsZoom([[40.7, -74.1], [40.8, -73.9]]);
  const asked = gl.told.filter(t => t.how === 'cameraForBounds').pop();
  assert.equal(asked.opts.bearing, 73, 'and the zoom that box needs is the zoom it needs on a turned screen');
});

test('whether the map is still on its way somewhere is one question, however it is moving', () => {
  const { map, gl } = loadMap(VIEW);
  assert.equal(map.isMoving(), false);
  gl._moving = true;
  assert.equal(map.isMoving(), true, 'a pan');
  gl._moving = false; gl._zooming = true;
  assert.equal(map.isMoving(), true, 'a zoom, which is not a move to the engine');
  gl._zooming = false; gl._rotating = true;
  assert.equal(map.isMoving(), true);
});

/* ---------------------------------------------------------------- the one failure proof */

test('with the zoom offset taken out, the facade and the engine disagree about every level', () => {
  // The proof that the checks above are really about the offset: the same file with the conversion made an
  // identity. Every one of them has to go red, or they were pinning nothing.
  const doc = makeDocument(['map']);
  const container = doc.getElementById('map');
  container.clientWidth = 1280; container.clientHeight = 800;
  let engine = null;
  const maplibregl = { setWorkerUrl() {}, Map: function (o) { engine = fakeEngine(container, o); return engine; }, addProtocol() {} };
  const win = makeWindow(doc, { maplibregl });
  const ctx = Object.assign({ Math, Date, JSON, Number, isNaN, Array, Object, String, WeakMap, Set, Promise, Error, URL }, win);
  vm.createContext(ctx);
  const broken = read('js/mapkit/map.js').replace('const ZOOM_OFFSET = 1;', 'const ZOOM_OFFSET = 0;');
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js']) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  vm.runInContext(broken, ctx, { filename: 'js/mapkit/map.js (offset removed)' });
  const map = ctx.window.MB.kit.map('map', VIEW);
  assert.equal(engine.options.zoom, 13, 'the engine is handed the app\'s own number now');
  assert.equal(map.getZoom(), 13, 'and reads it back unchanged');
  assert.notEqual(engine.options.zoom, 12, 'which is exactly what the offset is there to prevent');
});

/* ---------------------------------------------------------------- the map's own picture
 * An export is the engine's own frame (js/export.js). The frame is read at the density asked for, and only once
 * everything the map was asked to draw is drawn - a source given new data goes on drawing what it had until that
 * comes back, which is how a selection let go of a moment before once came out glowing in a picture. */

test('a picture of the map is read at the density asked for, and the map is left at its own', async () => {
  const { map, gl, madeCanvases } = loadMap(VIEW);
  gl._canvas.width = 1280;
  gl._canvas.height = 800;
  const made = madeCanvases;
  made.length = 0;

  const canvas = await map.frame(2);
  assert.equal(gl.getPixelRatio(), 1, 'the map is back at the density it draws at');
  const asked = gl.told.filter(t => 'pixelRatio' in t).map(t => t.pixelRatio);
  assert.deepEqual(asked, [2, undefined], 'it was raised for the picture and then let go of');
  assert.equal(made.length, 1, 'one picture was made');
  assert.equal(canvas, made[0]);
  assert.deepEqual(canvas.drawn, [gl._canvas], 'and the map\'s own canvas was drawn onto it');
  assert.deepEqual([canvas.width, canvas.height], [1280, 800], 'at the size the engine drew');
});

test('a picture waits for everything the map was asked to draw', async () => {
  const { map, gl } = loadMap(VIEW);
  gl._loaded = false;                         // a source still parsing what it was just given
  let done = false;
  const picture = map.frame(1, 5000).then(() => { done = true; });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(done, false, 'nothing is read while the map is still drawing');
  assert.equal(gl.told.filter(t => t.repaint).length, 0, 'and nothing is even asked for');
  gl._loaded = true;
  gl.fire('idle');
  await picture;
  assert.equal(done, true, 'once it is drawn, the picture is taken');
});

test('what a picture holds is looked at as it is read, once', async () => {
  const { map, gl, madeCanvases } = loadMap(VIEW);
  gl._loaded = false;                         // a tile still on its way: it comes during the wait
  madeCanvases.length = 0;
  const seen = [];
  const picture = map.frame(1, 5000, () => { seen.push([gl._loaded, madeCanvases.length && madeCanvases[0].drawn.length]); });
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(seen, [], 'not before the wait is over');
  gl._loaded = true;
  gl.fire('idle');
  await picture;
  assert.deepEqual(seen, [[true, 1]], 'with the map as it is in the picture');
});

test('a tile that never comes does not hold a picture for ever', async () => {
  const { map, gl } = loadMap(VIEW);
  gl._loaded = false;
  const t = Date.now();
  await map.frame(1, 30);                     // the wait it is given, and no longer
  assert.ok(Date.now() - t < 2000, 'the picture was taken anyway');
  assert.equal(gl.getPixelRatio(), 1, 'and the map is as it was');
});

test('the density is put back even when the picture cannot be read', async () => {
  const { map, gl } = loadMap(VIEW);
  gl.getCanvas = () => { throw new Error('the drawing buffer is gone'); };
  await assert.rejects(() => map.frame(3), /drawing buffer/);
  assert.equal(gl.getPixelRatio(), 1, 'the map is not left drawing an export\'s worth of pixels');
  assert.equal(gl._override, undefined, 'and not left with a density forced on it either');
});

test('a picture at another density leaves the map following the screen again', () => {
  const { map, gl } = loadMap(VIEW);
  assert.equal(gl._override, undefined, 'nothing is forced on a map nobody has exported from');
  return map.frame(2).then(() => {
    assert.equal(gl._override, undefined,
      'and nothing is forced on it afterwards: a density handed back as a number would stick, and the map would ' +
      'go on drawing for the screen it was exported on');
    gl._dpr = 2;                                  // another monitor, or the browser zoomed
    assert.equal(gl.getPixelRatio(), 2, 'the map follows the screen again');
  });
});

test('there is no picture of a map whose graphics context is lost on the way, and the density is let go of', async () => {
  const { map, gl, madeCanvases } = loadMap(VIEW);
  madeCanvases.length = 0;
  const wait = () => new Promise(r => setTimeout(r, 5));
  const lose = () => { gl._lostContextStyle = { style: {}, images: {} }; gl.fire('webglcontextlost'); };
  const back = () => { gl.fire('webglcontextrestored'); gl.fire('style.load'); };
  // before it is drawn
  const draws = gl.triggerRepaint;
  gl.triggerRepaint = () => {};
  let picture = map.frame(2);
  await wait();
  assert.equal(gl.getPixelRatio(), 2);
  lose();
  assert.equal(await picture, null);
  assert.equal(gl.getPixelRatio(), 1);
  assert.equal(await map.frame(2), null, 'nor while there is none');
  gl.triggerRepaint = draws;
  back();
  // lost and back while the map was still drawing: its tiles are on their way a second time
  gl._loaded = false;
  picture = map.frame(1);
  lose(); back();
  gl._loaded = true;
  gl.fire('idle');
  assert.equal(await picture, null);
  assert.equal(map.timesLost(), 2);
  assert.equal(madeCanvases.length, 0, 'nothing was read');
  assert.equal((await map.frame(1)).drawn.length, 1, 'and asked again there is one');
});

test('whoever waits for the map to be back is told when it is, and when it will not be', async () => {
  const { map, gl } = loadMap(VIEW);
  const lose = () => { gl._lostContextStyle = { style: {}, images: {} }; gl.fire('webglcontextlost'); };
  await map.whenBack();
  lose();
  let back = false;
  const waits = map.whenBack().then(() => { back = true; });
  gl.fire('webglcontextrestored');
  await new Promise(r => setTimeout(r, 5));
  assert.equal(back, false, 'not before its style is');
  gl.fire('style.load');
  await waits;
  lose();
  const never = map.whenBack();
  map._engineOver = true;
  map.fire('enginelost');
  await assert.rejects(() => never, /can no longer be drawn/);
  await assert.rejects(() => map.whenBack(), /can no longer be drawn/);
});

test('the app hears nothing of the map being resized for a picture', async () => {
  const { map, gl } = loadMap(VIEW);
  const heard = [];
  for (const type of ['movestart', 'move', 'moveend', 'zoomend', 'resize']) map.on(type, () => heard.push(type));
  await map.frame(2);
  assert.deepEqual(heard, [], 'the map has not moved, so nothing above the kit is told that it has');
  // and the app is told about a resize that really is one
  gl.fire('resize');
  assert.deepEqual(heard, ['resize']);
});

test('the engine is built to draw as large a picture as the device will', () => {
  const { gl } = loadMap(VIEW);
  const side = gl.options.maxCanvasSize;
  assert.equal(Array.isArray(side), true, 'the engine is given a limit of its own');
  assert.deepEqual(plain(side), [4096, 4096], 'a device that says nothing: the smallest every device has');
  assert.equal(side[0] >= 4096, true, 'and never less than the engine\'s own default');
});

test('a tile that is refused is followed by a frame, after which the engine can say that it is idle', () => {
  const { map, gl } = loadMap(VIEW);
  let frames = 0;
  gl.triggerRepaint = () => { frames++; };
  gl.fire('error', { error: new Error('refused'), tile: {} });
  assert.equal(frames, 1);
  gl.fire('error', { error: new Error('a picture on the ground'), sourceId: 'mb-d-1' });
  assert.equal(frames, 2, 'a source that failed as a whole names no tile');
  gl.fire('error', { error: new Error('something else') });
  assert.equal(frames, 2, 'an error that is no tile\'s asks for none: one raised by drawing would never end');
  assert.equal(map._tileErrors, 3);
  const engine = read('vendor/maplibre/maplibre-gl-csp.js');
  assert.ok(engine.includes('this._source.fire(new Mt(te(t),{tile:e}))'), 'the engine still says which tile it was');
  assert.ok(engine.includes('setEventedParent(this,(()=>({isSourceLoaded:n.loaded(),source:n.serialize(),sourceId:e})))'), 'and which source');
});

test('the map is drawn when no tile is on its way, not when the engine first says that it is idle', async () => {
  const { map, gl } = loadMap(VIEW);
  let tiles = false, over = false;
  gl.areTilesLoaded = () => tiles;
  const listening = () => gl.listening('idle'), before = listening();
  map.whenDrawn(60000).then(() => { over = true; });
  const turn = () => new Promise(r => setTimeout(r, 5));
  gl.fire('idle');
  await turn();
  assert.equal(over, false, 'one failed, and the others are still coming');
  tiles = true;
  gl.fire('idle');
  await turn();
  assert.equal(over, true);
  assert.equal(listening(), before, 'nobody goes on listening');
  await map.whenDrawn(60000);
  tiles = false;
  await map.whenDrawn(5);
  assert.equal(listening(), before, 'nor once the time is up');
});

test('a canvas resized while its context was going does not leave the map one pixel wide', () => {
  const { map, gl } = loadMap(VIEW);
  const lose = most => {
    gl._maxCanvasSize = most;
    gl._lostContextStyle = { style: {}, images: {} };
    gl.fire('webglcontextlost');
    return plain(gl._maxCanvasSize);
  };
  const whole = plain(gl.options.maxCanvasSize);
  assert.deepEqual(lose([0, 0]), whole, 'read from a context that was gone: what the engine was built with');
  assert.deepEqual(lose([1, 0]), whole);
  assert.deepEqual(lose([8192, 6000]), [8192, 6000], 'a limit the card really has is kept');
  assert.equal(map.timesLost(), 3);
  const engine = read('vendor/maplibre/maplibre-gl-csp.js');
  assert.ok(engine.includes('this._maxCanvasSize=[e.drawingBufferWidth,e.drawingBufferHeight]'), 'the name is still the engine\'s own');
});

// The clock of the page, wound on by hand: a wait of a second is over when the test says so.
function handClock() {
  let waiting = [];
  return {
    setTimeout: (fn, ms) => { const t = { fn, ms }; waiting.push(t); return t; },
    clearTimeout: t => { waiting = waiting.filter(w => w !== t); },
    // so many seconds, one at a time, as a page that is awake counts them
    seconds(n) { for (let i = 0; i < n; i++) this.wake(); },
    // every wait that is running is over at once, however long it was: a computer waking from sleep
    wake() { const due = waiting; waiting = []; for (const w of due) w.fn(); },
    left: () => waiting.length
  };
}

test('a graphics context that does not come back is told once, and only seconds on screen count', () => {
  const clock = handClock();
  const { map, gl, doc } = loadMap(VIEW, { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  let told = 0;
  map.on('enginelost', () => told++);

  gl.fire('webglcontextlost');
  clock.seconds(3);
  assert.equal(told, 0, 'given time to come back');
  clock.seconds(1);
  assert.equal(told, 1);
  clock.seconds(5);
  assert.equal(told, 1, 'and said once');

  // in the background nothing comes back, however long it is there; shown again, it has the whole of its time
  doc.hidden = true;
  gl.fire('webglcontextlost');
  clock.seconds(60);
  assert.equal(told, 1, 'a page nobody is looking at does not give its map up');
  doc.hidden = false;
  clock.seconds(3);
  assert.equal(told, 1);
  gl.fire('webglcontextrestored');
  clock.seconds(5);
  assert.equal(told, 1, 'it came back: nothing is said');
  assert.equal(clock.left(), 0, 'and nothing is still counting');

  // asleep with the page on screen: whatever was waiting is over the moment the computer wakes
  gl.fire('webglcontextlost');
  clock.wake();
  assert.equal(told, 1, 'and the context still has its chance');
});

test('the largest picture the device will draw is what the graphics driver says', () => {
  const { map, gl } = loadMap(VIEW);
  const says = (buffer, texture) => name => (name === 'webgl2' ? null : {
    MAX_RENDERBUFFER_SIZE: 34024, MAX_TEXTURE_SIZE: 3379,
    getParameter: p => (p === 34024 ? buffer : texture)
  });
  gl._canvas.getContext = says(8192, 8192);
  assert.equal(map.maxFramePixels(), 8192);
  gl._canvas.getContext = says(16384, 8192);
  assert.equal(map.maxFramePixels(), 8192, 'the smaller of the two: a picture has to be both');
  gl._canvas.getContext = () => null;         // a device that will not say: the smallest every device has
  assert.equal(map.maxFramePixels(), 4096);
});

/* The engine asks for a picture tile in two steps: it makes the handle to cancel it by, waits for the address, and only
 * then queues it with that handle. A tile added and dropped within one task has lost the handle in between, and the queue
 * stops at it ("Cannot read properties of undefined (reading 'signal')"), leaving others loading for good. It takes the
 * tiles to be worked out twice in one task, which is what a redraw at once does and a frame asked for does not. */
test('nothing of ours has the engine draw at once: a frame is asked for', () => {
  const kit = fs.readdirSync(path.join(ROOT, 'js/mapkit')).filter(f => f.endsWith('.js'));
  assert.ok(kit.length > 5);
  for (const f of kit) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'js/mapkit', f), 'utf8'), /(?:engine\(\)|\bgl|_gl)\.(?:redraw|_render)\(/, f);
});
