'use strict';
// What the map kit draws as HTML (js/mapkit/html.js): markers and their icons, tips and bubbles.
//
// The arithmetic is what is checked here, because it is what a project's pins, labels and tips stand or fall by: an
// icon's box and how far it is shifted so its anchor lands on the marker's place, where an element ends up on screen
// for a given view, the order they cover one another in, which side a tip is put on and how far, where a bubble sits
// and how far the map is moved to bring it into view, and the wait before a hover tip opens. None of that needs a
// browser: the engine is the same fake as tests/mapkitmap.test.js uses, and the page is tests/fakedom.js. What does
// need a real browser - that nothing drifts against the base map while the view moves, that a click on a marker is
// not also a click on the map, dragging - is in tests/e2e/markers.spec.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeDocument, makeWindow } = require('./fakedom');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// The slippy-map projection, written out here with no app code in it (as tests/mapkitmap.test.js does).
const WORLD = z => 256 * Math.pow(2, z);
const worldX = (lng, z) => (lng + 180) / 360 * WORLD(z);
const worldY = (lat, z) => (1 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / Math.PI) / 2 * WORLD(z);

const KIT = ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js',
  'js/mapkit/map.js', 'js/mapkit/html.js'];

const SIZE = { x: 1000, y: 600 };

/* ---------------------------------------------------------------- the engine and the page, faked */

function fakeEngine(container, options) {
  const listeners = {};
  // inside the map's own element, as the engine's is: the kit asks whether the pointer is still over the map
  const canvasContainer = container.appendChild(container.ownerDocument.createElement('div'));
  const gl = {
    options,
    panned: [],
    _center: { lng: options.center[0], lat: options.center[1] },
    _zoom: options.zoom,
    _min: options.minZoom, _max: options.maxZoom,
    _bearing: 0, _pitch: 0,

    on(type, fn) { (listeners[type] = listeners[type] || []).push(fn); return gl; },
    once(type, fn) { const wrap = e => { gl.off(type, wrap); fn(e); }; return gl.on(type, wrap); },
    off(type, fn) { const l = listeners[type]; if (l) l.splice(l.indexOf(fn), 1); return gl; },
    fire(type, data) { for (const fn of (listeners[type] || []).slice()) fn(Object.assign({ type }, data)); return gl; },

    getCenter: () => ({ lng: gl._center.lng, lat: gl._center.lat }),
    getZoom: () => gl._zoom,
    getMinZoom: () => gl._min,
    getMaxZoom: () => gl._max,
    setMinZoom(z) { gl._min = z; }, setMaxZoom(z) { gl._max = z; },
    getBearing: () => gl._bearing,
    getPitch: () => gl._pitch,
    isMoving: () => false, isZooming: () => false, isRotating: () => false,
    isStyleLoaded: () => true,
    getContainer: () => container,
    getCanvasContainer: () => canvasContainer,
    getCanvas: () => container.ownerDocument.createElement('canvas'),
    resize() { gl.fire('resize'); },
    remove() {},
    /* The engine's own projection, which is what the kit asks when the camera is not north-up. The engine draws
     * the same slippy map: a place's Web Mercator pixel at this zoom, against the middle of the view, turned about
     * the middle by the bearing (clockwise on the screen is a bearing to the east) and - tilted - squeezed towards
     * the horizon, which is written here as a rough foreshortening so that a tilted camera is not a plane. */
    project(lngLat) {
      const z = gl._zoom + 1;
      const dx = worldX(lngLat[0], z) - worldX(gl._center.lng, z);
      const dy = worldY(lngLat[1], z) - worldY(gl._center.lat, z);
      const a = -(gl._bearing || 0) * Math.PI / 180;
      let x = dx * Math.cos(a) - dy * Math.sin(a), y = dx * Math.sin(a) + dy * Math.cos(a);
      if (gl._pitch) { const k = Math.cos(gl._pitch * Math.PI / 180); y *= k; x *= 1 + (1 - k) * (y / SIZE.y) * 0.1; }
      return { x: x + SIZE.x / 2, y: y + SIZE.y / 2 };
    },
    jumpTo(to) { gl._apply(to); },
    easeTo(to) { gl._apply(to); },
    panBy(offset, opts) { gl.panned.push({ offset, opts }); },
    fitBounds() {}, cameraForBounds: () => ({ zoom: 9 }),
    _apply(to) {
      if (to.center) gl._center = { lng: to.center[0], lat: to.center[1] };
      if (to.zoom !== undefined) gl._zoom = to.zoom;
    },
    addSource() {}, removeSource() {}, getSource: () => null,
    addLayer() {}, removeLayer() {}, getLayer: () => null, setPaintProperty() {},
    keyboard: handler(), scrollZoom: handler(), dragPan: handler(),
    doubleClickZoom: handler(), boxZoom: handler(), touchZoomRotate: handler()
  };
  gl.keyboard.disableRotation = () => {};
  gl.touchZoomRotate.disableRotation = () => {};
  function handler() {
    let on = true;
    return { enable() { on = true; }, disable() { on = false; }, isEnabled: () => on, isActive: () => false };
  }
  return gl;
}

function load(options, ctxExtra) {
  const doc = makeDocument(['map']);
  const container = doc.getElementById('map');
  container.clientWidth = SIZE.x;
  container.clientHeight = SIZE.y;
  let engine = null;
  const maplibregl = {
    setWorkerUrl() {},
    Map: function (opts) { engine = fakeEngine(container, opts); return engine; },
    addProtocol() {}, removeProtocol() {}
  };
  const win = makeWindow(doc, {
    maplibregl,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {}
  });
  const ctx = Object.assign({
    Math, Date, JSON, Number, isNaN, parseFloat, parseInt, Array, Object, String, WeakMap, Set, Map, Promise, Error,
    URL, console, Image: function () {},
    // Called through, so a test that takes the clock over (node:test's own timers) is what the kit then waits on.
    setTimeout: (...a) => setTimeout(...a),
    clearTimeout: (...a) => clearTimeout(...a)
  }, win, ctxExtra);
  vm.createContext(ctx);
  for (const f of KIT) vm.runInContext(read(f), ctx, { filename: f });
  const kit = ctx.window.MB.kit;
  const map = kit.map('map', Object.assign({ center: [40, -100], zoom: 13, minZoom: 0, maxZoom: 19 }, options));
  engine.getCanvasContainer().clientWidth = SIZE.x;
  engine.getCanvasContainer().clientHeight = SIZE.y;
  map.invalidateSize();
  engine.fire('load');
  return { kit, map, gl: engine, doc, win, container, MB: ctx.window.MB };
}

// Where a place should be drawn, in pixels of the map's element, from the projection written out above.
function expected(ll, center, zoom) {
  const z = zoom === undefined ? 13 : zoom;
  const c = center || [40, -100];
  return {
    x: worldX(ll[1], z) - (worldX(c[1], z) - SIZE.x / 2),
    y: worldY(ll[0], z) - (worldY(c[0], z) - SIZE.y / 2)
  };
}
// The pixels a transform moves something by.
function movedBy(el) {
  const m = /translate(?:3d)?\((-?[\d.e-]+)px,(-?[\d.e-]+)px/.exec(el.style.transform || '');
  return m ? { x: +m[1], y: +m[2] } : null;
}
// The pixel of the map an element was put at: its own transform and that of the pane it is in, which takes a pan.
function posOf(el) {
  const own = movedBy(el), pane = movedBy(el.parentNode);
  return own ? { x: own.x + pane.x, y: own.y + pane.y } : null;
}
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= (tol === undefined ? 1e-6 : tol), `${what || ''}: ${a} is not ${b}`);

