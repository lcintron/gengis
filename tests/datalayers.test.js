'use strict';
// The credits the data layers put on the map (js/datalayers.js): a layer credits its source while it is on and takes
// that credit back when it goes off, a credit several layers share stays until the last of them is off, and a service
// the user added is credited with what the service itself declares - as text, never as markup - or with the name it
// was added under. The real module runs in a sandbox with a stub map whose credits control counts each text exactly
// as the map library's does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..'); // (GENGIS_ROOT: run the tests against another copy of the code)

// The two credits the app has always shown, written out here so a change to either is a failing test and not a
// silent change of what the map says.
const FAA_CREDIT = '<a href="https://udds-faa.opendata.arcgis.com/" target="_blank" rel="noopener">FAA UDDS</a>';
const ESRI_CREDIT = 'Boundaries &copy; Esri';

function makeData(opts) {
  opts = opts || {};
  // The map's credits control: a text is shown while its count is positive (vendor/leaflet/leaflet.js,
  // Control.Attribution). Counting here is what proves add and remove stay balanced.
  const counts = new Map(), calls = [];
  const attributionControl = {
    addAttribution(t) { if (!t) return; counts.set(t, (counts.get(t) || 0) + 1); calls.push('+' + t); },
    removeAttribution(t) { if (!t) return; if (counts.get(t)) { counts.set(t, counts.get(t) - 1); calls.push('-' + t); } }
  };
  const group = () => {
    const g = { layers: new Set(), on: false };
    return Object.assign(g, {
      addTo() { g.on = true; return g; }, clearLayers() { g.layers.clear(); },
      addLayer(l) { g.layers.add(l); }, removeLayer(l) { g.layers.delete(l); }, hasLayer: l => g.layers.has(l),
      getLayers: () => [...g.layers], eachLayer(fn) { g.layers.forEach(fn); }
    });
  };
  const map = {
    attributionControl,
    createPane: () => ({ style: {} }), getPane: () => ({ style: {} }), on() {},
    getZoom: () => 10, getBounds: () => ({ getSouth: () => 39, getNorth: () => 41, getWest: () => -101, getEast: () => -99 }),
    removeLayer() {}, getSize: () => ({ x: 800, y: 600 })
  };
  const L = {
    featureGroup: () => group(),
    latLngBounds: (a, b) => ({ a, b, contains: () => true, intersects: () => true }),
    Canvas: { extend: () => function () {}, prototype: { _fillStroke() {} } },
    Polygon: function () {}, Polyline: function () {}, Path: function () {}
  };
  // What each service answers at `<url>?f=json`: a body, or a function returning one (or a promise of one).
  const services = {};
  const fetched = [];
  const fetch = async url => {
    const key = String(url).replace(/\?f=json$/, '');
    fetched.push(key);
    const entry = services[key];
    const body = typeof entry === 'function' ? await entry() : (entry || { name: 'Service', editingInfo: { dataLastEditDate: 1700000000000 } });
    return { json: async () => body };
  };
  const events = [];
  const MB = {
    escapeHtml: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    debounce: fn => fn,
    ICON: { trash: '<svg/>' }, zoomIcon: '', richValue: s => String(s),
    map, state: { dataLayers: opts.dataLayers ? JSON.parse(JSON.stringify(opts.dataLayers)) : {} },
    settings: { dataServices: (opts.services || []).map(s => Object.assign({}, s)) },
    saveSettings() {}, autosave() {}, toast() {},
    on() {}, emit: e => events.push(e), zoomText: t => String(t), formatZoom: z => String(z)
  };
  const ctx = {
    window: { MB }, MB, L, fetch, console, URL, URLSearchParams, Date, Math, JSON, Promise,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    performance: { now: () => 0 },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { createElement: () => ({ getContext: () => ({ measureText: () => ({ width: 10 }) }) }), getElementById: () => null }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/datalayers.js'), 'utf8'), ctx, { filename: 'js/datalayers.js' });
  const A = MB.data;
  A.refresh = () => {};          // what is drawn is another test's question; the credits are this one's
  A.refreshSoon = () => {};
  A.buildSets();

  return {
    A, MB, services, fetched, calls, counts, events,
    // the credits on the map now, as the control would show them
    shown: () => [...counts.keys()].filter(k => counts.get(k) > 0),
    countOf: t => counts.get(t) || 0,
    // every count, so a text taken off more often than it was put up shows up as well as one left behind
    negative: () => [...counts.keys()].filter(k => counts.get(k) < 0)
  };
}

const CUSTOM = 'https://gis.example.com/arcgis/rest/services/Pads/FeatureServer/0';
const custom = extra => Object.assign({ id: 'pads', name: 'Launch pads', url: CUSTOM, color: '#ff44aa', minZoom: 8 }, extra || {});

/* ---------------------------------------------------------------- on, off, and off again */

test('data credits: a layer credits its source while it is on and takes that credit back when it goes off', async () => {
  const app = makeData();
  await app.A.enable('fria');
  assert.deepEqual(app.shown(), [FAA_CREDIT], 'the FAA\'s credit, as it has always read');
  app.A.disable('fria');
  assert.deepEqual(app.shown(), [], 'and it goes with the layer');
  assert.deepEqual(app.negative(), [], 'nothing was taken off twice');
});

test('data credits: a credit two layers share stays until the last of them is off', async () => {
  const app = makeData();
  await app.A.enable('fria');
  await app.A.enable('stadiums');
  assert.deepEqual(app.shown(), [FAA_CREDIT], 'one credit for the two FAA layers');
  assert.equal(app.countOf(FAA_CREDIT), 2, 'counted once per layer');
  app.A.disable('fria');
  assert.deepEqual(app.shown(), [FAA_CREDIT], 'the other layer still needs it');
  app.A.disable('stadiums');
  assert.deepEqual(app.shown(), [], 'and with the last of them it goes');
});

test('data credits: the two border overlays share theirs the same way', async () => {
  const app = makeData();
  await app.A.enable('countries');
  await app.A.enable('admin1');
  assert.deepEqual(app.shown(), [ESRI_CREDIT], 'the boundary credit, as it has always read');
  app.A.disable('countries');
  assert.deepEqual(app.shown(), [ESRI_CREDIT]);
  app.A.disable('admin1');
  assert.deepEqual(app.shown(), [], 'both overlays off: nothing of Esri\'s is on the map');
});

test('data credits: enabling twice and disabling twice stay balanced', async () => {
  const app = makeData();
  await app.A.enable('fria');
  await app.A.enable('fria');
  assert.equal(app.countOf(FAA_CREDIT), 1, 'the second enable is no second credit');
  app.A.disable('fria');
  app.A.disable('fria');
  assert.deepEqual(app.shown(), [], 'and the second disable takes nothing more off');
  assert.deepEqual(app.negative(), [], 'nor anything it never put up');
});

/* ---------------------------------------------------------------- a project opened and switched */

test('data credits: a project that has the layers off takes their credits off the map', async () => {
  const app = makeData();
  app.A.applyState();                                   // the first project: the border overlays are on by default
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(app.shown(), [ESRI_CREDIT], 'the defaults are on and credited');

  // the next project has them off (as js/app.js does it on 'project')
  app.MB.state.dataLayers = { countries: { on: false, off: [] }, admin1: { on: false, off: [] } };
  app.A.applyState();
  assert.deepEqual(app.shown(), [], 'opening a project with them off clears what the last one credited');
});

/* ---------------------------------------------------------------- a service of the user's own */

test('data credits: a service of the user\'s own is credited with the text it declares, never to the FAA', async () => {
  const app = makeData({ services: [custom()] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: 'City of Example, 2026', editingInfo: { dataLastEditDate: 1700000000000 } };
  await app.A.enable('custom:pads');
  assert.ok(!app.calls.some(c => /FAA/.test(c)), 'the FAA was never credited for it: ' + app.calls.join(' | '));
  assert.deepEqual(app.shown(), ['City of Example, 2026'], 'what the service says about itself, and nothing else');
  app.A.disable('custom:pads');
  assert.deepEqual(app.shown(), [], 'and the credit goes with the layer');
});

test('data credits: a declared credit is shown as text, whitespace collapsed and cut to 120 characters', async () => {
  const app = makeData({ services: [custom()] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: '  <img src=x onerror=alert(1)> City of\n\tX  ', editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  const credit = app.shown()[0];
  assert.equal(credit, '&lt;img src=x onerror=alert(1)&gt; City of X', 'escaped, and its whitespace collapsed');
  assert.ok(!/<img/.test(credit), 'no element reaches the page: ' + credit);

  const long = makeData({ services: [custom()] });
  long.services[CUSTOM] = { name: 'Pads', copyrightText: 'A'.repeat(300), editingInfo: { dataLastEditDate: 1 } };
  await long.A.enable('custom:pads');
  assert.equal(long.shown()[0], 'A'.repeat(119) + '…', 'a long credit is cut to 120 characters');
});

test('data credits: a service that declares nothing is credited by the name it was added under', async () => {
  const app = makeData({ services: [custom()] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  assert.deepEqual(app.shown(), ['Launch pads'], 'the user\'s own name for it');

  // a name is the user's words and goes on the map escaped too
  const rude = makeData({ services: [custom({ name: '<b>Pads</b>' })] });
  rude.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
  await rude.A.enable('custom:pads');
  assert.deepEqual(rude.shown(), ['&lt;b&gt;Pads&lt;/b&gt;']);
});

test('data credits: the declared text replaces the name instead of being added to it', async () => {
  const app = makeData({ services: [custom()] });
  let answer = null;
  app.services[CUSTOM] = () => new Promise(res => { answer = res; });
  const on = app.A.enable('custom:pads');
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(app.shown(), ['Launch pads'], 'the name is up at once, while the metadata is still on its way');
  answer({ name: 'Pads', copyrightText: 'City of Example', editingInfo: { dataLastEditDate: 1 } });
  await on;
  assert.deepEqual(app.shown(), ['City of Example'], 'the declared text takes the name\'s place');
});

test('data credits: a layer switched off while its metadata is in flight gets no credit back', async () => {
  const app = makeData({ services: [custom()] });
  let answer = null;
  app.services[CUSTOM] = () => new Promise(res => { answer = res; });
  const on = app.A.enable('custom:pads');
  await new Promise(r => setTimeout(r, 0));
  app.A.disable('custom:pads');
  assert.deepEqual(app.shown(), [], 'switched off before the service answered');
  answer({ name: 'Pads', copyrightText: 'City of Example', editingInfo: { dataLastEditDate: 1 } });
  await on;
  assert.deepEqual(app.shown(), [], 'and the answer that arrives afterwards credits nothing');
});

test('data credits: a service renamed or removed while it is on takes its credit with it', async () => {
  const app = makeData({ services: [custom()] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  assert.deepEqual(app.shown(), ['Launch pads']);

  // renamed in its settings (what 'providers' leads to)
  app.MB.settings.dataServices[0].name = 'Pads of my own';
  app.A.buildSets();
  assert.deepEqual(app.shown(), ['Pads of my own'], 'the credit follows the name');

  // and removed altogether
  app.MB.settings.dataServices = [];
  app.A.buildSets();
  assert.deepEqual(app.shown(), [], 'a service that is gone credits nothing');
  assert.deepEqual(app.negative(), []);
});

/* ---------------------------------------------------------------- the metadata the credit comes from */

test('data credits: the service metadata kept for a layer holds the copyright text it declared', async () => {
  const app = makeData({ services: [custom()] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: ' Example  County ', editingInfo: { dataLastEditDate: 1700000000000 } };
  await app.A.enable('custom:pads');
  const meta = app.A.sets['custom:pads'].meta;
  assert.equal(meta.copyright, 'Example County', 'collapsed, as the ArcGIS layer resource declared it');
  assert.equal(meta.lastEdit, 1700000000000, 'and the update stamp is kept as it always was');

  // metadata stored by an earlier version has no copyright at all: the service is read once more for it
  const old = makeData({ services: [custom()] });
  await old.A.db.set('meta', 'custom:pads', { lastEdit: 1700000000000, checkedAt: Date.now(), serviceName: 'Pads' });
  old.services[CUSTOM] = { name: 'Pads', copyrightText: 'City of Example', editingInfo: { dataLastEditDate: 1700000000000 } };
  await old.A.enable('custom:pads');
  assert.ok(old.fetched.includes(CUSTOM), 'the service was asked again');
  assert.deepEqual(old.shown(), ['City of Example']);

  // and once it is stored, a layer switched on again inside the check interval asks nothing
  const kept = old.A.sets['custom:pads'].meta;
  old.A.disable('custom:pads');
  old.fetched.length = 0;
  old.A.sets['custom:pads'].meta = kept;
  await old.A.enable('custom:pads');
  assert.deepEqual(old.fetched, [], 'nothing was asked for a second time');
  assert.deepEqual(old.shown(), ['City of Example'], 'the credit comes from what was stored');
});
