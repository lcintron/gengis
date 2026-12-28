'use strict';
// What every edit by hand is made of (js/edit/core.js): who may start one, the one drag the editor and the drawing
// tools share, and what a pixel catches.
//
// Three guarantees are checked here rather than in a browser, because they are rules and not pictures:
//   - a press with Ctrl, Meta, the right button or a second finger never starts an edit, and is left entirely alone
//     so that the map engine still turns and pans with it;
//   - a gesture ends exactly once, by one of its six endings, and gives the map its own handlers back every time;
//   - a catch is the drawing plugin's own rule, which is what every project on disk was drawn with: a circle by its
//     center, a picture never, a vertex before the edge it sits on, and the caught vertex's own numbers.
// The map under it is a fake with a projection a reader can do in their head (a degree is 100 px), so what is
// checked is the rule and not the projection - which tests/mapkitmap.test.js checks on its own.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..'); // (GENGIS_ROOT: run the tests against another copy)
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const HANDLERS = ['dragging', 'touchZoom', 'boxZoom', 'doubleClickZoom', 'scrollWheelZoom', 'keyboard'];

// An element, as far as these modules reach one: it listens, it can be pressed, and it says what is inside it.
function element() {
  const listeners = {};
  const el = {
    style: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener(t, fn) { const l = listeners[t] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
    dispatch(t, e) { (listeners[t] || []).slice().forEach(fn => fn(e)); return e; },
    contains: n => n === el,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
    appendChild(c) { el.children.push(c); return c; },
    querySelector: () => element(),
    querySelectorAll: () => []
  };
  return el;
}

// The page, as far as js/edit/core.js reaches it: a window that listens, and a map that answers where things are.
function load() {
  const win = { listeners: {} };
  win.window = win;
  win.addEventListener = (type, fn, capture) => { (win.listeners[type] = win.listeners[type] || []).push({ fn, capture: !!capture }); };
  win.removeEventListener = (type, fn, capture) => {
    const list = win.listeners[type] || [];
    const i = list.findIndex(l => l.fn === fn && l.capture === !!capture);
    if (i >= 0) list.splice(i, 1);
  };
  win.fire = (type, e) => (win.listeners[type] || []).slice().forEach(l => l.fn(e));
  win.counts = type => (win.listeners[type] || []).length;

  const ctx = Object.assign({ Math, Date, JSON, Number, isNaN, Array, Object, String, Set, Error, console,
    Image: function () {} }, win);
  vm.createContext(ctx);
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js']) vm.runInContext(read(f), ctx, { filename: f });
  const kit = ctx.window.MB.kit;
  ctx.L = kit;

  // A degree is 100 px, east and north; the map is 800 x 600.
  const handlers = {};
  const mapEvents = {};
  const container = element();
  const panes = {};
  const map = {
    getContainer: () => container,
    // several types at once, as the kit's own takes them ('moveend zoomend viewreset')
    on(type, fn) { String(type).split(' ').forEach(t => (mapEvents[t] = mapEvents[t] || []).push(fn)); },
    off(type, fn) { String(type).split(' ').forEach(t => { const l = mapEvents[t] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }); },
    fire(type) { (mapEvents[type] || []).slice().forEach(fn => fn()); },
    listening: type => (mapEvents[type] || []).length,
    getSize: () => kit.point(800, 600),
    // the zoom at which the kit's own projection is this map's hundred pixels a degree, for the arithmetic that
    // asks how wide a circle is drawn (js/edit/core.js)
    getZoom: () => map.zoom,
    getBearing: () => map.bearing,
    getPitch: () => map.pitch,
    zoom: Math.log2(100 * 360 / 256), bearing: 0, pitch: 0,
    // where the map is looking: a degree is 100 px east and north of the middle of the view
    center: { lat: 0, lng: 0 },
    getCenter: () => kit.latLng(map.center.lat, map.center.lng),
    // A degree is 100 px east and north of the middle of the view, turned by the camera's bearing about that middle
    // and squashed down the screen by its tilt - so that what a pan, a turn and a tilt each do to a point on the
    // ground are three different things here too, as they are on the real map.
    toScreen: ll => {
      const dx = (ll.lng - map.center.lng) * 100, dy = -(ll.lat - map.center.lat) * 100;
      const a = map.bearing * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
      return kit.point(dx * c - dy * sn, (dx * sn + dy * c) * (1 - map.pitch / 200));
    },
    fromScreen: p => {
      const q = kit.point(p), y0 = q.y / (1 - map.pitch / 200), x0 = q.x;
      const a = -map.bearing * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
      return kit.latLng(map.center.lat - (x0 * sn + y0 * c) / 100, map.center.lng + (x0 * c - y0 * sn) / 100);
    },
    // The plane of the ground: the same picture with the tilt taken out, turned as the map is turned. Flat it is
    // the screen itself, number for number (js/mapkit/map.js).
    toPlane: ll => {
      const dx = (ll.lng - map.center.lng) * 100, dy = -(ll.lat - map.center.lat) * 100;
      const a = map.bearing * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
      return kit.point(dx * c - dy * sn, dx * sn + dy * c);
    },
    fromPlane: p => {
      const q = kit.point(p);
      const a = -map.bearing * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
      return kit.latLng(map.center.lat - (q.x * sn + q.y * c) / 100, map.center.lng + (q.x * c - q.y * sn) / 100);
    },
    // A pixel of the screen on that plane and back: the same pixel while the map is flat and north-up.
    planeOf: p => (map.bearing || map.pitch ? map.toPlane(map.fromScreen(p)) : kit.point(p)),
    screenOf: p => (map.bearing || map.pitch ? map.toScreen(map.fromPlane(p)) : kit.point(p)),
    // How far in front of the camera a place is (0: beside it, less: behind), and the sides of a path with what is
    // behind cut off (js/mapkit/draw.js). Nothing is behind this map's camera, unless a test says so.
    depth: () => 1,
    screenSides(places, closed) {
      const out = [], n = places.length, deep = places.map(ll => map.depth(ll)), CUT = 0.1;
      for (let i = 0; i < (closed ? n : n - 1); i++) {
        const j = (i + 1) % n, a = places[i], b = places[j], inA = deep[i] >= CUT, inB = deep[j] >= CUT;
        if (!inA && !inB) continue;
        const t = (CUT - deep[i]) / (deep[j] - deep[i]), cut = () => map.toScreen({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
        out.push({ a: inA ? map.toScreen(a) : cut(), b: inB ? map.toScreen(b) : cut(), i: inA ? i : -1, j: inB ? j : -1 });
      }
      return out;
    },
    // Where an element hidden outside the view was left (js/mapkit/html.js): these stand where their place is.
    hiddenAt: () => null,
    // The press as the facade measures it (js/mapkit/map.js): how far the hand has gone since the button went
    // down, and what is waiting for it to come up. A press that moved is a drag and no click on anything.
    _press: null, _pressEnders: null,
    pressDragged: () => !!(map._press && map._press.far >= 5),
    whenPressEnds(fn) {
      if (map._press && map._press.down) (map._pressEnders = map._pressEnders || []).push(fn);
      else fn();
    },
    mouseEventToContainerPoint: e => kit.point(e.clientX, e.clientY),
    // The boxes the map draws in.
    createPane(name) { return (panes[name] = panes[name] || element()); },
    getPane(name) { return panes[name] || null; },
    // On the map, off the map: an object a test marks `onMap: false` is one a layer or a zoom rule hides.
    addLayer(l) { l.gone = false; return map; },
    removeLayer(l) { l.gone = true; return map; },
    hasLayer: l => l.onMap !== false && !l.gone
  };
  for (const name of HANDLERS) {
    let on = true;
    handlers[name] = { enabled: () => on, enable() { on = true; }, disable() { on = false; } };
    map[name] = handlers[name];
  }

  const MB = ctx.window.MB;
  const bus = {};
  MB.map = map;
  MB.on = (ev, fn) => { (bus[ev] = bus[ev] || []).push(fn); };
  MB.off = (ev, fn) => { const l = bus[ev] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
  MB.emit = (ev, data) => (bus[ev] || []).slice().forEach(fn => fn(data));
  MB.listening = ev => (bus[ev] || []).length;
  MB.SNAP_PX = 15;
  MB.state = { snapping: true };
  MB.featureLayers = {};
  MB.tools = { afterDrag: false };
  MB.grids = { safeArea: () => ({ l: 6, r: 794, t: 6, b: 594, avoid: [] }) }; // (js/grids.js: nothing lies over this map)
  MB.isLatLng = v => !!v && typeof v.lat === 'number' && typeof v.lng === 'number';
  // The indicator on the map, as js/geometry.js keeps it (hiding it forgets the last catch too).
  MB.snap = { shown: null, show(e) { this.shown = e; }, hide() { this.shown = null; MB.edit.snap.last = null; } };

  vm.runInContext(read('js/edit/core.js'), ctx, { filename: 'js/edit/core.js' });
  return { MB, win, map, handlers, kit, ctx, container };
}

// A pointer event as the browser sends one, with what it was told to do recorded.
function press(extra) {
  const e = Object.assign({
    type: 'pointerdown', button: 0, isPrimary: true, pointerId: 1, clientX: 100, clientY: 100,
    prevented: false, stopped: false,
    preventDefault() { e.prevented = true; },
    stopPropagation() { e.stopped = true; },
    target: { captured: null, released: null, setPointerCapture(id) { this.captured = id; }, releasePointerCapture(id) { this.released = id; } }
  }, extra || {});
  return e;
}
const move = (x, y, extra) => Object.assign({ type: 'pointermove', pointerId: 1, clientX: x, clientY: y }, extra || {});
const up = (x, y) => ({ type: 'pointerup', pointerId: 1, clientX: x, clientY: y });

// A handler that writes down every call it got.
function recorder(extra) {
  const log = [];
  return Object.assign({
    log,
    start(p) { log.push(['start', p.x, p.y]); },
    move(p) { log.push(['move', p.x, p.y]); },
    end(p) { log.push(['end', p.x, p.y]); },
    cancel(why) { log.push(['cancel', why]); }
  }, extra || {});
}
const names = h => h.log.map(e => e[0]);

/* ---------------------------------------------------------------- who may start an edit */

test('Ctrl, Meta, the right button and a second finger never start an edit, and are left for the engine', () => {
  const { MB } = load();
  const refused = [
    ['Ctrl held (the engine turns the camera with it)', { ctrlKey: true }],
    ['the Command key', { metaKey: true }],
    ['the right button', { button: 2 }],
    ['the middle button', { button: 1 }],
    ['a second finger', { isPrimary: false }]
  ];
  for (const [what, extra] of refused) {
    const e = press(extra);
    assert.equal(MB.edit.canStart(e), false, what + ' starts nothing');
    assert.equal(MB.edit.gesture(e, recorder()), false, what + ': no gesture');
    // and the press itself is untouched, so it reaches the engine, which turns with Ctrl and the right button
    assert.equal(e.prevented, false, what + ': not prevented');
    assert.equal(e.stopped, false, what + ': not stopped');
    assert.equal(e.target.captured, null, what + ': the pointer is not captured');
  }
  assert.equal(MB.edit.canStart(press()), true, 'a plain left press does start one');
  assert.equal(MB.edit.canStart(press({ isPrimary: undefined })), true, 'a mouse that says nothing about it is primary');
  assert.equal(MB.edit.canStart(null), false);
});

/* ---------------------------------------------------------------- one press, followed to its end */

test('a press that never leaves the slop is a click: nothing of the gesture is called', () => {
  const { MB, win } = load();
  const h = recorder();
  assert.equal(MB.edit.gesture(press({ clientX: 100, clientY: 100 }), h), true);
  win.fire('pointermove', move(101, 101)); // 2 px: inside the slop
  win.fire('pointerup', up(101, 101));
  assert.deepEqual(h.log, [], 'start, move and end are all unsaid');
  assert.equal(MB.tools.afterDrag, false, 'and no click is owed to it');
  assert.equal(MB.edit.busy(), false);
});

test('a drag calls start once, move for each step and end once, and the click after it is let by', () => {
  const { MB, win, handlers } = load();
  const h = recorder();
  const e = press({ clientX: 100, clientY: 100 });
  MB.edit.gesture(e, h);
  assert.equal(e.prevented, true, 'the press is prevented, so no mouse events follow it to the engine');
  assert.equal(e.stopped, true);
  assert.equal(e.target.captured, 1, 'the pointer is captured, so the drag follows it off the handle');
  assert.equal(MB.edit.busy(), true);
  for (const name of HANDLERS) assert.equal(handlers[name].enabled(), false, name + ' is off while it runs');

  win.fire('pointermove', move(101, 100)); // inside the slop
  win.fire('pointermove', move(140, 160));
  win.fire('pointermove', move(150, 170));
  win.fire('pointerup', up(150, 170));
  assert.deepEqual(h.log, [['start', 140, 160], ['move', 140, 160], ['move', 150, 170], ['end', 150, 170]]);
  assert.equal(MB.tools.afterDrag, true, 'the click the drag leaves behind is nobody\'s');
  for (const name of HANDLERS) assert.equal(handlers[name].enabled(), true, name + ' is back');
  assert.equal(MB.edit.busy(), false);
  assert.equal(e.target.released, 1, 'and the pointer is let go again');

  // the next press begins afresh, so the click the user really makes counts
  win.fire('pointerdown', press());
  assert.equal(MB.tools.afterDrag, false);
});

test('a pointer that is not the gesture\'s own moves and ends nothing', () => {
  const { MB, win } = load();
  const h = recorder();
  MB.edit.gesture(press({ pointerId: 7, clientX: 100, clientY: 100 }), h);
  win.fire('pointermove', move(200, 200, { pointerId: 9 }));
  win.fire('pointerup', { type: 'pointerup', pointerId: 9, clientX: 200, clientY: 200 });
  assert.deepEqual(h.log, [], 'another pointer says nothing about this gesture');
  win.fire('pointermove', move(200, 200, { pointerId: 7 }));
  assert.deepEqual(names(h), ['start', 'move']);
});

test('every way of giving up calls cancel once and never end, and gives the handlers back', () => {
  const endings = [
    ['escape', (MB, win) => win.fire('keydown', { key: 'Escape', preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } })],
    ['lost', (MB, win) => win.fire('pointercancel', { type: 'pointercancel', pointerId: 1 })],
    ['lost', (MB, win) => win.fire('blur', {})],
    ['lost', (MB, win) => win.fire('pointerdown', press({ pointerId: 2 }))], // a second finger: a pinch, not an edit
    ['zoom', (MB, win, map) => map.fire('zoomstart')],
    ['history', MB => MB.emit('history')]
  ];
  for (const [why, giveUp] of endings) {
    const { MB, win, map, handlers } = load();
    const h = recorder();
    MB.edit.gesture(press({ clientX: 100, clientY: 100 }), h);
    win.fire('pointermove', move(140, 160));
    giveUp(MB, win, map);
    assert.deepEqual(names(h), ['start', 'move', 'cancel'], why + ': it was given up');
    assert.equal(h.log[2][1], why, 'with the reason');
    assert.equal(MB.edit.busy(), false, why + ': the gesture is over');
    for (const name of HANDLERS) assert.equal(handlers[name].enabled(), true, `${why}: ${name} is back`);
    // and the pointer being let go afterwards ends nothing a second time
    win.fire('pointerup', up(140, 160));
    assert.deepEqual(names(h), ['start', 'move', 'cancel'], why + ': and nothing follows it');
    assert.equal(MB.tools.afterDrag, false, why + ': a gesture given up owes no click');
  }
});

test('Escape is prevented and stopped, so it does not also drop the selection', () => {
  const { MB, win } = load();
  const h = recorder();
  MB.edit.gesture(press(), h);
  win.fire('pointermove', move(140, 160));
  const key = { key: 'Escape', prevented: false, stopped: false, preventDefault() { key.prevented = true; }, stopPropagation() { key.stopped = true; } };
  win.fire('keydown', key);
  assert.equal(key.prevented, true);
  assert.equal(key.stopped, true, 'js/ui.js must not read the same Escape as "let the selection go"');
  // another key says nothing
  const { MB: MB2, win: win2 } = load();
  const h2 = recorder();
  MB2.edit.gesture(press(), h2);
  win2.fire('pointermove', move(140, 160));
  win2.fire('keydown', { key: 'a', preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(names(h2), ['start', 'move']);
});

test('a press given up before it left the slop calls nothing at all', () => {
  const { MB, win, handlers } = load();
  const h = recorder();
  MB.edit.gesture(press(), h);
  win.fire('pointercancel', { type: 'pointercancel', pointerId: 1 });
  assert.deepEqual(h.log, [], 'there was no drag to put back');
  for (const name of HANDLERS) assert.equal(handlers[name].enabled(), true, name + ' is back all the same');
});

test('a second gesture while one runs is refused, and every listener goes when it ends', () => {
  const { MB, win, map } = load();
  const first = recorder(), second = recorder();
  MB.edit.gesture(press(), first);
  assert.equal(MB.edit.gesture(press({ pointerId: 3 }), second), false, 'one at a time');
  assert.deepEqual(second.log, []);
  win.fire('pointermove', move(140, 160));
  win.fire('pointerup', up(140, 160));
  for (const type of ['pointermove', 'pointerup', 'pointercancel', 'blur']) {
    assert.equal(win.counts(type), 0, 'no ' + type + ' listener is left behind');
  }
  assert.equal(win.counts('keydown'), 0);
  assert.equal(win.counts('pointerdown'), 1, 'only the one that clears the mark at the next press');
  assert.equal(map.listening('zoomstart'), 0);
  assert.equal(MB.listening('history'), 0);
  // and a gesture can be started again afterwards
  assert.equal(MB.edit.gesture(press(), second), true);
});

/* ---------------------------------------------------------------- what a pixel catches */

// The objects of a project, as far as the search reads one.
const line = (name, pts) => ({ mb: { id: name, type: 'line' }, getLatLngs: () => pts.map(p => ({ lat: p[0], lng: p[1] })) });
const ring = (name, pts, type) => ({ mb: { id: name, type: type || 'polygon' }, getLatLngs: () => [pts.map(p => ({ lat: p[0], lng: p[1] }))] });
const point = (name, type, lat, lng, extra) => Object.assign({ mb: { id: name, type }, getLatLng: () => ({ lat, lng }) }, extra || {});

function withFeatures(list) {
  const app = load();
  list.forEach(l => { app.MB.featureLayers[l.mb.id] = l; });
  return app;
}

test('a catch is the nearest object\'s nearest point, and nothing beyond the tolerance', () => {
  // the line runs from (0, 0) to (100, 0) on screen, a degree being 100 px
  const { MB } = withFeatures([line('a', [[0, 0], [0, 1]])]);
  const hit = MB.edit.snap.find([50, 5]);
  assert.equal(hit.kind, 'edge', 'in the middle of a segment: its edge');
  assert.equal(hit.layer.mb.id, 'a');
  assert.equal(hit.dist, 5);
  assert.equal(hit.latlng.lng, 0.5, 'the foot of the pointer on that edge');
  assert.equal(Math.abs(hit.latlng.lat) < 1e-12, true);
  assert.equal(MB.edit.snap.find([50, 16]), null, 'a pixel further off than the tolerance catches nothing');
  assert.equal(MB.edit.snap.find([50, 5], { tolerance: 3 }), null, 'and the tolerance can be given');
});

test('a vertex beats the edge it sits on, and the line\'s own ends are line ends', () => {
  const { MB } = withFeatures([line('a', [[0, 0], [0, 1], [-1, 1]])]);
  const first = MB.edit.snap.find([8, 4]);
  assert.equal(first.kind, 'endpoint', 'the first point of an open line');
  assert.deepEqual([first.latlng.lat, first.latlng.lng], [0, 0], 'its own numbers, with no projection round trip');
  const middle = MB.edit.snap.find([100, 8]);
  assert.equal(middle.kind, 'vertex', 'a point with line on both sides');
  assert.deepEqual([middle.latlng.lat, middle.latlng.lng], [0, 1]);
  const last = MB.edit.snap.find([100, 92]);
  assert.equal(last.kind, 'endpoint', 'the last point of an open line');
  assert.deepEqual([last.latlng.lat, last.latlng.lng], [-1, 1]);
});

test('a ring is closed: its last point and its first have an edge between them, and every corner is a vertex', () => {
  const { MB } = withFeatures([ring('p', [[0, 0], [0, 1], [-1, 1]])]);
  // the closing edge runs from (100, 100) back to (0, 0): its middle is (50, 50)
  const edge = MB.edit.snap.find([54, 46]);
  assert.equal(edge.kind, 'edge', 'the edge that closes the ring is an edge like any other');
  assert.equal(MB.edit.snap.find([4, 4]).kind, 'vertex', 'and a ring has no line ends');
  assert.equal(MB.edit.snap.find([100, 96]).kind, 'vertex');
});

test('a marker and a text are one point each; a circle is caught by its center and by its edge', () => {
  const { MB } = withFeatures([
    point('m', 'marker', 0, 1),
    point('t', 'text', -1, 0),
    point('c', 'circle', 0, 3, { getRadius: () => 50000 }) // (its edge is 0.4492 degrees out: 44.9 px on this map)
  ]);
  assert.deepEqual([MB.edit.snap.find([104, 3]).kind, MB.edit.snap.find([104, 3]).layer.mb.id], ['point', 'm']);
  assert.equal(MB.edit.snap.find([2, 104]).kind, 'point');
  const c = MB.edit.snap.find([305, 4]);
  assert.equal(c.kind, 'point', 'the circle, near its middle');
  assert.deepEqual([c.latlng.lat, c.latlng.lng], [0, 3], 'at its center');
  // and out on its edge, which is the other place a circle is joined to: the drawing plugin searched a hidden ring
  // of exactly this beside the center, and so does the ring the renderer draws
  const edge = MB.edit.snap.find([348, 0]);
  assert.ok(edge && edge.layer.mb.id === 'c', 'the edge catches as well');
  assert.ok(Math.abs(edge.latlng.lng - 3.4492) < 0.005, 'a radius out from the center: ' + edge.latlng.lng);
  assert.ok(Math.abs(edge.latlng.lat) < 0.005, 'due east of it');
  assert.equal(MB.edit.snap.find([420, 0]), null, 'and nothing at all is caught out past the edge');
});

test('a circle\'s whole edge catches on a tilted map, and one out of reach is still not searched', () => {
  const { MB, map } = withFeatures([point('c', 'circle', 0, 3, { getRadius: () => 200000 })]); // (1.797 degrees out)
  for (const [bearing, pitch] of [[0, 0], [0, 55], [40, 55]]) {
    map.bearing = bearing; map.pitch = pitch;
    for (let a = 0; a < 360; a += 45) {
      const r = a * Math.PI / 180, on = map.toScreen({ lat: 1.7966 * Math.sin(r), lng: 3 + 1.7966 * Math.cos(r) });
      const hit = MB.edit.snap.find(on);
      assert.ok(hit && hit.dist < 2, `bearing ${bearing}, tilt ${pitch}: the edge at ${a} degrees`);
    }
    // far inside it and far outside, no ring of 128 points is asked where it is
    const real = map.toScreen;
    let asked = 0;
    map.toScreen = ll => { asked++; return real(ll); };
    const mid = real({ lat: 0, lng: 3 });
    assert.equal(MB.edit.snap.find([mid.x + 40, mid.y]), null);
    assert.equal(MB.edit.snap.find([mid.x + 900, mid.y]), null);
    map.toScreen = real;
    assert.ok(asked < 10, `bearing ${bearing}, tilt ${pitch}: ${asked} places asked`);
  }
});

test('a picture is never a target, nor is one that is off the map, nor one the caller is holding', () => {
  const { MB } = withFeatures([
    Object.assign(line('img', [[0, 0], [0, 1]]), { mb: { id: 'img', type: 'svg' } }),
    Object.assign(line('hidden', [[0, 0], [0, 1]]), { onMap: false }),
    line('held', [[0, 0], [0, 1]])
  ]);
  assert.equal(MB.edit.snap.find([50, 2], { exclude: [MB.featureLayers.held] }), null,
    'a picture, a hidden object and the object in hand are all skipped');
  assert.equal(MB.edit.snap.find([50, 2]).layer.mb.id, 'held', 'and the one left is caught');
});

test('the nearer object wins when two are within reach', () => {
  const { MB } = withFeatures([line('far', [[-0.12, 0], [-0.12, 1]]), line('near', [[-0.04, 0], [-0.04, 1]])]);
  assert.equal(MB.edit.snap.find([50, 0]).layer.mb.id, 'near');
});

test('with snapping off, or Alt held, nothing is caught - but the magnet that closes a shape still is', () => {
  const { MB } = withFeatures([line('a', [[0, 0], [0, 1]])]);
  MB.state.snapping = false;
  assert.equal(MB.edit.snap.find([50, 2]), null, 'the setting is read on every search');
  const extra = [{ latlng: { lat: 0, lng: 0 }, kind: 'close' }];
  const close = MB.edit.snap.find([4, 4], { extra });
  assert.equal(close.kind, 'close', 'the first vertex of the shape being drawn pulls the pointer in all the same');
  assert.deepEqual([close.latlng.lat, close.latlng.lng], [0, 0]);
  assert.equal(MB.edit.snap.find([40, 40], { extra }), null, 'and only within the tolerance');

  MB.state.snapping = true;
  assert.equal(MB.edit.snap.find([50, 2], { alt: true }), null, 'Alt suspends it');
  assert.equal(MB.edit.snap.find([4, 4], { alt: true, extra }).kind, 'close', 'the magnet works under Alt too');
  assert.equal(MB.edit.snap.find([50, 2]).kind, 'edge', 'and nothing of either is remembered afterwards');
});

/* ---------------------------------------------------------------- the Move tool's drag
 * js/scaletool.js over the real js/edit/core.js and the real js/util.js: a press on what is selected, the objects
 * moved by the pixels the pointer moved, one undo step at the end, and nothing at all when it was given up. */

function loadMove() {
  const app = load();
  const { MB, ctx, kit } = app;
  ctx.document = { createElement: () => element(), getElementById: () => null };
  ctx.setTimeout = setTimeout;
  ctx.clearTimeout = clearTimeout;
  kit.DomEvent = Object.assign({}, kit.DomEvent, { disableClickPropagation() {}, disableScrollPropagation() {} });
  vm.runInContext(read('js/util.js'), ctx, { filename: 'js/util.js' });
  const emit = MB.emit;
  MB.commits = [];
  MB.changed = [];
  MB.toasts = [];
  MB.commit = label => MB.commits.push(label);
  MB.commitDebounced = label => MB.commits.push(label);
  MB.emit = (ev, data) => { if (ev === 'featurechange') MB.changed.push(data); emit(ev, data); };
  MB.toast = t => MB.toasts.push(t);
  MB.updateTooltip = () => {};
  MB.updateLabel = () => {};
  MB.applyStyle = (l, patch) => Object.assign(l.mb.style, patch);
  MB.applyTextStyle = () => {};
  MB.refreshSvg = () => {};
  MB.resquare = () => {};           // (js/features.js: a rectangle squared up where it lands)
  MB.isFeatureLocked = l => !!l.locked;
  MB.hasRotation = () => false;
  MB.canRotate = () => true;        // (js/features.js; here it only decides whether the knob is drawn)
  MB.textShownSize = () => 14;
  MB.markerSize = () => 24;
  MB.svgCenter = l => l.getLatLng();
  MB.multi = new Set();
  MB.selectedGroup = () => (MB.multi.size > 1 ? 'L1' : null); // (a layer's group: js/geometry.js)
  MB.tools.current = 'move';
  vm.runInContext(read('js/scaletool.js'), ctx, { filename: 'js/scaletool.js' });
  MB.scaler.init();
  return app;
}

// An object of the project as a drag reads one: where it is, and the element it is drawn as.
function featureAt(id, type, lat, lng) {
  const el = element();
  return {
    mb: { id, type, style: {} }, el, _latlng: { lat, lng },
    getElement: () => el,
    getLatLng() { return this._latlng; },
    setLatLng(ll) { this._latlng = { lat: ll.lat, lng: ll.lng }; return this; }
  };
}

test('the Move tool drags what is selected: by the pixels the pointer moved, as one saved step', () => {
  const { MB, win, container } = loadMove();
  const marker = featureAt('m', 'marker', 0, 1);
  MB.featureLayers.m = marker;
  MB.selected = marker;
  MB.state.snapping = false;

  // a press anywhere but on the object: the map pans, and nothing of ours starts
  container.dispatch('pointerdown', press({ clientX: 400, clientY: 400, target: element() }));
  assert.equal(MB.edit.busy(), false, 'not on it: the press is left alone');

  const e = press({ clientX: 100, clientY: 0, target: marker.el });
  container.dispatch('pointerdown', e);
  assert.equal(e.prevented, true, 'on it: the press is the drag\'s');
  win.fire('pointermove', move(140, 60));
  assert.deepEqual([marker.getLatLng().lat, marker.getLatLng().lng], [-0.6, 1.4], 'it moved with the pointer');
  assert.deepEqual(MB.commits, [], 'nothing is saved while it is still being dragged');
  win.fire('pointerup', up(140, 60));
  assert.deepEqual(MB.commits, ['move'], 'one step when it is let go');
  assert.deepEqual(MB.changed.map(l => l.mb.id), ['m']);
});

test('a group taken by the head of a pin goes by the pin, though a shape drawn before it lies under the pointer too', () => {
  for (const order of [['s', 'm'], ['m', 's']]) {
    const { MB, win, container } = loadMove(), marker = featureAt('m', 'marker', 0, 1), asked = [];
    const shape = { mb: { id: 's', type: 'line', style: {} }, _pts: [{ lat: 0, lng: 1 }, { lat: 0, lng: 1.2 }],
      getLatLngs() { return this._pts; }, setLatLngs(p) { this._pts = p; return this; }, containsPoint: () => true };
    const all = { m: marker, s: shape };
    order.forEach(id => { MB.featureLayers[id] = all[id]; MB.multi.add(all[id]); });
    MB.selected = shape;
    MB.map.hasTerrain = () => true;
    const planeOf = MB.map.planeOf;
    MB.map.planeOf = p => { asked.push([p.x, p.y]); return planeOf.call(MB.map, p); };
    container.dispatch('pointerdown', press({ clientX: 100, clientY: -14, target: marker.el }));
    asked.length = 0;
    win.fire('pointermove', move(140, 46));
    assert.ok(asked.some(p => p[0] === 140 && p[1] === 60), order + ': the ground is read at the foot of the pin, 14 px below its head');
    win.fire('pointerup', up(140, 46));
  }
});

test('a marker dragged with the Move tool catches what it is let go near; a line never does', () => {
  const { MB, win, container } = loadMove();
  const marker = featureAt('m', 'marker', 0, 1);
  const target = { mb: { id: 'l', type: 'line', style: {} }, getLatLngs: () => [{ lat: -0.6, lng: 1.45 }, { lat: -2, lng: 1.45 }] };
  MB.featureLayers.m = marker;
  MB.featureLayers.l = target;
  MB.selected = marker;

  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: marker.el }));
  win.fire('pointermove', move(140, 60)); // 5 px short of the line's end
  assert.deepEqual([marker.getLatLng().lat, marker.getLatLng().lng], [-0.6, 1.45], 'pulled onto the line end');
  assert.equal(MB.snap.shown.kind, 'endpoint', 'and the indicator says so');
  win.fire('pointerup', up(140, 60));
  assert.equal(MB.snap.shown, null, 'the indicator goes when it is let go');

  // a line, a shape or a circle is dragged whole and catches nothing: Alt-free, setting on, right beside the target
  const line = { mb: { id: 'd', type: 'line', style: {} }, _pts: [{ lat: 0, lng: 1 }, { lat: 0, lng: 1.2 }],
    getLatLngs() { return this._pts; }, setLatLngs(p) { this._pts = p; return this; }, containsPoint: () => true };
  MB.featureLayers.d = line;
  MB.selected = line;
  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: element() }));
  win.fire('pointermove', move(140, 60));
  assert.deepEqual([line.getLatLngs()[0].lat, line.getLatLngs()[0].lng], [-0.6, 1.4], 'where the pointer put it, catch or no catch');
  assert.equal(MB.snap.shown, null, 'nothing was caught at all');
  win.fire('pointerup', up(140, 60));
});