/* ---------------------------------------------------------------- an icon's box and its anchor */

test('an icon gives its element the classes, the box and the shift its options ask for', () => {
  const { kit, map } = load();
  // a pin: 26 by 40, standing on the point 13 across and 37 down its drawing
  const pin = kit.marker([40, -100], { icon: kit.divIcon({ className: 'mb-pin', html: '<svg></svg>', iconSize: [26, 40], iconAnchor: [13, 37] }) }).addTo(map);
  const el = pin.getElement();
  assert.ok(el.classList.contains('mb-marker-icon'), 'every marker element says it is one');
  assert.ok(el.classList.contains('mb-pin'), 'and keeps the class the icon names');
  assert.equal(el.style.width, '26px');
  assert.equal(el.style.height, '40px');
  assert.equal(el.style.marginLeft, '-13px', 'shifted so the anchor lands on the place');
  assert.equal(el.style.marginTop, '-37px');
  assert.equal(el.innerHTML, '<svg></svg>', 'the markup it was given, unchanged');

  // no anchor: the middle of the box, rounded as the previous library rounded it
  const dot = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [17, 17] }) }).addTo(map);
  assert.equal(dot.getElement().style.marginLeft, '-8.5px', 'half of the box, to the pixel, as the previous library worked it out');

  // no size at all: the element sizes itself and sits at the place (a place name, a grid label)
  const label = kit.marker([40, -100], { icon: kit.divIcon({ className: 'mb-place', iconSize: null, html: '<span>x</span>' }) }).addTo(map);
  assert.equal(label.getElement().style.width, undefined, 'nothing is imposed on a box of no stated size');
  assert.equal(label.getElement().style.marginLeft, undefined, 'and nothing is shifted');

  // a box of no size at all: what a name label hangs out of
  const name = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [0, 0] }) }).addTo(map);
  assert.equal(name.getElement().style.width, '0px');
  assert.equal(name.getElement().style.marginLeft, '0px');
});

test('a marker that is not interactive is not something a press can find, and one that is, is', () => {
  const { kit, map } = load();
  const quiet = kit.marker([40, -100], { interactive: false, icon: kit.divIcon({}) }).addTo(map);
  const live = kit.marker([40, -100], { icon: kit.divIcon({}) }).addTo(map);
  assert.equal(quiet.getElement().classList.contains('mb-interactive'), false);
  assert.ok(live.getElement().classList.contains('mb-interactive'));
  assert.equal(map._targets[kit.stamp(live.getElement())], live, 'the live one answers for its element');
  assert.equal(map._targets[kit.stamp(quiet.getElement())], undefined);
  const was = live.getElement();
  live.remove();
  assert.equal(map._targets[kit.stamp(was)], undefined, 'and stops answering when it goes');
});

/* ---------------------------------------------------------------- where things are placed */

test('a marker is put where the engine draws its place, and follows the view without being told', () => {
  const { kit, map, gl } = load();
  const m = kit.marker([40.01, -100.02], { icon: kit.divIcon({ iconSize: [10, 10] }) }).addTo(map);
  const want = expected([40.01, -100.02]);
  near(posOf(m.getElement()).x, want.x, 1e-6, 'across');
  near(posOf(m.getElement()).y, want.y, 1e-6, 'down');

  // the view moves: the engine draws a frame and everything is placed again, from one listener
  gl._center = { lng: -100.05, lat: 40.05 };
  gl.fire('render');
  const moved = expected([40.01, -100.02], [40.05, -100.05]);
  near(posOf(m.getElement()).x, moved.x, 1e-3, 'across, after the pan');
  near(posOf(m.getElement()).y, moved.y, 1e-3, 'down, after the pan');

  // and a zoom between two levels, where the wheel leaves it (out, so the marker stays in the view)
  gl._zoom = 10.25;
  gl.fire('render');
  const zoomed = expected([40.01, -100.02], [40.05, -100.05], 11.25);
  near(posOf(m.getElement()).x, zoomed.x, 1e-6, 'across, at a quarter level');
  near(posOf(m.getElement()).y, zoomed.y, 1e-6, 'down, at a quarter level');
});

/* Turned, the ground is still a plane on the screen, so the kit works the whole pass out from three points of the
 * engine's own instead of asking it for every element. What that has to give is the engine's own answer, to the
 * pixel, for any place - which is what these two check, flat at a bearing and then tilted. */
test('the camera turned, a place is drawn exactly where the engine puts it', () => {
  const { kit, map, gl } = load();
  const places = [[40.001, -100.002], [39.998, -99.996], [40.0015, -100.0035], [40, -100]];
  const marks = places.map(ll => kit.marker(ll, { icon: kit.divIcon({ iconSize: [10, 10] }) }).addTo(map));
  for (const bearing of [30, 90, 180, 300]) {
    gl._bearing = bearing;
    gl.fire('render');
    marks.forEach((m, i) => {
      const want = gl.project([places[i][1], places[i][0]]);
      const got = posOf(m.getElement());
      near(got.x, want.x, 1e-6, `across at bearing ${bearing}`);
      near(got.y, want.y, 1e-6, `down at bearing ${bearing}`);
    });
  }
});

test('the camera tilted, every position comes from the engine itself: the ground is no longer a plane', () => {
  const { kit, map, gl } = load();
  const m = kit.marker([40.001, -100.002], { icon: kit.divIcon({ iconSize: [10, 10] }) }).addTo(map);
  gl._bearing = 30;
  gl._pitch = 50;
  gl.fire('render');
  const want = gl.project([-100.002, 40.001]);
  near(posOf(m.getElement()).x, want.x, 1e-6, 'across');
  near(posOf(m.getElement()).y, want.y, 1e-6, 'down');
});

test('markers cover one another from north to south, and zIndexOffset lifts one over the rest', () => {
  const { kit, map } = load();
  const north = kit.marker([40.02, -100], { icon: kit.divIcon({ iconSize: [10, 10] }) }).addTo(map);
  const south = kit.marker([39.98, -100], { icon: kit.divIcon({ iconSize: [10, 10] }) }).addTo(map);
  assert.ok(+south.getElement().style.zIndex > +north.getElement().style.zIndex, 'the souther one is in front');

  const lifted = kit.marker([40.02, -100], { zIndexOffset: 1500, icon: kit.divIcon({ iconSize: [10, 10] }) }).addTo(map);
  assert.ok(+lifted.getElement().style.zIndex > +south.getElement().style.zIndex, 'whatever its row, an offset lifts it');
  lifted.setZIndexOffset(0);
  assert.ok(+lifted.getElement().style.zIndex < +south.getElement().style.zIndex, 'and taking the offset away puts it back');
});

test('a marker far outside the view is taken out of the page, and comes back when the view does', () => {
  const { kit, map, gl } = load();
  const m = kit.marker([40, -140], { icon: kit.divIcon({ iconSize: [10, 10] }) }).addTo(map);
  assert.equal(m.getElement().style.visibility, 'hidden', 'nothing is drawn for a marker a screen away');
  gl._center = { lng: -140, lat: 40 };
  gl.fire('render');
  assert.equal(m.getElement().style.visibility, '', 'and it is drawn again when the view reaches it');
});

/* ---------------------------------------------------------------- a pan, taken by the panes
 * A pan of a flat map moves everything by the same pixels, so the panes take it and no element is written to. What is
 * read here is where each thing is drawn in every single frame of a movement, against the engine's own projection. */

