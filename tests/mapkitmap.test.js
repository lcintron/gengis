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
    getBearing: () => 0,
    getPitch: () => 0,
    isMoving: () => gl._moving,
    isZooming: () => gl._zooming,
    isRotating: () => gl._rotating,
    isStyleLoaded: () => gl._styleLoaded,
    getContainer: () => container,
    getCanvasContainer: () => gl._canvasContainer,
    getCanvas: () => gl._canvas,
    resize() { gl.told.push({ resize: true }); gl.fire('resize'); },
    remove() { gl.told.push({ remove: true }); },
    triggerRepaint() {},

    jumpTo(to) { gl.told.push(Object.assign({ how: 'jumpTo' }, to)); gl._apply(to); },
    easeTo(to) { gl.told.push(Object.assign({ how: 'easeTo' }, to)); gl._apply(to); },
    flyTo(to) { gl.told.push(Object.assign({ how: 'flyTo' }, to)); gl._apply(to); },
    fitBounds(b, opts) { gl.told.push({ how: 'fitBounds', bounds: b, opts }); },
    cameraForBounds: (b) => ({ zoom: gl._fitZoom === undefined ? 9 : gl._fitZoom, center: [0, 0], bounds: b }),
    _apply(to) {
      if (to.center) gl._center = { lng: to.center[0], lat: to.center[1] };
      if (to.zoom !== undefined) gl._zoom = Math.max(gl._min, Math.min(gl._max, to.zoom));
    },

    addSource(id, src) { gl.sources[id] = src; },
    removeSource(id) { delete gl.sources[id]; },
    getSource: id => gl.sources[id] || null,
    addLayer(l) { gl.layers[l.id] = l; gl.paint[l.id] = Object.assign({}, l.paint); },
    removeLayer(id) { delete gl.layers[id]; delete gl.paint[id]; },
    getLayer: id => gl.layers[id] || null,
    setPaintProperty(id, k, v) { gl.paint[id] = Object.assign({}, gl.paint[id], { [k]: v }); },

    keyboard: handler('keyboard'), scrollZoom: handler('scrollZoom'), dragPan: handler('dragPan'),
    doubleClickZoom: handler('doubleClickZoom'), boxZoom: handler('boxZoom'), touchZoomRotate: handler('touchZoomRotate')
  };
  gl.keyboard.disableRotation = () => { gl.keyboardRotation = false; };
  gl.touchZoomRotate.disableRotation = () => { gl.touchRotation = false; };
  function handler() {
    let on = true;
    return { enable() { on = true; }, disable() { on = false; }, isEnabled: () => on };
  }
  return gl;
}

// The kit as the page loads it, with that fake engine under it.
function loadMap(mapOptions, winExtra) {
  const doc = makeDocument(['map']);
  const container = doc.getElementById('map');
  container.clientWidth = 1280;
  container.clientHeight = 800;
  let engine = null;
  const maplibregl = {
    workerUrl: null,
    setWorkerUrl(u) { maplibregl.workerUrl = u; },
    Map: function (options) { engine = fakeEngine(container, options); return engine; },
    LngLat: function (lng, lat) { return { lng, lat }; }, // what a camera rule hands back a place as
    addProtocol(scheme, handler) { maplibregl.protocols = Object.assign({}, maplibregl.protocols, { [scheme]: handler }); },
    removeProtocol(scheme) { delete maplibregl.protocols[scheme]; }
  };
  const win = makeWindow(doc, Object.assign({ maplibregl }, winExtra));
  const ctx = Object.assign({ Math, Date, JSON, Number, isNaN, Array, Object, String, WeakMap, Set, Promise, Error, URL, Image: function () {} }, win);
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
  return { kit, map, gl: engine, doc, container, maplibregl };
}

const VIEW = { center: [40.7128, -74.006], zoom: 13, minZoom: 0, maxZoom: 19 };
// Values made inside the sandbox are of its own realm, so they are compared by their contents.
const plain = v => JSON.parse(JSON.stringify(v));
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= (tol === undefined ? 1e-9 : tol), `${what || ''}: ${a} is not ${b}`);

/* ---------------------------------------------------------------- what the engine is told to be */

test('the engine is started flat, north-up, with the kit\'s own credits and a quarter-level wheel', () => {
  const { gl, maplibregl } = loadMap(VIEW);
  const o = gl.options;
  assert.deepEqual(plain(o.center), [-74.006, 40.7128], 'the place, longitude first');
  assert.equal(o.zoom, 12, 'the app\'s zoom 13 is the engine\'s 12');
  assert.equal(o.minZoom, -1, 'and the app\'s 0 its -1');
  assert.equal(o.maxZoom, 18);
  assert.equal(o.attributionControl, false, 'the credits are the kit\'s own control');
  assert.equal(o.zoomSnap, 0.25, 'a wheel notch is a quarter level');
  assert.equal(o.renderWorldCopies, true);
  // the camera lock: no turning and no tilt until the rotation work
  assert.equal(o.dragRotate, false);
  assert.equal(o.touchPitch, false);
  assert.equal(o.maxPitch, 0);
  assert.equal(gl.keyboardRotation, false, 'the keyboard cannot turn it either');
  assert.equal(gl.touchRotation, false, 'nor a two-finger twist');
  assert.deepEqual(plain(o.style), { version: 8, sources: {}, layers: [] }, 'an empty style: a base map adds the one source');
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
    'flat and north-up the capped box is the view itself');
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
  for (const t of ['click', 'dblclick', 'mousemove', 'mousedown', 'mouseout', 'contextmenu']) {
    gl.fire(t, { point: { x: 10, y: 10 }, originalEvent: {} });
  }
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
  assert.equal(own.className, 'mb-pane mb-mb-adsb-pane');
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

/* ---------------------------------------------------------------- rotation, ready and locked */

test('the camera answers the three questions the rotation work will answer differently', () => {
  const { map } = loadMap(VIEW);
  assert.equal(map.getBearing(), 0, 'north-up');
  assert.equal(map.getPitch(), 0, 'and flat');
  assert.equal(map.screenAngle(), 0, 'so nothing drawn on it is turned');
  assert.equal(typeof map.viewBounds, 'function');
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
