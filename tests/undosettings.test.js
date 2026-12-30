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
  const kit = {
    featureGroup: () => ({ options: {}, addTo() { return this; }, eachLayer() {}, hasLayer: () => false }),
    latLng: (a, b) => ({ lat: a, lng: b }),
    latLngBounds: () => ({ isValid: () => false }),
    tileLayer: () => ({ addTo() { return this; }, bringToBack() {} })
  };
  const ctx = { window: { MB: { kit } }, console: { warn() {}, log() {}, error() {} }, Math, Date, JSON, Object,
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
  MB.features = { draft: () => null, settleDraft() {}, leaveText() {}, rebuild: fn => fn() };
  MB.flushEdits = () => false;
  MB.clearAll = () => { Object.keys(objects).forEach(id => delete objects[id]); MB.state.layers = []; MB.groups = {}; MB.state.activeLayerId = null; };
  MB.restoreFeature = d => { const l = { mb: Object.assign({ id: d.id || MB.uid() }, d) }; objects[l.mb.id] = l; return l; };
  MB.serializeFeature = l => Object.assign({}, l.mb);
  MB.applyZOrder = () => {};
  MB.dropFromSelection = () => {};
  MB.on('project', () => events.push('project'));
  MB.on('units', () => events.push('units'));
  MB.on('features', () => events.push('features'));
  MB.on('layers', () => events.push('layers'));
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

/* ---------------------------------------------------------------- the units, the coordinate format, the data layers
 * The same rule: a step of history is the drawing. Undo used to put back the units and the coordinate format the
 * step was taken with - and the save that followed held the reverted ones - and to switch the data layers back to
 * how they were then. */

// What the status line, the labels and the measurements read (js/store.js), and which data layers are on.
const units = MB => ({ units: MB.state.units, shortUnit: MB.state.shortUnit, coordFormat: MB.state.coordFormat });
const layersOn = MB => Object.keys(MB.state.dataLayers || {}).filter(id => { const e = MB.state.dataLayers[id]; return e === true || (e && e.on); }).sort();

test('an undo step holds the drawing, not the units, the coordinate format or which data layers are on', () => {
  const { MB } = app();
  MB.dataCatalog = [{ id: 'airports', name: 'Airports', url: 'https://gis.example.com/air/FeatureServer/0' }];
  MB.state.dataLayers = { airports: { on: true, off: [] } };
  Object.assign(MB.state, { units: 'imperial', shortUnit: 'm', coordFormat: 'dms' });

  const step = MB.serializeProject({ noView: true }); // (what MB.commit writes into a step)
  assert.equal('units' in step, false, 'a step of history names no units');
  assert.equal('dataSources' in step, false, 'and no data layer');
  assert.equal(JSON.stringify(step).includes('airports'), false);

  const file = MB.serializeProject(); // what is written to the project file and to autosave
  assert.deepEqual(plain(file.units), { system: 'imperial', shortDistances: 'm', coordinates: 'dms' }, 'a saved project carries them as they stand');
  assert.deepEqual(plain(file.dataSources), [{ uri: 'https://gis.example.com/air/FeatureServer/0', name: 'Airports', enabled: true, hidden: [] }]);
});

test('undo and redo leave the units and the coordinate format as the user last set them', () => {
  const { MB } = app();
  draw(MB, 'a'); // drawn in metric, decimal degrees
  Object.assign(MB.state, { units: 'imperial', shortUnit: 'm', coordFormat: 'dms' }); // changed since (js/ui.js)
  MB.autosave();
  draw(MB, 'b');
  const chosen = units(MB);

  MB.undo();
  assert.deepEqual(units(MB), chosen, 'the undo took the object back, not the units');
  assert.deepEqual(Object.keys(MB.featureLayers), ['a'], 'and it really did take the object back');
  MB.redo();
  assert.deepEqual(units(MB), chosen, 'redo leaves them alone too');

  // and the other way round, back to metric with the project drawn in imperial
  Object.assign(MB.state, { units: 'metric', shortUnit: 'ft', coordFormat: 'dd' });
  const again = units(MB);
  MB.undo();
  assert.deepEqual(units(MB), again);
  MB.redo();
  assert.deepEqual(units(MB), again);
});

test('undo and redo leave the data layers switched on as the user left them', () => {
  const { MB } = app();
  MB.dataCatalog = [{ id: 'airports', name: 'Airports', url: 'https://gis.example.com/air/FeatureServer/0' },
    { id: 'parks', name: 'Parks', url: 'https://gis.example.com/parks/FeatureServer/0' }];
  draw(MB, 'a'); // drawn with none of them on
  MB.state.dataLayers = { airports: { on: true, off: ['x'] } }; // switched on since
  MB.autosave();
  draw(MB, 'b');

  const chosen = plain(MB.state.dataLayers);
  MB.undo();
  assert.deepEqual(layersOn(MB), ['airports'], 'the undo took the object back, not the layer');
  assert.deepEqual(plain(MB.state.dataLayers.airports.off), ['x'], 'what is hidden inside it is kept as well');
  assert.deepEqual(plain(MB.state.dataLayers), chosen, 'and the whole set is the one the user left: nothing added, nothing dropped');
  assert.deepEqual(Object.keys(MB.featureLayers), ['a'], 'and it really did take the object back');
  MB.redo();
  assert.deepEqual(plain(MB.state.dataLayers), chosen, 'redo leaves it alone too');

  // and the other way: switched off again, and one the user never had an opinion about, while the project was drawn
  // with the first one on - a step must not switch either of them back on
  MB.state.dataLayers = { airports: { on: false, off: ['y'] } };
  const off = plain(MB.state.dataLayers);
  MB.undo();
  assert.deepEqual(layersOn(MB), [], 'nothing is switched on again');
  assert.deepEqual(plain(MB.state.dataLayers), off, 'and what is hidden inside the one switched off is kept');
  assert.equal('parks' in MB.state.dataLayers, false, 'the one never touched is still not in the set at all');
  MB.redo();
  assert.deepEqual(plain(MB.state.dataLayers), off);
  assert.equal('parks' in MB.state.dataLayers, false);
});

test('what is saved after an undo holds the units and the layers the user chose, never the step\'s', () => {
  const { MB, saves } = app();
  MB.dataCatalog = [{ id: 'airports', name: 'Airports', url: 'https://gis.example.com/air/FeatureServer/0' }];
  draw(MB, 'a'); // metric, decimal degrees, nothing switched on
  Object.assign(MB.state, { units: 'imperial', coordFormat: 'dms' });
  MB.state.dataLayers = { airports: { on: true, off: [] } };
  draw(MB, 'b');

  saves.length = 0;
  MB.undo();
  MB.autosave(); // (js/storage.js saves after every change)
  const saved = saves[saves.length - 1];
  assert.deepEqual(plain(saved.units), { system: 'imperial', shortDistances: 'ft', coordinates: 'dms' }, 'the user\'s own units');
  assert.deepEqual(plain(saved.dataSources).map(d => [d.name, d.enabled]), [['Airports', true]], 'and the layer still on');
  assert.deepEqual(saved.features.map(f => f.id), ['a'], 'with the drawing as the undo left it');
});

// (also here, where the real js/project.js runs over the real settings: what a project file's own addresses do)
test('a project file\'s addresses are read once each, however many /query they hold', () => {
  // `/\/query.*$/` is retried from every /query in an address that has a line break after one, and `/\/+$/` from
  // every slash of a run: each try reads to the end of the text before it fails, so 30,000 of either took seconds
  // of the page's time - on every project opened, for every address in it.
  const { MB } = app();
  // a dataset the app knows, so the addresses in the file are really compared with one (the comparison is where the
  // cuts below are made: js/project.js, normUrl)
  MB.dataCatalog = [{ id: 'airports', name: 'Airports', url: 'https://gis.example.com/air/FeatureServer/0' }];
  const file = url => ({
    format: MB.PROJECT_FORMAT, schema: MB.PROJECT_SCHEMA, id: 'p' + Math.random(), name: 'Theirs',
    customDataSources: [{ id: 'c1', name: 'Nasty', url }],
    dataSources: [{ uri: url, name: 'Nasty', enabled: true, hidden: [] }],
    layers: [{ id: 'L9', name: 'Layer 1', visible: true }], features: []
  });
  // (30,000 /query took three seconds with the pattern this replaced, 60,000 slashes two: enough for a regression
  // to fail here in seconds, little enough that the test itself is instant)
  // (a line separator ends a line for a pattern as well, and is not taken out of an address as a line break is)
  for (const url of ['\n', '\u2028'].flatMap(end => ['https://gis.example.com/x' + '/query'.repeat(30000) + end + '/query',
    'https://gis.example.com/x' + '/'.repeat(60000) + end + 'q'])) { // (something after the line break: the ends are trimmed)
    MB.settings.dataServices = [];
    const t0 = Date.now();
    MB.loadProject(file(url));
    const took = Date.now() - t0;
    assert.ok(took < 1000, 'the project opens without the page being held up (' + took + ' ms)');
    assert.deepEqual(MB.settings.dataServices.map(d => d.name), ['Nasty'], 'and its service is taken on');
  }
});

test('a project file\'s address is taken without its tabs and line breaks, and refused for any other control character', () => {
  // A file written by hand, or by a tool that wraps its lines, carries a tab or a line break around a perfectly
  // good address, or in the middle of one: the browser drops those, so they are no part of it. Any other control
  // character inside it is another matter - no server can be asked for that - and then the source it belongs to is
  // left out, exactly as one with no address is.
  const { MB } = app();
  const good = 'https://gis.example.com/air/FeatureServer/0';
  const tile = 'https://t.example.com/{z}/{x}/{y}.png';
  const file = (url, tiles) => ({
    format: MB.PROJECT_FORMAT, schema: MB.PROJECT_SCHEMA, id: 'p' + Math.random(), name: 'Theirs',
    customDataSources: [{ id: 'c' + Math.random(), name: 'From the file', url }],
    tileProviders: [{ id: 'tp' + Math.random(), name: 'Tiles from the file', type: 'xyz', url: tiles }],
    layers: [{ id: 'L9', name: 'Layer 1', visible: true }], features: []
  });

  for (const around of ['\n', '\t', '\r\n', ' ']) {
    MB.settings.dataServices = []; MB.settings.providers = [];
    MB.loadProject(file(good + around, around + tile));
    assert.deepEqual(MB.settings.dataServices.map(d => d.name), ['From the file'],
      JSON.stringify(around) + ' around the address: the service is taken on');
    assert.equal(MB.settings.dataServices[0].url.trim(), good, 'at the address itself');
    assert.deepEqual(MB.settings.providers.map(d => d.name), ['Tiles from the file'], 'and so is the base map');
  }

  for (const inside of ['\n', '\t', '\r\n', '\n\t\t']) {
    MB.settings.dataServices = []; MB.settings.providers = [];
    MB.loadProject(file(good.replace('/air', '/a' + inside + 'ir'), tile.replace('{z}', inside + '{z}')));
    assert.deepEqual(MB.settings.dataServices.map(d => d.url), [good], JSON.stringify(inside) + ' inside it: the service at its address');
    assert.deepEqual(MB.settings.providers.map(d => d.url), [tile], 'and the base map');
  }

  for (const inside of ['\u0000', '\u000b', '\u0085']) {
    MB.settings.dataServices = []; MB.settings.providers = [];
    const broken = 'https://gis.example.com/air' + inside + '/FeatureServer/0';
    MB.loadProject(file(broken, 'https://t.example.com/' + inside + '{z}/{x}/{y}.png'));
    assert.deepEqual(MB.settings.dataServices, [], JSON.stringify(inside) + ' inside it: no address, so no service');
    assert.deepEqual(MB.settings.providers, [], 'and no base map either');
  }
});

test('the addresses a project file carries are still matched the way they always were', () => {
  const { MB } = app();
  const known = 'https://gis.example.com/air/FeatureServer/0';
  const file = url => ({
    format: MB.PROJECT_FORMAT, schema: MB.PROJECT_SCHEMA, id: 'p' + Math.random(), name: 'Theirs',
    customDataSources: [{ id: 'c' + Math.random(), name: 'From the file', url }],
    layers: [{ id: 'L9', name: 'Layer 1', visible: true }], features: []
  });
  // the same service, written the ways a server, a person or an export writes it: taken as the one already here
  const same = [known, known + '/query', known + '/query?where=1%3D1&outFields=*', known + '/query#part',
    known + '/query/', known + '/', known + '///',
    // the layer's other endpoints, which a person pastes as readily as /query
    known + '/queryRelatedRecords', known + '/queryAttachments?f=json', known + '/query/relatedRecords',
    'https://GIS.EXAMPLE.COM/air/FeatureServer/0', 'HTTPS://gis.example.com/air/FeatureServer/0/QUERY',
    'https://user:pw@gis.example.com/air/FeatureServer/0',
    // the ends of an address are trimmed, as they always were: a file written by hand, or by a tool that wraps its
    // lines, has a tab or a line break around a perfectly good address
    known + '\n', '\t' + known, known + '\r\n', '  ' + known + '  ',
    // and in the middle of one they are no part of it
    known.replace('/air', '/a\nir'), known + '/que\n\try'];
  for (const url of same) {
    MB.settings.dataServices = [{ id: 'c1', name: 'Pads', url: known }];
    MB.loadProject(file(url));
    assert.deepEqual(MB.settings.dataServices.map(d => d.name), ['Pads'], JSON.stringify(url) + ': the same service, not a second copy');
  }
  // and these are not that service: the path and the parameters are the server's business, letter by letter
  // and these are not that service: the path and the parameters are the server's business, letter by letter (a key
  // among them becomes the {key} placeholder, which is a parameter the address here does not have)
  const other = [known.replace('/0', '/1'), 'https://gis.example.com/AIR/FeatureServer/0',
    'https://gis.example.org/air/FeatureServer/0', known + '?token=abc',
    // and a name of its own is not the endpoint: what follows such a name is the service, so these are services in
    // their own right and not the one above
    // a service of its own whose name begins with that word, or is it: a name, not an endpoint
    'https://gis.example.com/query_results/FeatureServer/0', 'https://gis.example.com/query/FeatureServer/0'];
  for (const url of other) {
    MB.settings.dataServices = [{ id: 'c1', name: 'Pads', url: known }];
    MB.loadProject(file(url));
    assert.deepEqual(MB.settings.dataServices.map(d => d.name), ['Pads', 'From the file'], JSON.stringify(url) + ': a service of its own');
  }
});

test('a project opened or switched to brings its own units and data layers', () => {
  const { MB } = app();
  MB.dataCatalog = [{ id: 'airports', name: 'Airports', url: 'https://gis.example.com/air/FeatureServer/0' },
    { id: 'parks', name: 'Parks', url: 'https://gis.example.com/parks/FeatureServer/0' }];
  Object.assign(MB.state, { units: 'imperial', coordFormat: 'dms' });
  MB.state.dataLayers = { airports: { on: true, off: [] } };
  MB.loadProject({
    format: MB.PROJECT_FORMAT, schema: MB.PROJECT_SCHEMA, id: 'p2', name: 'Theirs',
    units: { system: 'metric', shortDistances: 'm', coordinates: 'dm' },
    // the file has the one in hand switched off and another one on: opening it is not an undo, so what it says goes
    dataSources: [{ uri: 'https://gis.example.com/air/FeatureServer/0', name: 'Airports', enabled: false, hidden: [] },
      { uri: 'https://gis.example.com/parks/FeatureServer/0', name: 'Parks', enabled: true, hidden: ['p9'] }],
    layers: [{ id: 'L9', name: 'Layer 1', visible: true }], features: []
  });
  assert.deepEqual(units(MB), { units: 'metric', shortUnit: 'm', coordFormat: 'dm' }, 'the project that was opened decides');
  assert.deepEqual(layersOn(MB), ['parks'], 'the layer the file has on is on, and the one that was in hand is off');
  assert.deepEqual(plain(MB.state.dataLayers.parks.off), ['p9'], 'with what the file hides inside it');
  assert.equal(MB.state.dataLayers.airports.on, false, 'the one in hand was switched off, not simply left out');

  // an older file that names neither: the defaults, not whatever was in hand
  Object.assign(MB.state, { units: 'imperial', coordFormat: 'dms' });
  MB.loadProject({ format: MB.PROJECT_FORMAT, schema: MB.PROJECT_SCHEMA, id: 'p3', name: 'Bare', layers: [{ id: 'L8', name: 'Layer 1' }], features: [] });
  assert.deepEqual(units(MB), { units: 'metric', shortUnit: 'ft', coordFormat: 'dd' }, 'the units a project starts with');
  assert.deepEqual(layersOn(MB), [], 'and nothing switched on');
});

test('a step that did carry units or data layers is still not allowed to change them', () => {
  const { MB } = app();
  MB.dataCatalog = [{ id: 'airports', name: 'Airports', url: 'https://gis.example.com/air/FeatureServer/0' }];
  Object.assign(MB.state, { units: 'imperial', coordFormat: 'dms' });
  MB.state.dataLayers = { airports: { on: true, off: [] } };
  const held = MB.serializeProject({ noView: true });
  held.units = { system: 'metric', shortDistances: 'm', coordinates: 'dd' };   // a snapshot from an older build
  held.dataSources = [{ uri: 'https://gis.example.com/air/FeatureServer/0', name: 'Airports', enabled: false, hidden: [] }];
  MB.loadProject(held, { keepView: true, keepHistory: true }); // exactly how MB.undo and MB.redo load one
  assert.deepEqual(units(MB), { units: 'imperial', shortUnit: 'ft', coordFormat: 'dms' }, 'the units in hand stand');
  assert.deepEqual(layersOn(MB), ['airports'], 'and so does the layer that is on');
});

test('after an undo the units and the data panel are told, so both show what was kept', () => {
  const { MB, events } = app();
  draw(MB, 'a');
  Object.assign(MB.state, { units: 'imperial', coordFormat: 'dms' });
  draw(MB, 'b');
  events.length = 0;
  MB.undo();
  assert.ok(events.includes('units'), 'the status line, the labels and every measurement are told (js/store.js, MB.emit)');
  assert.ok(events.includes('project'), 'and the data panel is drawn anew');

  // what the panels read is the live state, so the kept values are what they show
  const ui = read('js/ui.js');
  assert.match(ui, /MB\.on\('units', u => \{/, 'the top bar, the scale and every tooltip follow the units event');
  assert.match(ui, /id="setCoordFormat"[\s\S]{0,400}\(s\.coordFormat \|\| 'dd'\) === v/, 'the coordinate format is drawn from the live state');
  const dl = read('js/datalayers.js');
  // the panel puts the datasets back the way the live state has them, entry by entry (js/datalayers.js, applyState)
  assert.match(dl, /applyState\(\) \{\s*const want = \(MB\.state\.dataLayers\) \|\| \{\};/, 'the data layers are read from the live state too');
  assert.match(dl, /if \(on && !this\.sets\[id\]\.enabled\) this\.enable\(id\);/, 'and one that reads as on there is switched on');
  assert.match(read('js/app.js'), /MB\.on\('project', \(\) => MB\.data\.applyState\(\)\)/, 'which applyState puts on the map after a load');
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
  // (nothing is armed with a copy of the setting any more: the tool in hand reads it on every search for a catch,
  // js/edit/core.js - which is what tests/snapping.test.js holds it to)
  assert.match(read('js/edit/core.js'), /if \(!MB\.state\.snapping \|\| opts\.alt\) return best;/,
    'and what is caught is decided from the setting as it stands');
  const ui = read('js/ui.js');
  assert.match(ui, /MB\.on\('project', \(\) => \{ MB\.ui\.renderSettings\(\);/);
  assert.match(ui, /id="setSnap"\$\{s\.snapping \? ' checked' : ''\}/, 'and the checkbox is drawn from the live setting');
  assert.match(ui, /id="setContinue"\$\{s\.continueDrawing \? ' checked' : ''\}/);
  assert.match(ui, /id="setMeasure"\$\{s\.showMeasurements \? ' checked' : ''\}/);
});

/* ------------------------------------------------------------------------------------- the active layer
 * The same rule once more: a step of history is the drawing, and which layer the user is working in is not. Undo
 * used to put the user back into the layer the step was taken in. A step still carries an active layer, because a
 * step can take away the one the user is in (its creation undone, its deletion redone) and then the step's own is
 * the layer to go back to. */

test('undo and redo leave the active layer where the user put it', () => {
  const { MB } = app();
  const first = MB.activeLayer().id;
  draw(MB, 'a');
  const second = MB.createLayer('Layer 2').id; // added and drawn in: the active layer from here on
  MB.commit('add layer');
  draw(MB, 'b');
  MB.setActiveLayer(first); // the user goes back to the first layer (js/ui.js: a click on its row)

  MB.undo();
  assert.equal(MB.state.activeLayerId, first, 'the undo took the object back, not the user out of the layer');
  assert.deepEqual(Object.keys(MB.featureLayers), ['a'], 'and it really did take the object back');
  MB.redo();
  assert.equal(MB.state.activeLayerId, first, 'redo leaves the user there too');
  assert.deepEqual(Object.keys(MB.featureLayers).sort(), ['a', 'b']);

  // and the other way round, with the user in the layer the steps were taken in
  MB.setActiveLayer(second);
  MB.undo();
  assert.equal(MB.state.activeLayerId, second);
  MB.redo();
  assert.equal(MB.state.activeLayerId, second);
});

// The layer the step recorded and the last layer are two different layers in both tests below: falling back to the
// step's own is what is asked for, and falling back straight to the last layer would not do.
const last = MB => MB.state.layers[MB.state.layers.length - 1].id;

test('an undo that takes the active layer away falls back to the one the step recorded', () => {
  const { MB } = app();
  const first = MB.activeLayer().id;
  const second = MB.createLayer('Layer 2').id;
  MB.setActiveLayer(first); // the user works in the first layer
  draw(MB, 'a'); // (so the step holds two layers, the first one active)
  const third = MB.createLayer('Layer 3').id; // added, and the layer the user is in from here on
  MB.commit('add layer');

  MB.undo(); // the layer the user is in goes with the step that added it
  assert.equal(MB.getLayer(third), undefined, 'the layer really was taken away');
  assert.equal(MB.state.activeLayerId, first, 'so the step\'s own active layer stands');
  assert.equal(last(MB), second, '(and it is not simply the last layer that was taken)');

  MB.redo(); // the layer is there again, but the user is in the first one now and stays there
  assert.equal(MB.state.activeLayerId, first, 'a redo does not move the user either');
});

test('a redo that takes the active layer away falls back to the one the step recorded', () => {
  const { MB } = app();
  const first = MB.activeLayer().id;
  const second = MB.createLayer('Layer 2').id;
  const third = MB.createLayer('Layer 3').id;
  MB.setActiveLayer(first);
  draw(MB, 'a'); // (a step with all three layers, the first one active)
  MB.map = { removeLayer() {} }; // (MB.removeLayer takes the layer's group off the map: js/store.js)
  MB.removeLayer(third);
  MB.map = null;
  MB.commit('delete layer');

  MB.undo(); // the layer is back, and the user is left in the first one, where they were
  assert.ok(MB.getLayer(third), 'the deleted layer is back');
  assert.equal(MB.state.activeLayerId, first);

  MB.setActiveLayer(third); // the user moves into it again, and then redoes the deletion
  MB.redo();
  assert.equal(MB.getLayer(third), undefined, 'the layer is gone again');
  assert.equal(MB.state.activeLayerId, first, 'and the step\'s own active layer stands');
  assert.equal(last(MB), second, '(and it is not simply the last layer that was taken)');
});

test('a step whose own active layer is gone too falls back to the last layer', () => {
  const { MB } = app();
  const held = {
    format: MB.PROJECT_FORMAT, schema: MB.PROJECT_SCHEMA, id: MB.state.projectId, name: 'Held',
    layers: [{ id: 'L1', name: 'Layer 1', visible: true }, { id: 'L2', name: 'Layer 2', visible: true }],
    activeLayer: 'gone', features: []
  };
  MB.loadProject(held, { keepView: true, keepHistory: true }); // exactly how MB.undo and MB.redo load one
  assert.equal(MB.state.activeLayerId, 'L2', 'the last layer, as it always was when nothing else is there');
});

test('a project opened or switched to brings its own active layer, and a saved project records one', () => {
  const { MB } = app();
  const first = MB.activeLayer().id;
  const second = MB.createLayer('Layer 2').id; // where the user is when the other project is opened
  assert.equal(MB.state.activeLayerId, second);
  const file = {
    format: MB.PROJECT_FORMAT, schema: MB.PROJECT_SCHEMA, id: 'p2', name: 'Theirs',
    // the file holds both layers, the first one active: opening it is not an undo, so what it says goes
    layers: [{ id: first, name: 'Layer 1', visible: true }, { id: second, name: 'Layer 2', visible: true }],
    activeLayer: first, features: []
  };
  MB.loadProject(file);
  assert.equal(MB.state.activeLayerId, first, 'the project that was opened decides, though the layer in hand is in it too');
  assert.equal(MB.serializeProject().activeLayer, first, 'and a saved project still records its active layer');

  // an older file that names none: the last layer, as it always was
  MB.loadProject({ format: MB.PROJECT_FORMAT, schema: MB.PROJECT_SCHEMA, id: 'p3', name: 'Bare',
    layers: [{ id: 'L7', name: 'Layer 1' }, { id: 'L6', name: 'Layer 2' }], features: [] });
  assert.equal(MB.state.activeLayerId, 'L6');
});

test('moving to another layer is no change: no step of history, nothing saved', () => {
  const { MB, saves } = app();
  draw(MB, 'a');
  MB.createLayer('Layer 2');
  MB.commit('add layer');
  const steps = MB.history.undo.length;
  saves.length = 0;

  MB.setActiveLayer(MB.state.layers[0].id);
  assert.equal(MB.history.undo.length, steps, 'moving to another layer is nothing to undo');
  assert.equal(saves.length, 0, 'and nothing is saved for it');
});

// A step is compared with the one before it to see whether anything changed, and the active layer is no part of
// that comparison either. It used to be: after an undo had left the user in their own layer, the live state differed
// from the step on top by that field alone, so the next commit that changed nothing - a click on the style a shape
// already has - recorded a step and emptied redo, and what the user had just undone could not be redone.
test('a commit that changes nothing is no step, whatever layer the user is working in', () => {
  const { MB } = app();
  const first = MB.activeLayer().id;
  draw(MB, 'a');
  MB.createLayer('Layer 2');
  MB.commit('add layer');
  draw(MB, 'b');
  MB.setActiveLayer(first); // the user goes back to the first layer (js/ui.js: a click on its row)
  MB.undo();
  const steps = MB.history.undo.length, redo = MB.history.redo.length;
  assert.equal(redo, 1, 'there is something to redo');

  MB.commit('nothing changed'); // the app commits after any edit, even one that set what was already set
  assert.equal(MB.history.undo.length, steps, 'a commit that changes nothing records no step');
  assert.equal(MB.history.redo.length, redo, 'and leaves what there was to redo');
  MB.redo();
  assert.deepEqual(Object.keys(MB.featureLayers).sort(), ['a', 'b'], 'which can still be redone');

  // and with no undo in it at all: the user moves to another layer, then makes a change that changes nothing
  const before = MB.history.undo.length;
  MB.setActiveLayer(first);
  MB.commit('nothing changed');
  assert.equal(MB.history.undo.length, before, 'moving layer and committing nothing is still no step');
});

test('a step carries the active layer it was taken with, beside the drawing and not inside it', () => {
  const { MB } = app();
  draw(MB, 'a');
  const step = MB.history.undo[MB.history.undo.length - 1];
  assert.equal(step.activeLayer, MB.activeLayer().id, 'the step knows which layer it was taken in');
  assert.equal('activeLayer' in plain(JSON.parse(step.json)), false, 'and its snapshot does not, so no comparison sees it');
});

test('after an undo the layers panel is told, so it marks the active layer that was kept', () => {
  const { MB, events } = app();
  const first = MB.activeLayer().id;
  draw(MB, 'a');
  MB.createLayer('Layer 2');
  MB.commit('add layer');
  draw(MB, 'b');
  MB.setActiveLayer(first);
  events.length = 0;
  MB.undo();
  assert.equal(MB.state.activeLayerId, first);
  assert.ok(events.includes('layers'), 'the layers panel is drawn anew (js/store.js, MB.emit)');

  // what it draws is the live state, so the kept layer is the one it marks
  const ui = read('js/ui.js');
  assert.match(ui, /const active = MB\.activeLayer\(\);/, 'the panel reads the active layer from the live state');
  assert.match(ui, /const isActive = active && active\.id === l\.id;/, 'and marks that row');
  assert.match(ui, /MB\.on\('layers', \(\) => \{ MB\.ui\.renderLayersSoon\(\);/, 'which the layers event puts on the screen');
  assert.match(read('js/tools.js'), /MB\.on\('layers', \(\) => this\.refreshDraw\(\)\);/, 'and the draw tool is armed for the kept layer');
});

/* ---------------------------------------------------------------- a stored project written to a file unopened */

test('a very old autosave is lifted to today\'s schema on its way to a file, and no key goes with it', () => {
  const { MB } = app();
  const old = JSON.parse(read('tests/fixtures/projects/schema1.in.json'));
  // every place a definition of that age can hold a credential, besides the key fields the fixture has
  old.display.providers[0].url = 'https://user:SECRET@tiles.example.com/old/{z}/{x}/{y}.png?apikey=SECRET&v=2';
  old.display.providers[0].key = 'SECRET';
  old.display.dataServices[0].url += '?token=SECRET';
  old.display.dataServices[0].key = 'SECRET';
  old.display.basemapOptions.thunderforest = 'SECRET';
  old.display.adsb.sources.dump1090.url = 'http://user:SECRET@10.0.0.5/aircraft.json';
  old.dataLayers['custom:old-data'] = { on: true, off: [] };
  MB.adsb = { sources: [{ id: 'dump1090', kind: 'receiver' }] };

  const out = plain(MB.projectForFile(old));
  assert.ok(!JSON.stringify(out).includes('SECRET'), 'not one of them is in the file');
  assert.equal(out.format, MB.PROJECT_FORMAT);
  assert.equal(out.schema, MB.PROJECT_SCHEMA);
  assert.equal(out.name, 'Schema 1 project', 'the name it had, which that schema kept somewhere else');
  assert.deepEqual(out.features.map(f => f.id), old.features.map(f => f.id), 'and everything drawn');
  assert.equal(out.tileProviders[0].url, 'https://tiles.example.com/old/{z}/{x}/{y}.png?apikey={key}&v=2');
  assert.equal(out.basemap.tiles, out.tileProviders[0].url, 'the base map is still the one it used');
  assert.equal(out.dataSources.find(d => d.name === 'Old service').enabled, true);
  assert.ok(JSON.stringify(old).includes('SECRET'), 'the stored copy itself is left as it was');
});

test('an old autosave that names this device\'s own sources takes them along, so another device has them too, and no key', () => {
  const { MB } = app();
  const mine = { id: 'mine', name: 'Mine', type: 'xyz', url: 'https://t.example.com/{z}/{x}/{y}.png?key=SECRET', key: 'SECRET', maxZoom: 17, attribution: 'Mine', subdomains: 'abc', tileSize: 512 };
  MB.settings.providers = [mine, { id: 'other', name: 'Not used', url: 'https://o.example.com/{z}/{x}/{y}.png' }];
  MB.settings.dataServices = [{ id: 'pads', name: 'Pads', url: 'https://gis.example.com/Pads/FeatureServer/0?token=SECRET', color: '#123456', minZoom: 9, point: true, key: 'SECRET' },
    { id: 'none', name: 'Not used', url: 'https://gis.example.com/None/FeatureServer/0' }];
  MB.getProvider = id => MB.settings.providers.find(p => p.id === id);
  // as 0.2.0 wrote it: the names, and no definitions at all
  const old = { app: 'map-builder', version: 1, projectName: 'Old', basemap: 'custom:mine', dataLayers: { 'custom:pads': { on: true, off: [] } }, layers: [], features: [] };
  const out = plain(MB.projectForFile(old));
  assert.ok(!JSON.stringify(out).includes('SECRET'));
  assert.deepEqual(out.tileProviders, [{ id: 'mine', name: 'Mine', type: 'xyz', url: 'https://t.example.com/{z}/{x}/{y}.png?key={key}', maxZoom: 17, attribution: 'Mine', subdomains: 'abc', tileSize: 512 }]);
  assert.deepEqual(out.customDataSources, [{ id: 'pads', name: 'Pads', url: 'https://gis.example.com/Pads/FeatureServer/0?token={key}', color: '#123456', minZoom: 9, point: true }]);

  // the file on a device that has never heard of either
  const there = app().MB;
  there.loadProject(out);
  assert.deepEqual(plain(there.settings.providers).map(p => p.name), ['Mine'], 'the base map is there');
  assert.deepEqual(plain(there.settings.dataServices).map(p => p.name), ['Pads'], 'and the data layer');
  const layer = 'custom:' + there.settings.dataServices[0].id;
  assert.equal(there.state.dataLayers[layer].on, true, 'switched on, as it was');
  // and opened here, nothing is added a second time
  MB.loadProject(old);
  assert.equal(MB.settings.providers.length, 2);
  assert.equal(MB.settings.dataServices.length, 2);
  assert.equal(MB.settings.providers[0].key, 'SECRET', 'with the key left where it was');
});

test('a credential among what a WMS server is asked with stays on this device, where the map goes on using it', () => {
  const { MB } = app();
  const at = { lat: 1, lng: 2 };
  MB.map = { getCenter: () => at, getZoom: () => 5, setView() {}, on() {}, addLayer() {}, removeLayer() {}, hasLayer: () => false };
  MB.basemaps = {}; MB.builtinKeyGroups = {}; MB.setBasemap = key => { MB.state.basemap = key; };
  MB.currentStyle = MB.measureStyle = MB.defaultStyle = MB.defaultMeasureStyle = {};
  MB.safeAttribution = s => s || '';
  MB.mapSources = { safeWmsParams: p => p };
  const secrets = { token: 'SECRET', API_KEY: 'SECRET', 'access%5Ftoken': 'SECRET', Password: 'SECRET' };
  const harmless = { MAP: '/maps/a.map', TIME: '2026', LAYERS: 'a', styles: 'dark', FORMAT: 'image/png', version: '1.3.0' };
  const mine = { id: 'w', name: 'Ours', type: 'wms', url: 'https://w.example.com/wms', layers: 'a', styles: 'dark', format: 'image/png', version: '1.3.0',
    wmsParams: Object.assign({}, secrets, harmless) };
  MB.settings.providers = [mine];
  MB.getProvider = id => MB.settings.providers.find(p => p.id === id);
  MB.state.basemap = 'custom:w';

  // an ordinary save: the saved file, the autosave, the files kept on disk and the cloud copy are all made of it
  const p = plain(MB.serializeProject());
  assert.ok(!JSON.stringify(p).includes('SECRET'), 'not one of them is in the project');
  assert.deepEqual(p.tileProviders, [Object.assign({}, mine, { wmsParams: harmless })], 'and everything else is');

  // opened again on this device: the same base map, still asked for with the credential
  MB.loadProject(p);
  assert.equal(MB.settings.providers.length, 1);
  assert.equal(MB.state.basemap, 'custom:w');
  assert.equal(MB.baseMapSpec('custom:w').params.token, 'SECRET');

  // stored by an earlier version, credential and all: it goes out without, and the stored copy is left as it was
  const stored = Object.assign({}, p, { tileProviders: [mine] });
  assert.deepEqual(plain(MB.withoutCredentials(stored)), p);
  assert.equal(stored.tileProviders[0].wmsParams.token, 'SECRET');
  assert.deepEqual(plain(MB.withoutCredentials({ tileProviders: [null] })), { tileProviders: [null] });

  // and such a file opened where the map is not known still draws it, and is not saved with it again
  MB.settings.providers = [];
  MB.loadProject(stored);
  assert.equal(MB.baseMapSpec(MB.state.basemap).params.token, 'SECRET');
  assert.ok(!JSON.stringify(MB.serializeProject()).includes('SECRET'));
});

test('two sources told apart only by a credential: the project opens with the one it was saved with', () => {
  const { MB } = app();
  MB.map = { getCenter: () => ({ lat: 1, lng: 2 }), getZoom: () => 5, setView() {}, on() {}, addLayer() {}, removeLayer() {}, hasLayer: () => false };
  MB.basemaps = {}; MB.builtinKeyGroups = {}; MB.setBasemap = key => { MB.state.basemap = key; };
  MB.currentStyle = MB.measureStyle = MB.defaultStyle = MB.defaultMeasureStyle = {};
  const of = (id, ticket) => ({ id, name: id, type: 'wms', url: 'https://w.example.com/wms?ticket=' + ticket, layers: 'a', format: 'image/png', tileSize: 256 });
  MB.settings.providers = [of('one', 'SECRET-1'), of('two', 'SECRET-2')];
  MB.getProvider = id => MB.settings.providers.find(p => p.id === id);
  MB.state.basemap = 'custom:two';
  const p = plain(MB.serializeProject());
  assert.ok(!JSON.stringify(p).includes('SECRET'));
  MB.state.basemap = 'osm';
  MB.loadProject(p);
  assert.equal(MB.state.basemap, 'custom:two');
  assert.equal(MB.settings.providers.length, 2);
});

test('what no save writes does not reach the file from a stored copy, wherever it is', () => {
  const { MB } = app();
  const saved = JSON.parse(read('tests/fixtures/projects/settings.gengis'));
  saved.features = JSON.parse(read('tests/fixtures/projects/shapes.gengis')).features;
  saved.tileProviders.push({ id: 'b', name: 'Blend', type: 'multi', url: 'https://a.example.com/{z}/{x}/{y}.png', alphas: [1],
    sublayers: [{ type: 'xyz', url: 'https://a.example.com/{z}/{x}/{y}.png', minZoom: 0, maxZoom: 9, tms: true }] },
  { id: 'w', name: 'WMS', type: 'wms', url: 'https://w.example.com/wms', layers: 'a', group: 'Ours', wmsParams: { MAP: 'x' }, bounds: [[1, 2], [3, 4]] });
  assert.deepEqual(plain(MB.projectForFile(saved)), saved, 'everything a save writes is kept');

  const dirty = JSON.parse(JSON.stringify(saved)), blend = dirty.tileProviders.length - 2;
  for (const o of [dirty, dirty.basemap, dirty.generator, dirty.view, dirty.layers[0], dirty.features[0], dirty.liveTraffic, dirty.liveTraffic.sources[0],
    dirty.vesselTraffic, dirty.drones, dirty.dataSources[0], dirty.customDataSources[0], dirty.tileProviders[0], dirty.tileProviders[blend].sublayers[0]]) {
    Object.assign(o, { key: 'SECRET', headers: { Authorization: 'SECRET' } });
  }
  dirty.tileProviders[blend + 1].wmsParams.token = 'SECRET';
  assert.deepEqual(plain(MB.projectForFile(dirty)), saved, 'and nothing else');
});

test('a project saved by this version goes to a file exactly as it is stored', () => {
  const { MB } = app();
  for (const name of ['shapes', 'markers-text', 'images-ink', 'settings']) {
    const saved = JSON.parse(read('tests/fixtures/projects/' + name + '.gengis'));
    assert.equal(JSON.stringify(MB.projectForFile(saved)), JSON.stringify(saved), name);
  }
});
