'use strict';
// Undo and redo change the drawing, never the editing settings. A step of history holds the project's objects and
// layers (js/store.js, MB.commit), and loading one back used to apply the settings it was taken with, so Ctrl+Z
// re-ticked "Snap to other shapes", "Keep drawing tool active" and "Measurement labels on shapes" as they were
// before - and the next line snapped again. A project opened or switched to still brings its own settings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..'); // (GENGIS_ROOT: run the tests against another copy of the code)
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// The project modules on a map of stubs: the real state, history and project file (js/util.js, js/store.js,
// js/project.js), with the objects on the map standing in for js/features.js - this is about the settings a project
// carries, so the objects are kept as plain records and rebuilt from them.
function app() {
  const L = {
    featureGroup: () => ({ options: {}, addTo() { return this; }, eachLayer() {}, hasLayer: () => false }),
    latLng: (a, b) => ({ lat: a, lng: b }),
    latLngBounds: () => ({ isValid: () => false }),
    tileLayer: () => ({ addTo() { return this; }, bringToBack() {} })
  };
  const ctx = { window: {}, L, console: { warn() {}, log() {}, error() {} }, Math, Date, JSON, Object,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    document: { createElement: () => ({ style: {}, appendChild() {} }) } };
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/store.js', 'js/project.js']) vm.runInContext(read(f), ctx, { filename: f });
  const MB = ctx.window.MB;
  const events = [], saves = [];
  MB.APP = { name: 'GenGIS', version: 'test' };
  MB.settings = { providers: [], dataServices: [], keys: {} };
  MB.saveSettings = () => {};
  MB.getProvider = () => null;
  MB.dataCatalog = [];
  MB.autosave = () => saves.push(MB.serializeProject()); // (js/storage.js in the app: it serializes the live project)
  MB.map = null; // no map: the view and the base map are left out of what is saved here
  MB.multi = new Set();
  MB.selected = null;
  MB.toast = () => {};
  // js/features.js, as much of it as a project load needs: the objects as records on their layers.
  let objects = {};
  MB.featureLayers = objects;
  MB.features = { draft: () => null, settleDraft() {}, rebuild: fn => fn() };
  MB.flushEdits = () => false;
  MB.clearAll = () => { Object.keys(objects).forEach(id => delete objects[id]); MB.state.layers = []; MB.groups = {}; };
  MB.restoreFeature = d => { const l = { mb: Object.assign({ id: d.id || MB.uid() }, d) }; objects[l.mb.id] = l; return l; };
  MB.serializeFeature = l => Object.assign({}, l.mb);
  MB.applyZOrder = () => {};
  MB.dropFromSelection = () => {};
  MB.on('project', () => events.push('project'));
  MB.on('features', () => events.push('features'));
  MB.newProject();
  saves.length = 0;
  return { MB, events, saves, ctx };
}

// A project as plain data of this file's own (what comes out of the sandbox is built there).
const plain = v => JSON.parse(JSON.stringify(v));
// The three settings of the Settings panel that undo and redo must leave alone.
const settings = MB => ({ showMeasurements: MB.state.showMeasurements, continueDrawing: MB.state.continueDrawing, snapping: MB.state.snapping });
// An object added and committed, as drawing one is.
function draw(MB, id) {
  MB.restoreFeature({ id, type: 'marker', latlng: [1, 2], layerId: MB.activeLayer().id });
  MB.commit('draw marker');
}

test('an undo step holds the drawing, not the editing settings: a saved project carries them, a step does not', () => {
  const { MB } = app();
  MB.state.snapping = false;
  MB.state.continueDrawing = false;
  MB.state.showMeasurements = true;
  const step = MB.serializeProject({ noView: true }); // (what MB.commit writes into a step)
  assert.equal('editing' in step, false, 'a step of history names no setting of the Settings panel');
  assert.equal(JSON.stringify(step).includes('editing'), false);

  const file = MB.serializeProject(); // what is written to the project file and to autosave
  assert.deepEqual(plain(file.editing), { showMeasurements: true, continueDrawing: false, snapping: false },
    'a saved project carries the settings as they stand');
});

test('undo and redo leave "Snap to other shapes" as the user has it now, both ways round', () => {
  const { MB } = app();
  draw(MB, 'a'); // a line drawn with snapping on
  MB.state.snapping = false; // and the box unticked (js/ui.js: the setting, a save, MB.tools.applySnapping)
  MB.autosave();
  draw(MB, 'b');

  MB.undo();
  assert.equal(MB.state.snapping, false, 'the undo took the object back, not the setting');
  assert.deepEqual(Object.keys(MB.featureLayers), ['a'], 'and it really did take the object back');
  MB.redo();
  assert.equal(MB.state.snapping, false, 'redo leaves it off too');
  assert.deepEqual(Object.keys(MB.featureLayers).sort(), ['a', 'b']);

  // and the other way: a project drawn with snapping off, ticked on again
  MB.state.snapping = true;
  MB.undo();
  assert.equal(MB.state.snapping, true);
  MB.redo();
  assert.equal(MB.state.snapping, true);
});