test('the box around many circles on a turned and tilted map is that of their rings, without drawing every one', () => {
  const { MB, map, kit } = loadMove();
  // the ground 100 px to a degree, turned by 30 degrees and seen in perspective: the farther up, the closer together
  let asked = 0;
  const screen = ll => {
    const x = ll.lng * 100, y = -ll.lat * 100, c = Math.cos(0.5236), s = Math.sin(0.5236), u = x * c - y * s, v = x * s + y * c, k = 1 / (1 - v / 2000);
    return kit.point(400 + u * k, 300 + v * k);
  };
  Object.assign(map, { getBearing: () => 30, getPitch: () => 40, hasLayer: () => true, toScreen: ll => { asked++; return screen(ll); } });
  const RING = 128;
  kit.draw = { circleRing(center, r) { // as js/mapkit/draw.js makes it
    const s = kit.circleShape(center, r), ring = [];
    for (let i = 0; i <= RING; i++) {
      const a = i / RING * 2 * Math.PI, p = kit.unproject(kit.point(s.center.x + s.rx * Math.cos(a), s.center.y + s.ry * Math.sin(a)), s.zoom);
      ring.push([p.lng, p.lat]);
    }
    return ring;
  } };
  const circles = [];
  for (let i = 0; i < 200; i++) circles.push(Object.assign(new kit.Circle([((i * 37) % 200) / 100 - 1, ((i * 53) % 200) / 100 - 1], { radius: 1000 + i * 40 }), { mb: { id: 'c' + i, type: 'circle', style: {} } }));
  const pts = [];
  circles.forEach(l => kit.draw.circleRing(l.getLatLng(), l.getRadius()).forEach(([lng, lat]) => pts.push(screen({ lat, lng }))));
  const x = pts.map(p => p.x), y = pts.map(p => p.y), left = Math.min(...x), top = Math.min(...y);

  MB.scaler.targets = circles;
  MB.scaler.place();
  const box = MB.scaler.box.style, near = (a, b, what) => assert.ok(Math.abs(parseFloat(a) - b) < 0.01, `${what}: ${a}, ${b}`);
  near(box.left, left, 'left');
  near(box.top, top, 'top');
  near(box.width, Math.max(...x) - left, 'width');
  near(box.height, Math.max(...y) - top, 'height');
  assert.ok(asked < circles.length * RING / 3, 'most of them were told by their four corners: ' + asked + ' places asked for');
});