const dot = (kit, o) => kit.divIcon(Object.assign({ html: '<b></b>', iconSize: [10, 10] }, o));
// One frame of a pan: the camera moved by so many pixels of the north-up map, and the engine's picture drawn.
function panned(gl, dx, dy) {
  const z = gl._zoom + 1, x = worldX(gl._center.lng, z) + dx, y = worldY(gl._center.lat, z) + dy;
  gl._center = {
    lng: x / WORLD(z) * 360 - 180,
    lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / WORLD(z)))) * 180 / Math.PI
  };
  gl.fire('render');
}
function onItsPlace(gl, marks, what) {
  for (const m of marks) {
    const ll = m.getLatLng(), want = gl.project([ll.lng, ll.lat]), got = posOf(m.getElement());
    near(got.x, want.x, 2e-3, what + ', across');
    near(got.y, want.y, 2e-3, what + ', down');
  }
}

test('a pan of a flat map moves the panes and writes to no element, and everything is on its place in every frame', () => {
  for (const bearing of [0, 40, 211]) {
    const { kit, map, gl } = load();
    gl._bearing = bearing;
    gl.isMoving = () => true;
    const marks = [[40.001, -100.002], [39.998, -99.996], [40.003, -100.006]].map(ll => kit.marker(ll, { icon: dot(kit) }).addTo(map));
    map.createPane('mb-edit');
    marks.push(kit.marker([40, -100], { pane: 'mb-edit', icon: dot(kit) }).addTo(map)); // (a handle, say: js/edit/handles.js)
    gl.fire('render');
    panned(gl, 3, 3); // the first frame of a pan may still ask everything whether it is in view
    const own = marks.map(m => m.getElement().style.transform);
    const written = [];
    for (const m of marks) {
      let t = m.getElement().style.transform;
      Object.defineProperty(m.getElement().style, 'transform', { get: () => t, set(v) { written.push(v); t = v; } });
    }
    for (let i = 0; i < 40; i++) {
      panned(gl, 6.37, -4.81);
      onItsPlace(gl, marks, `bearing ${bearing}, frame ${i}`);
    }
    assert.deepEqual(marks.map(m => m.getElement().style.transform), own, 'each is still where it was in its pane');
    assert.deepEqual(written, [], 'and not one of them was written to');

    // the pan is over: nothing has to be put back, and nothing is
    gl.isMoving = () => false;
    gl.fire('render');
    assert.deepEqual(written, []);
    onItsPlace(gl, marks, `bearing ${bearing}, at rest`);
  }
});