test('"Keep drawing tool active" and "Measurement labels on shapes" hold through an undo and a redo as well', () => {
  const { MB } = app();
  draw(MB, 'a');
  Object.assign(MB.state, { continueDrawing: false, showMeasurements: true, snapping: false });
  draw(MB, 'b');
  const chosen = settings(MB);

  MB.undo();
  assert.deepEqual(settings(MB), chosen, 'every one of the three is as it was before the undo');
  MB.redo();
  assert.deepEqual(settings(MB), chosen);

  // the other way round, from a project that had them on
  Object.assign(MB.state, { continueDrawing: true, showMeasurements: false, snapping: true });
  const again = settings(MB);
  MB.undo();
  assert.deepEqual(settings(MB), again);
  MB.redo();
  assert.deepEqual(settings(MB), again);
});

test('what is saved after an undo holds the settings the user chose, never the ones the step was taken with', () => {
  const { MB, saves } = app();
  draw(MB, 'a'); // drawn with everything at its default: snapping on, continue on, measurements off
  MB.state.snapping = false;
  MB.state.showMeasurements = true;
  draw(MB, 'b');

  saves.length = 0;
  MB.undo();
  assert.ok(saves.length, 'an undo saves the project it leaves behind');
  assert.deepEqual(plain(saves[saves.length - 1].editing), { showMeasurements: true, continueDrawing: true, snapping: false },
    'the file autosave writes says what the Settings panel says');
  assert.deepEqual(plain(MB.serializeProject().editing), { showMeasurements: true, continueDrawing: true, snapping: false },
    'and so would a save to a file of its own');
});

test('a project opened or switched to brings its own editing settings', () => {
  const { MB } = app();
  Object.assign(MB.state, { snapping: false, continueDrawing: false, showMeasurements: true });
  const file = {
    format: MB.PROJECT_FORMAT, schema: MB.PROJECT_SCHEMA, id: 'p2', name: 'Another map',
    editing: { showMeasurements: false, continueDrawing: true, snapping: true },
    layers: [{ id: 'L9', name: 'Layer 1', visible: true }], features: []
  };
  MB.loadProject(file);
  assert.deepEqual(settings(MB), { showMeasurements: false, continueDrawing: true, snapping: true },
    'the project that was opened decides, not the settings of the one before it');

  // an older file that names none of them: the defaults, not whatever was in hand
  MB.state.snapping = false;
  MB.loadProject({ format: MB.PROJECT_FORMAT, schema: MB.PROJECT_SCHEMA, id: 'p3', name: 'Bare', layers: [{ id: 'L8', name: 'Layer 1' }], features: [] });
  assert.deepEqual(settings(MB), { showMeasurements: false, continueDrawing: true, snapping: true }, 'the defaults a project starts with');
});

test('a step that did carry settings is still not allowed to change them', () => {
  // Nothing writes one today, but undo and redo are the one path that must never touch a setting: they are held to
  // that whatever the snapshot holds.
  const { MB } = app();
  MB.state.snapping = false;
  const held = MB.serializeProject({ noView: true });
  held.editing = { showMeasurements: true, continueDrawing: false, snapping: true }; // a snapshot from an older build
  MB.loadProject(held, { keepView: true, keepHistory: true }); // exactly how MB.undo and MB.redo load one
  assert.deepEqual(settings(MB), { showMeasurements: false, continueDrawing: true, snapping: false },
    'the settings in hand stand');
});

test('after an undo the tools and the Settings panel are told, so both show the settings that were kept', () => {
  const { MB, events } = app();
  draw(MB, 'a');
  MB.state.snapping = false;
  draw(MB, 'b');
  events.length = 0;
  MB.undo();
  assert.ok(events.includes('features'), 'the objects changed: the armed draw tool is refreshed (js/tools.js, init)');
  assert.ok(events.includes('project'), 'and the Settings panel is drawn anew');

  // the armed tool and the panel both read the live setting, so the kept value is what they show
  const tools = read('js/tools.js');
  assert.match(tools, /MB\.on\('features', \(\) => \{ this\.refreshDraw\(\);/);
  assert.match(tools, /snappable: MB\.state\.snapping/, 'the refresh arms the tool with the setting as it stands');
  const ui = read('js/ui.js');
  assert.match(ui, /MB\.on\('project', \(\) => \{ MB\.ui\.renderSettings\(\);/);
  assert.match(ui, /id="setSnap"\$\{s\.snapping \? ' checked' : ''\}/, 'and the checkbox is drawn from the live setting');
  assert.match(ui, /id="setContinue"\$\{s\.continueDrawing \? ' checked' : ''\}/);
  assert.match(ui, /id="setMeasure"\$\{s\.showMeasurements \? ' checked' : ''\}/);
});