test('a drag on a turned and tilted map moves the ground under the pointer, not the picture of it', () => {
  const { MB, win, container, map, kit } = loadMove();
  const marker = featureAt('m', 'marker', 0, 1);
  MB.featureLayers.m = marker;
  MB.selected = marker;
  MB.state.snapping = false;

  // The same drag, flat: a hundred pixels east and sixty down is a degree east and 0.6 of one south.
  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: marker.el }));
  win.fire('pointermove', move(200, 60));
  win.fire('pointerup', up(200, 60));
  assert.deepEqual([marker.getLatLng().lat, marker.getLatLng().lng], [-0.6, 2], 'flat, the pointer and the ground agree');

  // Turned 40 degrees and tilted: the same two points of the screen are a different piece of ground, and the
  // object has to end up under the pointer there too - which it does only if the drag is worked out on the
  // ground's own plane. On the screen's pixels it came up short by the foreshortening (the tilt) and went off at
  // an angle (the turn).
  map.bearing = 40;
  map.pitch = 40;
  const at = p => map.fromScreen(kit.point(p.x, p.y));
  const start = at({ x: 100, y: 0 }), end = at({ x: 200, y: 60 });
  const want = { lat: marker.getLatLng().lat + (end.lat - start.lat), lng: marker.getLatLng().lng + (end.lng - start.lng) };

  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: marker.el }));
  win.fire('pointermove', move(200, 60));
  win.fire('pointerup', up(200, 60));
  const got = marker.getLatLng();
  assert.ok(Math.abs(got.lat - want.lat) < 1e-9 && Math.abs(got.lng - want.lng) < 1e-9,
    `the ground under the pointer: ${JSON.stringify(got)} against ${JSON.stringify(want)}`);
});