test('while the map moves a pane is held by animations and its style is left alone, and at rest it is the style again', () => {
  function KeyframeEffect() {}
  KeyframeEffect.prototype.composite = 'replace';
  const { kit, map, gl } = load(null, { KeyframeEffect });
  const mark = kit.marker([40.001, -100.002], { icon: dot(kit) }).addTo(map);
  const pane = map.getPane('markerPane'), held = [], written = [];
  let style = pane.style.transform;
  Object.defineProperty(pane.style, 'transform', { get: () => style, set(v) { written.push(v); style = v; } });
  const px = t => /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(t).slice(1).map(Number);
  pane.animate = (frames, how) => {
    const a = { frames: frames.map(f => px(f.transform)), how, currentTime: 0, paused: false, gone: false, pause() { a.paused = true; }, cancel() { a.gone = true; } };
    held.push(a);
    return a;
  };
  // where the animations put the pane: each its way along between its two places, the second added to the first
  const at = () => held.filter(a => !a.gone).reduce((sum, a) => {
    const way = a.currentTime / a.how.duration;
    return sum.map((v, k) => v + a.frames[0][k] + (a.frames[1][k] - a.frames[0][k]) * way);
  }, [0, 0]);
  const stands = what => {
    const ll = mark.getLatLng(), want = gl.project([ll.lng, ll.lat]), own = /translate(?:3d)?\((-?[\d.e-]+)px,\s*(-?[\d.e-]+)px/.exec(mark.getElement().style.transform);
    const by = held.some(a => !a.gone) ? at() : px(style);
    near(+own[1] + by[0], want.x, 2e-3, what + ', across');
    near(+own[2] + by[1], want.y, 2e-3, what + ', down');
  };
  gl.fire('render');
  for (const round of [1, 2]) {
    gl.isMoving = () => true;
    written.length = 0;
    for (let i = 0; i < 30; i++) { panned(gl, 6.37, -4.81); stands(`pan ${round}, frame ${i}`); }
    assert.deepEqual(written, [], 'the style of a pane is not written to while the map moves');
    assert.equal(held.length, 2 * round, 'one pair for the whole of a pan');
    assert.ok(held.every(a => a.paused), 'and neither ever runs');
    assert.deepEqual(held.slice(-2).map(a => a.how.composite), ['replace', 'add']);
    gl.isMoving = () => false;
    gl.fire('render');
    assert.ok(held.every(a => a.gone), 'let go when the map has arrived');
    stands('at rest');
  }

  // stopped in the middle of it by the engine itself, which then says only that this movement is over: no frame would
  // follow, so one is asked for
  let asked = 0;
  gl.triggerRepaint = () => { asked++; };
  const ends = ['moveend', 'dragend', 'zoomend', 'rotateend', 'pitchend'];
  for (const end of ends) {
    gl.isMoving = () => true;
    panned(gl, 9, 9);
    assert.ok(held.some(a => !a.gone), end + ': held');
    asked = 0;
    gl.isMoving = () => false;
    gl.fire(end);
    assert.equal(asked, 1, end + ': a frame to rest in');
    gl.fire('render');
    assert.ok(held.every(a => a.gone), end + ': let go');
  }
  asked = 0;
  for (const end of ends) gl.fire(end);
  assert.equal(asked, 0, 'and none when nothing is held');
});

test('a zoom, a turn, a tilt and any movement of a tilted map place every element by itself, in the middle of a pan too', () => {
  const { kit, map, gl } = load();
  const marks = [[40.001, -100.002], [39.998, -99.996], [40.003, -100.006]].map(ll => kit.marker(ll, { icon: dot(kit) }).addTo(map));
  gl.isMoving = () => true;
  const pane = map.getPane('markerPane');
  const steps = [
    ['a pan', () => panned(gl, 40, 10), true],
    ['a zoom in the middle of it', () => { gl._zoom += 0.1; panned(gl, 5, 5); }, false],
    ['the pan going on', () => panned(gl, 30, 7), true],
    ['a turn in the middle of it', () => { gl._bearing = 12; panned(gl, 5, 5); }, false],
    ['the pan going on, turned', () => panned(gl, 30, 7), true],
    ['a tilt', () => { gl._pitch = 35; gl.fire('render'); }, false],
    ['a pan of a tilted map', () => panned(gl, 25, 12), false],
    ['another', () => panned(gl, 25, 12), false],
    ['flat again', () => { gl._pitch = 0; gl.fire('render'); }, false]
  ];
  for (const [what, step, shared] of steps) {
    step();
    onItsPlace(gl, marks, what);
    const by = movedBy(pane);
    assert.equal(!!(by.x || by.y), shared, what + (shared ? ': the pane has it' : ': the pane is square, and each is placed'));
  }
});

test('what comes into view during a long pan is there before it is needed, there and back again', () => {
  const { kit, map, gl } = load();
  const marks = [];
  for (let i = -40; i <= 40; i++) marks.push(kit.marker([40 + (i % 3) * 0.005, -100 + i * 0.012], { icon: dot(kit) }).addTo(map));
  const check = what => {
    for (const m of marks) {
      const ll = m.getLatLng(), p = gl.project([ll.lng, ll.lat]);
      const near = p.x > -256 && p.x < SIZE.x + 256 && p.y > -256 && p.y < SIZE.y + 256;
      if (near) assert.equal(m.getElement().style.visibility || '', '', `${what}: hidden at ${Math.round(p.x)}, ${Math.round(p.y)}`);
      if (!m._mbOff) onItsPlace(gl, [m], what);
    }
  };
  gl.isMoving = () => false;
  gl.fire('render');
  gl.isMoving = () => true;
  assert.ok(marks.some(m => m.getElement().style.visibility === 'hidden'), 'most of them are far outside to begin with');
  let late = null;
  for (let i = 0; i < 60; i++) {
    panned(gl, 45, 0);
    check('frame ' + i);
    // one added on the way, just outside what is shown now: judged as all the others are, so it is not lost when the
    // pan turns round
    if (i === 10) { const at = gl._center.lng; marks.push(late = kit.marker([40, at - 0.075], { icon: dot(kit) }).addTo(map)); }
  }
  for (let i = 0; i < 90; i++) { panned(gl, -45, 0); check('on the way back, frame ' + i); }
  panned(gl, 2600, 0);
  check('a jump of more than a view');
  assert.ok(late);
  assert.ok(marks.some(m => m.getElement().style.visibility === 'hidden'), 'and what is far outside is still hidden');
});

test('an object moved, added, restyled or taken away in the middle of a pan is where the map draws its place', () => {
  const { kit, map, gl } = load();
  gl.isMoving = () => true;
  const plane = kit.marker([40.001, -100.002], { icon: dot(kit) }).addTo(map);
  const pin = kit.marker([39.999, -100.001], { icon: dot(kit, { tooltipAnchor: [0, -10] }) }).addTo(map);
  pin.bindTooltip('Name', { permanent: true, direction: 'center' });
  const tip = pin.getTooltip();
  for (let i = 0; i < 12; i++) {
    panned(gl, 9.3, 4.2);
    plane.setLatLng([40.001 + i * 0.0002, -100.002 + i * 0.0003]); // the next position report
    onItsPlace(gl, [plane, pin], 'frame ' + i);
  }
  const added = kit.marker([40.002, -99.998], { icon: dot(kit) }).addTo(map);
  onItsPlace(gl, [added, plane], 'one added now');
  const at = posOf(pin.getElement()), anchor = () => posOf(tip.getElement()).y - posOf(pin.getElement()).y;
  near(anchor(), -10, 1e-6, 'the tip hangs from the icon');
  pin.setIcon(dot(kit, { iconSize: [30, 30], tooltipAnchor: [0, -25] }));
  assert.deepEqual(posOf(pin.getElement()), at, 'a new icon stands where the old one did');
  near(anchor(), -25, 1e-6, 'and the tip hangs from the new one at once, with no frame to wait for');
  plane.remove();
  panned(gl, 9.3, 4.2);
  onItsPlace(gl, [added, pin], 'after one was taken away');
  near(anchor(), -25, 1e-6);
});

test('a view set and an object placed in the same breath: the object is where the new view has it', () => {
  // no frame has been drawn in between; what is measured straight away must be of the map as it is now
  const { kit, map, gl } = load();
  const old = kit.marker([40, -100], { icon: dot(kit) }).addTo(map);
  gl.fire('render');
  map.setView([40.02, -100.03], 13);
  const m = kit.marker([40.021, -100.031], { icon: dot(kit) }).addTo(map);
  onItsPlace(gl, [m, old], 'panned');
  map.setView([40.02, -100.03], 15);
  m.setLatLng([40.0205, -100.0305]);
  onItsPlace(gl, [m, old], 'zoomed');
});

test('a tip that picks its own side picks it again as a pan carries it over the middle of the view', () => {
  const { kit, map, gl } = load();
  const m = kit.marker([40, -100.001], { icon: dot(kit) }).addTo(map);
  m.bindTooltip('x', { permanent: true });
  const el = m.getTooltip().getElement();
  el.offsetWidth = 60; el.offsetHeight = 20;
  m.getTooltip().update();
  gl.isMoving = () => true;
  assert.ok(el.classList.contains('mb-tooltip-right'));
  panned(gl, -30, 0);
  assert.ok(el.classList.contains('mb-tooltip-left'), 'past the middle it goes to the other side');
  near(posOf(el).x, posOf(m.getElement()).x - 60, 2e-3, 'its right edge at the place');
  panned(gl, 60, 0);
  assert.ok(el.classList.contains('mb-tooltip-right'), 'and back');
  m.remove();
  assert.equal(map._htmlEach.size, 0, 'and nobody is asked any more once it is gone');
});

test('a marker dragged while the map still glides follows the pointer', () => {
  const { kit, map, gl, doc } = load();
  const m = kit.marker([40, -100], { draggable: true, icon: dot(kit) }).addTo(map);
  gl.isMoving = () => true;
  panned(gl, -37.5, 12.25);
  const p = map.toScreen(m.getLatLng()), el = m.getElement();
  el.dispatch('mousedown', { type: 'mousedown', target: el, button: 0, clientX: p.x, clientY: p.y, preventDefault() {}, stopPropagation() {} });
  doc.dispatch('mousemove', { type: 'mousemove', clientX: p.x + 50, clientY: p.y + 30, preventDefault() {}, stopPropagation() {} });
  near(posOf(el).x, p.x + 50, 1, 'across');
  near(posOf(el).y, p.y + 30, 1, 'down');
  panned(gl, -5, 0);
  onItsPlace(gl, [m], 'the glide going on under it');
});

test('the center passing the antimeridian in the middle of a pan leaves everything where its place is drawn', () => {
  const { kit, map, gl } = load({ center: [10, 179.99], zoom: 3 });
  const marks = [[10, 179.9], [12, -179.9], [8, 170], [9, -170]].map(ll => kit.marker(ll, { icon: dot(kit) }).addTo(map));
  gl.isMoving = () => true;
  gl.fire('render');
  for (let i = 0; i < 20; i++) {
    panned(gl, 7, 0);
    if (gl._center.lng > 180) { gl._center.lng -= 360; gl.fire('render'); } // the engine wraps its center as it goes
    onItsPlace(gl, marks.filter(m => !m._mbOff), 'frame ' + i);
  }
  assert.ok(gl._center.lng < 0, 'it did go round');
});

test('a bubble is brought into view from where it is on screen, whatever its pane has taken of a pan', () => {
  const { kit, map, gl } = load();
  const m = kit.marker([40, -100], { icon: dot(kit) }).addTo(map);
  gl.fire('render');
  panned(gl, 0, 290); // its place is now 10 px under the top edge of the view
  m.bindPopup('hello', { autoPan: true });
  const popup = m.getPopup();
  popup.options.autoPan = false; m.openPopup(); popup.options.autoPan = true;
  popup._container.offsetHeight = 60;
  popup._containerWidth = 100;
  popup._adjustPan();
  assert.equal(gl.panned.length, 1, 'the map is moved');
  assert.ok(gl.panned[0].offset[1] < -40 && gl.panned[0].offset[1] > -80, 'down by what is cut off: ' + gl.panned[0].offset[1]);
});

test('every pane has a sheet under everything it shows, and no element is a layer of its own', () => {
  // what a frame of a pan costs the browser stands on these two (see the head of js/mapkit/html.js)
  const { kit, map, gl } = load();
  const m = kit.marker([40, -100], { icon: dot(kit) }).addTo(map);
  m.bindTooltip('x', { permanent: true, direction: 'top' });
  for (const pane of ['markerPane', 'tooltipPane'].map(n => map.getPane(n))) {
    const sheets = Array.from(pane.children).filter(c => c.classList.contains('mb-pane-sheet'));
    assert.equal(sheets.length, 1);
    assert.equal(pane.children[0], sheets[0], 'under everything');
    const s = sheets[0].style, px = v => parseFloat(v);
    assert.ok(px(s.left) <= -512 && px(s.top) <= -512, 'it reaches out past everything that is shown');
    assert.ok(px(s.left) + px(s.width) >= SIZE.x + 512 && px(s.top) + px(s.height) >= SIZE.y + 512);
  }
  assert.doesNotMatch(m.getElement().style.transform, /3d/, 'flat: the pane is the layer');
  assert.match(map.getPane('markerPane').style.transform, /^translate3d/);
  for (let i = 0; i < 40; i++) panned(gl, 100, 0);
  const s = map.getPane('markerPane').children[0].style, by = movedBy(map.getPane('markerPane'));
  assert.ok(parseFloat(s.left) + by.x <= -256 && parseFloat(s.left) + parseFloat(s.width) + by.x >= SIZE.x + 256, 'and it goes along with a long pan');
  assert.match(fs.readFileSync(path.join(ROOT, 'css/app.css'), 'utf8'), /\.mb-pane-sheet \{[^}]*pointer-events: none/, 'and nothing is ever pressed on it');
});

/* ---------------------------------------------------------------- tips */

test('a tip is put on the side its direction names, by the arithmetic the previous library used', () => {
  const { kit, map } = load();
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20], tooltipAnchor: [0, -10] }) }).addTo(map);
  m.bindTooltip('Name', { permanent: true, direction: 'top', offset: [0, 0] });
  const tip = m.getTooltip();
  const el = tip.getElement();
  el.offsetWidth = 80;
  el.offsetHeight = 24;
  tip.update();
  const place = expected([40, -100]);
  // 'top': half the tip's width to the left of the place, its whole height above it, plus the icon's own anchor
  near(posOf(el).x, place.x - 40, 1e-6, 'centred over the marker');
  near(posOf(el).y, place.y - 24 - 10, 1e-6, 'above it by its height and the icon\'s tooltip anchor');
  assert.ok(el.classList.contains('mb-tooltip-top'), 'and says which side it is on');

  tip.options.direction = 'right';
  tip.update();
  near(posOf(el).x, place.x, 1e-6, 'to the right: its left edge at the place');
  near(posOf(el).y, place.y - 12 - 10, 1e-6, 'and level with it');
  assert.ok(el.classList.contains('mb-tooltip-right'));
  assert.equal(el.classList.contains('mb-tooltip-top'), false, 'only one side at a time');
});

