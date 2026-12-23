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
    // armed: the tool gets a hint marker, the point under the pointer, which the plugin marks when it catches something
    // armed: the point under the pointer is the plugin's hint marker, which it moves with every pointer move
    enableDraw(shape, o) { this.armed = shape; Object.assign(this.Draw[shape].options, o); this.Draw[shape]._hintMarker = { _snapped: false, at: { lat: 40.7, lng: -74 }, getLatLng() { return this.at; } }; },
    disableDraw() { this.armed = null; },
    setPathOptions(o) { this.paths = o; }
  };
  shapes.forEach(s => {
    pm.Draw[s] = { options: Object.assign({}, DEFAULTS) };
    pm.Draw[s].setOptions = o => Object.assign(pm.Draw[s].options, o);
    pm.Draw[s].enabled = () => pm.armed === s; // as the plugin's own: _enabled, set by enableDraw and cleared by disableDraw
  });
  pm.Draw.shapes = shapes; // the plugin's own list of its draw tools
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
  const out = { refreshed: [], hidden: 0, fired: [] };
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
    refreshEdit: l => out.refreshed.push(l),
    selected: null,
    map: {
      pm: fakePm(SHAPES),
      // the map's own event bus, which is where a pointer move reaches the plugin (and this app's own listeners)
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
  // Taking the indicator down takes the plugin's memory of its last catch with it (js/geometry.js, MB.snap.forget).
  // That method is run here as the app has it, so what the tools do and what the indicator does are tested together.
  const forget = /\n    forget\(\) \{[\s\S]*?\n    \},/.exec(read('js/geometry.js'));
  assert.ok(forget, 'js/geometry.js has MB.snap.forget');
  vm.runInContext('MB.snap = {' + forget[0] + '\n    hide() { this.forget(); hidden(); }\n  };', ctx, { filename: 'js/geometry.js (MB.snap.forget)' });
  // the module's own helper for the global option set, taken from the file as well so that what is run here is
  // what the app runs (js/tools.js, globalDrawOptions)
  const helper = /\n  const globalDrawOptions = [\s\S]*?\n  \}\);/.exec(src);
  assert.ok(helper, 'js/tools.js has globalDrawOptions');
  vm.runInContext(helper[0], ctx, { filename: 'js/tools.js (globalDrawOptions)' });
  const bodies = grab('drawOptions') + grab('startDraw') + grab('refreshDraw') + grab('applySnapping', true) + grab('lookForCatch', true);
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
  // the call as it was before the fix, with the two the plugin's own defaults already hold (resizeableCircle and
  // resizeableCircleMarker are named only so the plugin finds no difference in them: js/tools.js, globalDrawOptions)
  plain.setGlobalOptions({ layerGroup: g.MB.groups.L1, resizeableCircle: true, resizeableCircleMarker: false });
  pushed.forEach(p => assert.deepEqual(p, plain.pushes[0], 'the same option set, snapping and all'));
});

test('arming a draw tool never tells an object on the map that snapping is on while the setting is off', () => {
  // The same call hands the global set to every object on the map, and re-applies it to one being edited, so the
  // armed tool's own options (enableDraw) are not the whole of it: what is left out reaches the objects too.
  const g = loadTools();
  const line = fakeLayer('line');
  g.pm.layers.push(line);
  g.MB.state.snapping = false;
  g.tools.current = 'line';
  g.tools.startDraw('line');
  assert.equal(line.pm.options.snappable, false, 'the object on the map was told the setting, not the plugin\'s default');
  assert.equal(g.pm.globalOptions.snappable, false, 'and the global set holds the setting');
});

test('switched off while the pointer rests on a catch, the mark the plugin left on its hint marker goes', () => {
  // The mark says "the point under the pointer is a catch", and a click takes the hint marker's point while it is
  // there - with snapping off nothing would clear it until the next pointer move, so a click straight after the
  // keyboard (Tab to the box, Space) would still land on the catch.
  const g = loadTools();
  g.tools.current = 'line';
  g.tools.startDraw('line');
  const hint = g.pm.Draw.Line._hintMarker;
  hint._snapped = true; // the pointer is resting on a line end
  g.MB.state.snapping = false;
  g.tools.applySnapping();
  assert.equal(hint._snapped, false, 'nothing is caught any more');

  // switched on again it goes as well, and what is under the pointer is caught afresh: the move fired for the
  // pointer is what marks it (the plugin's own work, which the other test follows), so nothing is held as caught
  // from before the setting changed
  hint._snapped = true;
  g.MB.state.snapping = true;
  g.tools.pointerAt = { x: 300, y: 250 };
  g.fired.length = 0;
  g.tools.applySnapping();
  assert.equal(hint._snapped, false, 'nothing is held as caught from before');
  assert.equal(g.fired.length, 1, 'and the map is told where the pointer is, for it to be caught again');
});