test('a group moves as one, and Escape mid-drag puts every object of it back', () => {
  const { MB, win, container } = loadMove();
  const a = featureAt('a', 'marker', 0, 1);
  const b = featureAt('b', 'marker', 0, 2);
  MB.featureLayers.a = a; MB.featureLayers.b = b;
  MB.multi = new Set([a, b]);
  MB.state.snapping = false;

  // under Select a press on it pans the map, as it did before the Move tool was there to move it
  MB.tools.current = 'select';
  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: a.el }));
  assert.equal(MB.edit.busy(), false, 'under Select a group is not dragged at all');
  assert.deepEqual([a.getLatLng().lng, b.getLatLng().lng], [1, 2], 'and nothing of it moved');
  MB.tools.current = 'move';

  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: a.el }));
  win.fire('pointermove', move(140, 60));
  assert.deepEqual([a.getLatLng().lng, b.getLatLng().lng], [1.4, 2.4], 'both moved by the same pixels');
  win.fire('pointerup', up(140, 60));
  assert.deepEqual(MB.commits, ['move group'], 'one step for the group');

  // and again, given up halfway
  MB.commits.length = 0;
  container.dispatch('pointerdown', press({ clientX: 140, clientY: 60, target: a.el }));
  win.fire('pointermove', move(300, 300));
  assert.equal(a.getLatLng().lng > 2, true, 'it followed the pointer');
  win.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.deepEqual([a.getLatLng().lng, b.getLatLng().lng], [1.4, 2.4], 'back where they were');
  assert.deepEqual(MB.commits, [], 'and nothing is saved');
});

test('a step saved by anything else leaves a drag alone; the objects built afresh under it end it where it is', () => {
  // Anything at all can save a step while the pointer is down - a commit that was waiting for its moment, and the
  // end of this very gesture. What ends a drag is an undo, a redo, a delete or a project opened: what it is moving
  // is then not what is on the map any more, and nothing of it may be put back.
  const { MB, win, container } = loadMove();
  const marker = featureAt('m', 'marker', 0, 1);
  MB.featureLayers.m = marker;
  MB.selected = marker;
  MB.state.snapping = false;

  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: marker.el }));
  win.fire('pointermove', move(140, 60));
  MB.emit('history'); // a commit of someone else's: the objects are the same ones
  assert.equal(MB.edit.busy(), true, 'the drag goes on');
  win.fire('pointermove', move(150, 70));
  assert.deepEqual([marker.getLatLng().lat, marker.getLatLng().lng], [-0.7, 1.5], 'and still follows the pointer');

  MB.featureLayers.m = featureAt('m', 'marker', 0, 1); // an undo built the objects afresh
  MB.emit('history');
  assert.equal(MB.edit.busy(), false, 'now the drag is over');
  assert.deepEqual([marker.getLatLng().lat, marker.getLatLng().lng], [-0.7, 1.5], 'what it was holding is left alone');
  assert.deepEqual(MB.commits, [], 'and nothing is saved on top of the undo');
});

test('a waiting commit is saved before a drag begins, so the two are two steps', () => {
  const { MB, win, container } = loadMove();
  const marker = featureAt('m', 'marker', 0, 1);
  MB.featureLayers.m = marker;
  MB.selected = marker;
  MB.state.snapping = false;
  MB.flushEdits = () => { MB.commits.push('flushed'); return true; }; // (js/features.js: the commit that was waiting)

  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: marker.el }));
  win.fire('pointermove', move(140, 60));
  win.fire('pointerup', up(140, 60));
  assert.deepEqual(MB.commits, ['flushed', 'move'], 'the one that was waiting first, then the drag\'s own');
});

test('a tool change gives up the drag under way before the new tool touches the map\'s handlers', () => {
  const { MB, win, container, handlers } = loadMove();
  const marker = featureAt('m', 'marker', 0, 1);
  MB.featureLayers.m = marker;
  MB.selected = marker;
  MB.state.snapping = false;

  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: marker.el }));
  win.fire('pointermove', move(140, 60));
  assert.equal(handlers.doubleClickZoom.enabled(), false, 'the map\'s own handlers are off while it runs');
  MB.edit.cancel('tool');
  assert.equal(MB.edit.busy(), false, 'the drag is over');
  assert.deepEqual([marker.getLatLng().lat, marker.getLatLng().lng], [0, 1], 'and it is back where it was');
  assert.deepEqual(MB.commits, [], 'with nothing saved');
  for (const name of HANDLERS) assert.equal(handlers[name].enabled(), true, name + ' is handed back before the new tool sets it');
  // and that is what a tool change does, before it switches anything on or off
  const set = read('js/tools.js').match(/\n    set\(name\) \{[\s\S]*?\n      MB\.edit\.draw\.stop\(\);/)[0];
  assert.match(set, /if \(MB\.edit\.busy\(\)\) MB\.edit\.cancel\('tool'\);/);
});