test('a tip left to choose goes to the right in the left half of the view and to the left in the right half', () => {
  const { kit, map } = load();
  const left = kit.marker([40, -100.1], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  const right = kit.marker([40, -99.9], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  for (const m of [left, right]) {
    m.bindTooltip('x', { permanent: true });
    const el = m.getTooltip().getElement();
    el.offsetWidth = 60;
    el.offsetHeight = 20;
    m.getTooltip().update();
  }
  assert.ok(left.getTooltip().getElement().classList.contains('mb-tooltip-right'), 'room on its right: it goes there');
  assert.ok(right.getTooltip().getElement().classList.contains('mb-tooltip-left'));
});

test('a permanent tip opens with its object and closes with it; a hover tip is not open until the pointer rests', () => {
  const { kit, map } = load();
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20] }) });
  m.bindTooltip('Measured', { permanent: true });
  assert.equal(m.isTooltipOpen(), false, 'off the map there is nothing to open over');
  m.addTo(map);
  assert.ok(m.isTooltipOpen(), 'on the map it is there at once');
  assert.ok(m.getTooltip().getElement().parentNode, 'and really in a pane');
  m.remove();
  assert.equal(m.isTooltipOpen(), false, 'and it goes with its object');
});

test('a hover tip waits for the pointer to rest for as long as the setting says, and movement starts the wait again', (t) => {
  const { kit, map, MB } = load();
  MB.settings = { tooltipDelayMs: 2000 };
  MB.tooltipDelay = () => (MB.settings.tooltipDelayMs == null ? 2000 : +MB.settings.tooltipDelayMs);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  m.bindTooltip('Name of it');
  const at = p => ({ containerPoint: kit.point(p[0], p[1]), latlng: kit.latLng(40, -100), type: 'mouseover' });

  m.fire('mouseover', at([100, 100]));
  assert.equal(m.isTooltipOpen(), false, 'nothing opens the moment the pointer arrives');
  t.mock.timers.tick(1900);
  assert.equal(m.isTooltipOpen(), false, 'nor before the wait is over');
  t.mock.timers.tick(200);
  assert.ok(m.isTooltipOpen(), 'it opens once the pointer has rested');

  m.closeTooltip();
  // the pointer moves on while it waits: the wait starts again from there
  m.fire('mouseover', at([100, 100]));
  t.mock.timers.tick(1900);
  map.fire('mousemove', { containerPoint: kit.point(300, 300) });
  t.mock.timers.tick(200);
  assert.equal(m.isTooltipOpen(), false, 'the move started the wait again');
  t.mock.timers.tick(1900);
  assert.ok(m.isTooltipOpen(), 'and it opens when the pointer has rested there');

  // leaving the object closes it
  m.fire('mouseout', {});
  assert.equal(m.isTooltipOpen(), false);
});

test('a hover tip with no delay set opens at once, and a click opens one without waiting at all', (t) => {
  const { kit, map, MB } = load();
  MB.tooltipDelay = () => 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  m.bindTooltip('Name');
  m.fire('mouseover', { containerPoint: kit.point(10, 10), latlng: kit.latLng(40, -100), type: 'mouseover' });
  assert.ok(m.isTooltipOpen(), 'immediate means immediate');

  m.closeTooltip();
  MB.tooltipDelay = () => 5000;
  m.fire('click', { containerPoint: kit.point(10, 10), latlng: kit.latLng(40, -100), type: 'click' });
  assert.ok(m.isTooltipOpen(), 'a click is not a hover: it never waits');
});

/* ---------------------------------------------------------------- bubbles */

test('a bubble is built with its box, its tail and its close button, and sits above the place it belongs to', () => {
  const { kit, map } = load();
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20], popupAnchor: [0, -12] }) }).addTo(map);
  m.bindPopup('<b>Hello</b>');
  m.openPopup();
  const popup = m.getPopup(), el = popup.getElement();
  assert.ok(popup.isOpen(), 'opening it puts it on the map');
  assert.ok(el.querySelector('.mb-popup-content-wrapper'), 'the box');
  assert.ok(el.querySelector('.mb-popup-tip'), 'the tail');
  assert.ok(el.querySelector('.mb-popup-close-button'), 'and the close button');
  assert.equal(el.querySelector('.mb-popup-content').innerHTML, '<b>Hello</b>');

  const place = expected([40, -100]);
  near(posOf(el).x, place.x, 1e-6, 'over the place');
  near(posOf(el).y, place.y - 12, 1e-6, 'lifted by the icon\'s own popup anchor');
  assert.equal(el.style.bottom, '-7px', 'and standing on it by the offset the options give');

  // one bubble at a time
  const other = kit.marker([40.01, -100], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  other.bindPopup('Another').openPopup();
  assert.equal(popup.isOpen(), false, 'opening another closes the first');
  assert.ok(other.getPopup().isOpen());
});

