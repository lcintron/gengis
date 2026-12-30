'use strict';
// The annotation tool's press rule (js/ink.js): what starts a stroke and what is left to the map.
//
// A stylus writes, and so does the mouse with Shift held; a finger and the plain mouse move the map. On top of that,
// a press with Ctrl or Meta held belongs to the map in every tool (it is how the map is turned), so the annotation
// tool must not take it, prevent it or stop it - the press has to reach the engine untouched.
//
// The module is loaded into a sandbox with the few things it asks of the page and the map: no browser. What a stroke
// then becomes, and the eraser, are browser cases (tests/e2e/ink.spec.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// An element that remembers its listeners, as the tool's own wiring uses one.
function el(id) {
  const node = {
    id, className: '', style: {}, children: [], handlers: {},
    classList: { classes: new Set(), add(c) { this.classes.add(c); }, remove(c) { this.classes.delete(c); }, contains(c) { return this.classes.has(c); } },
    setAttribute() {}, appendChild(c) { node.children.push(c); return c; },
    addEventListener(t, fn) { (node.handlers[t] = node.handlers[t] || []).push(fn); },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    fire(t, e) { (node.handlers[t] || []).forEach(fn => fn(e)); return e; }
  };
  return node;
}

// The tool, started, with the map and the page it reads. Returns what a test asks about afterwards.
function loadInk() {
  const wrap = el('mapwrap'), map = el('map');
  const added = [];
  const held = { dragging: true, touchZoom: true, doubleClickZoom: true };
  const handler = name => ({ enabled: () => held[name], disable() { held[name] = false; }, enable() { held[name] = true; } });
  const kit = {
    point: (x, y) => ({ x, y, add(p) { return kit.point(this.x + p.x, this.y + p.y); }, distanceTo(p) { return Math.hypot(this.x - p.x, this.y - p.y); } }),
    polyline: (lls, o) => ({ lls, options: o, addTo(m) { added.push(this); return this; }, setLatLngs(v) { this.lls = v; return this; } }),
    LineUtil: { simplify: pts => pts }
  };
  const MB = {
    kit, settings: {}, state: { layers: [] }, saveSettings() {},
    escapeHtml: s => String(s),
    pathStyle: st => ({ color: st.color, weight: st.weight, opacity: st.opacity }),
    containerPointToLatLng: p => p,
    toast() {}, commit() {}, restoreFeature: () => null, isFeatureLocked: () => false,
    featureLayers: {}, on() {}, emit() {}, batch(fn) { fn(); }
  };
  MB.map = {
    getContainer: () => map, on() {}, removeLayer() {}, hasLayer: () => true,
    containerPointToLatLng: p => p, latLngToContainerPoint: p => p,
    dragging: handler('dragging'), touchZoom: handler('touchZoom'), doubleClickZoom: handler('doubleClickZoom')
  };
  MB.createLayer = (name) => ({ id: 'ink', name, visible: true });
  MB.setLayerVisible = () => {};
  const doc = {
    getElementById: id => (id === 'mapwrap' ? wrap : id === 'map' ? map : null),
    createElement: () => el(''), addEventListener() {}, hidden: false
  };
  const ctx = { MB, document: doc, console, Math, Date, setTimeout, clearTimeout, requestAnimationFrame: () => 0, cancelAnimationFrame() {} };
  ctx.window = ctx;
  // the window itself listens too: a mark given up is settled wherever its pointer is let go
  const winListeners = {};
  ctx.addEventListener = (type, fn) => { (winListeners[type] = winListeners[type] || []).push(fn); };
  ctx.removeEventListener = () => {};
  const win = { fire: (type, e) => { (winListeners[type] || []).slice().forEach(fn => fn(e)); return e; } };
  vm.createContext(ctx);
  vm.runInContext(read('js/ink.js'), ctx, { filename: 'js/ink.js' });
  ctx.MB.ink.init();
  ctx.MB.ink.start();
  return { MB: ctx.MB, ink: ctx.MB.ink, wrap, win, map, added, held };
}

