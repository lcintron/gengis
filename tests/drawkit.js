'use strict';
// A map ready to draw on, over an engine that is only told things: what tests/mapkitdraw.test.js and
// tests/drawruns.test.js both load the map kit's drawing (js/mapkit/draw.js) into.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeDocument, makeWindow } = require('./fakedom');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

/* ---------------------------------------------------------------- the engine, faked
 * Only what the drawing says to it: sources, layers, their order, and the images a pattern is registered as. */

function fakeEngine(container, options) {
  const listeners = {};
  const gl = {
    options,
    sources: {}, layers: {}, order: [], images: {},
    _center: { lng: options.center[0], lat: options.center[1] },
    _zoom: options.zoom, _min: options.minZoom, _max: options.maxZoom,
    _canvasContainer: container.ownerDocument.createElement('div'),

    on(type, fn) { (listeners[type] = listeners[type] || []).push(fn); return gl; },
    once(type, fn) { const wrap = e => { gl.off(type, wrap); fn(e); }; return gl.on(type, wrap); },
    off(type, fn) { const l = listeners[type]; if (l) l.splice(l.indexOf(fn), 1); return gl; },
    fire(type, data) { for (const fn of (listeners[type] || []).slice()) fn(Object.assign({ type }, data)); return gl; },

    getCenter: () => ({ lng: gl._center.lng, lat: gl._center.lat }),
    getZoom: () => gl._zoom,
    getMinZoom: () => gl._min,
    getMaxZoom: () => gl._max,
    setMinZoom(z) { gl._min = z; }, setMaxZoom(z) { gl._max = z; },
    getBearing: () => gl._bearing || 0,
    getPitch: () => gl._pitch || 0,
    project: ll => ({ x: 1000 + ll[0], y: 2000 - ll[1] }),   // only reached when the camera is turned or tilted
    unproject: p => ({ lng: p[0] - 1000, lat: 2000 - p[1] }), // (the same, the other way round: the view's own box)
    isMoving: () => false, isZooming: () => false, isRotating: () => false, isStyleLoaded: () => true,
    getContainer: () => container,
    getCanvasContainer: () => gl._canvasContainer,
    resize() { gl.fire('resize'); }, remove() {}, triggerRepaint() {},
    jumpTo(to) { gl._apply(to); }, easeTo(to) { gl._apply(to); }, flyTo(to) { gl._apply(to); },
    fitBounds() {}, cameraForBounds: () => ({ zoom: 9 }),
    _apply(to) {
      if (to.center) gl._center = { lng: to.center[0], lat: to.center[1] };
      if (to.zoom !== undefined) gl._zoom = Math.max(gl._min, Math.min(gl._max, to.zoom));
    },

    // The new data of a source drawn: at once, unless a test says the worker is `slow` and gives the word itself.
    slow: false,
    dataIn(id) { gl.fire('sourcedata', { sourceId: id, isSourceLoaded: true }); },
    addSource(id, src) { gl.sources[id] = Object.assign({}, src, { setData(d) { gl.sources[id].data = d; if (!gl.slow) gl.dataIn(id); }, setCoordinates(c) { gl.sources[id].coordinates = c; }, updateImage(o) { Object.assign(gl.sources[id], o); } }); },
    removeSource(id) { delete gl.sources[id]; },
    getSource: id => gl.sources[id] || null,
    addLayer(l, before) {
      gl.layers[l.id] = l;
      const at = before ? gl.order.indexOf(before) : -1;
      if (at < 0) gl.order.push(l.id); else gl.order.splice(at, 0, l.id);
    },
    removeLayer(id) { delete gl.layers[id]; const i = gl.order.indexOf(id); if (i >= 0) gl.order.splice(i, 1); },
    getLayer: id => gl.layers[id] || null,
    setPaintProperty(id, k, v) { if (gl.layers[id]) (gl.layers[id].paint = gl.layers[id].paint || {})[k] = v; },
    addImage(id, data, opts) { gl.images[id] = { data, opts }; },
    hasImage: id => !!gl.images[id],

    keyboard: handler(), scrollZoom: handler(), dragPan: handler(),
    doubleClickZoom: handler(), boxZoom: handler(), touchZoomRotate: handler()
  };
  gl.keyboard.disableRotation = () => {};
  gl.touchZoomRotate.disableRotation = () => {};
  function handler() { let on = true; return { enable() { on = true; }, disable() { on = false; }, isEnabled: () => on }; }

  /* The graphics context lost and given back, as the engine goes about it: its style is gone at once (asked anything
   * about it, it throws), and is built again from the copy it put aside at that moment - some frames after the context
   * is back (`parsed`), and from nothing if the style was not there yet to be copied. */
  let style = 'up';
  gl._lostContextStyle = { style: null, images: null };
  for (const name of ['addSource', 'removeSource', 'getSource', 'addLayer', 'removeLayer', 'getLayer', 'setPaintProperty', 'getPaintProperty', 'addImage', 'hasImage', 'removeImage']) {
    const real = gl[name] || (id => { if (name === 'removeImage') delete gl.images[id]; });
    gl[name] = (...a) => { if (style !== 'up') throw new Error('the engine has no style: ' + name); return real(...a); };
  }
  gl.lose = () => {
    const { sources, layers, order, images } = gl;
    gl._lostContextStyle = { style: style === 'up' ? JSON.stringify({ sources, layers, order }) : undefined, images: Object.assign({}, images) };
    for (const id in images) delete images[id];           // (the very object it was given back with, if it was)
    style = 'gone';
    Object.assign(gl, { sources: {}, layers: {}, order: [] });
    gl.fire('webglcontextlost');
  };
  let copy = null;
  gl.giveBack = () => { copy = gl._lostContextStyle; gl._lostContextStyle = { style: null, images: null }; gl.images = copy.images || {}; gl.fire('webglcontextrestored'); };
  gl.parsed = () => {
    if (!copy || !copy.style) return;                     // (a style that is none is never parsed)
    const was = typeof copy.style === 'string' ? JSON.parse(copy.style) : Object.assign({ order: [] }, copy.style, { layers: {} });
    style = 'up';
    Object.assign(gl, { sources: {}, layers: was.layers, order: was.order });
    for (const id in was.sources) gl.addSource(id, was.sources[id]);
    gl.fire('style.load');
  };
  gl.back = () => { gl.giveBack(); gl.parsed(); };
  return gl;
}