test('a bubble that would open off the top of the map moves the map down instead of being cut off', () => {
  const { kit, map, gl } = load();
  // a place near the top edge of the view, and a bubble taller than the room above it
  const ll = [map.containerPointToLatLng([500, 30]).lat, map.containerPointToLatLng([500, 30]).lng];
  const m = kit.marker(ll, { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  m.bindPopup('tall', { autoPanPadding: [5, 5] });
  m.openPopup();
  const el = m.getPopup().getElement();
  el.offsetHeight = 120;
  el.offsetWidth = 200;
  m.getPopup()._containerWidth = 200;
  gl.panned.length = 0;
  m.getPopup()._adjustPan();
  assert.equal(gl.panned.length, 1, 'the map is moved, never the bubble');
  assert.ok(gl.panned[0].offset[1] < 0, 'upwards in map terms, which brings the bubble down into view');
});

test('a bubble closes on the click before a click, and the object it belongs to keeps that one from closing it', () => {
  const { kit, map } = load();
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  m.bindPopup('Hello').openPopup();
  assert.ok(m.isPopupOpen());
  map.fire('preclick', {});
  assert.equal(m.isPopupOpen(), false, 'a click anywhere else closes it');

  m.openPopup();
  const stopped = { originalEvent: { _stopped: false } };
  m.fire('preclick', stopped, true);
  assert.equal(stopped.originalEvent._stopped, true, 'a click on the object stops the one that would close its bubble');
});

test('Escape closes the open bubble while the keyboard is on the map, and nowhere else', () => {
  const { kit, map, doc, container } = load();
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  m.bindPopup('Hello').openPopup();
  assert.equal(container.listeners('keydown').length, 1, 'while it is open, the map listens for Escape');
  assert.equal(doc.listeners('keydown').length, 0, 'and nothing listens for it over the whole page: Escape in the ' +
    'project name, in the search box or in a dialog is that field\'s own');
  container.dispatch('keydown', { key: 'Escape' });
  assert.equal(m.isPopupOpen(), false);
  assert.equal(container.listeners('keydown').length, 0, 'and nothing is left listening');
});

test('a press anywhere inside the map leaves the keyboard on the map, whatever it landed on', () => {
  const { map, gl, container } = load();
  // The browser gives a press to the nearest element above it that can hold the keyboard. The engine's canvas can,
  // so a press on the bare map leaves it there; a marker, a label, a text or a picture is an element of its own with
  // nothing focusable above it, and such a press used to take the keyboard off the map altogether - Escape, which
  // closes an open bubble, with it. The element the engine listens for keys on is what a press falls back to now.
  const host = gl.getCanvasContainer();
  assert.equal(host.tabIndex, -1, 'it can hold the keyboard');
  assert.ok(host.tabIndex < 0, 'and is no second stop on the way round with Tab: the canvas is that one');
  let n = host, inside = false;
  while (n) { if (n === container) { inside = true; break; } n = n.parentNode; }
  assert.ok(inside, 'and it is inside the map, which is where the bubble listens for Escape');
  assert.equal(map.getContainer(), container);
});

/* ---------------------------------------------------------------- what a press finds */

test('a press finds the nearest object above the map, and a marker keeps its click from the map', () => {
  const { kit, map, gl } = load();
  const host = gl.getCanvasContainer();
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20], html: '<svg></svg>' }) }).addTo(map);
  const inside = m.getElement().ownerDocument.createElement('span');
  m.getElement().appendChild(inside);

  let onMarker = 0, latlng = null;
  m.on('click', e => { onMarker++; latlng = e.latlng; });
  // the press lands on something drawn inside the marker: the marker is still what was pressed
  const e = { type: 'click', target: inside, clientX: 0, clientY: 0 };
  assert.equal(map._fireDOMEvent(e, 'click'), true, 'the map must not hear this one');
  assert.equal(onMarker, 1);
  near(latlng.lat, 40, 1e-9, 'and the place reported is the marker\'s own');
  near(latlng.lng, -100, 1e-9);

  // a marker that lets its clicks through (a name label) leaves the click to the map as well
  const label = kit.marker([40, -100], { bubblingMouseEvents: true, icon: kit.divIcon({ iconSize: [0, 0] }) }).addTo(map);
  let onLabel = 0;
  label.on('click', () => { onLabel++; });
  assert.equal(map._fireDOMEvent({ type: 'click', target: label.getElement(), clientX: 0, clientY: 0 }, 'click'), false,
    'the map hears it too');
  assert.equal(onLabel, 1);

  // nothing of the map's own: the press is the map's
  assert.equal(map._fireDOMEvent({ type: 'click', target: host, clientX: 0, clientY: 0 }, 'click'), false);
});

test('the menu is of what was pressed, not of what the press was let go of on', () => {
  const { kit, map, gl, win } = load();
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  const host = gl.getCanvasContainer(), pin = m.getElement();
  const seen = [];
  m.on('contextmenu', () => seen.push('pin'));
  // the button down on one thing and up on another, and then the menu, as Windows raises it
  const press = (from, to, far) => {
    host.dispatch('mousedown', { target: from, button: 2, clientX: 100, clientY: 100 });
    win.dispatch('mousemove', { clientX: 100 + far, clientY: 100 });
    win.dispatch('mouseup', { button: 2, clientX: 100 + far, clientY: 100 });
    host.dispatch('contextmenu', { target: to, button: 2, clientX: 100 + far, clientY: 100 });
  };
  press(host, pin, 80);
  assert.deepEqual(seen, [], 'a right-drag from bare map that only ended there');
  press(pin, pin, 0);
  assert.deepEqual(seen, ['pin'], 'and a right-click on it is its own');
});

test('a press on a piece of furniture over the map is never the map\'s', () => {
  const { kit, map, gl } = load();
  kit.marker([40, -100], { icon: kit.divIcon({}) }).addTo(map); // (the map starts listening with the first thing it draws)
  const host = gl.getCanvasContainer();
  const box = host.ownerDocument.createElement('div');
  host.appendChild(box);
  kit.DomEvent.disableClickPropagation(box);
  const e = host.dispatch('click', { target: box });
  assert.equal(e._stopped, true, 'the click is marked as taken, so js/mapkit/map.js leaves the map out of it');
});

