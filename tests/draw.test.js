'use strict';
// Drawing something new (js/edit/draw.js): what each click does, when a shape is finished, and what closes an
// outline. These are rules rather than pictures, so they are checked here and not in a browser - how the preview
// looks, and that a real pointer reaches it, is tests/e2e/draw.spec.js.
//
// The map under it is the same fake as tests/edit.test.js uses, with a projection a reader can do in their head (a
// degree is 100 px), and the real snap search above it (js/edit/core.js), so what a click catches is decided here by
// the code the app runs. Only the drawing itself is faked: the previews record what they were given.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..'); // (GENGIS_ROOT: run the tests against another copy)
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function load() {
  const win = { listeners: {} };
  win.window = win;
  win.addEventListener = () => {};
  win.removeEventListener = () => {};

  const ctx = Object.assign({ Math, Date, JSON, Number, isNaN, Array, Object, String, Set, Error, console, setTimeout, clearTimeout }, win);
  vm.createContext(ctx);
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js']) vm.runInContext(read(f), ctx, { filename: f });
  const kit = ctx.window.MB.kit;

  // What is drawn, faked: each preview records where it was put and whether it is on the map.
  const drawn = [];
  const fake = (kind, places, options) => {
    const l = {
      kind, places, options: options || {}, onMap: false,
      addTo(m) { m.addLayer(this); return this; },
      setLatLngs(v) { this.places = v; return this; },
      setLatLng(v) { this.places = v; return this; },
      setRadius(r) { this.options.radius = r; return this; },
      setStyle(s) { Object.assign(this.options, s); return this; }
    };
    drawn.push(l);
    return l;
  };
  const L = ctx.L = Object.assign({}, kit, {
    polyline: (lls, o) => fake('polyline', lls, o),
    polygon: (lls, o) => fake('polygon', lls, o),
    // a rectangle is built from a box of ground, in the corner order every rectangle of a project is written in
    // (js/mapkit/model.js); a turned one is given its own corners afterwards, with setLatLngs
    rectangle: (b, o) => fake('rectangle', [b.getSouthWest(), b.getNorthWest(), b.getNorthEast(), b.getSouthEast()], o),
    circle: (ll, o) => fake('circle', ll, o),
    circleMarker: (ll, o) => fake('dot', ll, o),
    marker: (ll, o) => fake('marker', ll, o),
    divIcon: o => ({ icon: o })
  });

  // A degree is 100 px, east and north.
  const mapEvents = {};
  const map = {
    on(type, fn) { (mapEvents[type] = mapEvents[type] || []).push(fn); },
    off(type, fn) { const l = mapEvents[type] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
    fire(type, e) { (mapEvents[type] || []).slice().forEach(fn => fn(e)); },
    listening: type => (mapEvents[type] || []).length,
    createPane: () => ({ style: {} }),
    getSize: () => kit.point(800, 600),
    getCenter: () => kit.latLng(0, 0),
    getZoom: () => 14,
    getPitch: () => 0, // (a flat map: what is caught on a tilted one is tests/edit.test.js's)
    toScreen: ll => kit.point(ll.lng * 100, -ll.lat * 100),
    fromScreen: p => kit.latLng(-kit.point(p).y / 100, kit.point(p).x / 100),
    // the map's own projection, which a rectangle's corners are worked out in: this map is flat, so it is the same
    // hundred pixels a degree (what matters is that it is a projection and not the screen)
    project: ll => kit.point(ll.lng * 100, -ll.lat * 100),
    unproject: p => kit.latLng(-kit.point(p).y / 100, kit.point(p).x / 100),
    mouseEventToContainerPoint: e => kit.point(e.clientX, e.clientY),
    addLayer(l) { l.onMap = true; return this; },
    removeLayer(l) { l.onMap = false; return this; },
    hasLayer: l => l.onMap !== false
  };
  let zoomOn = true;
  map.doubleClickZoom = { enabled: () => zoomOn, enable() { zoomOn = true; }, disable() { zoomOn = false; } };

  const MB = ctx.window.MB;
  const bus = {};
  MB.map = map;
  MB.on = (ev, fn) => { (bus[ev] = bus[ev] || []).push(fn); };
  MB.off = (ev, fn) => { const l = bus[ev] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
  const emitted = [];
  MB.emit = (ev, data) => { emitted.push([ev, data]); (bus[ev] || []).slice().forEach(fn => fn(data)); };
  MB.SNAP_PX = 15;
  MB.state = { snapping: true, continueDrawing: true };
  MB.featureLayers = {};
  MB.isLatLng = v => !!v && typeof v.lat === 'number' && typeof v.lng === 'number';
  // How far apart two places are on screen (js/geometry.js works it out from the map's projection; this map's is the
  // one above, and the rule being checked is "within MB.SNAP_PX", not the projection).
  MB.pxDist = (a, b) => map.toScreen(a).distanceTo(map.toScreen(b));
  MB.snap = { shown: null, show(e) { this.shown = e; }, hide() { this.shown = null; MB.edit.snap.last = null; } };
  MB.rectDraw = { mode: 'corner' };                 // which of the rectangle's three modes is in use (js/shapes.js)
  MB.circleRadius = { locked: null, endDraw() {} }; // the radius typed into the label on the map (js/tools.js)

  const made = [];
  MB.tools = {
    afterDrag: false,
    created(type, layer, info) { made.push({ type, layer, info: info || {} }); return layer; },
    drawOptions: () => ({
      pathOptions: { color: '#f00', weight: 3 },
      templineStyle: { color: '#f00', weight: 3 },
      hintlineStyle: { color: '#f00', weight: 1.5, dashArray: '5,5' },
      markerStyle: { icon: { pin: '#f00' } }
    })
  };
  // the app's own rule for a click that may place something, run as the app has it
  const helper = /\n  const placingClick = .*;\n/.exec(read('js/tools.js'));
  assert.ok(helper, 'js/tools.js says which clicks may place something');
  vm.runInContext('window.MB.tools.placingClick = ' + helper[0].trim().replace(/^const placingClick = /, ''),
    ctx, { filename: 'js/tools.js (placingClick)' });

  // the app's own rectangle arithmetic (MB.rectFromCenter, MB.rectFrom3), run as the app runs it
  vm.runInContext(read('js/util.js'), ctx, { filename: 'js/util.js' });
  vm.runInContext(read('js/edit/core.js'), ctx, { filename: 'js/edit/core.js' });
  vm.runInContext(read('js/edit/draw.js'), ctx, { filename: 'js/edit/draw.js' });
  MB.edit.draw.init();
  return { MB, map, kit, drawn, made, emitted, zoom: () => zoomOn };
}

// A click, a move, a press, a release and a double-click of the map's, at a pixel.
const at = (kit, x, y, oe) => ({ containerPoint: kit.point(x, y), latlng: kit.latLng(-y / 100, x / 100), originalEvent: oe || {} });
const click = (g, x, y, oe) => g.map.fire('click', at(g.kit, x, y, oe));
const move = (g, x, y, oe) => g.map.fire('mousemove', at(g.kit, x, y, oe));
const down = (g, x, y, oe) => g.map.fire('mousedown', at(g.kit, x, y, oe));
const up = (g, x, y, oe) => g.map.fire('mouseup', at(g.kit, x, y, oe));
const dbl = (g, x, y) => g.map.fire('dblclick', at(g.kit, x, y));
const tick = () => new Promise(done => setTimeout(done, 0));
// The points of the object that was handed over, as pixels of this map. (Copied into this test's own arrays: what
// the module made is another realm's, which deepEqual compares by its prototype as well as its contents.)
const px = (g, layer) => Array.from(Array.isArray(layer.places) ? layer.places : [layer.places],
  ll => [Math.round(g.map.toScreen(ll).x), Math.round(g.map.toScreen(ll).y)]);

/* ---------------------------------------------------------------- the modes */

test('the Marker tool: one click is the whole object, where the pointer is', () => {
  const g = load();
  g.MB.edit.draw.start('marker');
  click(g, 300, 200);
  assert.equal(g.made.length, 1, 'one object');
  assert.equal(g.made[0].type, 'marker');
  assert.deepEqual(px(g, g.made[0].layer), [[300, 200]], 'where the click was');
  assert.equal(g.MB.edit.draw.pts.length, 0, 'and nothing is left half drawn');
  click(g, 400, 250);
  assert.equal(g.made.length, 2, 'the tool stays in hand: the next click places another');
});

test('the Line tool: clicks add points, the second click of a double-click adds none, and the double-click finishes', () => {
  const g = load();
  g.MB.edit.draw.start('line');
  click(g, 100, 100);
  click(g, 200, 100);
  assert.equal(g.MB.edit.draw.pts.length, 2);
  click(g, 300, 200);
  click(g, 300, 200); // the second click of the double-click, on the point the first one placed: it finishes there
  assert.equal(g.MB.edit.draw.pts.length, 0, 'and places nothing of its own');
  dbl(g, 300, 200);
  assert.equal(g.made.length, 1, 'the double-click that follows finishes nothing a second time');
  assert.equal(g.made[0].type, 'line');
  assert.equal(g.made[0].info.closed, false);
  assert.deepEqual(px(g, g.made[0].layer), [[100, 100], [200, 100], [300, 200]]);
  assert.equal(g.MB.edit.draw.pts.length, 0, 'and the next line starts afresh');
});

test('too few points make nothing at all, and the tool is left as it was', () => {
  const g = load();
  g.MB.edit.draw.start('line');
  click(g, 100, 100);
  dbl(g, 100, 100);
  assert.equal(g.made.length, 0, 'a line of one point is no line');
  assert.equal(g.MB.edit.draw.armed(), true, 'the tool is still in hand');

  g.MB.edit.draw.start('polygon');
  click(g, 100, 100);
  click(g, 200, 100);
  dbl(g, 200, 100);
  assert.equal(g.made.length, 0, 'and a shape of two is no shape');
  assert.equal(g.MB.edit.draw.pts.length, 2, 'what was drawn is still there to go on with');
});

test('the Polygon tool: two clicks and a double-click are its three corners', () => {
  const g = load();
  g.MB.edit.draw.start('polygon');
  click(g, 100, 100);
  click(g, 200, 100);
  click(g, 150, 200);
  dbl(g, 150, 200);
  assert.equal(g.made.length, 1);
  assert.equal(g.made[0].type, 'polygon');
  assert.deepEqual(px(g, g.made[0].layer), [[100, 100], [200, 100], [150, 200]]);
});

/* ---------------------------------------------------------------- closing an outline */

test('from the third point on, the first one is a target of its own: a click there closes the outline', () => {
  const g = load();
  g.MB.edit.draw.start('line');
  click(g, 100, 100);
  click(g, 200, 100);
  move(g, 104, 100); // near the first point, but there is nothing to close yet
  assert.equal(g.MB.snap.shown, null, 'two points: no magnet, and nothing caught');
  click(g, 200, 200);
  move(g, 104, 100);
  assert.ok(g.MB.snap.shown, 'three: the first point pulls the pointer in');
  assert.equal(g.MB.snap.shown.kind, 'close', 'and the indicator says what a click would do');
  click(g, 104, 100);
  assert.equal(g.made.length, 1);
  assert.equal(g.made[0].info.closed, true, 'the line is closed: js/tools.js stores it as a polygon');
  assert.deepEqual(px(g, g.made[0].layer), [[100, 100], [200, 100], [200, 200]],
    'with the three points it was drawn with, and no fourth on top of the first');
});

test('the polygon closes on its own first point too', () => {
  const g = load();
  g.MB.edit.draw.start('polygon');
  click(g, 100, 100);
  click(g, 200, 100);
  click(g, 200, 200);
  click(g, 103, 102);
  assert.equal(g.made.length, 1);
  assert.equal(g.made[0].type, 'polygon');
  assert.deepEqual(px(g, g.made[0].layer), [[100, 100], [200, 100], [200, 200]]);
});

test('the magnet that closes an outline works with snapping switched off', () => {
  const g = load();
  g.MB.state.snapping = false;
  g.MB.edit.draw.start('polygon');
  click(g, 100, 100);
  click(g, 200, 100);
  click(g, 200, 200);
  move(g, 104, 100);
  assert.equal(g.MB.snap.shown && g.MB.snap.shown.kind, 'close', 'the first point still pulls the pointer in');
  click(g, 104, 100);
  assert.equal(g.made.length, 1, 'and the click there still closes the shape');
});

test('a line that ends within a hair of where it began is a closed outline as well, and keeps no point twice', () => {
  // The magnet above closes an outline when a click lands on its first point. This is the older rule behind it, kept
  // from the drawing plugin for a point that reaches the line without a click of its own - so the fourth point here
  // is put there rather than clicked, which is what makes the rule the only thing that can close this line.
  const g = load();
  g.MB.state.snapping = false;
  g.MB.edit.draw.start('line');
  click(g, 100, 100);
  click(g, 200, 100);
  click(g, 200, 200);
  g.MB.edit.draw.pts.push(g.kit.latLng(-1.1, 1.08)); // 13 px from the first point
  dbl(g, 108, 110);
  assert.equal(g.made.length, 1);
  assert.equal(g.made[0].info.closed, true);
  assert.deepEqual(px(g, g.made[0].layer), [[100, 100], [200, 100], [200, 200]], 'the fourth point is dropped');
});

/* ---------------------------------------------------------------- a click on a point already placed */

test('a click on a point of the line being drawn finishes it there, wherever on the line that point is', () => {
  const g = load();
  g.MB.edit.draw.start('line');
  click(g, 100, 100);
  click(g, 200, 100);
  click(g, 300, 200);
  click(g, 303, 203); // on the point just placed, a few pixels off: the second click of a double-click lands here
  assert.equal(g.made.length, 1, 'the line is finished there');
  assert.deepEqual(px(g, g.made[0].layer), [[100, 100], [200, 100], [300, 200]], 'with no point placed twice');

  // and a click on a point in the middle of the line does the same, as every vertex marker did
  g.MB.edit.draw.start('line');
  click(g, 100, 100);
  click(g, 200, 100);
  click(g, 300, 200);
  click(g, 198, 102);
  assert.equal(g.made.length, 2);
  assert.deepEqual(px(g, g.made[1].layer), [[100, 100], [200, 100], [300, 200]]);
});

test('a click on a point of the shape being drawn is swallowed, and on its first point it closes', () => {
  const g = load();
  g.MB.edit.draw.start('polygon');
  click(g, 100, 100);
  click(g, 200, 100);
  click(g, 203, 103); // on the point just placed
  assert.equal(g.made.length, 0, 'nothing is finished: a shape is not a line');
  assert.deepEqual(g.MB.edit.draw.pts.length, 2, 'and no second point lands on the first');
  click(g, 200, 200);
  click(g, 103, 102); // back on the first point
  assert.equal(g.made.length, 1, 'which closes the shape');
  assert.deepEqual(px(g, g.made[0].layer), [[100, 100], [200, 100], [200, 200]]);
});

test('what was caught decides where the click is, and the points already placed are asked after the magnet', () => {
  const g = load();
  const target = { mb: { type: 'line' }, onMap: true, getLatLngs: () => [g.kit.latLng(-1, 5), g.kit.latLng(-1, 6)] };
  g.MB.featureLayers.f1 = target;
  g.MB.edit.draw.start('line');
  click(g, 100, 100);
  click(g, 504, 103); // caught by the other line's end, which is 4 px from where the click landed
  assert.equal(g.MB.edit.draw.pts.length, 2, 'the catch is a point of its own');
  // a click near a point already placed, but caught by something else, goes where the catch is
  click(g, 497, 97);
  assert.equal(g.made.length, 1, 'the catch is where the point already placed is: the line finishes there');
});

/* ---------------------------------------------------------------- the map's own double-click, and Shift */

test('the double-click that finishes a shape gives the map its zoom back only once the engine has had it', async () => {
  const g = load();
  // "Keep drawing tool active" off: the object made puts the tool away, as js/tools.js does
  g.MB.tools.created = (type, layer) => { g.made.push({ type, layer, info: {} }); g.MB.edit.draw.stop(); return layer; };
  g.MB.edit.draw.start('line');
  assert.equal(g.zoom(), false, 'while the tool is in hand the map does not zoom on a double-click');
  click(g, 100, 100);
  click(g, 200, 100);
  dbl(g, 200, 100);
  assert.equal(g.made.length, 1, 'the line is made');
  assert.equal(g.zoom(), false, 'and the map still has no double-click zoom: this very press would use it');
  await tick();
  assert.equal(g.zoom(), false, 'nor in the moment after it, where the second half of a double-click still lands');
  await new Promise(done => setTimeout(done, 500));
  assert.equal(g.zoom(), true, 'once that press can be nobody\'s double-click any more, the map has it back');
});

test('Shift held through the double-click that finishes: the point it owes comes first, and nothing is left over', async () => {
  // With Shift held the engine swallows every click, the finishing double-click's own among them. The point that
  // press owes belongs to the line being drawn, before the double-click finishes it - never to whatever is drawn
  // next, which is where it used to land a moment later.
  const g = load();
  g.MB.edit.draw.start('line');
  click(g, 100, 100);
  click(g, 200, 100);
  down(g, 300, 200, { shiftKey: true });
  up(g, 300, 200, { shiftKey: true });   // the first half of the double-click: its click never comes
  down(g, 300, 200, { shiftKey: true });
  up(g, 300, 200, { shiftKey: true });   // and the second half's
  dbl(g, 300, 200);
  assert.equal(g.made.length, 1, 'the line is finished');
  assert.deepEqual(px(g, g.made[0].layer), [[100, 100], [200, 100], [300, 200]], 'with the point that press owed');
  assert.equal(g.MB.edit.draw.pending, null, 'and nothing is left pending');
  await tick();
  assert.equal(g.MB.edit.draw.pts.length, 0, 'so nothing lands in the next line');
});

test('a Shift press on something the map draws as HTML owes nothing: that press is the object\'s', async () => {
  const g = load();
  g.MB.edit.draw.start('line');
  const onPin = { shiftKey: true, target: { closest: sel => (sel === '.mb-marker-pane' ? {} : null) } };
  down(g, 300, 200, onPin);
  up(g, 300, 200, onPin);
  await tick();
  assert.equal(g.MB.edit.draw.pts.length, 0, 'no point of the line');
});

test('the double-click zoom owed back is handed over to the tool that comes next', async () => {
  const g = load();
  g.MB.tools.created = (type, layer) => { g.made.push({ type, layer, info: {} }); g.MB.edit.draw.stop(); return layer; };
  g.MB.edit.draw.start('line');
  click(g, 100, 100);
  click(g, 200, 100);
  dbl(g, 200, 100);
  assert.equal(g.MB.edit.draw.zoomOwed(), true, 'the map is owed its zoom back');
  assert.equal(g.zoom(), false);
  g.MB.edit.draw.payZoomDebt();
  assert.equal(g.zoom(), true, 'paid where the tools change, before the next one takes what it wants');
  assert.equal(g.MB.edit.draw.zoomOwed(), false);
  await new Promise(done => setTimeout(done, 500));
  assert.equal(g.zoom(), true, 'and the wait that was running gives nothing back twice');

  // js/tools.js pays it between every tool letting go and the next one taking hold
  const tools = read('js/tools.js');
  assert.match(tools, /const zoomOwed = MB\.edit\.draw\.zoomOwed\(\);/);
  assert.match(tools, /MB\.drawDrag\.stop\(\);\s*\n\s*if \(zoomOwed\) MB\.edit\.draw\.payZoomDebt\(\);/);
});

test('every other way out gives the double-click zoom back at once, and the tools that never took it leave it alone', () => {
  const g = load();
  g.MB.edit.draw.start('polygon');
  assert.equal(g.zoom(), false);
  g.MB.edit.draw.stop(); // Escape, another tool, the tool put away
  assert.equal(g.zoom(), true, 'given back on the spot');
  // a marker is not finished by a double-click, so the map keeps its zoom while that tool is in hand
  g.MB.edit.draw.start('marker');
  assert.equal(g.zoom(), true);
  g.MB.edit.draw.stop();
  assert.equal(g.zoom(), true);
});

test('Shift and a click place a point, while Shift and a drag are left to the map', async () => {
  const g = load();
  g.MB.edit.draw.start('line');
  // the engine takes a Shift press for its box zoom and swallows the click that ends it: nothing arrives
  down(g, 300, 200, { shiftKey: true });
  up(g, 300, 200, { shiftKey: true });
  assert.equal(g.MB.edit.draw.pts.length, 0, 'nothing is placed before the click it is waiting for could have come');
  await tick();
  assert.equal(g.MB.edit.draw.pts.length, 1, 'the click never came, so the press was it');
  assert.deepEqual([Math.round(g.map.toScreen(g.MB.edit.draw.pts[0]).x)], [300]);

  // a press that travelled is a box zoom, and places nothing
  down(g, 100, 100, { shiftKey: true });
  up(g, 400, 300, { shiftKey: true });
  await tick();
  assert.equal(g.MB.edit.draw.pts.length, 1, 'the drag is the map\'s own');

  // and a click that did arrive is not placed twice
  down(g, 500, 400, { shiftKey: true });
  up(g, 500, 400, { shiftKey: true });
  click(g, 500, 400, { shiftKey: true });
  await tick();
  assert.equal(g.MB.edit.draw.pts.length, 2, 'one point, not two');
});

/* ---------------------------------------------------------------- the rectangle's three modes */

test('Shift with the right or the middle button places nothing; a finger and a pen are the first button', async () => {
  for (const mode of ['line', 'marker']) {
    const g = load();
    g.MB.edit.draw.start(mode);
    const placed = () => (mode === 'marker' ? g.made.length : g.MB.edit.draw.pts.length);
    for (const button of [1, 2]) {
      down(g, 300, 200, { shiftKey: true, button });
      up(g, 300, 200, { shiftKey: true, button });
      await tick();
      assert.equal(placed(), 0, mode + ': button ' + button + ' is no press of a tool\'s');
    }
    // the other button let go in the middle of a press leaves that press alone
    down(g, 300, 200, { shiftKey: true, button: 0 });
    up(g, 300, 200, { shiftKey: true, button: 2 });
    up(g, 300, 200, { shiftKey: true, button: 0 });
    await tick();
    assert.equal(placed(), 1, mode + ': the first button places as it did');
    down(g, 500, 400, { shiftKey: true, button: 0, pointerType: 'pen' });
    up(g, 500, 400, { shiftKey: true, button: 0, pointerType: 'pen' });
    await tick();
    assert.equal(placed(), 2, mode + ': and so does a pen');
  }
});

test('the Diagonal mode: two opposite corners, and a corner that caught something keeps that catch', () => {
  const g = load();
  const target = { mb: { type: 'line' }, onMap: true, getLatLngs: () => [g.kit.latLng(-3, 4), g.kit.latLng(-3, 5)] };
  g.MB.featureLayers.f1 = target;
  g.MB.edit.draw.start('rectangle');
  click(g, 100, 100);
  click(g, 403, 297); // 5 px from the line's own end at (400, 300)
  assert.equal(g.made.length, 1);
  assert.equal(g.made[0].type, 'rectangle');
  const box = px(g, g.made[0].layer);
  assert.equal(box.length, 4, 'four corners');
  assert.deepEqual(box.map(c => c.join()).sort(), ['100,100', '100,300', '400,100', '400,300'].sort(),
    'the box of the two places, with the second one the catch itself');
  const ring = Array.from(g.made[0].layer.places, ll => [ll.lat, ll.lng]);
  assert.ok(ring.some(c => c[0] === -3 && c[1] === 4), 'the caught end\'s own numbers, with no projection in between');
});

test('the Center mode draws around its first point, and 3 Points draws on the side it was given', () => {
  const g = load();
  g.MB.rectDraw.mode = 'center';
  g.MB.edit.draw.start('rectangle');
  click(g, 300, 300);
  click(g, 360, 350);
  assert.equal(g.made.length, 1);
  const box = px(g, g.made[0].layer);
  const xs = box.map(c => c[0]), ys = box.map(c => c[1]);
  assert.deepEqual([Math.min(...xs), Math.max(...xs)], [240, 360], 'as far either side of the center as the corner');
  assert.deepEqual([Math.min(...ys), Math.max(...ys)], [250, 350]);

  // three points: a side, then the depth. The first two points are corners of what comes out.
  g.MB.rectDraw.mode = 'three';
  g.MB.edit.draw.start('rectangle');
  click(g, 100, 100);
  click(g, 200, 100);
  assert.equal(g.made.length, 1, 'the side alone makes nothing');
  click(g, 200, 160);
  assert.equal(g.made.length, 2);
  const ring = px(g, g.made[1].layer).map(c => c.join());
  assert.ok(ring.includes('100,100') && ring.includes('200,100'), 'the side it was drawn on');
  assert.ok(ring.includes('100,160') && ring.includes('200,160'), 'and the depth the third point gave it');
});

test('a rectangle too small to be meant is not drawn, and neither is a side of no length', () => {
  const g = load();
  g.MB.edit.draw.start('rectangle');
  click(g, 100, 100);
  click(g, 101, 101); // the second click of a double-click, or a stray one
  assert.equal(g.made.length, 0, 'nothing is drawn');
  assert.equal(g.MB.edit.draw.pts.length, 1, 'and the corner that was placed is still there to go on with');

  g.MB.rectDraw.mode = 'three';
  g.MB.edit.draw.start('rectangle');
  click(g, 100, 100);
  click(g, 101, 100);
  assert.equal(g.MB.edit.draw.pts.length, 1, 'a side of no length is no side');
});

/* ---------------------------------------------------------------- the circle */

test('the Circle tool: the center, then the edge', () => {
  const g = load();
  g.MB.edit.draw.start('circle');
  click(g, 300, 300);
  assert.equal(g.made.length, 0, 'the center alone is no circle');
  move(g, 400, 300);
  click(g, 400, 300);
  assert.equal(g.made.length, 1);
  assert.equal(g.made[0].type, 'circle');
  assert.deepEqual(px(g, g.made[0].layer), [[300, 300]], 'around the center it was given');
  const r = g.made[0].layer.options.radius;
  assert.ok(r > 0, 'and as wide as the pointer was taken out');
  assert.equal(Math.round(r), Math.round(g.kit.latLng(-3, 3).distanceTo(g.kit.latLng(-3, 4))), 'to the meter');
});

test('a radius typed into the label makes the first click the whole circle', () => {
  const g = load();
  g.MB.circleRadius.locked = 500;
  g.MB.edit.draw.start('circle');
  click(g, 300, 300);
  assert.equal(g.made.length, 1, 'one click is the whole circle');
  assert.equal(g.made[0].layer.options.radius, 500, 'of exactly the radius that was typed');
  assert.equal(g.MB.edit.draw.pts.length, 0, 'and nothing is left half drawn');
  // and the mode reads the label as it stands, so a radius cleared mid-draw is not used
  g.MB.circleRadius.locked = null;
  click(g, 100, 100);
  assert.equal(g.made.length, 1, 'the center alone again');
  assert.equal(g.MB.edit.draw.pts.length, 1);
});

test('Enter in the radius box finishes the circle that is being drawn, and nothing else', () => {
  // js/tools.js asks the mode, rather than keeping a circle of its own: MB.circleRadius.finish()
  const g = load();
  g.MB.edit.draw.start('circle');
  assert.equal(g.MB.edit.draw.finish(), false, 'no center placed: there is nothing to finish');
  click(g, 300, 300);
  assert.equal(g.MB.edit.draw.finish(), false, 'the pointer still on the center: no radius, so no circle');
  move(g, 380, 300);
  assert.equal(g.MB.edit.draw.finish(), true);
  assert.equal(g.made.length, 1, 'as wide as the pointer had been taken out');
  assert.ok(g.made[0].layer.options.radius > 0);
});

/* ---------------------------------------------------------------- a text is placed here, written in elsewhere */

test('the Text tool places an empty box and asks it for the keyboard, and catches nothing on the way', () => {
  const g = load();
  const target = { mb: { type: 'line' }, onMap: true, getLatLngs: () => [g.kit.latLng(-1, 5), g.kit.latLng(-1, 6)] };
  g.MB.featureLayers.f1 = target;
  // the box the editor will give a text (js/edit/text.js): until it is there the one js/mapkit/html.js makes is
  // read-only, which is why the Text tool is still switched off (js/mapkit/pending.js)
  const asked = [];
  g.MB.tools.created = (type, layer) => {
    layer.pm = { enable() { asked.push('enable'); }, focus() { asked.push('focus'); } };
    g.made.push({ type, layer, info: {} });
    return layer;
  };
  g.MB.edit.draw.start('text');
  click(g, 504, 103); // 5 px from the other line's end: a text is placed where the pointer is, catch or no catch
  assert.equal(g.made.length, 1);
  assert.equal(g.made[0].type, 'text');
  assert.equal(g.made[0].layer.options.textMarker, true, 'a marker whose element is the box its words go in');
  assert.equal(g.made[0].layer.options.text, '');
  assert.deepEqual(px(g, g.made[0].layer), [[504, 103]], 'where the pointer was, with nothing caught');
  assert.equal(g.MB.snap.shown, null, 'and nothing was announced as caught either');
  assert.deepEqual(asked, ['enable', 'focus'], 'the box is opened and given the keyboard');
});

test('the Text tool places nothing while its layer is hidden', () => {
  const g = load();
  g.MB.tools.textWaits = true; // js/tools.js: a box on a hidden layer could never be typed in
  g.MB.edit.draw.start('text');
  click(g, 300, 200);
  assert.equal(g.made.length, 0);
});

/* ---------------------------------------------------------------- what a click may do */

test('a click with Ctrl or Meta held places nothing: that press turns the camera', () => {
  for (const held of [{ ctrlKey: true }, { metaKey: true }]) {
    const g = load();
    g.MB.edit.draw.start('marker');
    click(g, 300, 200, held);
    assert.equal(g.made.length, 0, JSON.stringify(held));
    g.MB.edit.draw.start('line');
    click(g, 100, 100, held);
    assert.equal(g.MB.edit.draw.pts.length, 0, 'and it adds no point either');
  }
});

test('the click a drag leaves behind places nothing, and the one after it does', () => {
  const g = load();
  g.MB.edit.draw.start('marker');
  g.MB.tools.afterDrag = true;
  click(g, 300, 200);
  assert.equal(g.made.length, 0, 'the click that ended the drag is nobody\'s');
  g.MB.tools.afterDrag = false; // (the next press clears it: js/edit/core.js)
  click(g, 300, 200);
  assert.equal(g.made.length, 1, 'and the next real click places');
});

test('the point placed is the one that was caught, to the number', () => {
  const g = load();
  const target = { mb: { type: 'line' }, onMap: true, getLatLngs: () => [g.kit.latLng(-1, 5), g.kit.latLng(-1, 6)] };
  g.MB.featureLayers.f1 = target;
  g.MB.edit.draw.start('line');
  click(g, 100, 100);
  click(g, 504, 103); // 5 px from the line's first end
  const caught = g.MB.edit.draw.pts[1];
  assert.equal(caught.lat, -1, 'the catch is the other line\'s own numbers');
  assert.equal(caught.lng, 5);
  assert.equal(g.MB.snap.shown.kind, 'endpoint', 'and the indicator says what it was');
});

/* ---------------------------------------------------------------- arming and putting away */

test('the tool put away takes its preview with it and gives the map its double-click zoom back', () => {
  const g = load();
  g.MB.edit.draw.start('line');
  assert.equal(g.zoom(), false, 'a double-click finishes the shape while the tool is armed');
  click(g, 100, 100);
  click(g, 200, 100);
  move(g, 300, 150);
  assert.ok(g.drawn.some(l => l.onMap), 'the preview is on the map');
  g.MB.edit.draw.stop();
  assert.equal(g.drawn.filter(l => l.onMap).length, 0, 'and all of it goes with the tool');
  assert.equal(g.zoom(), true, 'the map has its double-click zoom back');
  assert.equal(g.MB.edit.draw.armed(), false);
  assert.equal(g.map.listening('click'), 0, 'and it is listening to nothing');
  assert.equal(g.map.listening('mousemove'), 0);
  assert.equal(g.map.listening('dblclick'), 0);
  assert.equal(g.MB.snap.shown, null, 'whatever was caught is let go');
});

test('a mode this build has not got arms nothing at all', () => {
  const g = load();
  assert.equal(g.MB.edit.draw.start('nonsense'), false);
  assert.equal(g.MB.edit.draw.armed(), false);
  click(g, 100, 100);
  assert.equal(g.made.length, 0, 'a click draws nothing');
});

test('the cursor is only put on the map once the pointer has crossed it', () => {
  const g = load();
  g.MB.edit.draw.start('marker');
  assert.equal(g.drawn.filter(l => l.kind === 'marker' && l.onMap).length, 0, 'a tool armed with the pointer away leaves nothing');
  move(g, 300, 200);
  const cursor = g.drawn.filter(l => l.kind === 'marker' && l.onMap);
  assert.equal(cursor.length, 1, 'the pointer over the map: the point the next click would place');
  assert.equal(cursor[0].options.icon.icon.className, 'mb-draw-cursor');
  assert.equal(cursor[0].options.interactive, false, 'and nothing of the preview can be clicked');
});