test('a scale handle whose pointer is lost, or a window that loses the keyboard, puts the selection back', () => {
  // A drag nobody ended is not a drag the user finished: a pointercancel used to go to the same handler as the
  // pointer being let go, so a lost pointer saved the half-finished resize.
  const { MB, win, kit } = loadMove();
  const shape = {
    mb: { id: 'p', type: 'polygon', style: {} },
    _pts: [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: -1, lng: 1 }, { lat: -1, lng: 0 }],
    getLatLngs() { return this._pts; },
    setLatLngs(p) { this._pts = p; return this; },
    getBounds() { return kit.latLngBounds([-1, 0], [0, 1]); }
  };
  MB.featureLayers.p = shape;
  MB.selected = shape;
  MB.scaler.attach(shape);

  const held = [];
  MB.map.holdGround = (on, who) => held.push(who === 'scale' ? on : who);
  for (const [what, lost] of [['the pointer is lost', () => win.fire('pointercancel', { pointerId: 1 })],
    ['the window loses the keyboard', () => win.fire('blur', {})]]) {
    const was = shape.getLatLngs().map(p => p.lng);
    MB.scaler.start(press({ clientX: 100, clientY: 100, target: element() }), 'se'); // the box's south-east corner
    win.fire('pointermove', move(200, 200));
    assert.equal(shape.getLatLngs()[1].lng > was[1], true, what + ': it grew while the handle was held');
    lost();
    assert.deepEqual(shape.getLatLngs().map(p => p.lng), was, what + ': and it is back as it was');
    assert.deepEqual(MB.commits, [], what + ': with nothing saved');
    assert.equal(MB.scaler.drag, null, what + ': and the drag is over');
    assert.deepEqual(held.splice(0), [true, false], what + ': the ground stood still for as long');
  }
});

test('the Scale box of a circle is as big as the circle at every bearing, and across the 180\u00b0 line', () => {
  const { MB, map, ctx, kit } = loadMove();
  kit.Map = { include() {} };
  vm.runInContext(read('js/mapkit/draw.js'), ctx, { filename: 'js/mapkit/draw.js' }); // for the ring a turned circle is measured by
  const circle = kit.circle([0, 0], { radius: 111320 }); // a degree of ground at the equator: 100 px
  circle.mb = { id: 'c', type: 'circle', style: {} };
  const box = () => {
    MB.scaler.attach(circle);
    const s = MB.scaler.box.style;
    return ['left', 'top', 'width', 'height'].map(k => parseFloat(s[k]));
  };
  for (const [bearing, pitch] of [[0, 0], [45, 0], [90, 0], [180, 0], [30, 40]]) {
    map.bearing = bearing; map.pitch = pitch;
    const [left, top, width, height] = box();
    const tall = 200 * (1 - pitch / 200); // (this map's tilt squashes the screen by that much)
    assert.ok(Math.abs(width - 200) < 1, `bearing ${bearing} pitch ${pitch}: ${width} px wide`);
    assert.ok(Math.abs(height - tall) < 1, `bearing ${bearing} pitch ${pitch}: ${height} px tall`);
    assert.ok(Math.abs(left + 100) < 1 && Math.abs(top + tall / 2) < 1, 'and it is around the circle');
  }
  // its east edge is on the far side of the 180th meridian, which is not the other end of the map
  map.bearing = 0; map.pitch = 0;
  map.center = { lat: 0, lng: 179.99 };
  circle.setLatLng([0, 179.99]);
  assert.ok(Math.abs(box()[2] - 200) < 1, 'no wider for being there');
});

// Four corners of a box of the plane (px), as a rectangle of the project.
function rectangleAt(app, id, corners) {
  const shape = {
    mb: { id, type: 'rectangle', style: {} }, _ring: corners.map(([x, y]) => app.map.fromPlane([x, y])),
    getLatLngs() { return [this._ring]; }, setLatLngs(r) { this._ring = r[0]; return this; }
  };
  app.MB.featureLayers[id] = shape;
  app.MB.selected = shape;
  return shape;
}
// A handle pressed and dragged by (dx, dy), and let go.
function pullHandle(app, h, dx, dy) {
  app.MB.scaler.start(press({ clientX: 100, clientY: 100, target: element() }), h);
  app.win.fire('pointermove', move(100 + dx, 100 + dy));
  app.win.fire('pointerup', up(100 + dx, 100 + dy));
}
// The lengths of a ring's sides on the plane, and the angles at its corners.
const planeSides = (app, shape) => {
  const p = shape.getLatLngs()[0].map(ll => app.map.toPlane(ll));
  const v = p.map((a, i) => { const b = p[(i + 1) % p.length]; return [b.x - a.x, b.y - a.y]; });
  return { sides: v.map(([x, y]) => Math.hypot(x, y)),
    corners: v.map(([x, y], i) => { const [u, w] = v[(i + 1) % v.length]; return Math.abs(Math.atan2(x * w - y * u, x * u + y * w)) * 180 / Math.PI; }) };
};

test('a rectangle scaled by one side is still a rectangle, whichever way the map is turned', () => {
  const app = loadMove(), { map } = app;
  const box = [[0, 0], [0, 100], [200, 100], [200, 0]];
  // upright against north, on a map turned 30 degrees: at an angle to the box, so it keeps its proportions
  const upright = rectangleAt(app, 'r', box);
  map.bearing = 30;
  app.MB.scaler.attach(upright);
  pullHandle(app, 'e', 60, 0);
  let now = planeSides(app, upright);
  now.corners.forEach(a => assert.ok(Math.abs(a - 90) < 1e-6, 'a corner of ' + a + ' degrees'));
  assert.ok(now.sides[1] > 210, 'and it grew');
  assert.ok(Math.abs(now.sides[1] / now.sides[0] - 2) < 1e-6, 'both ways alike');

  // turned as far as the map is: square to the box, so one side is pulled on its own, as on a north-up map
  for (const bearing of [0, 30, 90]) {
    map.bearing = bearing;
    const square = rectangleAt(app, 's', box);
    app.MB.scaler.attach(square);
    pullHandle(app, 'e', 60, 0);
    now = planeSides(app, square);
    assert.deepEqual(now.sides.map(Math.round), [100, 260, 100, 260], 'bearing ' + bearing + ': wider, and no taller');
  }
});

// Tilted as a camera sees it, the near ground wider than the far: a box of the screen has its corners on ground that
// no box of the plane has them on. What is 1000 px down the plane is beside the camera, and beyond that behind it.
function perspective({ map, kit }) {
  const flat = map.toScreen, back = map.fromScreen;
  map.toScreen = ll => { if (!map.pitch) return flat(ll); const p = map.toPlane(ll), f = 1 / (1 - p.y / 1000); return kit.point(p.x * f, p.y * f); };
  map.fromScreen = p => { if (!map.pitch) return back(p); const q = kit.point(p), f = 1 + q.y / 1000; return map.fromPlane([q.x / f, q.y / f]); };
  map.depth = ll => (map.pitch ? 1 - map.toPlane(ll).y / 1000 : 1);
}
const boxShown = ({ MB }) => {
  const s = MB.scaler.box.style, n = k => parseFloat(s[k]);
  return s.display === 'none' ? null : { x0: n('left'), y0: n('top'), x1: n('left') + n('width'), y1: n('top') + n('height') };
};

test('a selection reaching behind a tilted camera has its Scale box on the screen, and is scaled as a whole', () => {
  const app = loadMove(), { map, MB } = app;
  perspective(app);
  map.pitch = 50;
  const shape = rectangleAt(app, 'p', [[100, 100], [500, 100], [500, 3000], [100, 3000]]);
  shape.mb.type = 'polygon';
  MB.scaler.attach(shape);
  const box = boxShown(app);
  assert.ok(box.x0 >= 0 && box.y0 >= 40 && box.x1 <= 800 && box.y1 <= 600, 'every handle and the knob can be reached: ' + JSON.stringify(box));
  assert.ok(Math.abs(box.y0 - 1000 / 9) < 0.01, 'its far edge is the shape\'s own');
  assert.ok(box.x1 - box.x0 > 400 && box.y1 - box.y0 > 400, 'and it is around what is on the screen');

  // its right side pulled by 60 px of the screen, which 100 px down it is 54.5 of the ground
  pullHandle(app, 'e', 60, 0);
  const pulled = 160 / 1.1 - 100 / 1.1, p = shape.getLatLngs()[0].map(ll => map.toPlane(ll));
  [[100, 100], [500 + pulled, 100], [500 + pulled, 3000], [100, 3000]].forEach(([x, y], i) =>
    assert.ok(Math.abs(p[i].x - x) < 1e-6 && Math.abs(p[i].y - y) < 1e-6, `corner ${i}, behind the camera or not: ${p[i].x}, ${p[i].y}`));

  // beside it an object all behind the camera: nothing of its own to show, and the group's box is in reach
  const behind = rectangleAt(app, 'b', [[100, 1500], [200, 1500], [200, 1600], [100, 1600]]);
  MB.scaler.attach(behind);
  assert.equal(boxShown(app), null, 'no box around a mirrored picture of it');
  const small = rectangleAt(app, 's', [[100, 100], [200, 100], [200, 200], [100, 200]]);
  MB.scaler.attach([behind, small]);
  const both = boxShown(app);
  assert.ok(Math.abs(both.x0 - 1000 / 9) < 0.01 && Math.abs(both.x1 - 250) < 0.01 && Math.abs(both.y1 - 250) < 0.01, 'around the one that can be seen');
});

test('a text in a group keeps its place in it, however often the group is scaled and wherever the text is', () => {
  for (const [bearing, pitch] of [[0, 0], [30, 50]]) {
    const app = loadMove(), { map, kit, MB } = app;
    perspective(app);
    map.bearing = bearing; map.pitch = pitch;
    const shape = rectangleAt(app, 'p', [[100, 100], [200, 100], [200, 200], [100, 200]]);
    shape.mb.type = 'polygon';
    // its box is upright in pixels, with padding that does not grow; outside the view its element stays where it was left
    const text = Object.assign(featureAt('t', 'text', -5.5, 1.6), { mb: { id: 't', type: 'text', style: { textSize: 20 } } });
    MB.textShownSize = st => st.textSize;
    const out = () => map.toScreen(text.getLatLng()).y > 600;
    map.hiddenAt = l => (l === text && out() ? kit.point(0, 0) : null);
    text.textBox = { area: Object.assign(element(), { getBoundingClientRect() {
      const p = out() ? kit.point(0, 0) : map.toScreen(text.getLatLng()), h = text.mb.style.textSize * 1.2 + 6, w = 60 + h;
      return { left: p.x - w / 2, top: p.y - h / 2, right: p.x + w / 2, bottom: p.y + h / 2, width: w, height: h };
    } }) };
    const at = () => map.toPlane(text.getLatLng()), was = at();
    const scaled = s => { // about the shape's first corner, as six steps of one drag
      MB.scaler.attach([shape, text]);
      MB.scaler.start(press({ clientX: 100, clientY: 100, target: element() }), 'se');
      const c = map.toPlane(shape.getLatLngs()[0][0]), q = at();
      for (let i = 1; i <= 6; i++) MB.scaler.scale(1 + (s - 1) * i / 6, 1 + (s - 1) * i / 6, c.x, c.y);
      const now = at(), off = Math.hypot(now.x - c.x - (q.x - c.x) * s, now.y - c.y - (q.y - c.y) * s);
      assert.ok(off < 1e-6, `bearing ${bearing} pitch ${pitch}, scaled by ${s}: ${off} px off its place`);
      MB.scaler.drag.moved = true;
      MB.scaler.end();
    };
    [0.5, 2, 1.3, 1.7, 0.25, 1 / (1.3 * 1.7 * 0.25)].forEach(scaled);
    assert.ok(Math.hypot(at().x - was.x, at().y - was.y) < 1e-6, 'out and back, it is where it was');
  }
});

