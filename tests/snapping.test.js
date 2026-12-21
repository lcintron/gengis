'use strict';
// "Snap to other shapes" (MB.state.snapping) reaching everything that snaps: the armed draw tool (js/tools.js,
// startDraw and refreshDraw), the object whose handles are out and the Move tool (js/tools.js applySnapping,
// js/features.js). The drawing plugin keeps one set of global options with snapping on by default and pushes the
// whole set onto every tool and every object on each call, so anything the app leaves out of that call is pushed at
// the plugin's own default - which is what used to switch snapping back on after the first object drawn.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..'); // (GENGIS_ROOT: run the tests against another copy of the code)
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// The drawing plugin's option handling, as the vendored bundle does it: setGlobalOptions merges what it is given into
// one global set that starts with snapping on, then hands that whole set to every draw tool and every object.
const DEFAULTS = { snappable: true, layerGroup: undefined, draggable: true, exitModeOnEscape: false, finishOnEnter: false };
function fakePm(shapes) {
  const pm = {
    globalOptions: Object.assign({}, DEFAULTS),
    Draw: {}, shapes, layers: [], pushes: [], armed: null, paths: null,
    setGlobalOptions(o) {
      const merged = Object.assign({}, this.globalOptions, o);
      this.globalOptions = merged;
      this.pushes.push(merged);
      this.shapes.forEach(s => Object.assign(this.Draw[s].options, merged));
      this.layers.forEach(l => Object.assign(l.pm.options, merged));
    },
    enableDraw(shape, o) { this.armed = shape; Object.assign(this.Draw[shape].options, o); },
    disableDraw() { this.armed = null; },
    setPathOptions(o) { this.paths = o; }
  };
  shapes.forEach(s => { pm.Draw[s] = { options: Object.assign({}, DEFAULTS) }; pm.Draw[s].setOptions = o => Object.assign(pm.Draw[s].options, o); });
  return pm;
}

// An object of the project as the drawing plugin holds one: its own options, set the way the plugin sets them.
function fakeLayer(type) {
  const l = { mb: { id: 'f1', type }, pm: { options: Object.assign({}, DEFAULTS), sets: [] } };
  l.pm.setOptions = o => { l.pm.sets.push(Object.assign({}, o)); Object.assign(l.pm.options, o); };
  return l;
}

// MB.tools' own snapping methods, run over stubs for everything else they touch (the style of tests/shapes.test.js).
const SHAPES = ['Marker', 'CircleMarker', 'Line', 'Polygon', 'Rectangle', 'Circle', 'Text'];
function loadTools() {
  const src = read('js/tools.js');
  // (applySnapping is asked for by the tests that need it, so the ones that only draw fail on their own grounds)
  const grab = (name, optional) => {
    const m = new RegExp('\\n    ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n    \\},').exec(src);
    assert.ok(m || optional, 'js/tools.js has ' + name);
    return m ? m[0] : '';
  };
  const out = { refreshed: [], hidden: 0 };
  const MB = {
    state: { snapping: true, continueDrawing: true },
    groups: { L1: { id: 'group-L1' } },
    activeLayer: () => ({ id: 'L1', visible: true }),
    newShapeStyle: () => ({ color: '#ff0000' }),
    toLeafletStyle: () => ({ color: '#ff0000', weight: 2 }),
    pinIcon: () => ({ pin: true }),
    circleRadius: { color: '#abc', locked: 0, update() {}, forTool() {} },
    drawDrag: { start() {} }, // (a finger dragging out a rectangle or circle)
    snap: { hide() { out.hidden++; } },
    refreshEdit: l => out.refreshed.push(l),
    selected: null,
    map: { pm: fakePm(SHAPES) }
  };
  const ctx = { MB, console, Object };
  vm.createContext(ctx);
  const bodies = grab('drawOptions') + grab('startDraw') + grab('refreshDraw') + grab('applySnapping', true);
  vm.runInContext('tools = {' + bodies + '\n  };', ctx, { filename: 'js/tools.js (snapping)' });
  const tools = ctx.tools;
  tools.current = 'select';
  tools.shapes = { marker: 'Marker', text: 'Text', line: 'Line', polygon: 'Polygon', rectangle: 'Rectangle', circle: 'Circle' };
  out.MB = MB; out.tools = tools; out.pm = MB.map.pm;
  return out;
}

test('a draw tool is armed with snapping as the setting has it, and keeps it when the tools are refreshed', () => {
  const g = loadTools();
  g.MB.state.snapping = false;
  g.tools.current = 'line';
  g.tools.startDraw('line');
  assert.equal(g.pm.armed, 'Line', 'the tool is armed');
  assert.equal(g.pm.Draw.Line.options.snappable, false, 'with the setting off');

  // what happens after every object drawn, and on every features/layers event (js/tools.js, init)
  g.tools.refreshDraw();
  assert.equal(g.pm.Draw.Line.options.snappable, false, 'and the refresh after an object is drawn leaves it off');
  assert.equal(g.pm.globalOptions.snappable, false, 'the global set says so too, so nothing pushes "on" back');

  g.MB.state.snapping = true;
  g.tools.startDraw('line');
  g.tools.refreshDraw();
  assert.equal(g.pm.Draw.Line.options.snappable, true, 'and with the setting on it stays on');
});

