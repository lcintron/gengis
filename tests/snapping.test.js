'use strict';
// "Snap to other shapes" (MB.state.snapping) reaching everything that snaps: the armed drawing tool, the object
// whose handles are out, and the Move tool.
//
// The setting is never copied anywhere. Every search for a catch reads it as it is (js/edit/core.js, which
// tests/edit.test.js drives), so a tick or an untick needs nothing pushed at a tool or at an object - only the
// indicator taken down, the catch under the pointer looked for again, and the handles of the object in hand put out
// where its points are now. What is checked here is that js/tools.js does exactly that and keeps no copy of its own.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..'); // (GENGIS_ROOT: run the tests against another copy of the code)
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// An object of the project as the editing still holds one: a test watches whether anything is pushed at it.
function fakeLayer(type) {
  const l = { mb: { id: 'f1', type }, pm: { options: {}, sets: [] } };
  l.pm.setOptions = o => { l.pm.sets.push(Object.assign({}, o)); Object.assign(l.pm.options, o); };
  return l;
}

// MB.tools' own snapping methods, run over stubs for everything else they touch (the style of tests/shapes.test.js).
function loadTools() {
  const src = read('js/tools.js');
  // (applySnapping is asked for by the tests that need it, so the ones that only draw fail on their own grounds)
  const grab = (name, optional) => {
    const m = new RegExp('\\n    ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n    \\},').exec(src);
    assert.ok(m || optional, 'js/tools.js has ' + name);
    return m ? m[0] : '';
  };
  const out = { refreshed: [], hidden: 0, fired: [] };
  // The drawing modes (js/edit/draw.js), as far as the tool switching reaches them: one is armed at a time, and a
  // name this build has no mode for arms nothing.
  const MODES = ['marker', 'line', 'polygon'];
  const draw = {
    mode: null, restyles: 0, stops: 0,
    start(name) { this.mode = MODES.includes(name) ? name : null; return !!this.mode; },
    stop() { this.mode = null; this.stops++; },
    armed() { return !!this.mode; },
    restyle() { this.restyles++; }
  };
  const MB = {
    state: { snapping: true, continueDrawing: true },
    groups: { L1: { id: 'group-L1' } },
    activeLayer: () => ({ id: 'L1', visible: true }),
    newShapeStyle: () => ({ color: '#ff0000' }),
    toLeafletStyle: () => ({ color: '#ff0000', weight: 2 }),
    pinIcon: () => ({ pin: true }),
    circleRadius: { color: '#abc', locked: 0, update() {}, forTool() {} },
    drawDrag: { start() {} }, // (a finger dragging out a rectangle or circle)
    snap: null, // the real MB.snap.forget is put here below, so the tools and the indicator are tested together
    // The editor: a search reads the setting itself (js/edit/core.js), so nothing is pushed at the object in hand -
    // only its handles are put out again where its points are now.
    edit: { draw, snap: { last: { lat: 1, lng: 2 } }, refresh: () => { if (MB.selected) out.refreshed.push(MB.selected); } },
    selected: null,
    map: {
      // the map's own event bus, which is where a pointer move reaches the armed tool (and this app's own listeners)
      fire: (type, e) => out.fired.push({ type, e }),
      // and its pixel-to-ground arithmetic: origin is the ground at the top left of the map's box, which a pan moves
      origin: { lat: 40, lng: -74 },
      containerPointToLatLng(p) { return { lat: this.origin.lat - p.y / 1000, lng: this.origin.lng + p.x / 1000 }; },
      containerPointToLayerPoint: p => ({ x: p.x + 7, y: p.y + 9 }),
      on() {}, off() {}
    }
  };
  const ctx = { MB, console, Object, hidden: () => out.hidden++ };
  vm.createContext(ctx);
  // Taking the indicator down takes the last catch with it (js/geometry.js, MB.snap.forget). That method is run here
  // as the app has it, so what the tools do and what the indicator does are tested together.
  const forget = /\n    forget\(\) \{[\s\S]*?\n    \},/.exec(read('js/geometry.js'));
  assert.ok(forget, 'js/geometry.js has MB.snap.forget');
  vm.runInContext('MB.snap = {' + forget[0] + '\n    hide() { this.forget(); hidden(); }\n  };', ctx, { filename: 'js/geometry.js (MB.snap.forget)' });
  const bodies = grab('drawOptions') + grab('startDraw') + grab('refreshDraw') + grab('applySnapping', true) + grab('lookForCatch', true);
  vm.runInContext('tools = {' + bodies + '\n  };', ctx, { filename: 'js/tools.js (snapping)' });
  const tools = ctx.tools;
  tools.current = 'select';
  tools.shapes = ['marker', 'text', 'line', 'polygon', 'rectangle', 'circle'];
  out.MB = MB; out.tools = tools; out.draw = draw;
  return out;
}