test('an element hidden outside the view is measured where its place is, not where it was left', () => {
  const app = loadMove(), { map, kit, MB } = app;
  const icon = featureAt('i', 'svg', -10, 20); // at (2000, 1000); its element is 800 by 600 px, left with the middle of it at its place
  map.hiddenAt = l => (l === icon ? kit.point(400, 300) : null);
  MB.scaler.attach(icon);
  assert.deepEqual(boxShown(app), { x0: 1600, y0: 700, x1: 2400, y1: 1300 });
  perspective(app);
  map.pitch = 50;
  MB.scaler.attach(icon);
  assert.equal(boxShown(app), null, 'behind the camera it has none');
});

test('taking hold of a Scale handle on a tilted map does not resize anything yet', () => {
  const app = loadMove(), { map } = app;
  perspective(app);
  for (const [bearing, pitch] of [[0, 0], [0, 50], [40, 50]]) {
    map.bearing = bearing; map.pitch = pitch;
    const shape = rectangleAt(app, 'p', [[0, 0], [0, 200], [160, 260], [240, 20]]);
    shape.mb.type = 'polygon';
    app.MB.scaler.attach(shape);
    for (const h of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
      const was = planeSides(app, shape).sides;
      pullHandle(app, h, 1, 0);
      planeSides(app, shape).sides.forEach((s, i) => assert.ok(Math.abs(s - was[i]) < 3,
        `bearing ${bearing} pitch ${pitch}, ${h}: a side of ${was[i]} px became ${s} for one pixel of the pointer`));
    }
  }
});

test('a locked object is not dragged, and under Select only a marker or a pinned picture is', () => {
  const { MB, win, container } = loadMove();
  const marker = featureAt('m', 'marker', 0, 1);
  MB.featureLayers.m = marker;
  MB.selected = marker;
  MB.state.snapping = false;

  marker.locked = true;
  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: marker.el }));
  assert.equal(MB.edit.busy(), false, 'a locked object: the map pans under it instead');
  marker.locked = false;

  // under Select a marker is dragged (a click picks it and a drag moves it, in one gesture)
  MB.tools.current = 'select';
  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: marker.el }));
  win.fire('pointermove', move(140, 60));
  assert.equal(marker.getLatLng().lng, 1.4);
  win.fire('pointerup', up(140, 60));

  // a text is not: under Select it is being written in, and the press inside its box is a caret (js/edit/text.js)
  const text = featureAt('t', 'text', 0, 1);
  MB.featureLayers.t = text;
  MB.selected = text;
  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: text.el }));
  assert.equal(MB.edit.busy(), false, 'the press is left alone');
  assert.equal(text.getLatLng().lng, 1, 'and the text stays where it is');
  MB.tools.current = 'move';
  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: text.el }));
  win.fire('pointermove', move(140, 60));
  assert.equal(text.getLatLng().lng, 1.4, 'the Move tool moves it, as it always did');
  win.fire('pointerup', up(140, 60));
  MB.tools.current = 'select';

  // a line under Select is not: it is being edited point by point (js/edit/handles.js)
  const line = { mb: { id: 'd', type: 'line', style: {} }, _pts: [{ lat: 0, lng: 1 }],
    getLatLngs() { return this._pts; }, setLatLngs(p) { this._pts = p; return this; }, containsPoint: () => true };
  MB.featureLayers.d = line;
  MB.selected = line;
  container.dispatch('pointerdown', press({ clientX: 100, clientY: 0, target: element() }));
  assert.equal(MB.edit.busy(), false, 'the press is left alone');
});

test('tracking a catch puts the indicator on the map with what was caught, and takes it away again', () => {
  const { MB } = withFeatures([line('a', [[0, 0], [0, 1]])]);
  const on = MB.edit.snap.track([8, 4], { exclude: [] });
  assert.deepEqual([on.latlng.lat, on.latlng.lng], [0, 0], 'the thing in hand goes to the catch');
  assert.equal(on.hit.kind, 'endpoint');
  assert.equal(MB.snap.shown.kind, 'endpoint', 'and the indicator says which kind it is');
  assert.equal(MB.snap.shown.layerInteractedWith.mb.id, 'a');
  assert.equal(MB.edit.snap.last.kind, 'endpoint', 'the catch is remembered for as long as it is shown');

  const off = MB.edit.snap.track([400, 400]);
  assert.equal(off.hit, null);
  assert.deepEqual([off.latlng.lat, off.latlng.lng], [-4, 4], 'with nothing caught, the pixel itself');
  assert.equal(MB.snap.shown, null, 'the indicator is down');
  assert.equal(MB.edit.snap.last, null, 'and nothing is remembered to be caught again in silence');
});

/* ---------------------------------------------------------------- the handles on what is being edited
 * js/edit/handles.js over the real js/edit/core.js and js/util.js. What a handle is made of is the map's own
 * business (a marker with an icon), so that part is faked; what is checked is where the handles go, what each drag
 * does to the object's points, and what is left when a drag is given up. */

function loadHandles() {
  const app = load();
  const { MB, ctx, kit } = app;
  ctx.document = { createElement: () => element(), getElementById: () => null };
  vm.runInContext(read('js/util.js'), ctx, { filename: 'js/util.js' });
  // A handle is a marker of the map's own; here it is one that can be pressed and placed, and nothing more.
  kit.divIcon = o => ({ options: o });
  kit.marker = (ll, o) => {
    const el = element();
    const m = {
      options: o || {}, el, _latlng: kit.latLng(ll.lat, ll.lng),
      getElement: () => el,
      getLatLng() { return m._latlng; },
      setLatLng(p) { m._latlng = kit.latLng(p.lat, p.lng); return m; },
      addTo(map) { map.addLayer(m); return m; }
    };
    return m;
  };
  // as much of the kit's own as a handle uses: listeners by name, and a press kept from what is under it
  kit.DomEvent = Object.assign({}, kit.DomEvent, {
    on: (el, types, fn) => String(types).split(' ').forEach(t => el.addEventListener(t, fn)),
    stopPropagation: e => { e.propagationStopped = true; }
  });
  MB.commits = [];
  MB.toasts = [];
  MB.commitDebounced = label => MB.commits.push(label);
  MB.commit = label => MB.commits.push(label);
  MB.toast = t => MB.toasts.push(t);
  MB.updateTooltip = () => {};
  MB.isFeatureLocked = l => !!l.locked;
  MB.featureEdited = (l, label) => { MB.commits.push(label); };
  MB.featureMoving = () => { MB.moved = (MB.moved || 0) + 1; };
  MB.multi = new Set();
  vm.runInContext(read('js/edit/handles.js'), ctx, { filename: 'js/edit/handles.js' });
  MB.edit.handles.init();
  return app;
}

// An object of the project as the handles read one: its points, and the two listeners attach puts on it.
function shape(id, type, pts) {
  const on = {};
  const s = {
    mb: { id, type, style: {} },
    _pts: pts,
    getLatLngs() { return s._pts; },
    setLatLngs(p) { s._pts = p; return s; },
    on(ev, fn) { (on[ev] = on[ev] || []).push(fn); },
    off(ev, fn) { const l = on[ev] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
    fire(ev) { (on[ev] || []).slice().forEach(fn => fn()); },
    listening: ev => (on[ev] || []).length
  };
  return s;
}
const lls = pts => pts.map(p => ({ lat: p[0], lng: p[1] }));
// What is out, by kind, and where (in the test's own pixels: a degree is 100 px). The handles are made inside the
// sandbox, so what comes back here is read out into plain values of this realm, rounded off the arithmetic's noise.
const px = v => +(v).toFixed(6);
const outOf = MB => Array.from(MB.edit.handles.marks).map(m => [m._mb.kind, m._mb.i, px(m.getLatLng().lng * 100), px(-m.getLatLng().lat * 100)]);
const kinds = MB => Array.from(MB.edit.handles.marks).map(m => String(m._mb.kind));
const markOf = (MB, kind, i) => Array.from(MB.edit.handles.marks).find(m => m._mb.kind === kind && m._mb.i === i);
// A drag of one handle, from where it sits to a pixel.
function dragMark(app, mark, to, give) {
  const at = app.map.toScreen(mark.getLatLng());
  mark.el.dispatch('pointerdown', press({ clientX: at.x, clientY: at.y, target: mark.el }));
  app.win.fire('pointermove', move(to[0], to[1]));
  if (give === 'escape') app.win.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  else if (give === 'history') app.MB.emit('history');
  else app.win.fire('pointerup', up(to[0], to[1]));
}

test('a line gets a handle for every point and one between every two; a ring closes', () => {
  const app = loadHandles();
  const { MB } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1], [-1, 1]]));
  MB.featureLayers.l = line;
  MB.edit.handles.attach(line);
  assert.deepEqual(outOf(MB), [
    ['vertex', 0, 0, 0], ['vertex', 1, 100, 0], ['vertex', 2, 100, 100],
    ['midpoint', 0, 50, 0], ['midpoint', 1, 100, 50]
  ], 'three points, two segments between them');

  const ring = shape('p', 'polygon', [lls([[0, 0], [0, 1], [-1, 1]])]);
  MB.featureLayers.p = ring;
  MB.edit.handles.attach(ring);
  assert.deepEqual(kinds(MB), ['vertex', 'vertex', 'vertex', 'midpoint', 'midpoint', 'midpoint'],
    'a ring has a midpoint on the edge that closes it as well');
  assert.deepEqual(outOf(MB)[5], ['midpoint', 2, 50, 50], 'halfway along that closing edge');
  assert.equal(MB.edit.handles.attached, ring, 'one object at a time has them');

  MB.edit.handles.detach();
  assert.deepEqual(kinds(MB), [], 'and they all go together');
  assert.equal(line.listening('remove'), 0, 'with the listener that would have taken them off');
});