// A press on the map, as the browser sends one.
function event(map, over) {
  const e = Object.assign({
    pointerType: 'mouse', shiftKey: false, ctrlKey: false, metaKey: false, button: 0, buttons: 1,
    pointerId: 1, isPrimary: true, clientX: 300, clientY: 200,
    target: { closest: sel => (sel === '#map' ? map : null), setPointerCapture() {} },
    prevented: false, stopped: false,
    preventDefault() { e.prevented = true; }, stopPropagation() { e.stopped = true; }
  }, over || {});
  return e;
}
const press = (wrap, map, over) => wrap.fire('pointerdown', event(map, over));
// A release, as the browser delivers one: the window hears it first (the capture phase), then the map's own box.
function lift(c, over) {
  const e = event(c.map, Object.assign({ buttons: 0 }, over));
  c.win.fire('pointerup', e);
  c.wrap.fire('pointerup', e);
  return e;
}
const sleep = ms => new Promise(done => setTimeout(done, ms));

test('the stylus writes, and so does the mouse with Shift held', () => {
  for (const over of [{ pointerType: 'pen' }, { pointerType: 'mouse', shiftKey: true }]) {
    const c = loadInk();
    const e = press(c.wrap, c.map, over);
    assert.ok(c.ink.stroke, over.pointerType + ': the stroke is begun');
    assert.equal(c.added.length, 1, 'with its preview on the map');
    assert.equal(e.prevented, true, 'and the press is the tool\'s own: the map neither pans nor zooms from it');
    assert.equal(e.stopped, true);
    assert.deepEqual(c.held, { dragging: false, touchZoom: false, doubleClickZoom: false },
      'the map is held still while it is written on, and the mark after this one is no double-click either');
  }
});

test('a finger and the plain mouse are left to the map', () => {
  for (const over of [{ pointerType: 'touch' }, { pointerType: 'mouse' }, { pointerType: 'mouse', shiftKey: true, button: 2, buttons: 2 }]) {
    const c = loadInk();
    const e = press(c.wrap, c.map, over);
    assert.equal(c.ink.stroke, null, JSON.stringify(over) + ': nothing is written');
    assert.equal(c.added.length, 0);
    assert.equal(e.prevented, false, 'and the press reaches the map untouched');
    assert.equal(e.stopped, false);
  }
});

test('Ctrl or Meta held turns the map: the annotation tool takes no such press', () => {
  // The rule every pointer path of the editor keeps (MB.edit.canStart): a press with Ctrl or Meta is the map's own,
  // in every tool. Held with Shift, or with a stylus, it would otherwise have been a stroke.
  for (const over of [{ pointerType: 'mouse', shiftKey: true, ctrlKey: true }, { pointerType: 'mouse', shiftKey: true, metaKey: true },
    { pointerType: 'pen', ctrlKey: true }, { pointerType: 'pen', metaKey: true }]) {
    const c = loadInk();
    const e = press(c.wrap, c.map, over);
    assert.equal(c.ink.stroke, null, JSON.stringify(over) + ': nothing is written');
    assert.equal(c.added.length, 0, 'and nothing is drawn');
    assert.equal(e.prevented, false, 'the press is not prevented: the engine turns the map with it');
    assert.equal(e.stopped, false, 'nor stopped');
    assert.deepEqual(c.held, { dragging: true, touchZoom: true, doubleClickZoom: true }, 'and the map keeps its own handlers');
  }
});

/* ---------------------------------------------------------------- two marks are not a double-click
 * A mark and the one after it reach the map as a double-click (and, where a stylus arrives as touches, as a double
 * tap), which the map zooms on. The zoom is the map's own handler, so it is held off around a mark - and it has to
 * come back every time, and only if it was on to begin with. */

test('a mark holds the map\'s double-click zoom off, and gives it back a moment after the last one', async () => {
  const c = loadInk();
  press(c.wrap, c.map, { pointerType: 'pen' });
  assert.equal(c.held.doubleClickZoom, false, 'while the mark is being made');
  lift(c, { pointerType: 'pen' });
  assert.equal(c.held.doubleClickZoom, false, 'and after it: the next mark is still this tool\'s');
  // a second mark in the window starts the wait again
  press(c.wrap, c.map, { pointerType: 'pen' });
  lift(c, { pointerType: 'pen' });
  assert.equal(c.held.doubleClickZoom, false);
  await sleep(c.ink.DBL_MS + 120);
  assert.equal(c.held.doubleClickZoom, true, 'and the map has it back once the window is over');
});