test('switched on again with the pointer where it was, the indicator is looked for from where the pointer is', () => {
  // The plugin only looks for a catch when the pointer moves, so after off and on again at the same point nothing
  // would say "vertex" or "line end" until the pointer moved. The map is told where the pointer last really was
  // over it - the same move a finger's drawing fires - and never anywhere else: the armed tool's own point is not
  // always under the pointer, and a move from the wrong place would catch there and send the next click there.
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

  // nothing armed, no draw really enabled, or the pointer away from the map: nothing is fired at all
  g.fired.length = 0;
  g.tools.current = 'select';
  g.tools.applySnapping();
  assert.deepEqual(g.fired, [], 'nothing armed, nothing to look for');
  g.tools.current = 'line';
  g.tools.pointerAt = null;
  g.tools.applySnapping();
  assert.deepEqual(g.fired, [], 'the pointer is not over the map: nothing is fired from where it is not');
  g.tools.pointerAt = want;
  g.MB.map.pm.disableDraw(); // armed by name, but no draw of the plugin's is enabled
  g.tools.applySnapping();
  assert.deepEqual(g.fired, [], 'no draw is enabled: nothing is fired');

  // the app's own case of that: the text tool in hand with its layer hidden, which waits instead of arming (a text
  // box on a hidden layer can never be typed in). Nothing of the plugin's is listening, so nothing is told anything.
  g.MB.activeLayer = () => ({ id: 'L1', visible: false });
  g.tools.current = 'text';
  g.tools.startDraw('text');
  assert.equal(g.tools.textWaits, true, 'the text tool is waiting for its layer');
  assert.equal(g.pm.armed, null, 'so nothing is armed');
  g.fired.length = 0;
  g.tools.applySnapping();
  assert.deepEqual(g.fired, [], 'and the setting changed tells the map nothing');
});

test('the plugin\'s memory of its last catch goes with the setting, so the next catch is announced again', () => {
  // It announces a catch only when the point is not the one it remembers. Left in there, the catch under a still
  // pointer would be taken again in silence: no indicator, and a click landing on it all the same. The setting
  // takes the indicator down, and the memory goes with it (js/geometry.js, MB.snap.forget).
  const g = loadTools();
  g.tools.current = 'line';
  g.tools.startDraw('line');
  const draw = g.pm.Draw.Line;

  draw._snapLatLng = { lat: 40.7, lng: -74 }; // what it caught and announced while the setting was on
  g.MB.state.snapping = false;
  g.tools.applySnapping();
  assert.equal(draw._snapLatLng, undefined, 'switched off, it remembers no catch');
  assert.equal(draw._hintMarker._snapped, false, 'and nothing is caught under the pointer');

  draw._snapLatLng = { lat: 40.7, lng: -74 };
  g.MB.state.snapping = true;
  g.tools.applySnapping();
  assert.equal(draw._snapLatLng, undefined, 'switched on again, it starts afresh as well');

  // every draw tool of the plugin's, not only the one in hand
  SHAPES.forEach(s => { g.pm.Draw[s]._snapLatLng = { lat: 1, lng: 2 }; });
  g.tools.applySnapping();
  SHAPES.forEach(s => assert.equal(g.pm.Draw[s]._snapLatLng, undefined, s + ': its memory is cleared too'));
});