test('a marker, a stroke of ink and a picture have no handles, and a text is given its box instead', () => {
  const app = loadHandles();
  const { MB } = app;
  for (const type of ['marker', 'ink', 'svg']) {
    const l = shape(type, type, lls([[0, 0], [0, 1]]));
    MB.featureLayers[type] = l;
    MB.edit.handles.attach(l);
    assert.deepEqual(kinds(MB), [], type + ': nothing to grab');
  }
  // A text is written in instead, and a refresh must never put its box out again: the caret is in it.
  const text = shape('t', 'text', []);
  let enabled = 0, disabled = 0;
  text.textBox = { enable() { enabled++; }, disable() { disabled++; } };
  text.getLatLng = () => ({ lat: 0, lng: 0 });
  MB.featureLayers.t = text;
  MB.edit.handles.attach(text);
  assert.deepEqual([enabled, kinds(MB).length], [1, 0], 'its box is opened for writing, and it has no handles');
  MB.edit.handles.refresh(text);
  assert.equal(enabled, 1, 'and a refresh leaves the box alone');
  MB.edit.handles.detach();
  assert.equal(disabled, 1, 'letting it go closes it again');
});

test('a vertex follows the pointer and catches, as one saved step; Escape puts the points back', () => {
  const app = loadHandles();
  const { MB } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1], [-1, 1]]));
  const other = shape('o', 'line', lls([[-0.55, 1.45], [-2, 1.45]]));
  MB.featureLayers.l = line;
  MB.featureLayers.o = other;
  MB.edit.handles.attach(line);

  // the middle point, dragged 5 px short of the other line's end: it is pulled onto it exactly
  dragMark(app, markOf(MB, 'vertex', 1), [140, 60]);
  assert.deepEqual([px(line.getLatLngs()[1].lat), px(line.getLatLngs()[1].lng)], [-0.55, 1.45], 'the catch, by its own numbers');
  assert.deepEqual([px(line.getLatLngs()[0].lat), px(line.getLatLngs()[0].lng)], [0, 0], 'the others stayed');
  assert.deepEqual(MB.commits, ['edit'], 'one step, labeled as an edit');
  assert.equal(MB.snap.shown, null, 'and the indicator is down again');
  assert.deepEqual(outOf(MB)[3], ['midpoint', 0, 72.5, 27.5], 'the midpoints are where the segments are now');

  // and given up halfway
  MB.commits.length = 0;
  const was = JSON.stringify(line.getLatLngs());
  dragMark(app, markOf(MB, 'vertex', 1), [300, 300], 'escape');
  assert.equal(JSON.stringify(line.getLatLngs()), was, 'back point for point');
  assert.deepEqual(MB.commits, [], 'and nothing saved');
});

test('a midpoint makes the point it sits on and goes on as its vertex; Escape takes the point out again', () => {
  const app = loadHandles();
  const { MB } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1]]));
  MB.featureLayers.l = line;
  MB.state.snapping = false;
  MB.edit.handles.attach(line);

  dragMark(app, markOf(MB, 'midpoint', 0), [50, 60]);
  assert.equal(line.getLatLngs().length, 3, 'a point was made');
  assert.deepEqual([px(line.getLatLngs()[1].lat), px(line.getLatLngs()[1].lng)], [-0.6, 0.5], 'where the pointer left it');
  assert.deepEqual(MB.commits, ['edit'], 'as one step');
  assert.deepEqual(kinds(MB), ['vertex', 'vertex', 'vertex', 'midpoint', 'midpoint'], 'and the handles are out again');

  MB.commits.length = 0;
  dragMark(app, markOf(MB, 'midpoint', 1), [200, 200], 'escape');
  assert.equal(line.getLatLngs().length, 3, 'given up: the point it made is gone again');
  assert.deepEqual(MB.commits, []);
});

test('a midpoint clicked, by mouse or by finger, makes its point; a double-click makes only the one', () => {
  // The previous library made the point on the click, with no drag at all, and so does this. A tap is the same
  // click: the press on a handle is not prevented, so the browser sends one for a finger as it does for a mouse.
  const app = loadHandles();
  const { MB } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1]]));
  MB.featureLayers.l = line;
  MB.edit.handles.attach(line);

  const mark = markOf(MB, 'midpoint', 0);
  mark.el.dispatch('pointerdown', press({ clientX: 50, clientY: 0, target: mark.el }));
  app.win.fire('pointerup', up(50, 0));       // let go where it was pressed: a click, not a drag
  mark.el.dispatch('click', {});
  assert.equal(line.getLatLngs().length, 3, 'the point is made');
  assert.deepEqual([px(line.getLatLngs()[1].lat), px(line.getLatLngs()[1].lng)], [0, 0.5], 'halfway along the segment');
  assert.deepEqual(MB.commits, ['edit'], 'as one step');
  assert.deepEqual(kinds(MB), ['vertex', 'vertex', 'vertex', 'midpoint', 'midpoint'], 'and the handles are out again');

  // the second click of a double-click lands on the vertex that first click made, which adds nothing
  const vertex = markOf(MB, 'vertex', 1);
  vertex.el.dispatch('click', {});
  assert.equal(line.getLatLngs().length, 3, 'still the three');
  assert.deepEqual(MB.commits, ['edit']);

  // a finger: the same, through its own tap
  MB.commits.length = 0;
  const mid = markOf(MB, 'midpoint', 1);
  mid.el.dispatch('pointerdown', press({ clientX: 75, clientY: 0, pointerType: 'touch', target: mid.el }));
  app.win.fire('pointerup', up(75, 0));
  mid.el.dispatch('click', {});
  assert.equal(line.getLatLngs().length, 4, 'the tap made its point too');
  assert.deepEqual(MB.commits, ['edit']);

  // and the click a drag leaves behind makes nothing: the drag made its point already
  MB.commits.length = 0;
  const before = line.getLatLngs().length;
  const drag = markOf(MB, 'midpoint', 0);
  dragMark(app, drag, [20, 40]);
  assert.equal(line.getLatLngs().length, before + 1, 'one point for the drag');
  drag.el.dispatch('click', {});
  assert.equal(line.getLatLngs().length, before + 1, 'and none for the click after it');
  assert.deepEqual(MB.commits, ['edit'], 'one step for the whole gesture');
});

test('Ctrl and a click on a midpoint makes no point, whatever was pressed before it', () => {
  const app = loadHandles();
  const { MB } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1]]));
  MB.featureLayers.l = line;
  MB.edit.handles.attach(line);
  const click = (mark, x, extra) => {
    mark.el.dispatch('pointerdown', press(Object.assign({ clientX: x, clientY: 0, target: mark.el }, extra || {})));
    app.win.fire('pointerup', up(x, 0));
    mark.el.dispatch('click', {});
  };
  click(markOf(MB, 'vertex', 0), 0); // a plain click on a vertex, which does nothing by itself
  for (const extra of [{ ctrlKey: true }, { metaKey: true }]) {
    click(markOf(MB, 'midpoint', 0), 50, extra);
    assert.equal(line.getLatLngs().length, 2, 'the press was the map\'s, and so is its click');
  }
  assert.deepEqual(MB.commits, []);
  click(markOf(MB, 'midpoint', 0), 50);
  assert.equal(line.getLatLngs().length, 3, 'a plain click on it still makes its point');
});

test('the handles go when what they are on is hidden, by its own eye or by its layer\'s', () => {
  const app = loadHandles();
  const { MB } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1], [-1, 1]]));
  MB.featureLayers.l = line;
  MB.edit.handles.attach(line);
  assert.equal(kinds(MB).length, 5);
  // what hiding does, whichever way round it is asked for: the object leaves the map, which is the map telling
  // everything that draws anything of it (js/features.js takes it out of the selection as well)
  MB.map.removeLayer(line);
  line.fire('remove');
  assert.deepEqual(kinds(MB), [], 'nothing of them is left behind');
  assert.equal(MB.edit.handles.attached, null);
  assert.deepEqual(Array.from(MB.map.getPane('mb-edit').children), [], 'and the box they were in is empty');
});

test('a press a handle refuses is left for the map, and one it takes is kept from it', () => {
  // Ctrl, the right button and a second finger turn, pinch and pan the camera, wherever they land: a handle must
  // not swallow them (the engine pans and zooms from mousedown and touchstart, so that is where they are kept).
  const app = loadHandles();
  const { MB } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1]]));
  MB.featureLayers.l = line;
  MB.edit.handles.attach(line);
  const h = markOf(MB, 'vertex', 0);
  const kept = extra => { const e = Object.assign({ type: 'mousedown', button: 0, isPrimary: true, propagationStopped: false }, extra); h.el.dispatch('mousedown', e); return e.propagationStopped; };
  assert.equal(kept({}), true, 'a plain press is the handle\'s');
  assert.equal(kept({ ctrlKey: true }), false, 'Ctrl: the camera turns with it');
  assert.equal(kept({ metaKey: true }), false);
  assert.equal(kept({ button: 2 }), false, 'the right button: the camera again');
  assert.equal(kept({ isPrimary: false }), false, 'a second finger: a pinch');
  const touch = list => { const e = { type: 'touchstart', touches: list, propagationStopped: false }; h.el.dispatch('touchstart', e); return e.propagationStopped; };
  assert.equal(touch([{}]), true, 'one finger on a handle is the handle\'s');
  assert.equal(touch([{}, {}]), false, 'two are a pinch');

  // and a press it refuses starts nothing
  h.el.dispatch('pointerdown', press({ ctrlKey: true, target: h.el }));
  assert.equal(MB.edit.busy(), false);
});

test('Escape with a handle pressed and not yet dragged gives the press up: a midpoint makes no point', () => {
  const app = loadHandles();
  const { MB } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1]]));
  MB.featureLayers.l = line;
  MB.edit.handles.attach(line);
  const mark = markOf(MB, 'midpoint', 0);
  mark.el.dispatch('pointerdown', press({ clientX: 50, clientY: 0, target: mark.el }));
  app.win.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  app.win.fire('pointerup', up(50, 0));
  mark.el.dispatch('click', {});
  assert.equal(line.getLatLngs().length, 2, 'the point is not made');
  assert.deepEqual(MB.commits, [], 'and nothing is saved');
});