test('naming snapping in the global options changes nothing else the drawing plugin is given', () => {
  // setGlobalOptions pushes the whole merged set, so the fix must add one key and leave the rest exactly as it was.
  const g = loadTools();
  g.MB.state.snapping = true;
  g.tools.current = 'line';
  g.tools.startDraw('line');
  g.tools.refreshDraw();
  const pushed = g.pm.pushes;
  assert.equal(pushed.length, 2, 'one push from startDraw, one from the refresh');

  const plain = fakePm(SHAPES);
  plain.setGlobalOptions({ layerGroup: g.MB.groups.L1 }); // the call as it was before the fix
  pushed.forEach(p => assert.deepEqual(p, plain.pushes[0], 'the same option set, snapping and all'));
});

test('the setting reaches the tool in hand and the object being edited the moment it is changed', () => {
  const g = loadTools();
  assert.equal(typeof g.tools.applySnapping, 'function', 'js/tools.js has applySnapping');
  g.tools.current = 'line';
  g.tools.startDraw('line');
  g.MB.state.snapping = false;
  g.tools.applySnapping();
  assert.equal(g.pm.Draw.Line.options.snappable, false, 'the armed tool follows at once');
  assert.equal(g.hidden, 1, 'and an indicator left on the map goes');

  // a line whose handles are out: told, and its handles put out afresh (that is where they are wired up)
  const line = fakeLayer('line');
  g.MB.selected = line;
  g.tools.current = 'select';
  g.pm.pushes.length = 0;
  g.tools.applySnapping();
  assert.deepEqual(line.pm.sets, [{ snappable: false }], 'the object itself is told');
  assert.deepEqual(g.refreshed, [line], 'and its handles are put out again');
  assert.equal(g.pm.pushes.length, 0, 'never through the global options: that would end the edit mode it is in');

  // on again, the same way round
  g.MB.state.snapping = true;
  g.tools.applySnapping();
  assert.deepEqual(line.pm.sets[1], { snappable: true });
  assert.equal(g.refreshed.length, 2);
});

test('a text being typed in keeps the keyboard: it is told, but its box is not put out afresh', () => {
  const g = loadTools();
  assert.equal(typeof g.tools.applySnapping, 'function', 'js/tools.js has applySnapping');
  const text = fakeLayer('text');
  g.MB.selected = text;
  g.MB.state.snapping = false;
  g.tools.applySnapping();
  assert.deepEqual(text.pm.sets, [{ snappable: false }], 'the text is told');
  assert.deepEqual(g.refreshed, [], 'and nothing rebuilt its box, which would take the caret out of it');
});

test('the checkbox and the Move tool are wired to the setting', () => {
  const ui = read('js/ui.js');
  assert.match(ui, /\$\('#setSnap', panel\)\.addEventListener\('change', e => \{ s\.snapping = e\.target\.checked; MB\.autosave\(\); MB\.tools\.applySnapping\(\); \}\);/,
    'the Settings checkbox goes through applySnapping, not refreshDraw alone');

  // A whole-object drag takes no options of its own, so the setting has to be on the object before the drag starts.
  const features = read('js/features.js');
  assert.match(features, /if \(moveOnly\) \{ layer\.pm\.setOptions\(\{ snappable: MB\.state\.snapping \}\); layer\.pm\.enableLayerDrag\(\); \}/);
  assert.match(features, /const editOpts = layer => \(\{[^}]*snappable: MB\.state\.snapping/, 'and vertex editing reads it too');
});

/* ---------------------------------------------------------------- the vendored drawing plugin these fixes read */

test('the drawing plugin still defaults snapping on, pushes the whole global set, and reads it per pointer move and per drag', () => {
  const geoman = read('vendor/geoman/leaflet-geoman.min.js');
  assert.ok(geoman.includes('globalOptions={snappable:!0'), 'snapping is still on in the plugin\'s own defaults');
  assert.ok(geoman.includes('this.map.pm.Draw.shapes.forEach(a=>{this.map.pm.Draw[a].setOptions(t)})'),
    'setGlobalOptions still hands the whole merged set to every draw tool');
  assert.ok(geoman.includes('L.PM.Utils.findLayers(this.map).forEach(a=>{a.pm.setOptions(t)})'), 'and to every object on the map');
  assert.ok(geoman.includes('_syncHintMarker(e){if(this._hintMarker.setLatLng(e.latlng),this.options.snappable)'),
    'a draw tool still reads snappable on every pointer move, so nothing has to be re-armed');
  assert.ok(geoman.includes('this._layer instanceof L.Marker&&(this.options.snappable&&!t&&!r?this._initSnappableMarkers():this._disableSnapping())'),
    'and a whole-object drag reads it off the object when the drag starts');
  assert.ok(geoman.includes('enableLayerDrag(){if(!this.options.draggable||!this._layer._map)return;this.disable()'),
    'enableLayerDrag still takes no options, and still ends the edit mode the object was in');
  assert.ok(geoman.includes('applyGlobalOptions(){L.PM.Utils.findLayers(this.map).forEach(t=>{t.pm.enabled()&&t.pm.applyOptions()})'),
    'which is why the selected object is told on its own, never through the global options');
});