test('the click that ends a drag is nobody\'s', () => {
  const { kit, map } = load();
  const m = kit.marker([40, -100], { draggable: true, icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  let clicks = 0;
  m.on('click', () => { clicks++; });
  m.dragging._moved = true;
  assert.equal(map._fireDOMEvent({ type: 'click', target: m.getElement(), clientX: 0, clientY: 0 }, 'click'), true,
    'neither the object nor the map hears it');
  assert.equal(clicks, 0);
});

/* ---------------------------------------------------------------- dragging one */

test('a marker is dragged by the pointer, keeping the press from the map, and says so three times over', () => {
  const { kit, map, doc } = load();
  const m = kit.marker([40, -100], { draggable: true, icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  assert.ok(m.getElement().classList.contains('mb-marker-draggable'), 'and it looks draggable');
  const said = [];
  m.on('dragstart drag dragend movestart move moveend', e => said.push(e.type));

  const start = map.latLngToContainerPoint([40, -100]);
  const down = m.getElement().dispatch('mousedown', { button: 0, clientX: start.x, clientY: start.y });
  assert.equal(down.propagationStopped, true, 'the engine never sees the press, so the map does not pan');
  doc.dispatch('mousemove', { clientX: start.x + 40, clientY: start.y + 20 });
  doc.dispatch('mousemove', { clientX: start.x + 60, clientY: start.y + 20 });
  doc.dispatch('mouseup', {});

  assert.deepEqual(said, ['movestart', 'dragstart', 'move', 'drag', 'move', 'drag', 'moveend', 'dragend']);
  const where = map.latLngToContainerPoint(m.getLatLng());
  near(where.x, start.x + 60, 1, 'it ended up under the pointer');
  near(where.y, start.y + 20, 1);
});

test('a press with Ctrl or the right button never starts a drag', () => {
  const { kit, map, doc } = load();
  const m = kit.marker([40, -100], { draggable: true, icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  let dragged = 0;
  m.on('dragstart', () => { dragged++; });
  m.getElement().dispatch('mousedown', { button: 2, clientX: 10, clientY: 10 });
  doc.dispatch('mousemove', { clientX: 60, clientY: 10 });
  m.getElement().dispatch('mousedown', { button: 0, ctrlKey: true, clientX: 10, clientY: 10 });
  doc.dispatch('mousemove', { clientX: 60, clientY: 10 });
  assert.equal(dragged, 0);
});

/* ---------------------------------------------------------------- live icons */

test('a text object is a box of its words, read-only until the editor lands', () => {
  const { kit, map } = load();
  const t = kit.marker([40, -100], { textMarker: true, text: 'Two\nlines' }).addTo(map);
  const el = t.getElement();
  assert.ok(el.classList.contains('mb-text-marker'), 'the class the app styles a text by');
  const ta = el.querySelector('textarea');
  assert.ok(ta, 'with the box its words are in');
  assert.equal(ta.value, 'Two\nlines');
  assert.equal(ta.readOnly, true, 'which is only written in once the editor opens it (js/edit/text.js)');
  assert.equal(t.textBox.getText(), 'Two\nlines', 'and the app reads it the way it always has');
  t.textBox.setText('Other');
  assert.equal(ta.value, 'Other');
  // The element is the 12 px box a plain div icon has always been, placed around the text's own point; the words
  // sit in the box inside it, which sizes itself (where they sit around the point is the text's own anchoring).
  // Any other box here draws every text of an existing project a few pixels off where it was drawn before.
  assert.equal(el.style.width, '12px');
  assert.equal(el.style.marginLeft, '-6px');
  assert.equal(el.style.marginTop, '-6px');
  assert.ok(ta.style.width, 'and the words\' own box is sized to the words it holds');
  // A press in a box that can only be read is a press on the object: no caret goes in, so a drag started on a text
  // pans the map and pulls no selection through the words. (The caret goes in at the release, from the click:
  // js/edit/text.js.)
  assert.equal(ta.dispatch('mousedown').defaultPrevented, true, 'a press in a read-only box is the object\'s');
  ta.readOnly = false;
  assert.equal(ta.dispatch('mousedown').defaultPrevented, false, 'and one in a box being written in is the caret\'s');
  ta.readOnly = true;
});

test('a text hidden and shown again still says what it says, and still takes a new text', () => {
  const { kit, map } = load();
  const t = kit.marker([40, -100], { textMarker: true, text: 'First words' }).addTo(map);
  const firstBox = t.textBox.area;
  t.remove();            // (a hidden layer, an undo, a project rebuilt: the element goes)
  t.addTo(map);
  const box = t.textBox.area;
  assert.equal(box, firstBox, 'the box it was drawn with comes back with it, words, styling and all');
  assert.equal(box.parentNode, t.getElement(), 'inside the element the map places now');
  assert.equal(t.textBox.getText(), 'First words', 'and it still says what it said');
  t.textBox.setText('Rewritten');
  assert.equal(box.value, 'Rewritten', 'and Properties still changes it');
});

test('a text styled while it is outside the view is still sized by its words', () => {
  const { kit, map } = load();
  // far enough out to be culled (a project load styles every text it holds, wherever the view is)
  const t = kit.marker([40, -140], { textMarker: true, text: 'Hidden but measured' }).addTo(map);
  const ta = t.textBox.area;
  assert.equal(t.getElement().style.visibility, 'hidden', 'it is hidden, not taken out of the page');
  ta.scrollWidth = 180;
  ta.scrollHeight = 30;
  t.textBox.setText('Hidden but measured');
  assert.equal(ta.style.width, '181px', 'the browser could still measure it');
  assert.equal(ta.style.height, '30px');
});

test('the box a text is written in is never smaller than the box a text has always had', () => {
  // The previous drawing plugin held every text's box to 21 px tall and 16 px wide, so a text of 10 or 14 px -
  // which is most of them - has a box 21 px tall in every project ever made. The box is placed around the text's own
  // point (js/features.js anchors it, by default through its middle), so sizing it to its words instead would draw
  // those words two pixels off where they have always been.
  const { kit, map } = load();
  const t = kit.marker([40, -100], { textMarker: true, text: 'Hello' }).addTo(map);
  const ta = t.textBox.area;
  ta.scrollWidth = 9; ta.scrollHeight = 13;      // what a 10 px font on one line really needs
  t.textBox.setText('Hello');
  assert.deepEqual([ta.style.width, ta.style.height], ['17px', '21px'], 'the two floors, and the pixel the width takes');
  ta.scrollWidth = 121; ta.scrollHeight = 30;    // a 24 px font: its words ask for more than the floors
  t.textBox.setText('Hello');
  assert.deepEqual([ta.style.width, ta.style.height], ['122px', '30px']);
  // With a background the padding is added around what is set here, and the browser's own measurements already hold
  // it - both paddings in the height, only the left one in the width. The floors are read before that, as they were.
  ta.style.boxSizing = 'content-box';
  ta.style.paddingTop = '2px'; ta.style.paddingBottom = '2px'; ta.style.paddingLeft = '6px';
  ta.scrollWidth = 76; ta.scrollHeight = 21;
  t.textBox.setText('Hello');
  assert.deepEqual([ta.style.width, ta.style.height], ['71px', '17px'], 'which is the box of a 14 px text with a background');
});

test('an object taken off the map and put back outside the view is drawn again when the view reaches it', () => {
  const { kit, map, gl } = load();
  const m = kit.marker([40, -140], { icon: kit.divIcon({ iconSize: [10, 10] }) }).addTo(map);
  assert.equal(m.getElement().style.visibility, 'hidden');
  m.remove();            // a hidden layer, an undo
  m.addTo(map);
  gl._center = { lng: -140, lat: 40 };
  gl.fire('render');
  assert.equal(m.getElement().style.visibility, '', 'it is shown again');
  const want = expected([40, -140], [40, -140]);
  near(posOf(m.getElement()).x, want.x, 1e-6, 'and placed, not left at the map\'s corner');
});

test('a tip waiting for the pointer to rest survives the pointer crossing the drawing it is over', () => {
  const { kit, map, MB, doc } = load();
  MB.tooltipDelay = () => 2000;
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  m.bindTooltip('Name of it');
  // what a live icon is made of: a drawing and a label inside the one element the map places
  const inner = m.getElement().appendChild(doc.createElement('svg'));
  const label = m.getElement().appendChild(doc.createElement('span'));
  m.fire('mouseover', { containerPoint: kit.point(100, 100), latlng: kit.latLng(40, -100), type: 'mouseover' });
  assert.ok(m._mbTipTimer, 'the wait has started');

  // the pointer goes from the icon's drawing to its label: a mouseout the engine passes on, inside the map
  map.fire('mouseout', { originalEvent: { target: inner, relatedTarget: label } });
  assert.ok(m._mbTipTimer, 'and it is still waiting');

  // and the pointer really leaving the map gives it up
  map.fire('mouseout', { originalEvent: { target: inner, relatedTarget: null } });
  assert.equal(m._mbTipTimer, null, 'the wait is given up');
});

test('a double-click an object keeps for itself never reaches the engine, so the map does not zoom with it', () => {
  const { kit, map, gl } = load();
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  let heard = 0;
  m.on('dblclick', () => { heard++; });
  const host = gl.getCanvasContainer();

  const taken = host.dispatch('dblclick', { target: m.getElement(), clientX: 0, clientY: 0 });
  assert.equal(heard, 1, 'the object heard it');
  assert.equal(taken._stopped, true, 'and the map is left out of it');
  assert.equal(taken.propagationStopped, true, 'the engine never sees it either: its own handler sits on this element');
  assert.equal(taken.defaultPrevented, true);

  // one on nothing of the object's is the map's, and the engine's, as it always was
  const through = host.dispatch('dblclick', { target: host, clientX: 0, clientY: 0 });
  assert.equal(through.propagationStopped, false, 'a double-click on the map itself still zooms');
});

test('a bubble that is moved is only moved: what it says, and what a reader is doing in it, are left alone', () => {
  const { kit, map, doc } = load();
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  // what the app hands a bubble: an element of its own, which it goes on writing into as more is learnt
  const content = doc.createElement('div');
  content.appendChild(doc.createElement('button'));
  m.bindPopup(content).openPopup();
  const popup = m.getPopup(), box = popup.getElement().querySelector('.mb-popup-content');
  assert.equal(box.children[0], content, 'the element itself is in the box');

  let taken = 0;
  const was = box.removeChild;
  box.removeChild = function (n) { if (n === content) taken++; return was.call(this, n); };

  for (let i = 0; i < 5; i++) popup.setLatLng([40 + i * 0.001, -100]);
  assert.equal(taken, 0, 'moving it never takes what it says out of it');
  assert.equal(box.children[0], content, 'which is still the element the app wrote into');

  // and asking for it to be drawn again, as the app does when more of the detail arrives, leaves it in place too
  popup.update();
  assert.equal(taken, 0);
  // only being told to say something else replaces it
  popup.setContent(doc.createElement('p'));
  assert.equal(taken, 1, 'what it says is touched when, and only when, it is told to say something else');
});

test('a tip that follows its object is moved, not written again', () => {
  const { kit, map, doc } = load();
  const m = kit.marker([40, -100], { icon: kit.divIcon({ iconSize: [20, 20] }) }).addTo(map);
  const words = doc.createElement('span');
  m.bindTooltip(words, { permanent: true });
  const tip = m.getTooltip();
  let taken = 0;
  const box = tip.getElement(), was = box.removeChild;
  box.removeChild = function (n) { if (n === words) taken++; return was.call(this, n); };
  m.setLatLng([40.01, -100.01]);   // the tip follows the object it belongs to
  m.setLatLng([40.02, -100.02]);
  assert.equal(taken, 0, 'it is moved, and that is all');
  assert.equal(box.children[0], words);
});

/* ---------------------------------------------------------------- a label the engine draws
 * A marker in a pane below the user's own objects is handed to the renderer instead of being made an element
 * (js/mapkit/draw.js decides and draws; what is checked here is what this file does about it). */

// A renderer that takes everything, and writes down what it was told.
function stubDrawing(map) {
  const log = { added: [], dropped: [], touched: [] };
  const drawing = {
    takes: () => true,
    add(l) { log.added.push(l); l._drawPane = l.options.pane || 'markerPane'; },
    drop(l) { log.dropped.push(l); },
    touch(name) { log.touched.push(name); }
  };
  map.drawing = () => drawing;
  return log;
}

test('a marker the renderer takes has no element, and everything about it goes to the renderer', () => {
  const { kit, map } = load();
  const log = stubDrawing(map);
  const m = kit.marker([40, -100], { pane: 'mb-places', icon: kit.divIcon({ className: 'mb-place', html: '<span>Trenton</span>' }) }).addTo(map);

  assert.equal(m._sunk, true);
  assert.equal(m.getElement(), null, 'there is no element of the page to be had');
  assert.deepEqual(log.added, [m]);
  assert.equal(map._htmlDrawn === undefined || !map._htmlDrawn.has(m), true, 'and it is not placed by this file at all');

  log.touched.length = 0;
  m.setLatLng([41, -100]);
  m.setOpacity(0.5);
  m.setIcon(kit.divIcon({ className: 'mb-place', html: '<span>Newark</span>' }));
  m.update();
  assert.deepEqual(log.touched, ['mb-places', 'mb-places', 'mb-places', 'mb-places'], 'each change asks for the pane to be drawn again');

  m.remove();
  assert.deepEqual(log.dropped, [m]);
  assert.equal(m._sunk, false);
});

test('a marker the renderer cannot draw after all is given its element, in its place and there to be clicked', () => {
  const { kit, map, gl } = load();
  const log = stubDrawing(map);
  map.createPane('mb-places');
  const m = kit.marker([40.001, -100.002], { pane: 'mb-places', opacity: 0.5, icon: kit.divIcon({ className: 'mb-place', html: '<span>Trenton</span>' }) }).addTo(map);
  m.toggleClass('mb-data-hl', true);
  m._drawAsElement();

  assert.deepEqual(log.dropped, [m], 'the renderer lets go of it');
  const el = m.getElement();
  assert.ok(el && el.parentNode === map.getPane('mb-places'), 'it has an element, in its own pane');
  assert.equal(el.style.opacity, 0.5);
  assert.ok(el.classList.contains('mb-data-hl') && el.classList.contains('mb-interactive'), 'which looks and answers as it should');
  const want = expected([40.001, -100.002]);
  near(posOf(el).x, want.x); near(posOf(el).y, want.y);
  panned(gl, 60, 25);
  near(posOf(el).x, want.x - 60, 1e-3, 'and it goes with the map'); near(posOf(el).y, want.y - 25, 1e-3);

  m._drawAsElement();
  assert.equal(m.getElement(), el, 'asked again, it is as it was');
  m.remove();
  assert.equal(el.parentNode, null);
  assert.deepEqual(log.dropped, [m], 'and the renderer has nothing left of it to drop');
});

test('a class the app puts on a marker reaches both ways of drawing it', () => {
  const { kit, map } = load();
  // an element: the class goes on the element
  const el = kit.marker([40, -100], { icon: kit.divIcon({ className: 'mb-data-icon', html: '<svg></svg>' }) }).addTo(map);
  el.toggleClass('mb-data-hl', true);
  assert.ok(el.getElement().classList.contains('mb-data-hl'));
  el.toggleClass('mb-data-hl', false);
  assert.equal(el.getElement().classList.contains('mb-data-hl'), false);
  el.toggleClass('mb-data-hl');
  assert.ok(el.getElement().classList.contains('mb-data-hl'), 'and with no answer given it is turned the other way');

  // one the engine draws: the class is part of what its picture is made from, so the pane is drawn again
  const log = stubDrawing(map);
  const sunk = kit.marker([40, -100], { pane: 'mb-data-markers', icon: kit.divIcon({ className: 'mb-data-icon', html: '<svg></svg>' }) }).addTo(map);
  log.touched.length = 0;
  sunk.toggleClass('mb-data-hl', true);
  assert.equal(sunk._extraClass, 'mb-data-hl');
  assert.deepEqual(log.touched, ['mb-data-markers']);
  sunk.toggleClass('mb-data-hl', true);
  assert.deepEqual(log.touched, ['mb-data-markers'], 'and asking for what it already has changes nothing');
  sunk.toggleClass('mb-data-hl', false);
  assert.equal(sunk._extraClass, null);
});