test('a handle grabbed while the map is still gliding follows the pointer', () => {
  const app = loadHandles();
  const { MB, map } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1], [-1, 1]]));
  MB.featureLayers.l = line;
  MB.state.snapping = false;
  MB.edit.handles.attach(line);

  map.center = { lat: 0, lng: 0.2 };   // the glide a flick left behind
  map.fire('move');

  const h = markOf(MB, 'vertex', 1);
  const at = map.toScreen(h.getLatLng());
  h.el.dispatch('pointerdown', press({ clientX: at.x, clientY: at.y, target: h.el }));
  app.win.fire('pointermove', move(at.x + 40, at.y + 60));
  const moved = map.toScreen(h.getLatLng());
  assert.ok(Math.abs(moved.x - (at.x + 40)) < 1e-6 && Math.abs(moved.y - (at.y + 60)) < 1e-6, 'and it follows the pointer');
  app.win.fire('pointerup', up(at.x + 40, at.y + 60));
  assert.deepEqual(MB.commits, ['edit']);
});

test('a right-drag that began on a handle turns the map and takes no point away', () => {
  const app = loadHandles();
  const { MB, win, map } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1], [-1, 1]]));
  MB.featureLayers.l = line;
  MB.edit.handles.attach(line);
  const menu = () => ({ preventDefault() {}, stopPropagation() {} });

  // the right button goes down on the handle, the hand travels, and the page raises its menu at the end of it
  map._press = { x: 100, y: 100, far: 40, down: true };      // as js/mapkit/map.js measures the press
  markOf(MB, 'vertex', 1).el.dispatch('contextmenu', menu());
  assert.equal(line.getLatLngs().length, 3, 'nothing is taken away while the button is still down');
  map._press.down = false;
  map._pressEnders.forEach(fn => fn());                      // the button comes up (the facade calls these)
  assert.equal(line.getLatLngs().length, 3, 'and the press that turned the map takes nothing away at all');
  assert.ok(win);

  // a right-click that stayed still still takes the point away
  map._press = { x: 100, y: 100, far: 1, down: false, ended: Date.now() };
  markOf(MB, 'vertex', 1).el.dispatch('contextmenu', menu());
  assert.equal(line.getLatLngs().length, 2, 'the point is gone');
});

test('a right-click takes a point away, and never leaves a line under two points or a shape under three', () => {
  const app = loadHandles();
  const { MB } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1], [-1, 1]]));
  MB.featureLayers.l = line;
  MB.edit.handles.attach(line);

  const menu = { prevented: false, stopped: false, preventDefault() { menu.prevented = true; }, stopPropagation() { menu.stopped = true; } };
  markOf(MB, 'vertex', 1).el.dispatch('contextmenu', menu);
  assert.equal(line.getLatLngs().length, 2, 'the point is gone');
  assert.deepEqual([menu.prevented, menu.stopped], [true, true], 'and the menu is nobody else\'s');
  assert.deepEqual(MB.commits, ['edit']);

  // the two that are left: the line stays as it is, and says why
  MB.commits.length = 0;
  markOf(MB, 'vertex', 0).el.dispatch('contextmenu', Object.assign({}, menu));
  assert.equal(line.getLatLngs().length, 2, 'refused');
  assert.deepEqual(MB.commits, [], 'nothing saved');
  assert.match(MB.toasts.join(' '), /line needs at least 2 points/);

  // a shape keeps three
  const ring = shape('p', 'polygon', [lls([[0, 0], [0, 1], [-1, 1]])]);
  MB.featureLayers.p = ring;
  MB.edit.handles.attach(ring);
  MB.toasts.length = 0;
  markOf(MB, 'vertex', 2).el.dispatch('contextmenu', Object.assign({}, menu));
  assert.equal(ring.getLatLngs()[0].length, 3, 'refused');
  assert.match(MB.toasts.join(' '), /shape needs at least 3 points/);

  // and a midpoint, which stands for no point of the object, takes nothing away
  MB.edit.handles.attach(line);
  markOf(MB, 'midpoint', 0).el.dispatch('contextmenu', Object.assign({}, menu));
  assert.equal(line.getLatLngs().length, 2);
  assert.deepEqual(MB.commits, []);
});

test('a rectangle has its four corners and no midpoints, and a corner drag keeps it a rectangle', () => {
  const app = loadHandles();
  const { MB, map } = app;
  // a rectangle as the map really draws one: 200 x 100 px, turned 30 degrees, written here as its pixels
  const ll = (x, y) => ({ lat: -y / 100, lng: x / 100 });
  const c = Math.cos(Math.PI / 6), sn = Math.sin(Math.PI / 6);
  const corners = [ll(100, 100), ll(100 + 200 * c, 100 + 200 * sn), ll(100 + 200 * c - 100 * sn, 100 + 200 * sn + 100 * c), ll(100 - 100 * sn, 100 + 100 * c)];
  const rect = shape('r', 'rectangle', [corners]);
  MB.featureLayers.r = rect;
  MB.state.snapping = false;
  MB.edit.handles.attach(rect);
  assert.deepEqual(kinds(MB), ['vertex', 'vertex', 'vertex', 'vertex'], 'four corners and nothing between them');

  const square = ring => { // the corner angles, in the pixels the map draws in
    const px = ring.map(ll => map.toScreen(ll));
    return px.map((p, i) => {
      const a = px[(i + 3) % 4].subtract(p), b = px[(i + 1) % 4].subtract(p);
      return Math.abs(a.x * b.x + a.y * b.y) / (Math.sqrt(a.x * a.x + a.y * a.y) * Math.sqrt(b.x * b.x + b.y * b.y));
    });
  };
  const opposite = map.toScreen(corners[0]);
  dragMark(app, markOf(MB, 'vertex', 2), [400, 300]);
  const ring = rect.getLatLngs()[0];
  assert.equal(ring.length, 4);
  square(ring).forEach((c, i) => assert.ok(c < 1e-9, 'corner ' + i + ' is still a right angle (' + c + ')'));
  assert.deepEqual([px(ring[0].lat), px(ring[0].lng)], [px(corners[0].lat), px(corners[0].lng)], 'the corner across from it stayed put');
  const moved = map.toScreen(ring[2]);
  assert.ok(Math.abs(moved.x - 400) < 1e-6 && Math.abs(moved.y - 300) < 1e-6, 'and the one grabbed is under the pointer');
  assert.deepEqual(MB.commits, ['edit']);
  assert.deepEqual(kinds(MB), ['vertex', 'vertex', 'vertex', 'vertex'], 'the handles are out again');
  assert.ok(Math.abs(map.toScreen(MB.edit.handles.marks[2].getLatLng()).x - 400) < 1e-6, 'where the corners are now');

  // a right-click takes no corner away: a rectangle has four of them
  markOf(MB, 'vertex', 1).el.dispatch('contextmenu', { preventDefault() {}, stopPropagation() {} });
  assert.equal(rect.getLatLngs()[0].length, 4);
  assert.match(MB.toasts.join(' '), /four corners/);
  // (the opposite corner was read from the rectangle as it was at the grab, so a drag never drifts)
  assert.deepEqual([px(map.toScreen(ring[0]).x), px(map.toScreen(ring[0]).y)], [px(opposite.x), px(opposite.y)]);
});

test('a circle is edited by its center and by the knob on its east edge', () => {
  const app = loadHandles();
  const { MB } = app;
  const circle = {
    mb: { id: 'c', type: 'circle', style: {} }, _ll: app.kit.latLng(0, 1), _r: 1000,
    getLatLng() { return circle._ll; },
    setLatLng(ll) { circle._ll = app.kit.latLng(ll.lat, ll.lng); return circle; },
    getRadius() { return circle._r; },
    setRadius(r) { circle._r = r; return circle; },
    on() {}, off() {}
  };
  MB.featureLayers.c = circle;
  MB.state.snapping = false;
  MB.edit.handles.attach(circle);
  assert.deepEqual(kinds(MB), ['center', 'radius'], 'two knobs, and no vertices');
  const east = MB.edit.handles.marks[1];
  assert.ok(east.getLatLng().lng > 1, 'the radius knob sits on the east edge');

  // dragged out: how far it was let go from the center is the radius, and it stays on the east edge
  dragMark(app, east, [160, 0]);
  assert.ok(circle.getRadius() > 1000, 'the circle grew');
  assert.deepEqual(MB.commits, ['edit']);
  assert.ok(Math.abs(MB.edit.handles.marks[1].getLatLng().lng - MB.destination(circle.getLatLng(), 90, circle.getRadius()).lng) < 1e-9,
    'the knob is back on the edge, which is where it is grabbed again');

  // the center moves the circle, and the knob goes along
  MB.commits.length = 0;
  const radius = circle.getRadius();
  dragMark(app, MB.edit.handles.marks[0], [300, 200]);
  assert.deepEqual([px(circle.getLatLng().lat), px(circle.getLatLng().lng)], [-2, 3], 'the center is where the pointer left it');
  assert.equal(circle.getRadius(), radius, 'and it is as wide as it was');
  assert.deepEqual(MB.commits, ['edit']);
});

test('an undo during a handle drag ends it where it is, and the handles of an object it took away go', () => {
  const app = loadHandles();
  const { MB } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1], [-1, 1]]));
  MB.featureLayers.l = line;
  MB.state.snapping = false;
  MB.edit.handles.attach(line);

  // the undo is what built the objects afresh, and that is what ends the drag (a step of anyone else's does not)
  MB.featureLayers.l = shape('l', 'line', lls([[0, 0], [0, 1]]));
  dragMark(app, markOf(MB, 'vertex', 1), [140, 60], 'history');
  assert.deepEqual([px(line.getLatLngs()[1].lat), px(line.getLatLngs()[1].lng)], [-0.6, 1.4], 'what it holds is left alone');
  assert.deepEqual(MB.commits, [], 'and nothing is saved on top of the undo');
  MB.emit('history');
  assert.deepEqual(kinds(MB), [], 'so they go');
  assert.equal(MB.edit.handles.attached, null);
});

test('the handles go when the object leaves the map, and a locked object is never reshaped', () => {
  const app = loadHandles();
  const { MB } = app;
  const line = shape('l', 'line', lls([[0, 0], [0, 1]]));
  MB.featureLayers.l = line;
  MB.edit.handles.attach(line);
  assert.equal(kinds(MB).length, 3);
  line.fire('remove'); // its layer was hidden, or a zoom rule took it off
  assert.deepEqual(kinds(MB), []);

  // an object that is off the map gets none in the first place
  line.onMap = false;
  MB.edit.handles.attach(line);
  assert.deepEqual(kinds(MB), []);

  // and a locked one keeps the handles it is read with, but nothing of it moves
  line.onMap = true;
  line.locked = true;
  MB.edit.handles.attach(line);
  const was = JSON.stringify(line.getLatLngs());
  dragMark(app, markOf(MB, 'vertex', 1), [300, 300]);
  assert.equal(JSON.stringify(line.getLatLngs()), was, 'the press is left alone');
  assert.deepEqual(MB.commits, []);
});