// The kit as the page loads it, with that engine under it, and a map ready to draw on.
// `prepare` is given the sandbox before any of it is loaded (tests/counting.js).
function loadDraw(options, prepare) {
  const doc = makeDocument(['map']);
  const container = doc.getElementById('map');
  container.clientWidth = 1280;
  container.clientHeight = 800;
  let engine = null;
  const maplibregl = {
    setWorkerUrl() {},
    Map: function (opts) { engine = fakeEngine(container, opts); return engine; },
    addProtocol() {}, removeProtocol() {}
  };
  const frames = [], timers = [];
  const win = makeWindow(doc, {
    maplibregl,
    devicePixelRatio: 1,
    requestAnimationFrame(fn) { frames.push(fn); return frames.length; },
    cancelAnimationFrame(i) { frames[i - 1] = null; },
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout(i) { if (i) timers[i - 1] = null; },
    // idle time comes in as small a piece as there is: one step of the work at a time
    requestIdleCallback(fn) { timers.push(() => fn({ timeRemaining: () => 0 })); }
  });
  // A console of its own, so a case can read what the kit said rather than let it reach this run's output.
  const said = [];
  const ctx = Object.assign({ Math, Date, JSON, Number, isNaN, Array, Object, String, WeakMap, Set, Map, Promise, Error, URL,
    Image: function () {}, console: { warn: (...a) => said.push(String(a[0])), log() {}, error: (...a) => said.push(String(a[0])) } }, win);
  vm.createContext(ctx);
  if (prepare) prepare(ctx);
  // html.js too: a marker asks the renderer whether it takes it over, and that answer is part of what is drawn.
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js',
    'js/mapkit/map.js', 'js/mapkit/html.js', 'js/mapkit/basemap.js', 'js/mapkit/draw.js']) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  // What a base map asks the app for, which is tile addresses and nothing else (js/tiles.js); the stack a base map
  // lands in is what is being tested here, and tests/mapkitbasemap.test.js is where the addresses are.
  ctx.window.MB.tileAddress = { level: (spec, z) => z, urlsAt: () => [] };
  const kit = ctx.window.MB.kit;
  const map = kit.map('map', Object.assign({ center: [0, 0], zoom: 5, minZoom: 0, maxZoom: 19 }, options));
  engine.getCanvasContainer().clientWidth = container.clientWidth;
  engine.getCanvasContainer().clientHeight = container.clientHeight;
  map.invalidateSize();
  if (!options || !options.notYet) engine.fire('load'); // the engine announcing that its style is parsed
  // The screen drawing a frame: what the renderer waits for before it works out what is under the pointer.
  const frame = () => { const todo = frames.splice(0, frames.length); for (const fn of todo) if (fn) fn(); };
  // Nobody touching the map for a while: every timer that waits runs, and every one those set. Answers how many.
  let ran = 0;
  const idle = () => { const from = ran; for (; ran < timers.length; ran++) if (timers[ran]) timers[ran](); return ran - from; };
  return { kit, map, gl: engine, doc, container, frame, idle, said, MB: ctx.window.MB };
}

module.exports = { loadDraw, read };