test('the setting reaches the tool in hand and the object being edited the moment it is changed', () => {
  const g = loadTools();
  assert.equal(typeof g.tools.applySnapping, 'function', 'js/tools.js has applySnapping');
  g.tools.current = 'line';
  g.tools.startDraw('line');
  g.MB.state.snapping = false;
  g.tools.applySnapping();
  assert.equal(g.pm.Draw.Line.options.snappable, false, 'the armed tool follows at once');
  // twice: once because the setting changed, once because the look for a catch takes it down before it looks (an
  // object it was on may be gone by then - js/tools.js, lookForCatch)
  assert.equal(g.hidden, 2, 'and an indicator left on the map goes');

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

  // A whole-object drag takes no options of its own, so the setting has to be on the object before the drag starts -
  // at the app's own snapping tolerance, which is what drawing and vertex editing snap at too.
  const features = read('js/features.js');
  assert.match(features, /if \(moveOnly\) \{ layer\.pm\.setOptions\(\{ snappable: MB\.state\.snapping, snapDistance: MB\.SNAP_PX \}\); layer\.pm\.enableLayerDrag\(\); \}/);
  assert.match(features, /const editOpts = layer => \(\{[^}]*snappable: MB\.state\.snapping/, 'and vertex editing reads it too');
  assert.match(read('js/geometry.js'), /MB\.SNAP_PX = 15;/);
  assert.match(features, /const editOpts = layer => \(\{[^}]*snapDistance: 15/, 'the same distance vertex editing uses');
  assert.match(read('js/tools.js'), /snappable: MB\.state\.snapping, snapDistance: 15,/, 'and drawing');
});

/* ---------------------------------------------------------------- "Keep drawing tool active", changed while armed
 * The plugin re-arms itself after a shape by its own copy of continueDrawing, taken when the tool was armed, while
 * the app switches to Select by MB.state. A change made with a tool already armed has to reach both, or the toolbar
 * and what the next click draws disagree: unticked, the toolbar showed Select while clicks kept drawing; ticked, the
 * toolbar stayed on the tool with nothing armed. */

test('"Keep drawing tool active" changed while a tool is armed reaches that tool, for every drawing tool', () => {
  const { MB, tools, pm } = loadTools();
  for (const [name, shape] of Object.entries(tools.shapes)) {
    MB.state.continueDrawing = true;
    tools.current = name;
    tools.startDraw(name);
    assert.equal(pm.Draw[shape].options.continueDrawing, true, name + ': armed with the setting as it is');
    MB.state.continueDrawing = false;
    tools.refreshDraw();
    assert.equal(pm.Draw[shape].options.continueDrawing, false, name + ': unticked while armed, the tool follows at once');
    MB.state.continueDrawing = true;
    tools.refreshDraw();
    assert.equal(pm.Draw[shape].options.continueDrawing, true, name + ': and ticked again');
  }
  // and the setting is read live where the app itself switches to Select after a shape
  const src = read('js/tools.js');
  assert.match(src, /continueDrawing: MB\.state\.continueDrawing,/g, 'the armed tool is told MB.state');
  assert.ok((read('js/tools.js').match(/!MB\.state\.continueDrawing/g) || []).length >= 3, 'and the app reads the same state when a shape is finished');
  assert.match(read('js/ui.js'), /#setContinue[\s\S]{0,160}MB\.tools\.refreshDraw\(\)/, 'the setting tells the tools when it changes');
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
  // the mark on the hint marker: set while a catch is handled, and read by the click that places the point
  assert.ok(geoman.includes('_handleSnapping(e,t=!1){let r=e.target;if(r._snapped=!1,'),
    'only handling a pointer move clears the mark, so with snapping off nothing clears it');
  assert.ok(geoman.includes('_createVertex(e){') && geoman.includes('this._hintMarker._snapped||this._hintMarker.setLatLng(e.latlng)'),
    'a click takes the hint marker\'s own point while the mark is there');
  assert.ok(geoman.includes('_finishShape(e){e?.latlng&&!this._hintMarker._snapped&&this._hintMarker.setLatLng(e.latlng)'), 'and so does the click that finishes');
  // "Keep drawing tool active": the plugin re-arms itself by its own copy of the option, which setOptions updates
  assert.ok(geoman.includes('this._fireCreate(r),this._cleanupSnapping(),this.options.continueDrawing||this.disable()'),
    'a finished shape still re-arms the tool by the plugin\'s own copy of continueDrawing');
  assert.ok(geoman.includes('continueDrawing:!1,snapSegment:!0'), 'whose default is off');
  // a catch is announced only when it is not the one the plugin already holds, which is why that memory is cleared
  assert.ok(geoman.includes('let l=()=>{this._snapLatLng=o,this._fireSnap(r,c),this._fireSnap(this._layer,c)},f=this._snapLatLng||{},d=o||{};(f.lat!==d.lat||f.lng!==d.lng)&&l()'),
    'a catch is still announced only when it differs from the one the plugin remembers');
  assert.ok(geoman.includes('enabled(){return this._enabled}'), 'and a draw tool still says whether it is really armed');
  // the armed circle is disabled and enabled again when it finds these two changed, which is why the app names them
  assert.ok(geoman.includes('this.map.pm.Draw.Circle.enabled()&&!!this.map.pm.Draw.Circle.options.resizeableCircle!=!!t.resizeableCircle&&(this.map.pm.Draw.Circle.disable(),n=!0)'),
    'the armed circle is still re-armed when resizeableCircle reads as changed');
  assert.ok(geoman.includes('resizeableCircleMarker:!1,resizeableCircle:!0'), 'and the plugin\'s own defaults for the two are unchanged');
});