test('the double-click zoom comes back at once for a press of somebody else\'s, and when the tool is put away', async () => {
  // a plain mouse press is not a mark: whoever made it may be about to double-click, and that must still zoom
  const c = loadInk();
  press(c.wrap, c.map, { pointerType: 'pen' });
  lift(c, { pointerType: 'pen' });
  assert.equal(c.held.doubleClickZoom, false);
  press(c.wrap, c.map, {}); // the plain mouse, no Shift
  assert.equal(c.held.doubleClickZoom, true, 'given back without waiting');

  // and the tool switched off while a mark is still inside the window
  const d = loadInk();
  press(d.wrap, d.map, { pointerType: 'pen' });
  lift(d, { pointerType: 'pen' });
  assert.equal(d.held.doubleClickZoom, false);
  d.ink.stop();
  assert.equal(d.held.doubleClickZoom, true, 'the tool is gone: the map has its zoom back this instant');
  await sleep(d.ink.DBL_MS + 120);
  assert.equal(d.held.doubleClickZoom, true, 'and the wait that was running puts nothing back twice');
});

test('a mark the layer refuses is still a mark, however long it is held, and is over when it is let go', async () => {
  const c = loadInk();
  c.MB.state.layers = [{ id: 'ink', name: 'Annotations', visible: true, locked: true }];
  press(c.wrap, c.map, { pointerType: 'pen' });
  assert.equal(c.ink.stroke, null, 'the locked layer takes nothing');
  assert.equal(c.held.doubleClickZoom, false, 'and the map still cannot zoom from the one after it');
  await sleep(c.ink.DBL_MS + 120); // the button held far longer than any double-click window
  assert.equal(c.held.doubleClickZoom, false, 'held, it is not over, so nothing is given back yet');
  lift(c, { pointerType: 'pen' });
  assert.equal(c.held.doubleClickZoom, false, 'let go: the mark after it is still this tool\'s');
  await sleep(c.ink.DBL_MS + 120);
  assert.equal(c.held.doubleClickZoom, true, 'and the wait runs from the release, as it does for a mark that wrote');
});

test('the click that ends a mark is swallowed once, however late it comes, and the next click is the new tool\'s', async () => {
  const c = loadInk();
  press(c.wrap, c.map, { pointerType: 'pen' });
  assert.ok(c.ink.stroke, 'a mark is being made');
  c.ink.stop(); // another tool chosen from the keyboard, with the stylus still down
  await sleep(600); // and the button held for a good while after that
  assert.equal(c.wrap.fire('click', event(c.map)).stopped, false, 'nothing is swallowed before the release');
  lift(c, { pointerType: 'pen' });
  const swallowed = c.wrap.fire('click', event(c.map));
  assert.equal(swallowed.stopped, true, 'the release\'s click is the given-up mark\'s, not the new tool\'s first point');
  assert.equal(swallowed.prevented, true);
  const next = c.wrap.fire('click', event(c.map));
  assert.equal(next.stopped, false, 'and the next click is the new tool\'s own');
  assert.equal(next.prevented, false);
});

test('a release that never comes leaves nothing waiting: the next press, or the window losing the keyboard, settles it', async () => {
  // A pointer can be lost without a release of its own (the window goes away with the button down, a pointer the
  // browser stops reporting). Nothing of this tool may be left armed or switched off because of it.
  const c = loadInk();
  press(c.wrap, c.map, { pointerType: 'pen' });
  c.ink.stop();
  assert.equal(c.ink.waiting, 1, 'the mark is waiting for a release');
  c.win.fire('blur', {});
  assert.equal(c.ink.waiting, null, 'the window lost the keyboard: the mark is over');
  assert.ok(!c.ink.swallow, 'and no click is swallowed, because none is coming');
  await sleep(c.ink.DBL_MS + 120);
  assert.equal(c.held.doubleClickZoom, true, 'the map has its double-click zoom back');

  // a second finger's release is not the first one's, and a fresh press settles whatever was still waiting
  const d = loadInk();
  press(d.wrap, d.map, { pointerType: 'pen' });
  d.ink.stop();
  lift(d, { pointerType: 'pen', pointerId: 2 });
  assert.equal(d.ink.waiting, 1, 'another pointer being let go settles nothing');
  press(d.wrap, d.map, { pointerType: 'pen', pointerId: 3 });
  assert.equal(d.ink.waiting, null, 'but a press that comes before it does');
});