test('nothing takes a copy of the setting: a tool is armed without it, and every search reads it as it is', () => {
  const g = loadTools();
  g.MB.state.snapping = false;
  g.tools.current = 'line';
  g.tools.startDraw('line');
  assert.equal(g.draw.mode, 'line', 'the tool is armed');
  g.tools.refreshDraw(); // what happens after every object drawn, and on every features/layers event
  assert.equal(g.draw.restyles, 1, 'and a refresh only tells it the color the next object will have');

  // the whole of js/tools.js: no option of the old drawing plugin's is set anywhere, for any tool or any object
  const src = read('js/tools.js');
  assert.doesNotMatch(src, /snappable/, 'no copy of the setting is pushed at anything');
  assert.doesNotMatch(src, /snapDistance/, 'nor a snapping distance of its own');
  assert.doesNotMatch(src, /setGlobalOptions|enableDraw\(/, 'and no tool is armed through the old plugin');
  // the one place that decides what a point catches reads the setting on every search
  assert.match(read('js/edit/core.js'), /if \(!MB\.state\.snapping \|\| opts\.alt\) return best;/);
});

test('switched on again with the pointer where it was, the indicator is looked for from where the pointer is', () => {
  // A catch is only looked for when the pointer moves, so after off and on again at the same point nothing would say
  // "vertex" or "line end" until the pointer moved. The map is told where the pointer last really was over it - the
  // same move a finger's drawing fires - and never anywhere else: the armed tool's own point is not always under the
  // pointer, and a move from the wrong place would catch there and send the next click there.
  const g = loadTools();
  g.tools.current = 'line';
  g.tools.startDraw('line');
  g.tools.pointerAt = { x: 300, y: 250 }; // where the pointer last was over the map (js/tools.js, init)
  const want = { x: 300, y: 250 };

  g.MB.state.snapping = false;
  g.fired.length = 0;
  g.tools.applySnapping();
  assert.deepEqual(g.fired, [], 'switched off, nothing is looked for: the indicator is simply taken down');
  assert.ok(g.hidden > 0, 'and it is');

  g.MB.state.snapping = true;
  g.fired.length = 0;
  g.tools.applySnapping();
  assert.equal(g.fired.length, 1, 'switched on, the map is told where the pointer is');
  const e = g.fired[0];
  assert.equal(e.type, 'mousemove', 'as a pointer move');
  assert.deepEqual(e.e.containerPoint, want, 'at the pointer\'s own place, in the map\'s own pixels');
  assert.deepEqual(e.e.latlng, g.MB.map.containerPointToLatLng(want), 'with the ground under it');
  assert.deepEqual(e.e.layerPoint, g.MB.map.containerPointToLayerPoint(want), 'and the same point in the layer\'s own pixels');
  // (the event is built inside the module's own sandbox, so it is compared by its contents)
  assert.deepEqual(JSON.parse(JSON.stringify(e.e.originalEvent)), { type: 'mousemove' }, 'and an event that says what it is');

  // the map panned under a still pointer: the pointer is at the same place of the map's box, over other ground
  g.MB.map.origin = { lat: 41, lng: -73 };
  g.fired.length = 0;
  g.tools.applySnapping();
  assert.deepEqual(g.fired[0].e.containerPoint, want, 'still the pointer\'s own place');
  assert.deepEqual(g.fired[0].e.latlng, g.MB.map.containerPointToLatLng(want), 'and the ground under it now, not the ground it was over');

  // nothing armed, or the pointer away from the map: nothing is fired at all
  g.fired.length = 0;
  g.tools.current = 'select';
  g.tools.startDraw('select'); // (no mode of that name: nothing is armed)
  g.tools.applySnapping();
  assert.deepEqual(g.fired, [], 'nothing armed, nothing to look for');
  g.tools.current = 'line';
  g.tools.startDraw('line');
  g.tools.pointerAt = null;
  g.tools.applySnapping();
  assert.deepEqual(g.fired, [], 'the pointer is not over the map: nothing is fired from where it is not');

  // the app's own case of nothing being armed: the text tool in hand with its layer hidden, which waits instead of
  // arming (a text box on a hidden layer can never be typed in).
  g.tools.pointerAt = want;
  g.MB.activeLayer = () => ({ id: 'L1', visible: false });
  g.tools.current = 'text';
  g.tools.startDraw('text');
  assert.equal(g.tools.textWaits, true, 'the text tool is waiting for its layer');
  assert.equal(g.draw.armed(), false, 'so nothing is armed');
  g.fired.length = 0;
  g.tools.applySnapping();
  assert.deepEqual(g.fired, [], 'and the setting changed tells the map nothing');
});

test('the setting reaches the tool in hand and the object being edited the moment it is changed', () => {
  const g = loadTools();
  assert.equal(typeof g.tools.applySnapping, 'function', 'js/tools.js has applySnapping');
  g.tools.current = 'line';
  g.tools.startDraw('line');
  g.MB.state.snapping = false;
  g.tools.applySnapping();
  // twice: once because the setting changed, once because the look for a catch takes it down before it looks (an
  // object it was on may be gone by then - js/tools.js, lookForCatch)
  assert.equal(g.hidden, 2, 'an indicator left on the map goes');
  assert.equal(g.MB.edit.snap.last, null, 'and the catch it was on is forgotten with it');

  // a line whose handles are out: they are put out afresh where its points are now. Nothing is pushed at the object
  // itself - every search reads the setting (js/edit/core.js), and nothing is remembered between two of them.
  const line = fakeLayer('line');
  g.MB.selected = line;
  g.tools.current = 'select';
  g.tools.applySnapping();
  assert.deepEqual(g.refreshed, [line], 'its handles are put out again');
  assert.deepEqual(line.pm.sets, [], 'and the object is told nothing at all');

  // on again, the same way round
  g.MB.state.snapping = true;
  g.tools.applySnapping();
  assert.equal(g.refreshed.length, 2);
});

test('the checkbox and the Move tool are wired to the setting', () => {
  const ui = read('js/ui.js');
  assert.match(ui, /\$\('#setSnap', panel\)\.addEventListener\('change', e => \{ s\.snapping = e\.target\.checked; MB\.autosave\(\); MB\.tools\.applySnapping\(\); \}\);/,
    'the Settings checkbox goes through applySnapping, not refreshDraw alone');

  // A whole-object drag of a marker or a text catches what it is dropped near, at the app's own tolerance, which is
  // what drawing and editing a point snap at too. The setting is read as each search is made (js/edit/core.js), so
  // nothing has to be pushed at the object or the tool beforehand.
  const scale = read('js/scaletool.js');
  // (the drag works on the plane of the ground, so where the object now is is handed over as a screen pixel, which
  // is where the catches are looked for and shown)
  assert.match(scale, /MB\.edit\.snap\.track\(screenOf\(magnet\.pos\.add\(d\)\), \{ exclude: \[magnet\.layer\], alt: !!\(ev && ev\.altKey\) \}\)/);
  assert.match(scale, /const onePoint = l => l\.mb\.type === 'marker' \|\| l\.mb\.type === 'text';[\s\S]*const magnet = one && onePoint\(one\.layer\) \? one : null;/,
    'and a line, a shape or a circle never catches in a whole-object drag');
  assert.match(read('js/edit/core.js'), /const tol = opts\.tolerance == null \? MB\.SNAP_PX : opts\.tolerance;/);
  assert.match(read('js/edit/core.js'), /if \(!MB\.state\.snapping \|\| opts\.alt\) return best;/, 'the setting, read on every search');
  assert.match(read('js/geometry.js'), /MB\.SNAP_PX = 15;/);
  assert.match(read('js/edit/core.js'), /opts\.tolerance == null \? MB\.SNAP_PX : opts\.tolerance/, 'and the one search everything drawn goes through');
});

/* ---------------------------------------------------------------- "Keep drawing tool active", changed while armed
 * The drawing plugin re-armed itself after a shape by its own copy of continueDrawing, taken when the tool was armed,
 * while the app switched to Select by MB.state: a change made with a tool already armed had to reach both, or the
 * toolbar and what the next click drew disagreed. Nothing copies it now - the one place a finished shape is handed
 * over reads MB.state as it is - so what is checked is that there is no copy to go stale. */

test('"Keep drawing tool active" is read where a shape is finished, and copied nowhere', () => {
  const src = read('js/tools.js');
  assert.doesNotMatch(src, /continueDrawing:/, 'no tool is handed a copy of the setting');
  const created = /\n    created\(type, layer, info\) \{[\s\S]*?\n    \},/.exec(src);
  assert.ok(created, 'js/tools.js has MB.tools.created, where every drawn object is handed over');
  assert.ok((created[0].match(/!MB\.state\.continueDrawing/g) || []).length === 2,
    'which reads the setting as it is, for a closed outline and for everything else');
  assert.match(read('js/ui.js'), /#setContinue[\s\S]{0,160}MB\.tools\.refreshDraw\(\)/, 'the setting tells the tools when it changes');
});

/* ---------------------------------------------------------------- the vendored drawing plugin these fixes read
 * What is left of it: the editing of an object that is already there still goes through the plugin's shape until
 * js/edit/handles.js lands (js/features.js). The drawing tools no longer touch it at all. */

test('the plugin a whole-object drag still goes through takes no options of its own, and ends the edit mode', () => {
  const geoman = read('vendor/geoman/leaflet-geoman.min.js');
  assert.ok(geoman.includes('this._layer instanceof L.Marker&&(this.options.snappable&&!t&&!r?this._initSnappableMarkers():this._disableSnapping())'),
    'a whole-object drag reads snappable off the object when the drag starts');
  assert.ok(geoman.includes('enableLayerDrag(){if(!this.options.draggable||!this._layer._map)return;this.disable()'),
    'enableLayerDrag still takes no options, and still ends the edit mode the object was in');
  assert.ok(geoman.includes('applyGlobalOptions(){L.PM.Utils.findLayers(this.map).forEach(t=>{t.pm.enabled()&&t.pm.applyOptions()})'),
    'which is why the selected object is told on its own, never through the global options');
});
