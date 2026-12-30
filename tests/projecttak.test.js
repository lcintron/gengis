'use strict';
// Nothing about TAK leaves this device inside a project. The server's address, the callsign, the team, the device's
// own uid and every switch are settings (MB.settings.tak); the only TAK an object carries is which event it is, and
// that is its uid and its CoT type, nothing else. The real js/features.js, js/project.js and js/settings.js run in a
// sandbox here, and every copy a project is written as - a save, a file written without being opened, and the one
// cloud sync uploads - is looked through. (The certificate never reaches the page at all: tests/tak.test.js.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const plain = v => JSON.parse(JSON.stringify(v));

// What a device with TAK in use has in its settings: an address, a callsign, a team and the uid its positions go
// out under. None of it is a secret, and none of it is any project's business.
const SETTINGS = {
  host: '10.9.8.7:8089', port: 8089, on: true, labels: true, shapes: true,
  uid: 'GenGIS-0123456789abcdef', callsign: 'RANGER-7', team: 'Magenta', role: 'Medic',
  self: true, selfEvery: 10, mav: true, ping: true
};
// The words that must not turn up in a project, whichever copy it is written as.
const SECRETS = ['10.9.8.7', 'RANGER-7', '0123456789abcdef', 'Magenta', 'Medic'];

/* A page with the real project code, as far as a project needs one. Objects are made by hand (a layer with its mb
 * and the one geometry call MB.serializeFeature makes for its kind), so no map kit is needed. */
function page() {
  const kept = {};
  const MB = {
    APP: { name: 'GenGIS', version: '0' },
    state: { layers: [], svgLibrary: {}, dataLayers: {}, basemap: 'osm', projectId: 'P1', projectName: 'Mine', units: 'metric' },
    featureLayers: {}, basemaps: { osm: { name: 'OSM', url: 'https://tile.example.org/{z}/{x}/{y}.png' } },
    builtinKeyGroups: {}, dataCatalog: [], defaultStyle: {}, defaultMeasureStyle: {}, currentStyle: {}, measureStyle: {},
    map: { getCenter: () => ({ lat: 1, lng: 2 }), getZoom: () => 5, setView() {} }, chosenZoom: () => 5,
    features: { draft: () => null, rebuild: fn => fn() }, batch: fn => fn(), clearAll: () => { MB.state.layers = []; },
    createLayer: (name, o) => { MB.state.layers.push({ id: (o && o.id) || 'L1', name }); },
    getLayer: id => MB.state.layers.find(l => l.id === id),
    applyZOrder() {}, resetHistory() {}, on() {}, flushEdits() {}, emit() {}, setBasemap() {},
    toast: m => MB.toasts.push(m), toasts: [], warned: [], storedItem: () => null,
    getProvider: () => null, unitSystems: { metric: {} },
    // (js/features.js reads these two as it loads; nothing here draws anything)
    kit: { ImageOverlay: Object.assign(function () {}, { extend: () => class {}, prototype: { _reset() {}, _animateZoom() {} } }), Util: { falseFn: () => false } },
    projects: { flush: async () => true, markFileBacked() {}, beforeOpen: async () => true, loadFailed() {}, fileBacked: true }
  };
  const ctx = {
    window: { MB, addEventListener() {}, removeEventListener() {} }, MB,
    console: { warn: (...a) => MB.warned.push(a.join(' ')), log() {}, error: (...a) => MB.warned.push(a.join(' ')) },
    localStorage: { getItem: k => kept[k] || null, setItem: (k, v) => { kept[k] = v; }, removeItem: k => { delete kept[k]; } },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    document: { addEventListener() {}, createElement: () => ({ style: {}, appendChild() {} }), activeElement: null }
  };
  ctx.window.window = ctx.window;
  vm.createContext(ctx);
  for (const f of ['util', 'store', 'features', 'settings', 'project', 'storage']) {
    vm.runInContext(read('js/' + f + '.js'), ctx, { filename: 'js/' + f + '.js' });
  }
  MB.settings = Object.assign(MB.settings || {}, { providers: [], search: {}, keys: {}, tak: plain(SETTINGS) });
  MB.state.layers = [{ id: 'L1', name: 'Layer 1', visible: true }]; // (no map, so no group to make: js/store.js)
  MB.state.activeLayerId = 'L1';
  return MB;
}

// One object of the project, with the TAK event it came from, without a map to draw it on.
function object(MB, d) {
  const mb = Object.assign({ id: d.id, layerId: 'L1', type: d.type, name: d.name || '', style: { color: '#ff0000' } }, d.mb || {});
  if (d.tak) mb.tak = d.tak;
  const layer = {
    mb,
    getLatLng: () => ({ lat: 10.5, lng: -20.25 }),
    getLatLngs: () => (d.type === 'polygon' ? [[{ lat: 1, lng: 2 }, { lat: 1, lng: 3 }, { lat: 2, lng: 3 }]] : [{ lat: 1, lng: 2 }, { lat: 1, lng: 3 }]),
    getRadius: () => 250
  };
  MB.featureLayers[d.id] = layer;
  return layer;
}