test('a double-click zoom that was already off is never switched on by the annotation tool', async () => {
  const c = loadInk();
  c.MB.map.doubleClickZoom.disable(); // another tool, or a setting, had it off before the pen touched the glass
  press(c.wrap, c.map, { pointerType: 'pen' });
  lift(c, { pointerType: 'pen' });
  await sleep(c.ink.DBL_MS + 120);
  assert.equal(c.held.doubleClickZoom, false, 'it is left as it was found');
  c.ink.stop();
  assert.equal(c.held.doubleClickZoom, false);
});

test('what the eraser leaves of a stroke is a new object, not the TAK event the stroke was sent as', () => {
  // Two objects under one TAK uid would send and remove each other on every device (js/cot.js, js/tak.js), so each
  // piece the eraser leaves behind is an object of its own.
  const c = loadInk(), made = [];
  const pt = (x, y) => c.MB.kit.point(x, y);
  c.MB.map.getBearing = () => 0;
  c.MB.map.getPitch = () => 0;
  const stroke = {
    mb: { id: 'ink1', layerId: 'ink', type: 'ink', style: { color: '#ff0000', weight: 3 }, tak: { uid: 'GenGIS-P1-ink1', type: 'u-d-f' } },
    getLatLngs: () => [pt(100, 200), pt(400, 200)],
    getBounds: () => ({ getNorthWest: () => pt(100, 200), getSouthEast: () => pt(400, 200) })
  };
  c.MB.featureLayers.ink1 = stroke;
  c.MB.serializeFeature = f => Object.assign({ id: f.mb.id, type: f.mb.type, style: f.mb.style, latlngs: [[100, 200], [400, 200]] }, f.mb.tak ? { tak: f.mb.tak } : {});
  c.MB.removeFeature = id => { delete c.MB.featureLayers[id]; };
  c.MB.restoreFeature = d => { made.push(d); const l = { mb: { id: 'piece' + made.length } }; c.MB.featureLayers[l.mb.id] = l; return l; };
  c.MB.applyZOrderSoon = () => {};

  // the eraser passed over the middle of it: what is left is the two ends
  c.ink.eraseAlong({ todo: [pt(250, 200)], last: pt(250, 200), r: 10, changed: false });
  assert.equal(made.length, 2, 'the stroke was cut in two');
  for (const d of made) {
    assert.equal(d.tak, undefined, 'a piece carries no TAK uid of the stroke it came from');
    assert.equal(d.id, undefined, 'and is a new object, as every copy is');
  }
  assert.deepEqual(stroke.mb.tak, { uid: 'GenGIS-P1-ink1', type: 'u-d-f' }, 'the stroke itself was left as it was');
});

test('the eraser\'s ring follows the stylus, and not a pointer the map is being turned with', () => {
  const c = loadInk();
  c.MB.settings.ink = { tip: 'eraser' };
  let shown = 0;
  c.ink.showCursor = () => { shown++; };
  const hover = over => c.wrap.fire('pointermove', Object.assign({
    pointerType: 'pen', ctrlKey: false, metaKey: false, pointerId: 1, isPrimary: true, clientX: 300, clientY: 200,
    target: { closest: sel => (sel === '#map' ? c.map : null) }, preventDefault() {}, stopPropagation() {}
  }, over));

  hover({});
  assert.equal(shown, 1, 'the stylus hovering shows what the eraser would wipe');
  hover({ ctrlKey: true });
  hover({ metaKey: true });
  assert.equal(shown, 1, 'with Ctrl or Meta held nothing of the tool follows the pointer');
});