// Every copy of the project that is ever written: the save, a stored copy written to a file without being opened,
// the one cloud sync uploads, and an undo step.
function copies(MB) {
  const saved = plain(MB.serializeProject());
  return {
    saved,
    file: plain(MB.projectForFile(plain(saved))),
    cloud: plain(MB.withoutCredentials(plain(saved))),
    step: plain(MB.serializeProject({ noView: true }))
  };
}

test('a project carries no TAK setting of this device: no server, no callsign, no team, no device uid', () => {
  const MB = page();
  object(MB, { id: 'f1', type: 'marker', name: 'From TAK', tak: { uid: 'ATAK-9', type: 'b-m-p-s-m' } });
  object(MB, { id: 'f2', type: 'polygon', name: 'Area', tak: { uid: 'AREA-1', type: 'u-d-f' } });
  object(MB, { id: 'f3', type: 'line', name: 'Mine' });
  for (const [what, p] of Object.entries(copies(MB))) {
    const text = JSON.stringify(p);
    for (const secret of SECRETS) assert.ok(!text.includes(secret), what + ' carries ' + secret);
    // and no `tak` key at all outside the objects' own
    const copy = plain(p);
    (copy.features || []).forEach(f => { delete f.tak; });
    assert.ok(!JSON.stringify(copy).includes('"tak"'), what + ': the only tak in a project is an object\'s own');
  }
  assert.deepEqual(plain(MB.settings.tak), SETTINGS, 'and the device keeps its own settings as they were');
});

test('an object\'s tak is its uid and its CoT type, and nothing else, in every copy that is written', () => {
  const MB = page();
  object(MB, { id: 'f1', type: 'marker', tak: { uid: 'ATAK-9', type: 'b-m-p-s-m' } });
  object(MB, { id: 'f2', type: 'circle', tak: { uid: 'CIRC-1', type: 'u-d-c-c' } });
  object(MB, { id: 'f3', type: 'line' });
  for (const [what, p] of Object.entries(copies(MB))) {
    const taks = (p.features || []).map(f => f.tak);
    assert.deepEqual(taks, [{ uid: 'ATAK-9', type: 'b-m-p-s-m' }, { uid: 'CIRC-1', type: 'u-d-c-c' }, undefined], what);
    for (const t of taks.filter(Boolean)) assert.deepEqual(Object.keys(t).sort(), ['type', 'uid'], what + ': those two fields only');
  }
});

test('whatever a stored project holds under an object\'s tak, a file is written with those two fields', () => {
  const MB = page();
  // A file from another version, or one written by hand: anything beside the two fields is not carried on.
  const stored = {
    format: 'gengis-project', schema: 2, id: 'P2', name: 'Theirs',
    features: [
      { id: 'f1', type: 'marker', latlng: [1, 2], style: {}, tak: { uid: 'ATAK-9', type: 'b-m-p-s-m', host: '10.9.8.7:8089', callsign: 'RANGER-7', sent: true } },
      { id: 'f2', type: 'marker', latlng: [1, 2], style: {}, tak: 'ATAK-8' },
      { id: 'f3', type: 'marker', latlng: [1, 2], style: {} },
      { id: 'f4', type: 'marker', latlng: [1, 2], style: {}, tak: { uid: 'u'.repeat(200), type: 'b-m-p-s-m' } },
      { id: 'f5', type: 'marker', latlng: [1, 2], style: {}, tak: { uid: 7, type: 9 } },
      { id: 'f6', type: 'marker', latlng: [1, 2], style: {}, tak: { uid: 'ATAK-7' } }
    ]
  };
  const before = plain(stored);
  const out = plain(MB.projectForFile(stored));
  assert.deepEqual(out.features[0].tak, { uid: 'ATAK-9', type: 'b-m-p-s-m' });
  assert.equal(out.features[1].tak, undefined, 'a tak that is no reference at all is none');
  assert.equal('tak' in out.features[2], false);
  // the same check MB.addFeature makes when one is opened: two strings, each within the lengths MB.cot allows
  assert.equal('tak' in out.features[3], false, 'a uid past the limit is no reference');
  assert.equal('tak' in out.features[4], false, 'nor are numbers');
  assert.equal('tak' in out.features[5], false, 'nor half of one');
  for (const secret of SECRETS) assert.ok(!JSON.stringify(out).includes(secret), 'and nothing of it reaches the file: ' + secret);
  assert.deepEqual(stored, before, 'the stored copy is left as it was');
  // (and an object opened on this device keeps those two fields only: tests/cot.test.js, through MB.addFeature)
});

test('the settings a project is written from are never asked for the TAK ones', () => {
  // The address, the callsign and the switches live in MB.settings.tak, which nothing that writes a project reads.
  for (const f of ['project.js', 'storage.js', 'projectstore.js', 'cloudsync.js', 'cloudui.js', 'desktopfiles.js']) {
    assert.doesNotMatch(read('js/' + f), /settings\.tak\b|\btak:\s/, 'js/' + f);
  }
  // and the saved-fields list names tak among an object's fields, so an imported object keeps knowing its event
  assert.match(read('js/project.js'), /features: \['[^']*\btak\b/);
});
